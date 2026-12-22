import { describe, expect, it, vi, beforeEach } from "vitest";
import { emptySession, useStore } from "../src/renderer/store";
import type { DesktopBridge } from "../src/shared/bridge";
import type { AgentEvent } from "../src/shared/protocol";

function mockBridge(): DesktopBridge {
  return {
    ...({} as DesktopBridge),
    sessionCreate: vi.fn(async () => ({ sessionId: "sb1" })),
    sessionClose: vi.fn(async () => ({ ok: true as const })),
    sessionArchive: vi.fn(async () => ({ ok: true as const })),
    sessionArchives: vi.fn(async () => ({ archives: [] })),
    sessionArchiveDelete: vi.fn(async () => ({ ok: true as const })),
    projectGitInfo: vi.fn(async () => ({ ok: true, isRepo: false })),
    getCheckpoints: vi.fn(async () => ({ checkpoints: [] })),
  };
}

describe("store-batch handleEventsBatch 状态合帧与防抖", () => {
  beforeEach(() => {
    useStore.setState({
      bridge: mockBridge(),
      connection: "ready",
      sessions: {
        s1: {
          ...emptySession("s1"),
          turnActive: true,
          meta: { sessionId: "s1", title: "s1", kernel: "pi", cwd: "/tmp", createdAt: Date.now() },
        },
      },
      activeSessionId: "s1",
      sessionOrder: ["s1"],
    });
  });

  it("单个 batch 包含多个连续 assistant.chunk 时，自动合并并只触发单次状态流转", () => {
    let subscriberNotifications = 0;
    const unsub = useStore.subscribe(() => {
      subscriberNotifications++;
    });

    const events: { sessionId: string; event: AgentEvent }[] = [
      { sessionId: "s1", event: { type: "assistant.chunk", text: "Hel" } },
      { sessionId: "s1", event: { type: "assistant.chunk", text: "lo " } },
      { sessionId: "s1", event: { type: "assistant.chunk", text: "World!" } },
    ];

    useStore.getState().handleEventsBatch(events);

    // 只有 1 次状态变更通知，而不是 3 次
    expect(subscriberNotifications).toBe(1);

    const s = useStore.getState().sessions["s1"];
    expect(s.items).toHaveLength(1);
    expect(s.items[0].kind).toBe("assistant");
    expect(s.items[0].text).toBe("Hello World!");

    unsub();
  });

  it("batch 内穿插 user.message 与 turn.completed 时，正确触发副作用", async () => {
    const bridge = mockBridge();
    useStore.setState({ bridge });

    const rememberSpy = vi.spyOn(useStore.getState(), "rememberSessionPrompt");
    const flushSpy = vi.spyOn(useStore.getState(), "flushArchives");

    useStore.getState().handleEventsBatch([
      { sessionId: "s1", event: { type: "user.message", text: "my query" } },
      { sessionId: "s1", event: { type: "assistant.chunk", text: "answer" } },
      { sessionId: "s1", event: { type: "turn.completed", stopReason: "end_turn" } },
    ]);

    expect(rememberSpy).toHaveBeenCalledWith("s1", "my query");
    expect(flushSpy).toHaveBeenCalled();
  });

  it("handleEvent 单条事件委托给 handleEventsBatch 正确工作", () => {
    useStore.getState().handleEvent("s1", { type: "assistant.chunk", text: "single" });
    const s = useStore.getState().sessions["s1"];
    expect(s.items[0].text).toBe("single");
  });

  it("无状态变更的 batch（如丢弃的未知会话 chunk）不触发订阅者通知", () => {
    let subscriberNotifications = 0;
    const unsub = useStore.subscribe(() => {
      subscriberNotifications++;
    });

    // non-existent session chunk is discarded
    useStore.getState().handleEventsBatch([
      { sessionId: "unknown-session", event: { type: "assistant.chunk", text: "ghost" } },
    ]);

    expect(subscriberNotifications).toBe(0);
    unsub();
  });
});
