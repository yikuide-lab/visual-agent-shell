import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  coalesceAgentEvents,
  createStreamBatcher,
  isHighFrequencyStreamEvent,
  isImmediateLifecycleEvent,
} from "../src/renderer/stream-batcher";
import type { AgentEvent } from "../src/shared/protocol";

describe("stream-batcher 流式合帧与防抖", () => {
  describe("isHighFrequencyStreamEvent & isImmediateLifecycleEvent", () => {
    it("正确识别高频 token 级 chunk 事件", () => {
      expect(isHighFrequencyStreamEvent({ type: "assistant.chunk", text: "abc" })).toBe(true);
      expect(isHighFrequencyStreamEvent({ type: "thought.chunk", text: "thinking" })).toBe(true);
      expect(isHighFrequencyStreamEvent({ type: "turn.started" })).toBe(false);
      expect(isHighFrequencyStreamEvent({ type: "user.message", text: "hi" })).toBe(false);
    });

    it("正确识别关键生命周期与交互事件（需立即 flush）", () => {
      expect(isImmediateLifecycleEvent({ type: "turn.started" })).toBe(true);
      expect(isImmediateLifecycleEvent({ type: "turn.completed", stopReason: "end_turn" })).toBe(true);
      expect(isImmediateLifecycleEvent({ type: "user.message", text: "hello" })).toBe(true);
      expect(isImmediateLifecycleEvent({ type: "permission.resolved", id: "p1", optionId: "allow" })).toBe(true);
      expect(isImmediateLifecycleEvent({ type: "status", busy: false })).toBe(true);
      expect(isImmediateLifecycleEvent({ type: "turn.phase", phase: "calling_tool", timing: {} })).toBe(true);
      expect(isImmediateLifecycleEvent({ type: "plan.updated", entries: [] })).toBe(true);
      expect(isImmediateLifecycleEvent({ type: "assistant.chunk", text: "c" })).toBe(false);
      expect(isImmediateLifecycleEvent({ type: "thought.chunk", text: "t" })).toBe(false);
    });
  });

  describe("coalesceAgentEvents 合并连续 chunk", () => {
    it("空数组与单元素安全返回", () => {
      expect(coalesceAgentEvents([])).toEqual([]);
      const single = [{ sessionId: "s1", event: { type: "assistant.chunk", text: "x" } as AgentEvent }];
      expect(coalesceAgentEvents(single)).toEqual(single);
    });

    it("合并同一会话的连续 assistant.chunk 为单个合并文本 chunk", () => {
      const inputs = [
        { sessionId: "s1", event: { type: "assistant.chunk", text: "H" } as AgentEvent },
        { sessionId: "s1", event: { type: "assistant.chunk", text: "el" } as AgentEvent },
        { sessionId: "s1", event: { type: "assistant.chunk", text: "lo" } as AgentEvent },
      ];
      const result = coalesceAgentEvents(inputs);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        sessionId: "s1",
        event: { type: "assistant.chunk", text: "Hello" },
      });
    });

    it("合并同一会话的连续 thought.chunk", () => {
      const inputs = [
        { sessionId: "s1", event: { type: "thought.chunk", text: "思考" } as AgentEvent },
        { sessionId: "s1", event: { type: "thought.chunk", text: "中..." } as AgentEvent },
      ];
      const result = coalesceAgentEvents(inputs);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        sessionId: "s1",
        event: { type: "thought.chunk", text: "思考中..." },
      });
    });

    it("不同类型 chunk 或不同会话之间不串联合并", () => {
      const inputs = [
        { sessionId: "s1", event: { type: "thought.chunk", text: "think" } as AgentEvent },
        { sessionId: "s1", event: { type: "assistant.chunk", text: "ans" } as AgentEvent },
        { sessionId: "s2", event: { type: "assistant.chunk", text: "other" } as AgentEvent },
      ];
      const result = coalesceAgentEvents(inputs);
      expect(result).toHaveLength(3);
      expect(result[0].event).toEqual({ type: "thought.chunk", text: "think" });
      expect(result[1].event).toEqual({ type: "assistant.chunk", text: "ans" });
      expect(result[2].event).toEqual({ type: "assistant.chunk", text: "other" });
    });

    it("穿插生命周期事件时保持严格时序，前后分别合并", () => {
      const inputs = [
        { sessionId: "s1", event: { type: "assistant.chunk", text: "foo" } as AgentEvent },
        { sessionId: "s1", event: { type: "assistant.chunk", text: "bar" } as AgentEvent },
        { sessionId: "s1", event: { type: "tool.started", tool: { id: "t1", tool: "bash", kind: "execute", status: "in_progress", title: "run" } } as AgentEvent },
        { sessionId: "s1", event: { type: "assistant.chunk", text: "baz" } as AgentEvent },
      ];
      const result = coalesceAgentEvents(inputs);
      expect(result).toHaveLength(3);
      expect(result[0].event).toEqual({ type: "assistant.chunk", text: "foobar" });
      expect(result[1].event.type).toBe("tool.started");
      expect(result[2].event).toEqual({ type: "assistant.chunk", text: "baz" });
    });

    it("空文本 assistant.chunk 与 thought.chunk 不被意外丢弃", () => {
      const inputs = [
        { sessionId: "s1", event: { type: "assistant.chunk", text: "" } as AgentEvent },
        { sessionId: "s1", event: { type: "turn.completed", stopReason: "end_turn" } as AgentEvent },
      ];
      const result = coalesceAgentEvents(inputs);
      expect(result).toHaveLength(2);
      expect(result[0].event).toEqual({ type: "assistant.chunk", text: "" });
      expect(result[1].event.type).toBe("turn.completed");
    });
  });

  describe("createStreamBatcher 调度防抖与即时冲刷", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("流式 chunk 聚合入队并在定时到达时统一冲刷", () => {
      const onFlush = vi.fn();
      const batcher = createStreamBatcher({ onFlush, maxIntervalMs: 32 });

      batcher.push({ sessionId: "s1", event: { type: "assistant.chunk", text: "a" } });
      batcher.push({ sessionId: "s1", event: { type: "assistant.chunk", text: "b" } });
      batcher.push({ sessionId: "s1", event: { type: "assistant.chunk", text: "c" } });

      // 未到 timer 时尚未 flush
      expect(onFlush).not.toHaveBeenCalled();
      expect(batcher.pendingCount()).toBe(3);

      vi.advanceTimersByTime(35);

      expect(onFlush).toHaveBeenCalledTimes(1);
      expect(onFlush).toHaveBeenCalledWith([
        { sessionId: "s1", event: { type: "assistant.chunk", text: "abc" } },
      ]);
      expect(batcher.pendingCount()).toBe(0);
    });

    it("到达关键生命周期事件（如 turn.completed）时立即冲刷不等待", () => {
      const onFlush = vi.fn();
      const batcher = createStreamBatcher({ onFlush, maxIntervalMs: 32 });

      batcher.push({ sessionId: "s1", event: { type: "assistant.chunk", text: "final" } });
      expect(onFlush).not.toHaveBeenCalled();

      // 收到 turn.completed
      batcher.push({ sessionId: "s1", event: { type: "turn.completed", stopReason: "end_turn" } });

      // 立即触发冲刷，0ms 延迟
      expect(onFlush).toHaveBeenCalledTimes(1);
      expect(onFlush).toHaveBeenCalledWith([
        { sessionId: "s1", event: { type: "assistant.chunk", text: "final" } },
        { sessionId: "s1", event: { type: "turn.completed", stopReason: "end_turn" } },
      ]);
      expect(batcher.pendingCount()).toBe(0);
    });

    it("dispose 时清空队列与定时器", () => {
      const onFlush = vi.fn();
      const batcher = createStreamBatcher({ onFlush, maxIntervalMs: 32 });

      batcher.push({ sessionId: "s1", event: { type: "assistant.chunk", text: "a" } });
      batcher.dispose();

      vi.advanceTimersByTime(50);
      expect(onFlush).not.toHaveBeenCalled();
      expect(batcher.pendingCount()).toBe(0);
    });
  });
});
