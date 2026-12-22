// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * 回合静默看门狗（pi）：实测 pi 在失效 provider（如 kimi-coding OAuth 过期）上
 * accept 回合后完全静默——无助手事件、无错误、无 agent_settled。24h 总看门狗形同虚设，
 * UI 表现为「发送后无响应」。看门狗须在 120s 无事件后强制收尾并给出可行动的报错。
 */

const command = vi.fn();

vi.mock("../src/main/kernels/pi/client", () => ({
  PiRpcClient: class {
    async start(): Promise<void> {}
    async command(cmd: Record<string, unknown>): Promise<Record<string, unknown>> {
      return command(cmd);
    }
    writeRaw(): void {}
    async dispose(): Promise<void> {}
    stderr(): string[] {
      return [];
    }
    exited(): boolean {
      return false;
    }
  },
}));

import { PiKernelAdapter } from "../src/main/kernels/pi/adapter";

beforeEach(() => {
  command.mockReset();
  command.mockImplementation(async (cmd: Record<string, unknown>) => {
    if (cmd.type === "get_state") return { success: true, data: {} };
    if (cmd.type === "get_available_models") return { success: true, data: { models: [] } };
    if (cmd.type === "prompt") return { success: true, data: {} }; // accept 后永久静默
    return { success: true, data: {} };
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("pi 回合静默看门狗", () => {
  it("accept 后 120s 无事件 → 强制结束 + 报错提示切模型；prompt() 正常返回", async () => {
    const adapter = new PiKernelAdapter();
    const events: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "turn.started") events.push("turn:start");
      if (e.type === "turn.completed") events.push(`turn:${(e as { stopReason: string }).stopReason}`);
      if (e.type === "status") events.push(`busy:${(e as { busy: boolean }).busy}`);
      if (e.type === "notify") events.push((e as { message: string }).message);
    });
    await adapter.start({ cwd: "/tmp", kernel: "pi", args: [] });
    // start 的握手轮询用真实时钟；看门狗计时用假时钟推进
    vi.useFakeTimers();

    const prompting = adapter.prompt([{ type: "text", text: "你好" }]);
    // 推进 120s 静默窗口（无任何内核事件）
    await vi.advanceTimersByTimeAsync(120_000);
    await prompting;

    expect(events).toContain("turn:start");
    expect(events).toContain("turn:error");
    expect(events).toContain("busy:false");
    expect(
      events.some((m) => typeof m === "string" && m.includes("无内核事件") && m.includes("切换模型")),
    ).toBe(true);
    await adapter.dispose();
  });

  it("流式推进中的回合不被误杀：持续有事件则静默计时器不断重置", async () => {
    const adapter = new PiKernelAdapter();
    const done: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "turn.completed") done.push((e as { stopReason: string }).stopReason);
      if (e.type === "notify") done.push("notify");
    });
    await adapter.start({ cwd: "/tmp", kernel: "pi", args: [] });
    vi.useFakeTimers();

    const drive = adapter as unknown as { onPiEvent: (e: Record<string, unknown>) => void };
    const prompting = adapter.prompt([{ type: "text", text: "你好" }]);
    // 每 60s 一个内核事件，连续 5 轮（共 300s > 120s 窗口）——不应触发静默看门狗
    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      drive.onPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "x" } });
    }
    expect(done).toHaveLength(0); // 回合仍在进行，无强制结束
    // 正常收尾
    drive.onPiEvent({ type: "agent_settled" });
    await prompting;
    expect(done).toContain("end_turn");
    await adapter.dispose();
  });
});
