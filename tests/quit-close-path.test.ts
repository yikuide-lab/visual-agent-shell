import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 回归：主进程关窗必须走「刷盘 + 短超时 destroy」，不得依赖渲染端
 * app:quit-decision（未订阅 / 旧 dist-renderer / flush 挂起都会卡死）。
 */
describe("main 关窗路径（requestRendererFlush）", () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, "src/main/index.ts"), "utf8");

  it("close / before-quit 使用 requestRendererFlush(2000)，无优雅退出等待", () => {
    expect(mainSrc).toContain("requestRendererFlush(2000)");
    expect(mainSrc).toContain("closeFlushed");
    expect(mainSrc).toMatch(/let quitting = false/);
    expect(mainSrc).not.toContain("requestGracefulQuit");
    expect(mainSrc).not.toContain("quitState");
    expect(mainSrc).not.toContain("quitDecisionNotify");
    // 关窗不得再等 60s 渲染端决策（其它模块的 30*60_000 定时器无关）
    expect(mainSrc).not.toMatch(/quitDecisionNotify[\s\S]{0,200}60_000|setTimeout\(\(\) => \{[\s\S]*?resolve\(true\);\s*\},\s*60_000\)/);
  });

  it("关窗发送的是 appFlushSessions，不是 appQuitRequest", () => {
    // close 拦截体附近：destroy 前只走 flush
    const closeBlock = mainSrc.match(/mainWindow\.on\(\s*"close"[\s\S]*?mainWindow\.on\(\s*"closed"/)?.[0] ?? "";
    expect(closeBlock.length).toBeGreaterThan(80);
    expect(closeBlock).toContain("requestRendererFlush(2000)");
    expect(closeBlock).not.toContain("appQuitRequest");
    expect(closeBlock).not.toContain("IPC.appQuitRequest");
  });
});
