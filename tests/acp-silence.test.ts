// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * 回合静默看门狗（ACP：kimi/opencode/custom）——此前实现后零测试（审计补齐）。
 * 场景对应真机翻车案例：内核 accept 回合后完全静默（无 sessionUpdate、无 stopReason、
 * 无错误），24h 总看门狗形同虚设 → UI busy 永久挂起。
 */

vi.mock("../src/main/kernels/acp/client", () => {
  return {
    AcpClient: class {
      handlers: {
        onSessionUpdate: (sid: string, u: Record<string, unknown>) => void;
        onServerRequest: (req: unknown) => void;
        onProcessExit: (info: { code: number | null; signal: string | null }) => void;
      };
      private promptResolve: ((v: { stopReason: string }) => void) | null = null;

      constructor(
        _kernel: unknown,
        _args: unknown,
        _cwd: unknown,
        _env: unknown,
        handlers: unknown,
      ) {
        this.handlers = handlers as never;
      }
      async start(): Promise<{ protocolVersion: number; authMethods: never[] }> {
        return { protocolVersion: 1, authMethods: [] };
      }
      async newSession(): Promise<{ sessionId: string }> {
        return { sessionId: "acp-s1" };
      }
      prompt(_sid: string, _blocks: unknown[]): Promise<{ stopReason: string }> {
        return new Promise((resolve) => {
          this.promptResolve = resolve;
        });
      }
      cancel(_sid: string): void {
        // 模拟真实客户端：cancel 让挂起的 prompt 以 cancelled 收束
        this.promptResolve?.({ stopReason: "cancelled" });
        this.promptResolve = null;
      }
      async setModel(): Promise<void> {}
      async setMode(): Promise<void> {}
      async loadSession(): Promise<void> {}
      async dispose(): Promise<void> {}
      stderr(): string[] {
        return [];
      }
      /** 测试驱动：模拟内核侧 sessionUpdate 事件（看门狗的活跃信号） */
      emitUpdate(sid: string, update: Record<string, unknown>): void {
        this.handlers.onSessionUpdate(sid, update);
      }
      /** 测试驱动：模拟挂起回合最终正常收束 */
      settle(stopReason: string): void {
        this.promptResolve?.({ stopReason });
        this.promptResolve = null;
      }
    },
  };
});

import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ACP 回合静默看门狗", () => {
  it("accept 后 120s 无任何内核事件 → 强制收尾 + 报错提示切模型；busy 复位", async () => {
    const adapter = new AcpKernelAdapter("kimi");
    const events: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "turn.started") events.push("turn:start");
      if (e.type === "turn.completed") events.push(`turn:${(e as { stopReason: string }).stopReason}`);
      if (e.type === "status") events.push(`busy:${(e as { busy: boolean }).busy}`);
      if (e.type === "notify") events.push((e as { message: string }).message);
    });
    await adapter.start({ cwd: "/tmp", kernel: "kimi", args: [] } as never);
    vi.useFakeTimers();

    const prompting = adapter.prompt([{ type: "text", text: "你好" }]);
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

  it("持续 sessionUpdate 的回合不被误杀；正常 stopReason 收束", async () => {
    const adapter = new AcpKernelAdapter("kimi");
    const done: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "turn.completed") done.push((e as { stopReason: string }).stopReason);
      if (e.type === "notify") done.push("notify");
    });
    await adapter.start({ cwd: "/tmp", kernel: "kimi", args: [] } as never);
    const client = (adapter as unknown as { client: { emitUpdate: (s: string, u: Record<string, unknown>) => void; settle: (r: string) => void } }).client;
    vi.useFakeTimers();

    const prompting = adapter.prompt([{ type: "text", text: "你好" }]);
    // 每 60s 一次内核事件，共 5 轮（300s > 120s 静默窗口）；载荷真实（带 content）
    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      client.emitUpdate("acp-s1", {
        sessionUpdate: "agent_message_chunk",
        content: [{ type: "text", text: `chunk-${i}` }],
      });
    }
    expect(done).toHaveLength(0); // 未被误杀
    client.settle("end_turn");
    await prompting;
    expect(done).toContain("end_turn");
    await adapter.dispose();
  });
});
