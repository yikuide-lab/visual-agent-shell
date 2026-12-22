// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, ContentBlock } from "../src/shared/protocol";
import type { SessionBudget } from "../src/shared/settings";

/**
 * SessionManager per-turn 毫秒预算守卫集成。
 * mock 内核（记录 cancel 调用）+ 注入 getBudget 访问器 +
 * mock Date.now 控制回合墙钟。锁住：
 * - 超软截止 → 壳层主动 cancel 内核 + 发 turn.budget.exceeded；
 * - 每回合只触发一次（不重复 cancel）；
 * - 新回合复位守卫；
 * - 无预算配置 / 未超截止时直通。
 */

const sid = "s-budget-1";
const cwd = "/tmp/vas-budget-test";

const emitted: AgentEvent[] = [];
const cancelCalls: string[] = [];
const setEffortCalls: { sessionId: string; level: string }[] = [];
let fakeEmit: ((e: AgentEvent) => void) | null = null;

vi.mock("../src/main/kernels/registry", () => ({
  createAdapter: () => ({
    kernel: "llm",
    sessionId: sid,
    start: async () => {},
    prompt: async (_blocks: ContentBlock[]) => {},
    cancel: async () => {
      cancelCalls.push(sid);
    },
    setEffort: async (level: string) => {
      setEffortCalls.push({ sessionId: sid, level });
    },
    dispose: async () => {},
    rawLog: () => [],
    capabilities: () => ({ phaseAware: true }),
    onEvent: (listener: (e: AgentEvent) => void) => {
      fakeEmit = listener;
      return () => {
        fakeEmit = null;
      };
    },
  }),
}));

import { SessionManager } from "../src/main/session-manager";

/** mock 墙钟（ms）：测试用它推进回合时间。 */
let nowMs = 1000;

/** 每会话预算（SessionManager 经 getBudget 读取）。 */
const budgets = new Map<string, SessionBudget>();
const getBudget = (sessionId: string): SessionBudget | undefined =>
  budgets.get(sessionId);

function emit(ev: AgentEvent): void {
  fakeEmit?.(ev);
}

/** flush 异步事件处理链（handleAdapterEvent 经 promise 串行）。 */
async function flush(ms = 20): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

beforeEach(() => {
  emitted.length = 0;
  cancelCalls.length = 0;
  setEffortCalls.length = 0;
  budgets.clear();
  fakeEmit = null;
  nowMs = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => nowMs);
});

afterEach(() => {
  vi.restoreAllMocks();
});

type ManagerOpts = {
  costLimits?: import("../src/main/session-manager").SessionCostLimits;
};

async function newManager(opts?: ManagerOpts): Promise<SessionManager> {
  const mgr = new SessionManager(
    (_s, e) => emitted.push(e),
    undefined,
    getBudget,
    opts?.costLimits,
  );
  await mgr.create({
    kernel: "llm",
    cwd,
    startOptions: { cwd, args: [], program: "node" },
  });
  return mgr;
}

describe("per-turn 毫秒预算守卫", () => {
  it("超软截止 → 主动 cancel + turn.budget.exceeded（每回合一次）", async () => {
    budgets.set(sid, { turnBudgetMs: 100 });
    await newManager();

    // 回合开始（T=1000，startedAt=1000）——未超预算
    emit({ type: "turn.started" });
    await flush();
    expect(cancelCalls.length).toBe(0);

    // 推进墙钟 200ms（超 100ms 预算）→ 触发守卫
    nowMs = 1200;
    emit({ type: "assistant.chunk", text: "hi" });
    await flush();
    expect(cancelCalls.length).toBe(1);
    const exceeded = emitted.find((e) => e.type === "turn.budget.exceeded");
    expect(exceeded).toMatchObject({
      type: "turn.budget.exceeded",
      turnMs: 200,
      limitMs: 100,
    });

    // 同一回合后续事件不再重复 cancel
    nowMs = 1500;
    emit({ type: "assistant.chunk", text: "more" });
    await flush();
    expect(cancelCalls.length).toBe(1);

    // 新回合复位守卫，再次超支再触发
    emit({ type: "turn.started" });
    await flush();
    nowMs = 1800;
    emit({ type: "assistant.chunk", text: "next" });
    await flush();
    expect(cancelCalls.length).toBe(2);
  });

  it("无预算配置时直通（不 cancel、无 turn.budget.exceeded）", async () => {
    await newManager();
    emit({ type: "turn.started" });
    nowMs = 1_000_000;
    emit({ type: "assistant.chunk", text: "x" });
    await flush();
    expect(cancelCalls.length).toBe(0);
    expect(emitted.some((e) => e.type === "turn.budget.exceeded")).toBe(false);
  });

  it("有预算但未超截止不触发", async () => {
    budgets.set(sid, { turnBudgetMs: 10_000 });
    await newManager();
    emit({ type: "turn.started" });
    nowMs = 1000; // 推进 0ms
    emit({ type: "assistant.chunk", text: "x" });
    await flush();
    expect(cancelCalls.length).toBe(0);
  });
});

describe("effort 同步", () => {
  it("建会话后 applyEffort 调用适配器 setEffort", async () => {
    budgets.set(sid, { effort: "high" });
    const mgr = await newManager();
    await mgr.applyEffort(sid, "medium");
    expect(setEffortCalls).toEqual([
      { sessionId: sid, level: "high" },
      { sessionId: sid, level: "medium" },
    ]);
  });
});

describe("token 上限", () => {
  it("sessionTokenLimit 触顶 → notify（默认不 cancel）", async () => {
    budgets.set(sid, { sessionTokenLimit: 1000 });
    await newManager();
    emit({ type: "context.usage", usedTokens: 1200 });
    await flush();
    expect(cancelCalls.length).toBe(0);
    const note = emitted.find((e) => e.type === "notify" && e.message.includes("会话上下文 token"));
    expect(note).toBeDefined();
  });

  it("sessionTokenLimit + onLimit=cancel → cancel", async () => {
    budgets.set(sid, { sessionTokenLimit: 500 });
    await newManager({
      costLimits: {
        getTokenBudget: () => ({ onLimit: "cancel" }),
        getDailyUsage: () => 0,
      },
    });
    emit({ type: "context.usage", usedTokens: 800 });
    await flush();
    expect(cancelCalls.length).toBe(1);
  });

  it("dailyTokenLimit 触顶 → notify（每日一次）", async () => {
    await newManager({
      costLimits: {
        getTokenBudget: () => ({ dailyTokenLimit: 1000, onLimit: "notify" }),
        getDailyUsage: () => 1500,
      },
    });
    emit({ type: "context.usage", usedTokens: 100 });
    await flush();
    const daily = emitted.filter((e) => e.type === "notify" && e.message.includes("本日 token"));
    expect(daily.length).toBe(1);
    emit({ type: "context.usage", usedTokens: 200 });
    await flush();
    expect(emitted.filter((e) => e.type === "notify" && e.message.includes("本日 token")).length).toBe(1);
  });
});
