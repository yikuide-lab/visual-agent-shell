import path from "node:path";
import type {
  KernelAdapter,
  KernelId,
  SessionStartOptions,
  AgentEvent,
  ToolCallState,
  ContentBlock,
  EffortLevel,
} from "../shared/protocol";
import type { SessionMeta, SessionListItem } from "../shared/ipc";
import { claudeEffortWire } from "../shared/effort-map";
import type { SessionBudget, TokenBudget } from "../shared/settings";
import type { KernelCaps, PromptDispatchMode, SequencedAgentEvent, SessionRole, TimelinePage } from "../shared/shell";
import { boundAgentEvent, defaultKernelCaps, workspaceIdFromCwd } from "../shared/shell";
import { advanceTurn, finalTiming, settledPlan, startTurn, type TurnPhaseState } from "../shared/turn-phase";
import { notePlan } from "./checkpoints";
import { createAdapter } from "./kernels/registry";
import { shouldNotifyDeny, type EventHookGate } from "./hooks";
import type { SessionWorkspacePort } from "./workspace-backend";
import type { WorkspaceSessionInfo } from "../shared/workspace";

const MAX_REPLAY_EVENTS = 500;
const MAX_TIMELINE_EVENTS = 4_000;
const FETCH_PAGE = 200;

interface SessionEntry {
  meta: SessionMeta;
  adapter: KernelAdapter;
  unsubscribe: () => void;
  events: AgentEvent[];
  epoch?: number;
  seq?: number;
  timeline?: SequencedAgentEvent[];
  promptQueue?: ContentBlock[][];
  turnBusy?: boolean;
  pendingPermission?: boolean;
  pendingCount?: number;
  /** 回合阶段追踪：壳层唯一实现，全内核共用 */
  turn?: TurnPhaseState;
  /** 本回合是否已触发过预算守卫（避免重复 cancel） */
  turnBudgetHit?: boolean;
  /** 本会话 token 上限是否已触发过（累计语义，触发一次即可） */
  sessionTokenLimitHit?: boolean;
}

export interface SessionCostLimits {
  getTokenBudget?: () => TokenBudget | undefined;
  /** 自然日累计 token 估算（usage-ledger） */
  getDailyUsage?: () => number;
}

/**
 * 回放用事件瘦身：去掉工具 raw 入出参与权限 raw，保留状态与内容卡。
 * 实时 broadcast 仍用完整事件（工具卡需要 rawOutput）。
 */
export function slimForReplay(event: AgentEvent): AgentEvent {
  if (event.type === "tool.started") {
    const { rawInput: _ri, rawOutput: _ro, ...tool } = event.tool;
    return { ...event, tool: tool as ToolCallState };
  }
  if (event.type === "tool.updated" && event.patch) {
    const patch = { ...event.patch };
    delete patch.rawInput;
    delete patch.rawOutput;
    return { ...event, patch };
  }
  if (event.type === "permission.requested") {
    const { raw: _raw, ...request } = event.request;
    return { ...event, request };
  }
  return event;
}

function ensureRuntime(entry: SessionEntry): void {
  if (entry.epoch == null) entry.epoch = 1;
  if (entry.seq == null) entry.seq = 0;
  if (!entry.timeline) entry.timeline = [];
  if (!entry.promptQueue) entry.promptQueue = [];
}

/**
 * 会话管理器：持有活跃的内核会话，把适配器事件扇出到所有窗口。
 * 渲染端只与 SessionManager 通话，从不直接接触内核进程。
 *
 * 每个会话另存一份回放缓冲，`session:list` 一并返回，供渲染端
 * 窗口重载后不依赖实时推送重建转写（hx3）。
 */
