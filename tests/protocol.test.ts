import { describe, expect, it, vi } from "vitest";
import {
  kindFromAcp,
  mapPermissionKind,
  statusFromAcp,
  toStopReason,
} from "../src/main/kernels/acp/acp-mapping";
import { applyEvent, emptySession } from "../src/renderer/store";
import { buildTimeline } from "../src/renderer/timeline";
import type { AgentEvent } from "../src/shared/protocol";

describe("acp-mapping", () => {
  it("maps tool kind with fallback to other", () => {
    expect(kindFromAcp("read")).toBe("read");
    expect(kindFromAcp("execute")).toBe("execute");
    expect(kindFromAcp("hacker")).toBe("other");
    expect(kindFromAcp(undefined)).toBe("other");
  });

  it("maps tool status with fallback to in_progress", () => {
    expect(statusFromAcp("completed")).toBe("completed");
    expect(statusFromAcp("weird")).toBe("in_progress");
  });

  it("maps stop reasons", () => {
    expect(toStopReason("end_turn")).toBe("end_turn");
    expect(toStopReason("refusal")).toBe("refusal");
    expect(toStopReason("mystery")).toBe("unknown");
  });

  it("maps permission kinds（未知 kind fail-closed 到拒绝）", () => {
    expect(mapPermissionKind("allow_once")).toBe("allow_once");
    expect(mapPermissionKind("bogus")).toBe("reject_once");
    expect(mapPermissionKind(undefined)).toBe("reject_once");
  });
});

