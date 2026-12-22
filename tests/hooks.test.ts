// @vitest-environment node
import { describe, expect, it } from "vitest";
import { sanitizeHooks, isHookProgram, HOOK_PROGRAMS } from "../src/main/hooks";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execAsync = promisify(exec);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Hooks：类型消毒 + runner 端到端。 */

describe("sanitizeHooks", () => {
  it("合法配置通过；非法程序/事件/超长参数剔除", () => {
    const out = sanitizeHooks([
      { event: "turn.completed", program: "echo", args: ["done $KERNEL"], enabled: true },
      { event: "session.created", program: "notify-send", args: ["会话启动"], enabled: true },
      { event: "bogus", program: "echo", args: [] },          // 非法事件
      { event: "turn.started", program: "rm", args: ["-rf"] }, // 非法程序
      { event: "tool.started", program: "curl", args: [] },     // 合法
    ]);
    expect(out.length).toBe(3);
    expect(out[0]).toMatchObject({ event: "turn.completed", program: "echo" });
    expect(out[1]).toMatchObject({ event: "session.created", program: "notify-send" });
    expect(out[2]).toMatchObject({ event: "tool.started", program: "curl" });
  });

  it("isHookProgram 白名单", () => {
    expect(isHookProgram("echo")).toBe(true);
    expect(isHookProgram("rm")).toBe(false);
    expect(HOOK_PROGRAMS).toContain("notify-send");
  });
});

describe("hook-runner.mjs（端到端）", () => {
  it("stdin JSON → 白名单程序执行 → stdout 可见输出", async () => {
    const payload = JSON.stringify({
      hooks: [
        { event: "turn.completed", program: "echo", args: ["HOOK_FIRED_$KERNEL"], enabled: true },
      ],
      context: { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    });
    const { stdout } = await execAsync(
      `echo '${payload.replace(/'/g, "'\\''")}' | node ${path.join(ROOT, "resources", "hook-runner.mjs")}`,
      { timeout: 8000 },
    );
    // runner 等 4s 让子命令完成；echo 输出到 runner 的 stdout
    expect(stdout).toContain("HOOK_FIRED_llm");
  }, 12_000);

  it("白名单外程序被 runner 拒绝并留 stderr 记录", async () => {
    const payload = JSON.stringify({
      hooks: [
        { event: "turn.completed", program: "rm", args: ["-rf", "/"], enabled: true },
      ],
      context: { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    });
    const { stderr } = await execAsync(
      `echo '${payload.replace(/'/g, "'\\''")}' | node ${path.join(ROOT, "resources", "hook-runner.mjs")}`,
      { timeout: 8000 },
    );
    expect(stderr).toContain("白名单外");
  }, 12_000);
});