export class SessionManager {
  private sessions = new Map<string, SessionEntry>();
  /**
   * 决策型 hook 拦截门（index.ts 注入；未注入时所有拦截点直通）。
   * 仅当对应事件配置了 hooks 时才会产生 await（见 EventHookGate.hasHooks）。
   */
  private readonly hooks?: EventHookGate;
  /**
   * 每会话事件处理链：拦截门为异步（runner 是子进程），
   * 用 promise 链串行化，保证 gate 期间到达的事件不乱序。
   */
  private gateChains = new Map<string, Promise<void>>();

  /**
   * 每会话预算访问器（index.ts 注入 settingsStore 绑定）。
   * 未注入时守卫直通（不限预算）。
   */
  private readonly getBudget?: (sessionId: string) => SessionBudget | undefined;
  private readonly costLimits?: SessionCostLimits;
  /** 自然日 token 上限通知（每日一次） */
  private dailyTokenLimitNotified?: string;

  constructor(
    private readonly broadcast: (sessionId: string, event: AgentEvent) => void,
    hooks?: EventHookGate,
    getBudget?: (sessionId: string) => SessionBudget | undefined,
    costLimits?: SessionCostLimits,
    /**
     * 会话级工作区后端。
     * 未注入时 = passthrough（历史行为）。
     */
    private readonly workspace?: SessionWorkspacePort,
  ) {
    this.hooks = hooks;
    this.getBudget = getBudget;
    this.costLimits = costLimits;
  }

  private localDateKey(now = Date.now()): string {
    const d = new Date(now);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  /** 元数据 + 自创建以来的回放事件（已瘦身，供重载恢复）。 */
  list(): SessionListItem[] {
    return [...this.sessions.values()].map((e) => {
      ensureRuntime(e);
      return {
        ...e.meta,
        timelineEpoch: e.epoch,
        timelineSeq: e.seq,
        queuedCount: e.promptQueue?.length ?? 0,
        events: e.events.map(slimForReplay),
      };
    });
  }

  fetchTimeline(sessionId: string, afterSeq = 0, epoch?: number, limit = FETCH_PAGE): TimelinePage {
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      return { epoch: epoch ?? 1, fromSeq: afterSeq, toSeq: afterSeq, hasNewer: false, events: [] };
    }
    ensureRuntime(entry);
    const curEpoch = entry.epoch!;
    if (epoch != null && epoch !== curEpoch) {
      return {
        epoch: curEpoch,
        fromSeq: 0,
        toSeq: 0,
        hasNewer: true,
        events: entry.timeline!.slice(0, Math.min(limit, entry.timeline!.length)),
      };
    }
    const page = entry.timeline!.filter((row) => row.seq > afterSeq).slice(0, Math.max(1, Math.min(limit, 500)));
    const toSeq = page.length > 0 ? page[page.length - 1].seq : afterSeq;
    return {
      epoch: curEpoch,
      fromSeq: afterSeq,
      toSeq,
      hasNewer: entry.seq! > toSeq,
      events: page,
    };
  }

