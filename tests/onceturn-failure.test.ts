// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GeminiCliKernelAdapter } from "../src/main/kernels/geminicli/adapter";
import { CodexKernelAdapter } from "../src/main/kernels/codex/adapter";

/**
 * 审计补齐：codex / gemini(qwen) 每回合一次性进程的失败收尾。
 * 场景：OnceProcess 启动即失败或非零退出——turn.started 已发出，
 * 若无 catch 补 turn.completed(error)，渲染端 busy 永久卡死。
 * 用 program=node + 立退脚本可控复现（真实 spawn 链路）。
 */

const PROJECT_ROOT = path.resolve(__dirname, "..");
const FAIL_ARGS = ["-e", "console.error('boom: auth missing'); process.exit(3)"];

describe("GeminiCliKernelAdapter（gemini/qwen）回合失败收尾", () => {
  it("进程非零退出 → 错误上屏（带 stderr）+ turn.completed(error) + user.message 回显", async () => {
    const adapter = new GeminiCliKernelAdapter("gemini");
    const events: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "user.message") events.push("user");
      if (e.type === "turn.started") events.push("turn:start");
      if (e.type === "turn.completed") events.push(`turn:${(e as { stopReason: string }).stopReason}`);
      if (e.type === "notify") events.push((e as { message: string }).message);
    });
    await adapter.start({ cwd: PROJECT_ROOT, args: FAIL_ARGS, program: "node" } as never);
    await adapter.prompt([{ type: "text", text: "你好" }]);
    expect(events).toContain("user");
    expect(events).toContain("turn:start");
    expect(events).toContain("turn:error");
    // node 对追加旗标先报 bad option（argv 解析先于 -e 脚本执行）——
    // 关键断言：非零退出的 stderr 原文被带上屏
    expect(
      events.some((m) => typeof m === "string" && /gemini 退出 \(code=\d+\)：.+/.test(m)),
    ).toBe(true);
    await adapter.dispose();
  }, 15_000);
});

describe("CodexKernelAdapter 回合失败收尾", () => {
  it("进程非零退出 → 错误上屏 + turn.completed(error) + user.message 回显", async () => {
    const adapter = new CodexKernelAdapter();
    const events: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "user.message") events.push("user");
      if (e.type === "turn.started") events.push("turn:start");
      if (e.type === "turn.completed") events.push(`turn:${(e as { stopReason: string }).stopReason}`);
      if (e.type === "notify") events.push((e as { message: string }).message);
    });
    await adapter.start({ cwd: PROJECT_ROOT, args: FAIL_ARGS, program: "node" } as never);
    await adapter.prompt([{ type: "text", text: "你好" }]);
    expect(events).toContain("user");
    expect(events).toContain("turn:start");
    expect(events).toContain("turn:error");
    expect(events.some((m) => typeof m === "string" && m.includes("codex 回合失败"))).toBe(true);
    await adapter.dispose();
  }, 15_000);
});
