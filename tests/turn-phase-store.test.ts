import { describe, expect, it } from "vitest";
import { applyEvent, emptySession } from "../src/renderer/store";
import type { AgentEvent } from "../src/shared/protocol";

/** 渲染端：阶段与计时进入会话态。 */

const started: AgentEvent = { type: "turn.started" };

describe("store：turn.phase 阶段与计时", () => {
  it("阶段事件写入 phase，timing 按字段合并（后到的不覆盖先到的）", () => {
    let s = emptySession("s1");
    s = applyEvent(s, started);
    s = applyEvent(s, { type: "turn.phase", phase: "deliberating", timing: { ttftMs: 800 } });
    expect(s.phase).toBe("deliberating");
    expect(s.timing).toEqual({ ttftMs: 800 });
    // 后续快照缺 ttftMs 时不能把它抹掉
    s = applyEvent(s, { type: "turn.phase", phase: "answering", timing: { thinkingMs: 4200 } });
    expect(s.timing).toEqual({ ttftMs: 800, thinkingMs: 4200 });
  });

  it("回合结束落终值 timing", () => {
    let s = emptySession("s1");
    s = applyEvent(s, started);
    s = applyEvent(s, { type: "turn.completed", stopReason: "end_turn", timing: { ttftMs: 800, thinkingMs: 4200, totalMs: 6000 } });
    expect(s.timing).toEqual({ ttftMs: 800, thinkingMs: 4200, totalMs: 6000 });
    expect(s.turnActive).toBe(false);
  });

  it("新回合重置阶段与计时（否则耗时算到下一回合头上）", () => {
    let s = emptySession("s1");
    s = applyEvent(s, started);
    s = applyEvent(s, { type: "turn.phase", phase: "answering", timing: { ttftMs: 500 } });
    s = applyEvent(s, started);
    expect(s.phase).toBeUndefined();
    expect(s.timing).toBeUndefined();
  });

  it("无 timing 的 turn.completed 不清掉已有分段（内核未上报 ≠ 零耗时）", () => {
    let s = emptySession("s1");
    s = applyEvent(s, started);
    s = applyEvent(s, { type: "turn.phase", phase: "deliberating", timing: { ttftMs: 900 } });
    s = applyEvent(s, { type: "turn.completed", stopReason: "end_turn" });
    expect(s.timing).toEqual({ ttftMs: 900 });
  });

  it("重复同一阶段且 timing 未变时不产生新对象（避免无谓重渲染）", () => {
    let s = emptySession("s1");
    s = applyEvent(s, started);
    s = applyEvent(s, { type: "turn.phase", phase: "deliberating", timing: { ttftMs: 500 } });
    const before = s;
    s = applyEvent(s, { type: "turn.phase", phase: "deliberating", timing: { ttftMs: 500 } });
    expect(s).toBe(before);
  });

  it("阶段事件不改写转写内容（它是信号不是消息）", () => {
    let s = emptySession("s1");
    s = applyEvent(s, started);
    s = applyEvent(s, { type: "assistant.chunk", text: "答" });
    const itemsBefore = s.items.length;
    s = applyEvent(s, { type: "turn.phase", phase: "acting", timing: {} });
    expect(s.items.length).toBe(itemsBefore);
  });
});