  async create(args: {
    kernel: KernelId;
    cwd: string;
    title?: string;
    /** 手动/自动钉住的标题，勿被后续首问摘要覆盖 */
    titlePinned?: boolean;
    model?: string;
    mode?: string;
    resumeKernelSession?: string;
    startOptions: SessionStartOptions;
    workspaceId?: string;
    parentSessionId?: string;
    role?: SessionRole;
    /** 重开会话：旧隔离树仍存在时直接接管（restart / 归档恢复） */
    reuseWorkspace?: boolean;
    /** cwd 不存在时的回落项目目录 */
    cwdFallback?: string;
    /**
     * 后端改写了 cwd 后重建启动参数；缺省只覆盖 startOptions.cwd。
     */
    startOptionsForCwd?: (cwd: string) => SessionStartOptions;
  }): Promise<{
    sessionId: string;
    kernelSessionId?: string;
    workspaceId: string;
    cwd: string;
    workspace?: WorkspaceSessionInfo;
    kernelCaps: KernelCaps;
  }> {
    const adapter = createAdapter(args.kernel);
    // 会话级工作区后端：在 adapter.start 之前确定 cwd（失败即 passthrough）。
    let effectiveCwd = args.cwd;
    let workspaceInfo: WorkspaceSessionInfo | undefined;
    if (this.workspace) {
      try {
        const prepared = await this.workspace.prepare(adapter.sessionId, args.cwd, {
          fallbackCwd: args.cwdFallback,
          reuse: args.reuseWorkspace === true,
        });
        effectiveCwd = prepared.cwd;
        workspaceInfo = prepared.info;
      } catch (err) {
        console.error(`[session-manager] 工作区准备失败，回落 passthrough:`, err);
      }
    }
    const workspaceId = args.workspaceId || workspaceIdFromCwd(effectiveCwd);
    const parent = args.parentSessionId ? this.sessions.get(args.parentSessionId) : undefined;
    const role: SessionRole = args.role ?? (parent ? "subagent" : "root");
    const parentSessionId = parent ? args.parentSessionId : undefined;
    const caps = adapter.capabilities?.() ?? defaultKernelCaps(args.kernel);
    const entry: SessionEntry = {
      meta: {
        sessionId: adapter.sessionId,
        kernel: args.kernel,
        cwd: effectiveCwd,
        title: args.title ?? `${args.kernel} · ${path.basename(workspaceInfo?.requestedCwd ?? args.cwd)}`,
        ...(args.titlePinned ? { titlePinned: true } : {}),
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
        running: false,
        workspaceId,
        parentSessionId,
        role,
        ...(workspaceInfo && (workspaceInfo.backend !== "passthrough" || workspaceInfo.degraded)
          ? { workspace: workspaceInfo }
          : {}),
        kernelCaps: caps,
        queuedCount: 0,
        timelineEpoch: 1,
        timelineSeq: 0,
      },
      adapter,
      unsubscribe: () => {},
      events: [],
      epoch: 1,
      seq: 0,
      timeline: [],
      promptQueue: [],
      turnBusy: false,
      pendingPermission: false,
    };

    entry.unsubscribe = adapter.onEvent((raw) => {
      const sid = adapter.sessionId;
      if (!this.hooks) {
        // 无拦截门：全同步路径，保持原有事件时序（零开销、零微任务推迟）
        this.handleAdapterEvent(entry, raw).catch((err) => {
          console.error(`[session-manager] 事件处理异常 ${sid}:`, err);
        });
        return;
      }
      // 经每会话 promise 链串行化处理。决策型 hook 门是异步的
      // （runner 为子进程），串行化保证 gate 期间到达的事件不乱序。
      const prev = this.gateChains.get(sid) ?? Promise.resolve();
      const cur = prev
        .then(() => this.handleAdapterEvent(entry, raw))
        .catch((err) => {
          console.error(`[session-manager] 事件处理异常 ${sid}:`, err);
        });
      this.gateChains.set(sid, cur);
    });
    this.sessions.set(adapter.sessionId, entry);
    const budget = this.getBudget?.(adapter.sessionId);
    try {
      // 参数重建也在 try 内：重建失败同样要回收刚准备的隔离工作区。
      let startOptions = args.startOptionsForCwd
        ? args.startOptionsForCwd(effectiveCwd)
        : { ...args.startOptions, cwd: effectiveCwd };
      if (budget?.effort && args.kernel === "claude") {
        const wire = claudeEffortWire(budget.effort);
        const baseArgs = startOptions.args ?? [];
        if (!baseArgs.includes("--effort")) {
          startOptions = { ...startOptions, args: [...baseArgs, "--effort", wire] };
        }
      }
      await adapter.start(startOptions);
    } catch (err) {
      this.sessions.delete(adapter.sessionId);
      entry.unsubscribe();
      try {
        await adapter.dispose();
      } catch {
        // 忽略
      }
      // 刚准备的隔离工作区若还干净，一并回收；有内容则保留（release 自己判断）
      if (this.workspace) {
        try {
          await this.workspace.release(adapter.sessionId);
        } catch {
          // 忽略：启动失败是主错误
        }
      }
      throw err;
    }
    entry.meta.kernelSessionId = adapter.kernelSessionId?.();
    entry.meta.kernelCaps = adapter.capabilities?.() ?? caps;
    this.broadcast(adapter.sessionId, {
      type: "session.config",
      kernelCaps: entry.meta.kernelCaps,
    });
    await this.applyEffort(adapter.sessionId);
    return {
      sessionId: adapter.sessionId,
      kernelSessionId: entry.meta.kernelSessionId,
      workspaceId,
      cwd: effectiveCwd,
      ...(workspaceInfo && (workspaceInfo.backend !== "passthrough" || workspaceInfo.degraded)
        ? { workspace: workspaceInfo }
        : {}),
      kernelCaps: entry.meta.kernelCaps,
    };
  }

