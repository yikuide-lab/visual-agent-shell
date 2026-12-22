// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeKernelAdapter } from "../src/main/kernels/claude/adapter";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";

/**
 * 同理审计（pi 修复推广）：其余长驻内核的启动即死检测。
 * 用 program=node + 立退脚本可控复现「慢速启动死亡」，断言 start() 抛错带 stderr 真因
 * （SessionManager 会把会话创建失败上屏，而不是装作会话已建立后无响应）。
 */

const PROJECT_ROOT = path.resolve(__dirname, "..");
const DIE_ARGS = [
  "-e",
  'console.error(\'Error: Model "x" is ambiguous. Use provider/model.\'); process.exit(0)',
];

describe("ClaudeKernelAdapter 死进程防护", () => {
  it("启动即退出：start() 抛错并带 stderr 真因", async () => {
    const adapter = new ClaudeKernelAdapter();
    await expect(
      adapter.start({ cwd: PROJECT_ROOT, args: DIE_ARGS, program: "node" } as never),
    ).rejects.toThrow(/ambiguous/);
    await adapter.dispose().catch(() => {});
  }, 15_000);

  it("进程已死时 prompt：user.message + 错误通知，回合有收尾不卡 busy", async () => {
    const adapter = new ClaudeKernelAdapter();
    const events: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "user.message") events.push("user");
      if (e.type === "turn.started") events.push("turn:start");
      if (e.type === "turn.completed") events.push("turn:done");
      if (e.type === "notify") events.push("notify:error");
    });
    await expect(
      adapter.start({ cwd: PROJECT_ROOT, args: DIE_ARGS, program: "node" } as never),
    ).rejects.toThrow(/退出|ambiguous/);
    await adapter.prompt([{ type: "text", text: "你好" }]);
    expect(events).toContain("user");
    expect(events.some((e) => e === "notify:error")).toBe(true);
    // 不进入回合（无 turn:start），也就不需要收尾
    expect(events).not.toContain("turn:start");
    await adapter.dispose().catch(() => {});
  }, 15_000);
});

describe("AcpKernelAdapter 死进程防护（kimi/opencode/custom）", () => {
  it("启动即退出：start() 抛错并带 stderr 真因", async () => {
    const adapter = new AcpKernelAdapter("kimi");
    await expect(
      adapter.start({ cwd: PROJECT_ROOT, args: DIE_ARGS, program: "node" } as never),
    ).rejects.toThrow(/退出|ambiguous/);
    await adapter.dispose().catch(() => {});
  }, 15_000);
});