describe("applyEvent (渲染端 reducer)", () => {
  it("user.message 追加用户条目", () => {
    const s = applyEvent(emptySession("x"), { type: "user.message", text: "hi" });
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ kind: "user", text: "hi" });
  });

  it("assistant.chunk 累积到同一流式条目", () => {
    let s = emptySession("x");
    s = applyEvent(s, { type: "turn.started" });
    s = applyEvent(s, { type: "assistant.chunk", text: "a" });
    s = applyEvent(s, { type: "assistant.chunk", text: "b" });
    expect(s.items).toHaveLength(1);
    expect(s.items[0].text).toBe("ab");
    expect(s.items[0].streaming).toBe(true);
    s = applyEvent(s, { type: "turn.completed", stopReason: "end_turn" });
    expect(s.items[0].streaming).toBe(false);
    expect(s.busy).toBe(false);
  });

  it("tool.started/tool.updated 维护工具状态", () => {
    let s = emptySession("x");
    const tool = {
      id: "t1",
      title: "bash",
      kind: "execute" as const,
      status: "in_progress" as const,
      startedAt: 1,
      updatedAt: 1,
    };
    s = applyEvent(s, { type: "tool.started", tool });
    expect(s.toolOrder).toEqual(["t1"]);
    s = applyEvent(s, {
      type: "tool.updated",
      toolCallId: "t1",
      patch: { status: "completed", rawOutput: "ok" },
    });
    expect(s.tools["t1"].status).toBe("completed");
    expect(s.tools["t1"].rawOutput).toBe("ok");
  });

  it("permission 流程：入队后按 id 移除（FIFO 队列）", () => {
    let s = emptySession("x");
    const request = {
      id: "acp:1",
      sessionId: "x",
      title: "编辑",
      options: [{ optionId: "allow_once", name: "允许", kind: "allow_once" as const }],
    };
    const request2 = { ...request, id: "acp:2", title: "执行" };
    s = applyEvent(s, { type: "permission.requested", request });
    s = applyEvent(s, { type: "permission.requested", request: request2 });
    // 重复 id 不重复入队
    s = applyEvent(s, { type: "permission.requested", request });
    expect(s.permissions.map((p) => p.id)).toEqual(["acp:1", "acp:2"]);
    s = applyEvent(s, { type: "permission.resolved", id: "acp:1", optionId: "allow_once" });
    expect(s.permissions.map((p) => p.id)).toEqual(["acp:2"]);
    s = applyEvent(s, { type: "permission.resolved", id: "acp:2", optionId: null });
    expect(s.permissions).toHaveLength(0);
  });

  it("thought.chunk 插入思考条目", () => {
    let s = emptySession("x");
    s = applyEvent(s, { type: "turn.started" });
    s = applyEvent(s, { type: "thought.chunk", text: "think" });
    expect(s.items[0].kind).toBe("thought");
  });

  it("kimi 形态（先思考后作答）：连续 thought.chunk 合并为一个思考块，不按 token 开新块", () => {
    let s = emptySession("x");
    // turn.started 推入空 assistant 占位；kimi 的思考 chunk 全部先于正文到达
    s = applyEvent(s, { type: "turn.started" });
    for (const tok of ["17", " ×", " 23", " =", " 391"]) {
      s = applyEvent(s, { type: "thought.chunk", text: tok });
    }
    const thoughts = s.items.filter((it) => it.kind === "thought");
    expect(thoughts).toHaveLength(1);
    expect(thoughts[0].text).toBe("17 × 23 = 391");
    expect(thoughts[0].streaming).toBe(true);
    // 思考块在 assistant 占位之前
    expect(s.items.map((it) => it.kind)).toEqual(["thought", "assistant"]);
    // 正文开始流出：思考块关闭流式态，正文进占位
    s = applyEvent(s, { type: "assistant.chunk", text: "391" });
    const t = s.items.find((it) => it.kind === "thought");
    const a = s.items.find((it) => it.kind === "assistant");
    expect(t?.streaming).toBe(false);
    expect(a?.text).toBe("391");
  });

  it("思考-正文-再思考：新思考块开启时关闭旧块（单流式不变式）", () => {
    let s = emptySession("x");
    s = applyEvent(s, { type: "turn.started" });
    s = applyEvent(s, { type: "thought.chunk", text: "第一段思考" });
    s = applyEvent(s, { type: "assistant.chunk", text: "先说点" });
    s = applyEvent(s, { type: "thought.chunk", text: "第二段" });
    s = applyEvent(s, { type: "thought.chunk", text: "思考" });
    const thoughts = s.items.filter((it) => it.kind === "thought");
    expect(thoughts).toHaveLength(2);
    expect(thoughts[0].streaming).toBe(false);
    expect(thoughts[1].text).toBe("第二段思考");
    expect(thoughts[1].streaming).toBe(true);
  });

  it("工具介入后的正文另起条目：总结排在工具卡片之后，不再沉底", () => {
    vi.useFakeTimers();
    try {
      let s = emptySession("x");
      vi.setSystemTime(1000);
      s = applyEvent(s, { type: "turn.started" });
      s = applyEvent(s, { type: "assistant.chunk", text: "先说明" });
      vi.setSystemTime(2000);
      s = applyEvent(s, {
        type: "tool.started",
        tool: { id: "t1", title: "bash", kind: "execute", status: "in_progress", startedAt: 2000, updatedAt: 2000 },
      });
      vi.setSystemTime(3000);
      s = applyEvent(s, { type: "assistant.chunk", text: "总结" });
      s = applyEvent(s, { type: "turn.completed", stopReason: "end_turn" });
      const assistants = s.items.filter((it) => it.kind === "assistant");
      expect(assistants.map((a) => a.text)).toEqual(["先说明", "总结"]);
      // 时间线归并后：正文段 → 工具卡片 → 总结（总结在最下面）
      const timeline = buildTimeline(s, true);
      expect(timeline.map((e) => e.type)).toEqual(["item", "tool", "item"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("无 chunk 直接 assistant.done（非流式内核）：空占位推后 ts，总结仍排在工具之后", () => {
    vi.useFakeTimers();
    try {
      let s = emptySession("x");
      vi.setSystemTime(1000);
      s = applyEvent(s, { type: "turn.started" });
      vi.setSystemTime(2000);
      s = applyEvent(s, {
        type: "tool.started",
        tool: { id: "t1", title: "bash", kind: "execute", status: "in_progress", startedAt: 2000, updatedAt: 2000 },
      });
      vi.setSystemTime(3000);
      s = applyEvent(s, { type: "assistant.done", text: "总结" });
      s = applyEvent(s, { type: "turn.completed", stopReason: "end_turn" });
      const assistants = s.items.filter((it) => it.kind === "assistant");
      expect(assistants).toHaveLength(1);
      expect(assistants[0].text).toBe("总结");
      expect(assistants[0].ts).toBe(3000);
      const timeline = buildTimeline(s, true);
      expect(timeline.map((e) => e.type)).toEqual(["tool", "item"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("未知事件保持原状态", () => {
    const s = emptySession("x");
    const out = applyEvent(s, { type: "not.a.real.event" } as unknown as AgentEvent);
    expect(out).toBe(s);
  });
});
