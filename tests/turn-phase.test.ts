import { describe, expect, it } from "vitest";
import {
  advanceTurn,
  finalTiming,
  PLAN_EXCERPT_MAX,
  settledPlan,
  startTurn,
  timingSnapshot,
  type TurnPhaseState,
} from "../src/shared/turn-phase";
import type { AgentEvent, TurnPhase } from "../src/shared/protocol";

/** 阶段不可单调（工具后再思考、思考与正文交错都是正常形态）。 */
function run(events: Array<{ e: AgentEvent; t: number }>): {
  state: TurnPhaseState;
  phases: TurnPhase[];
} {
  let state = startTurn(0);
  const phases: TurnPhase[] = [];
  for (const { e, t } of events) {
    const r = advanceTurn(state, e, t);
    state = r.state;
    if (r.emit) phases.push(r.emit.phase);
  }
  return { state, phases };
}

const thought = (text: string): AgentEvent => ({ type: "thought.chunk", text });
const answer = (text: string): AgentEvent => ({ type: "assistant.chunk", text });
const tool = (id: string): AgentEvent => ({
  type: "tool.started",
  tool: { id, title: id, kind: "read", status: "in_progress", startedAt: 0, updatedAt: 0 },
});

describe("turn-phase：深度思考型（先思考后作答）", () => {
  it("思考 → 正文 → 工具 的阶段序列为 deliberating/answering/acting", () => {
    const { phases } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("想"), t: 100 },
      { e: thought("想"), t: 200 },
      { e: answer("答"), t: 3000 },
      { e: tool("t1"), t: 3100 },
    ]);
    expect(phases).toEqual(["deliberating", "answering", "acting"]);
  });

  it("TTFT 取首个 token（思考也算），thinkingMs 结算思考段", () => {
    const { state } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("想"), t: 800 },
      { e: answer("答"), t: 5000 },
    ]);
    const t = finalTiming(state, 6000);
    expect(t.ttftMs).toBe(800);
    expect(t.thinkingMs).toBe(4200); // 800 → 5000
    expect(t.totalMs).toBe(6000);
  });

  it("多次进入思考则累加，不覆盖", () => {
    const { state } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("a"), t: 100 },
      { e: answer("x"), t: 200 },
      { e: tool("t"), t: 300 },
      { e: thought("b"), t: 400 },
      { e: answer("y"), t: 900 },
    ]);
    expect(finalTiming(state, 900).thinkingMs).toBe(100 + 500);
  });

  it("回合结束时仍在思考 → 结算到终点", () => {
    const { state } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("想"), t: 200 },
    ]);
    expect(finalTiming(state, 1200).thinkingMs).toBe(1000);
  });
});

describe("turn-phase：实时响应型（无独立思考通道）", () => {
  it("从不发 thought.chunk 时停在 answering，且 timing 不谎报思考段", () => {
    const { phases } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: answer("答"), t: 120 },
      { e: answer("完了"), t: 400 },
    ]);
    // answering 是初值，不产生阶段切换事件；工具才切
    expect(phases).toEqual([]);
    const t = finalTiming(run([
      { e: { type: "turn.started" }, t: 0 },
      { e: answer("答"), t: 120 },
    ]).state, 500);
    expect(t.thinkingMs).toBeUndefined();
    expect(t.ttftMs).toBe(120);
  });

  it("思考与正文交错（kimi 形态）也能正确合流", () => {
    const { phases } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("a"), t: 10 },
      { e: answer("a1"), t: 20 },
      { e: thought("b"), t: 30 },
      { e: answer("a2"), t: 40 },
    ]);
    expect(phases).toEqual(["deliberating", "answering", "deliberating", "answering"]);
  });

  it("assistant.done 无逐字 chunk 时也能从思考切到作答", () => {
    const { phases } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("想"), t: 100 },
      { e: { type: "assistant.done", text: "终稿" }, t: 900 },
    ]);
    expect(phases).toEqual(["deliberating", "answering"]);
  });
});

describe("turn-phase：快照与不可变性", () => {
  it("timingSnapshot 不补 0：未发生的段不出现在快照里", () => {
    const s = startTurn(0);
    expect(timingSnapshot(s, 50)).toEqual({});
  });

  it("advanceTurn 不改传入的 state（便于回放重放）", () => {
    const s = startTurn(0);
    advanceTurn(s, thought("x"), 10);
    expect(s.phase).toBe("answering");
    expect(s.thinkingMs).toBe(0);
  });

  it("turn.started 复位状态（新回合不继承上一回合的思考累计）", () => {
    const first = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("a"), t: 100 },
      { e: answer("x"), t: 500 },
    ]).state;
    const reset = advanceTurn(first, { type: "turn.started" }, 1000).state;
    expect(reset.startedAt).toBe(1000);
    expect(reset.thinkingMs).toBe(0);
    expect(reset.firstTokenAt).toBeUndefined();
  });

  it("非回合事件不改变阶段", () => {
    const s = startTurn(0);
    expect(advanceTurn(s, { type: "notify", level: "info", message: "x" }, 10).state).toBe(s);
  });
});

describe("settledPlan：计划摘录的来源", () => {
  it("离开思考阶段后能取到累积的思考文本", () => {
    const { state } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("先读 "), t: 10 },
      { e: thought("再改"), t: 20 },
      { e: answer("好"), t: 30 },
    ]);
    expect(settledPlan(state)).toBe("先读 再改");
  });

  it("无思考段 → 空串（没有可退回的计划，不编造）", () => {
    const { state } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: answer("直接答"), t: 10 },
    ]);
    expect(settledPlan(state)).toBe("");
  });

  it("有上限：超长思考被截断（不是完整思考链存档）", () => {
    const huge = "x".repeat(PLAN_EXCERPT_MAX + 500);
    const { state } = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought(huge), t: 10 },
      { e: answer("好"), t: 20 },
    ]);
    expect(settledPlan(state).length).toBe(PLAN_EXCERPT_MAX);
  });

  it("新回合重置后不留上一回合的计划", () => {
    const first = run([
      { e: { type: "turn.started" }, t: 0 },
      { e: thought("第一回合的判断"), t: 10 },
      { e: answer("a"), t: 20 },
    ]).state;
    const reset = advanceTurn(first, { type: "turn.started" }, 100).state;
    expect(settledPlan(reset)).toBe("");
  });
});