  /** 把会话 budget.effort 同步到内核（无 setEffort 时外显降级）。 */
  async applyEffort(sessionId: string, level?: EffortLevel): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    const effort = level ?? this.getBudget?.(sessionId)?.effort;
    if (!effort) return;
    const adapter = entry.adapter;
    if (!adapter.setEffort) {
      this.broadcast(sessionId, {
        type: "effort.downgraded",
        from: effort,
        to: "unsupported",
        reason: `${entry.meta.kernel} 内核不支持 effort 档位`,
      });
      return;
    }
    try {
      await adapter.setEffort(effort);
    } catch (err) {
      this.broadcast(sessionId, {
        type: "notify",
        level: "warning",
        message: `设置 effort 失败: ${String(err)}`,
      });
    }
  }

  /**
   * 适配器事件处理（原 onEvent 回调主体）。经 gateChains 串行调用；
   * 决策型 hook 门（tool.check / tool.describe）在事件入 timeline 前拦截。
   */
  private async handleAdapterEvent(entry: SessionEntry, raw: AgentEvent): Promise<void> {
    const adapter = entry.adapter;
    let event = boundAgentEvent(raw);
    entry.meta.lastActiveAt = Date.now();
    if (event.type === "session.started") entry.meta.running = true;
    if (event.type === "session.closed") entry.meta.running = false;
    if (event.type === "permission.requested") {
      entry.pendingCount = (entry.pendingCount ?? 0) + 1;
      entry.pendingPermission = true;
    }
    if (event.type === "permission.resolved") {
      entry.pendingCount = Math.max(0, (entry.pendingCount ?? 1) - 1);
      entry.pendingPermission = (entry.pendingCount ?? 0) > 0;
    }
    if (event.type === "session.config") {
      const ksid = adapter.kernelSessionId?.();
      if (ksid) entry.meta.kernelSessionId = ksid;
      if (event.kernelCaps) entry.meta.kernelCaps = event.kernelCaps;
    }

    // 回合阶段追踪（壳层唯一实现，全内核共用）。
    // 只在有意义处发事件：阶段切换、回合结束结算；不为每个 chunk 发。
    // 回合开始复位预算守卫触发标志。
    if (event.type === "turn.started") entry.turnBudgetHit = false;
    const now = Date.now();
    const tracked = advanceTurn(entry.turn ?? startTurn(now), event, now);
    entry.turn = tracked.state;
    const out: AgentEvent[] = [];
    // per-turn 毫秒预算守卫（壳层主动 cancel）。
    // 每事件到达检查回合墙钟；超软截止且本回合未触发过 → 主动
    // cancel 内核 + 发 turn.budget.exceeded（每回合只触发一次）。
    const limitMs = this.getBudget?.(adapter.sessionId)?.turnBudgetMs;
    if (
      limitMs != null &&
      limitMs > 0 &&
      !entry.turnBudgetHit &&
      entry.turn &&
      now - entry.turn.startedAt > limitMs
    ) {
      entry.turnBudgetHit = true;
      out.push({ type: "turn.budget.exceeded", turnMs: now - entry.turn.startedAt, limitMs });
      void adapter.cancel().catch(() => undefined);
    }
    if (event.type === "context.usage") {
      this.guardTokenLimits(entry, adapter, event.usedTokens, out);
    }
    if (tracked.emit) {
      out.push({ type: "turn.phase", phase: tracked.emit.phase, timing: tracked.emit.timing });
      // 离开思考阶段 = 计划定稿、动手在即，此刻把判断一起留档，
      // 回滚时才能连计划一起退回（只还原文件等于把用户的决策依据丢掉）。
      // 放主进程直写而非走事件流：计划文本不必进 timeline/回放缓冲。
      if (tracked.emit.phase !== "deliberating") {
        const plan = settledPlan(tracked.state);
        if (plan) notePlan(adapter.sessionId, entry.meta.cwd, plan);
      }
    }
    if (event.type === "turn.started") entry.turnBusy = true;
    if (event.type === "turn.completed") {
      entry.turnBusy = false;
      // 兜底落档：advanceTurn 对 turn.completed 不发阶段
      // 事件，所以「思考 → 直接结束」（模型想完没输出 / 撞 token 上限 / 被中止）
      // 这条路径永远走不到上面的阶段切换分支，计划会被整段丢掉 ——
      // 而这恰恰是最需要留计划以便回滚的场景。
      // notePlan 幂等（首次写入生效），阶段切换时已落过档的不会重复。
      if (entry.turn) {
        const plan = settledPlan(entry.turn);
        if (plan) notePlan(adapter.sessionId, entry.meta.cwd, plan);
      }
      event = { ...event, timing: finalTiming(entry.turn, now) };
      void this.drainQueue(adapter.sessionId);
    }

    // 决策型 hook 拦截门。this.hooks 未注入时完全同步
    // （保持原有同步时序）；注入时经 promise 链串行，gate 期间
    // 到达的事件不乱序。"suppress" = 事件不进步（不进 timeline、
    // 不广播）；AgentEvent = 替换。
    const gated = this.hooks
      ? await this.applyDecisionGates(entry, event)
      : undefined;
    if (gated === "suppress") return;
    if (gated) event = gated;
    out.push(event);

    ensureRuntime(entry);
    for (const e of out) {
      entry.seq! += 1;
      const stamped: SequencedAgentEvent = { seq: entry.seq!, epoch: entry.epoch!, event: e };
      entry.timeline!.push(stamped);
      if (entry.timeline!.length > MAX_TIMELINE_EVENTS) {
        entry.timeline!.splice(0, entry.timeline!.length - MAX_TIMELINE_EVENTS);
      }
      entry.meta.timelineSeq = entry.seq;
      entry.meta.timelineEpoch = entry.epoch;
      entry.events.push(slimForReplay(e));
      if (entry.events.length > MAX_REPLAY_EVENTS) entry.events.shift();
      this.broadcast(adapter.sessionId, e);
    }
  }

  /** 会话 / 自然日 token 上限（context.usage 累计语义）。 */
  private guardTokenLimits(
    entry: SessionEntry,
    adapter: KernelAdapter,
    usedTokens: number,
    out: AgentEvent[],
  ): void {
    const sid = adapter.sessionId;
    const onLimit = this.costLimits?.getTokenBudget?.()?.onLimit ?? "notify";
    const cancel = onLimit === "cancel";

    const sessionLimit = this.getBudget?.(sid)?.sessionTokenLimit;
    if (
      sessionLimit != null &&
      sessionLimit > 0 &&
      !entry.sessionTokenLimitHit &&
      usedTokens >= sessionLimit
    ) {
      entry.sessionTokenLimitHit = true;
      out.push({
        type: "notify",
        level: "warning",
        message: `会话上下文 token 已达上限（${usedTokens} / ${sessionLimit}，本地估算）`,
      });
      if (cancel) void adapter.cancel().catch(() => undefined);
    }

    const dailyLimit = this.costLimits?.getTokenBudget?.()?.dailyTokenLimit;
    if (dailyLimit == null || dailyLimit <= 0) return;
    const dailyUsed = this.costLimits?.getDailyUsage?.() ?? 0;
    const dayKey = this.localDateKey();
    if (dailyUsed >= dailyLimit && this.dailyTokenLimitNotified !== dayKey) {
      this.dailyTokenLimitNotified = dayKey;
      out.push({
        type: "notify",
        level: "warning",
        message: `本日 token 用量已达上限（${dailyUsed} / ${dailyLimit}，账本估算）`,
      });
      if (cancel) void adapter.cancel().catch(() => undefined);
    }
  }

  /**
   * 决策型 hook 拦截门。仅在配置了对应 hooks 时才会 await
   * （EventHookGate.hasHooks 预判），无配置时零开销直通。
   *
   * 诚实语义：内核已执行的动作壳层拦不住——tool.check 的 deny 抑制的是
   * 壳层事件流（UI 可见性），不是内核执行；tool.describe 的 deny 清空
   * 结果展示。真正的执行前拦截需内核侧配合（见改进计划后续阶段）。
   */
  private async applyDecisionGates(
    entry: SessionEntry,
    event: AgentEvent,
  ): Promise<AgentEvent | "suppress" | undefined> {
    const gate = this.hooks;
    if (!gate) return undefined;
    const sid = entry.meta.sessionId;

    if (event.type === "tool.started" && gate.hasHooks(sid, "tool.check")) {
      const tool = event.tool;
      this.broadcast(sid, {
        type: "tool.check",
        toolCallId: tool.id,
        tool: tool.kind,
        ...(tool.title ? { title: tool.title } : {}),
      });
      const decision = await gate.run(sid, "tool.check", {
        sessionId: sid,
        kernel: entry.meta.kernel,
        cwd: entry.meta.cwd,
        toolTitle: tool.title,
        toolCallId: tool.id,
        toolName: tool.kind,
      });
      if (decision.decision === "deny") {
        console.log(`[hook] tool.check deny ${tool.id}: ${decision.reason ?? "（无理由）"}`);
        // 拒绝通知去重（told Set）：同一会话只提醒一次
        if (shouldNotifyDeny(`${sid}:tool.check`)) {
          this.broadcast(sid, {
            type: "notify",
            level: "warning",
            message: `工具显示被 hook 拒绝：${decision.reason ?? "（无理由）"}`,
          });
        }
        return "suppress";
      }
      const title = decision.patch?.title;
      if (typeof title === "string" && title) {
        return { ...event, tool: { ...tool, title: title.slice(0, 200) } };
      }
      return undefined;
    }

    if (event.type === "tool.updated" && gate.hasHooks(sid, "tool.describe")) {
      const patch = event.patch;
      if (patch.status !== "completed" && patch.status !== "failed") return undefined;
      const output = typeof patch.rawOutput === "string" ? patch.rawOutput : undefined;
      this.broadcast(sid, {
        type: "tool.describe",
        toolCallId: event.toolCallId,
        ...(typeof patch.title === "string" ? { title: patch.title } : {}),
        ...(output !== undefined ? { output } : {}),
      });
      const decision = await gate.run(sid, "tool.describe", {
        sessionId: sid,
        kernel: entry.meta.kernel,
        cwd: entry.meta.cwd,
        toolCallId: event.toolCallId,
        toolTitle: typeof patch.title === "string" ? patch.title : undefined,
      });
      if (decision.decision === "deny") {
        // 工具已执行：deny = 清空结果展示（保留卡片状态一致性）
        return { ...event, patch: { ...patch, rawOutput: "" } };
      }
      const title = decision.patch?.title;
      const out = decision.patch?.output;
      if (typeof title !== "string" && typeof out !== "string") return undefined;
      const nextPatch = { ...patch };
      if (typeof title === "string" && title) nextPatch.title = title.slice(0, 200);
      if (typeof out === "string") nextPatch.rawOutput = out.slice(0, 100_000);
      return { ...event, patch: nextPatch };
    }

    return undefined;
  }

  /**
   * prompt.submit 决策门：deny 阻断发送；modify 改写首个文本块
   * （图片等附件块保留）。返回错误消息（deny）、新 blocks（modify）
   * 或 undefined（放行）。
   */
  private async gatePrompt(
    entry: SessionEntry,
    blocks: ContentBlock[],
  ): Promise<string | ContentBlock[] | undefined> {
    const gate = this.hooks!;
    const sid = entry.meta.sessionId;
    const text = blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n");
    this.broadcast(sid, { type: "prompt.submit", text });
    const decision = await gate.run(sid, "prompt.submit", {
      sessionId: sid,
      kernel: entry.meta.kernel,
      cwd: entry.meta.cwd,
      promptText: text,
    });
    if (decision.decision === "deny") {
      const msg = `prompt 被 hook 拒绝：${decision.reason ?? "（无理由）"}`;
      // 拒绝通知去重（told Set）：同一会话同一事件只提醒一次，
      // 但每次拒绝仍经返回值上报发送方（显式动作的应答不漏）
      if (shouldNotifyDeny(`${sid}:prompt.submit`)) {
        this.broadcast(sid, { type: "notify", level: "warning", message: msg });
      }
      return msg;
    }
    const patchText = decision.patch?.text;
    if (typeof patchText !== "string") return undefined;
    let replaced = false;
    return blocks.map((b) => {
      if (!replaced && b.type === "text") {
        replaced = true;
        return { type: "text" as const, text: patchText.slice(0, 100_000) };
      }
      return b;
    });
  }

  get(sessionId: string): KernelAdapter | undefined {
    return this.sessions.get(sessionId)?.adapter;
  }

  metaOf(sessionId: string): SessionMeta | undefined {
    return this.sessions.get(sessionId)?.meta;
  }

  /**
   * 手动重命名：写入 title + titlePinned，供 session:list / 窗口重载恢复。
   * 跨应用重启还需 IPC 侧 patchArchiveTitle（本方法只更新内存 meta）。
   */
  rename(sessionId: string, title: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    const clean = title.trim().slice(0, 80);
    if (!clean) return false;
    entry.meta = {
      ...entry.meta,
      title: clean,
      titlePinned: true,
      lastActiveAt: Date.now(),
    };
    return true;
  }

  childrenOf(parentId: string): string[] {
    return [...this.sessions.values()]
      .filter((e) => e.meta.parentSessionId === parentId)
      .map((e) => e.meta.sessionId);
  }

  detach(sessionId: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    entry.meta.parentSessionId = undefined;
    entry.meta.role = "root";
    return true;
  }

  /** 会话工作目录（fs 面板安全边界：由主进程派生，不信任渲染端传入的 root）。 */
  cwdOf(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.meta.cwd;
  }

  touch(sessionId: string): void {
    const e = this.sessions.get(sessionId);
    if (e) e.meta.lastActiveAt = Date.now();
  }

  hasPendingPermission(sessionId: string): boolean {
    return !!this.sessions.get(sessionId)?.pendingPermission;
  }

  isTurnBusy(sessionId: string): boolean {
    return !!this.sessions.get(sessionId)?.turnBusy;
  }

  async dispatchPrompt(
    sessionId: string,
    blocks: ContentBlock[],
    mode: PromptDispatchMode = "prompt",
  ): Promise<{ ok: boolean; error?: string; queued?: boolean }> {
    const entry = this.sessions.get(sessionId);
    if (!entry) return { ok: false, error: "会话不存在或已关闭" };
    ensureRuntime(entry);
    if (entry.pendingPermission) {
      return { ok: false, error: "等待授权完成后再发送" };
    }
    const caps = entry.meta.kernelCaps ?? defaultKernelCaps(entry.meta.kernel);
    if (entry.turnBusy) {
      if (mode === "steer") {
        if (caps.steer && entry.adapter.steer) {
          try {
            await entry.adapter.steer(blocks);
            return { ok: true };
          } catch (err) {
            return { ok: false, error: String(err) };
          }
        }
        return { ok: false, error: "该内核不支持插入当前回合" };
      }
      entry.promptQueue!.push(blocks);
      entry.meta.queuedCount = entry.promptQueue!.length;
      this.broadcast(sessionId, { type: "notify", level: "info", message: "prompt queued" });
      return { ok: true, queued: true };
    }
    if (mode === "queue") {
      entry.promptQueue!.push(blocks);
      entry.meta.queuedCount = entry.promptQueue!.length;
      this.broadcast(sessionId, { type: "notify", level: "info", message: "prompt queued" });
      return { ok: true, queued: true };
    }
    // prompt.submit 决策门（仅配置了对应 hooks 时 await）。
    // 拒绝通知由 gatePrompt 经 told Set 去重后广播，这里只上报应答。
    if (mode === "prompt" && this.hooks?.hasHooks(sessionId, "prompt.submit")) {
      const gated = await this.gatePrompt(entry, blocks);
      if (typeof gated === "string") {
        return { ok: false, error: gated };
      }
      if (gated) blocks = gated;
    }
    return this.firePrompt(entry, blocks);
  }

  private async firePrompt(
    entry: SessionEntry,
    blocks: ContentBlock[],
  ): Promise<{ ok: boolean; error?: string }> {
    entry.turnBusy = true;
    const promptPromise = entry.adapter.prompt(blocks);
    const settled = promptPromise.then(
      (): { ok: true } => ({ ok: true }),
      (err: unknown): { ok: false; error: string } => {
        entry.turnBusy = false;
        return { ok: false, error: String(err) };
      },
    );
    let timer: NodeJS.Timeout | undefined;
    const raced = await Promise.race([
      settled,
      new Promise<"pending">((r) => {
        timer = setTimeout(() => r("pending"), 100);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (raced === "pending") {
      void settled.then((r) => {
        if (!r.ok) {
          this.broadcast(entry.meta.sessionId, { type: "notify", level: "error", message: r.error });
        }
      });
      return { ok: true };
    }
    if (!raced.ok) {
      this.broadcast(entry.meta.sessionId, { type: "notify", level: "error", message: raced.error });
      return { ok: false, error: raced.error };
    }
    return { ok: true };
  }

  private async drainQueue(sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.turnBusy || entry.pendingPermission) return;
    const next = entry.promptQueue?.shift();
    entry.meta.queuedCount = entry.promptQueue?.length ?? 0;
    if (!next) return;
    await this.firePrompt(entry, next);
  }

  async close(
    sessionId: string,
    opts?: { force?: boolean },
  ): Promise<{ ok: boolean; error?: string; children?: string[] }> {
    const entry = this.sessions.get(sessionId);
    if (!entry) return { ok: true };
    const kids = this.childrenOf(sessionId);
    const liveKids = kids.filter((id) => this.sessions.get(id)?.meta.running);
    if (liveKids.length > 0 && !opts?.force) {
      return { ok: false, error: "子代理仍在运行", children: liveKids };
    }
    this.sessions.delete(sessionId);
    this.gateChains.delete(sessionId);
    try {
      await entry.adapter.dispose();
    } finally {
      entry.unsubscribe();
    }
    if (this.workspace) {
      try {
        await this.workspace.release(sessionId);
      } catch (err) {
        console.error(`[session-manager] 工作区回收失败 ${sessionId}:`, err);
      }
    }
    return { ok: true };
  }

  async closeAll(): Promise<void> {
    const ids = [...this.sessions.keys()];
    await Promise.allSettled(ids.map((id) => this.close(id, { force: true })));
  }
}
