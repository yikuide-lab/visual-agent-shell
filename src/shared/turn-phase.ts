/**
 * 回合阶段与计时追踪——纯函数，壳层唯一实现，全内核受益。
 *
 * 设计取舍（与 review 的「壳层做一次、全内核受益」同构）：
 * 阶段推断放壳层而非各 adapter，理由是壳层能看到的只有归一化事件，
 * adapter 多做的也只是一次同样的映射；放壳层则自定义 ACP 内核与 mock 自动覆盖。
 * adapter 侧的额外知识用 `KernelCaps.phaseAware` 表达（见 shell.ts）——
 * 没有独立思考通道的内核据实降级，UI 显式说明，不静默假装。
 *
 * 不可变性：所有函数返回新 state，便于单测与回放重放。
 */
import type { AgentEvent, TurnPhase, TurnTiming } from "./protocol";

export interface TurnPhaseState {
  phase: TurnPhase;
  /** 回合起点（ms） */
  startedAt: number;
  /** 当前 deliberating 段的起点；不在思考中为 undefined */
  thinkStartAt?: number;
  /** deliberating 段累计时长（离开思考时结算） */
  thinkingMs: number;
  /** 首个 token（思考或正文）时刻；未定则 undefined */
  firstTokenAt?: number;
  /** 本回合是否出现过任何思考事件（用于「阶段不可区分」判定） */
  sawThought: boolean;
  /**
   * 思考文本累积（plan checkpoint 的来源）。
   * 有上限：只为回滚时能解释「当初为什么这么改」，不是完整思考链存档。
   */
  thoughtBuf: string;
}

/** 计划快照的文本上限（超出截断：够解释决策，不必全文留档）。 */
export const PLAN_EXCERPT_MAX = 2_000;

export interface TurnPhaseResult {
  state: TurnPhaseState;
  /** 阶段发生变化时给出应发的事件负载；否则 undefined（不刷屏） */
  emit?: { phase: TurnPhase; timing: Partial<TurnTiming> };
}

/** timing 快照：只含已确定的字段（不补 0，避免把「未发生」显示成「0ms」）。 */
export function timingSnapshot(state: TurnPhaseState, now: number): Partial<TurnTiming> {
  const out: Partial<TurnTiming> = {};
  if (state.firstTokenAt != null) out.ttftMs = Math.max(0, state.firstTokenAt - state.startedAt);
  const thinking = state.thinkingMs + (state.thinkStartAt != null ? now - state.thinkStartAt : 0);
  if (state.sawThought) out.thinkingMs = thinking;
  return out;
}

/** 终值 timing：回合结束时给出（含 totalMs）。 */
export function finalTiming(state: TurnPhaseState, now: number): TurnTiming {
  return {
    ttftMs: state.firstTokenAt != null ? Math.max(0, state.firstTokenAt - state.startedAt) : undefined,
    thinkingMs: state.sawThought
      ? state.thinkingMs + (state.thinkStartAt != null ? now - state.thinkStartAt : 0)
      : undefined,
    totalMs: Math.max(0, now - state.startedAt),
  };
}

export function startTurn(now: number): TurnPhaseState {
  return { phase: "answering", startedAt: now, thinkingMs: 0, sawThought: false, thoughtBuf: "" };
}

function appendThought(state: TurnPhaseState, text: string): TurnPhaseState {
  if (!text) return state;
  if (state.thoughtBuf.length >= PLAN_EXCERPT_MAX) return state;
  return {
    ...state,
    thoughtBuf: (state.thoughtBuf + text).slice(0, PLAN_EXCERPT_MAX),
  };
}

/**
 * 已定稿的计划文本。
 *
 * 只在回合**离开 deliberating** 时取：此刻模型的判断已成形、动手在即，
 * 正是回滚该一起退回的东西。返回空串表示没有可退回的计划
 * （无思考段、思考段被截断为空、或根本还没进入过思考）。
 */
export function settledPlan(state: TurnPhaseState): string {
  return state.sawThought ? state.thoughtBuf.trim() : "";
}

/** 离开 deliberating 时结算思考时长。 */
function closeThinking(state: TurnPhaseState, now: number): TurnPhaseState {
  if (state.thinkStartAt == null) return state;
  return {
    ...state,
    thinkStartAt: undefined,
    thinkingMs: state.thinkingMs + Math.max(0, now - state.thinkStartAt),
  };
}

function toPhase(
  state: TurnPhaseState,
  phase: TurnPhase,
  now: number,
): TurnPhaseResult {
  if (state.phase === phase) return { state };
  const closed = closeThinking(state, now);
  const next: TurnPhaseState = { ...closed, phase };
  if (phase === "deliberating") next.thinkStartAt = now;
  return { state: next, emit: { phase, timing: timingSnapshot(next, now) } };
}

/** 首 token 打点（思考或正文都算 TTFT）；已打点则原样返回。 */
function markFirstToken(state: TurnPhaseState, now: number): TurnPhaseState {
  return state.firstTokenAt == null ? { ...state, firstTokenAt: now } : state;
}

/**
 * 推进回合状态。
 *
 * 映射：thought.chunk → deliberating；assistant.chunk → answering；
 * tool.started → acting。turn.started 复位状态，turn.completed 只结算不发事件。
 */
export function advanceTurn(
  state: TurnPhaseState,
  event: AgentEvent,
  now: number,
): TurnPhaseResult {
  switch (event.type) {
    case "turn.started":
      return { state: startTurn(now) };
    case "thought.chunk": {
      const marked = markFirstToken(appendThought({ ...state, sawThought: true }, event.text), now);
      return toPhase(marked, "deliberating", now);
    }
    case "assistant.chunk": {
      const marked = markFirstToken(state, now);
      return toPhase(marked, "answering", now);
    }
    case "assistant.done":
      // 终稿到达：从思考切到作答（可能没有逐字 chunk）
      return event.text ? toPhase(state, "answering", now) : { state };
    case "tool.started":
      return toPhase(state, "acting", now);
    case "turn.completed":
      return { state: closeThinking(state, now) };
    default:
      return { state };
  }
}