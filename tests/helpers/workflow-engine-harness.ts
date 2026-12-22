/**
 * 测试即规范：引擎级测试 harness（in-process，不起子进程）。
 *
 * 三个能力：
 * 1. hook 垫片（createHookShim）：垫在引擎（Coordinator）与宿主 hook 之间，
 *    记录引擎实际触达的拦截点与载荷，可注册 handler 决策（deny/modify）。
 * 2. 未应答事件抛错并点名：harness 观察引擎内部事件流（task:dispatch 等），
 *    每个事件须被 expectEvent() 应答；assertAllAnswered() 把未被应答的事件点名抛出，
 *    防止事件静默漏测。
 * 3. 虚拟时钟（createVirtualClock）：经 Coordinator 可选注入点 options.now 推进时间，
 *    dispatch 超时/挂起等真实时钟路径不再 sleep。
 */
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore vendored 引擎（JS，无类型声明）
import { Coordinator } from "../../resources/workflow-engine/engine/coordinator.js";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore vendored 引擎（JS，无类型声明）
import { parseWorkflow } from "../../resources/workflow-engine/engine/models.js";

export interface VirtualClock {
  now: () => number;
  advance: (ms: number) => void;
  read: () => number;
}

export function createVirtualClock(startMs = 1_700_000_000_000): VirtualClock {
  let t = startMs;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
    read: () => t,
  };
}

export interface HookShimCall {
  event: string;
  payload: Record<string, unknown>;
}

export interface HookShim {
  /** 引擎实际触达的 hook 调用（含载荷），按序 */
  calls: HookShimCall[];
  /** 注册某拦截点的决策 handler（payload → {decision, reason?, patch?} | null） */
  on(event: string, handler: (payload: Record<string, unknown>) => unknown): void;
  /** Coordinator hookGate 协议 */
  has(event: string): boolean;
  run(event: string, payload: Record<string, unknown>): Promise<unknown>;
}

/** 垫在引擎下的 hook 垫片：has 只认已注册事件（未注册 = 无 hook，与生产一致）。 */
export function createHookShim(): HookShim {
  const calls: HookShimCall[] = [];
  const handlers = new Map<string, (payload: Record<string, unknown>) => unknown>();
  return {
    calls,
    on(event, handler) {
      handlers.set(event, handler);
    },
    has: (event) => handlers.has(event),
    async run(event, payload) {
      calls.push({ event, payload });
      const handler = handlers.get(event);
      return handler ? handler(payload) : null;
    },
  };
}

export interface HarnessEventRecord {
  type: string;
  args: unknown[];
  answered: boolean;
}

/** 默认观察的引擎内部事件（tick:start/tick:end 噪声默认不收）。 */
const DEFAULT_OBSERVE = [
  "task:dispatch",
  "task:settle",
  "task:hook",
  "task:heal",
  "spec:patched",
  "run:complete",
  "run:fail",
];

export interface EngineHarnessOptions {
  /** workflow-wise/v1 YAML 文本（parseWorkflow 解析） */
  yaml: string;
  /** 执行器（submit/poll/abort）；缺省为立即成功的桩 */
  executor?: {
    submit(dispatchId: string, step: unknown, context: unknown): Promise<void> | void;
    poll(dispatchId: string): Promise<Record<string, unknown>>;
    abort(dispatchId: string): Promise<void> | void;
  };
  failurePolicy?: { defaultRetries?: number; defaultOnFailure?: string };
  heartbeatTimeout?: number;
  observe?: string[];
  clockStartMs?: number;
}

export interface EngineHarness {
  clock: VirtualClock;
  shim: HookShim;
  /** 观察到的引擎内部事件（按序；含应答标记） */
  events: HarnessEventRecord[];
  coordinator: InstanceType<typeof Coordinator>;
  /** 手动推进一个 tick（不开 setInterval） */
  tick: () => Promise<Record<string, number>>;
  /** 应答一个事件：消费首个匹配的未应答记录，没有则抛错点名 */
  expectEvent: (type: string, predicate?: (record: HarnessEventRecord) => boolean) => HarnessEventRecord;
  /** 未应答事件名（点名用，去重保序） */
  unanswered: () => string[];
  /** 收尾断言：存在未应答事件时抛错并逐一点名 */
  assertAllAnswered: () => void;
}

/** 立即成功的桩执行器（同步完成，供不需关心执行细节的用例）。 */
export function instantOkExecutor(output: unknown = { text: "ok" }) {
  const jobs = new Map<string, Record<string, unknown>>();
  return {
    async submit(dispatchId: string, step: { id: string }) {
      jobs.set(dispatchId, { stepId: step.id });
    },
    async poll(dispatchId: string) {
      const job = jobs.get(dispatchId);
      if (!job) return { id: dispatchId, stepId: "", status: "failed", error: "unknown dispatch" };
      jobs.delete(dispatchId);
      return { id: dispatchId, stepId: job.stepId, status: "succeeded", result: output };
    },
    async abort() {},
  };
}

export async function createEngineHarness(opts: EngineHarnessOptions): Promise<EngineHarness> {
  const clock = createVirtualClock(opts.clockStartMs);
  const shim = createHookShim();
  const events: HarnessEventRecord[] = [];
  const coordinator = new Coordinator({
    failurePolicy: opts.failurePolicy ?? { defaultRetries: 0, defaultOnFailure: "fail" },
    ...(opts.heartbeatTimeout !== undefined ? { heartbeatTimeout: opts.heartbeatTimeout } : {}),
    now: clock.now,
    hookGate: shim,
  });
  const workflow = await parseWorkflow(opts.yaml);
  await coordinator.init(workflow, opts.executor ?? instantOkExecutor(), {});

  const observe = new Set(opts.observe ?? DEFAULT_OBSERVE);
  // 在 emit 侧观察：无论有无监听者都记录（监听者照常被调用）
  const rawEmit = coordinator.emit.bind(coordinator);
  coordinator.emit = ((event: string, ...args: unknown[]) => {
    if (observe.has(event)) events.push({ type: event, args, answered: false });
    return rawEmit(event, ...args);
  }) as typeof coordinator.emit;

  const expectEvent = (
    type: string,
    predicate?: (record: HarnessEventRecord) => boolean,
  ): HarnessEventRecord => {
    const hit = events.find((r) => !r.answered && r.type === type && (predicate?.(r) ?? true));
    if (!hit) {
      throw new Error(
        `expected engine event not observed: ${type}（已见: ${events.map((r) => r.type).join(", ") || "（无）"}）`,
      );
    }
    hit.answered = true;
    return hit;
  };

  const unanswered = (): string[] => {
    const names: string[] = [];
    for (const r of events) {
      if (!r.answered && !names.includes(r.type)) names.push(r.type);
    }
    return names;
  };

  return {
    clock,
    shim,
    events,
    coordinator,
    tick: () => coordinator.tick(),
    expectEvent,
    unanswered,
    assertAllAnswered() {
      const names = unanswered();
      if (names.length > 0) {
        throw new Error(`未应答的引擎事件（每个事件都应有断言应答）: ${names.join(", ")}`);
      }
    },
  };
}
