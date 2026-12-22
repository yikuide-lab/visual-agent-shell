/**
 * 会话事件归约与其它纯函数（无 zustand 闭包）。
 * 对外仍由 `./store` 再导出，测试/UI 的 import 路径不变。
 */
import type {
  AgentEvent,
  KernelId,
  WorkflowRunStatus,
  WorkflowStepStatus,
} from "../shared/protocol";
import { isBuiltinKernelId, isCustomKernelId } from "../shared/protocol";
import type {
  ProjectIssuesResult,
  SessionListItem,
  SystemMetricsSnapshot,
} from "../shared/ipc";
import type { SessionCaps, Settings } from "../shared/settings";
import type { ProviderEntry } from "../shared/providers";
import type { ShellConsoleEvent, UsageLedgerEntry } from "../shared/ipc";
import { workspaceIdFromCwd } from "../shared/shell";
import {
  describeResetCountdown,
  isQuotaWasteRisk,
  providerModelBill,
  quotaStatuses,
  remainingTokens,
  quotaWindowStart,
} from "../shared/quota";
import { formatSurfaceStatusesForSteward, type SurfaceStatus } from "../shared/shell-morph";
import type {
  SessionCapKind,
  SessionState,
  TerminalConsoleState,
  TerminalLine,
  WorkflowRunView,
  WorkflowState,
} from "./store-types";
import { resolveWorkflowUserPrompt } from "../shared/workflow-run-problem";
import { inferPatchDiff } from "../shared/workflow-supervisor-config";
import type { AutomationRuleView } from "../shared/ipc";
import { emptyWorkflow, type WorkflowStepView } from "./store-types";

function isKnownKernelEventId(id: unknown): id is KernelId {
  return isBuiltinKernelId(id) || isCustomKernelId(id);
}

const LIVE_RUN_STATUSES = new Set<WorkflowRunStatus>(["running", "pending", "awaiting_gate", "awaiting_input"]);
const LIVE_STEP_STATUSES = new Set<WorkflowStepStatus>(["running", "queued", "pending"]);

export function applyShellEvent(
  state: { terminals: Record<string, TerminalConsoleState> },
  event: ShellConsoleEvent,
): { terminals: Record<string, TerminalConsoleState> } {
  const id = event.consoleId;
  const t = state.terminals[id];
  if (!t) return state;
  const now = Date.now();
  const append = (kind: TerminalLine["kind"], text: string): TerminalLine[] => [
    ...t.lines.slice(-499),
    { kind, text, ts: now },
  ];
  switch (event.kind) {
    case "stdout":
      return { terminals: { ...state.terminals, [id]: { ...t, lines: append("stdout", event.data) } } };
    case "stderr":
      return { terminals: { ...state.terminals, [id]: { ...t, lines: append("stderr", event.data) } } };
    case "error":
      return { terminals: { ...state.terminals, [id]: { ...t, running: false, lines: append("error", event.message) } } };
    case "cwd":
      return { terminals: { ...state.terminals, [id]: { ...t, cwd: event.cwd, lines: append("cwd", event.cwd) } } };
    case "exit":
      return {
        terminals: {
          ...state.terminals,
          [id]: { ...t, running: false, lines: append("exit", `退出码 ${event.code ?? "null"}`) },
        },
      };
    default:
      return state;
  }
}

export function branchDraft(
  title: string,
  items: { kind: "user" | "assistant" | "thought"; text: string }[],
  maxChars = 8000,
): string {
  const blocks = items.map((it) => ({
    prefix: it.kind === "user" ? "## 用户" : "## 助手",
    text: it.text.trim(),
  }));
  const parts: string[] = [];
  let used = 0;
  let omitted = 0;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i];
    const size = b.prefix.length + b.text.length + 4;
    if (used + size > maxChars && parts.length > 0) {
      omitted = i + 1;
      break;
    }
    parts.unshift(`${b.prefix}\n${b.text}`);
    used += size;
  }
  const header = `【分支自「${title}」】以下是截至某条回复的对话记录，请在此基础上继续：`;
  const omitNote = omitted > 0 ? `\n\n（更早的 ${omitted} 条已省略）\n` : "";
  return `${header}${omitNote}\n\n${parts.join("\n\n")}`;
}

export function collectLiveWorkLabels(sessions: Record<string, SessionState>): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  const push = (label: string): void => {
    if (seen.has(label)) return;
    seen.add(label);
    labels.push(label);
  };
  for (const s of Object.values(sessions)) {
    if (s.closed || s.meta.archived) continue;
    const title = (s.meta.title || s.meta.sessionId).trim() || s.meta.sessionId;
    const hasBusy = s.busy || s.turnActive;
    const hasPermissions = s.permissions.length > 0;
    const hasGates = s.workflow.gates.length > 0;
    const liveRuns = s.workflow.runOrder
      .map((id) => s.workflow.runs[id])
      .filter((run): run is WorkflowRunView => !!run && LIVE_RUN_STATUSES.has(run.status));
    if (!hasBusy && !hasPermissions && !hasGates && liveRuns.length === 0) continue;
    if (hasBusy) push(title);
    for (const run of liveRuns) {
      const wf = (run.workflowName || run.runId).trim() || run.runId;
      push(`${title} · ${wf}`);
    }
    if (hasPermissions) push(`${title} · 待授权`);
    if (hasGates) push(`${title} · 待审批`);
  }
  return labels;
}

/** 状态栏后台任务列表项（可点选切到会话 / Run 详情）。 */
export type BackgroundTaskKind = "workflow" | "busy" | "permission" | "gate";

export interface BackgroundTaskItem {
  id: string;
  sessionId: string;
  runId?: string;
  kind: BackgroundTaskKind;
  /** 展示标题（会话名 · 工作流名 / 待授权…） */
  label: string;
  /** 工作流 Run 状态原文（running / awaiting_gate…）；非 Run 类可空 */
  status?: WorkflowRunStatus;
  workflowName?: string;
  startedAt?: number;
  /** 是否属于当前活动会话（前台） */
  isActiveSession: boolean;
}

/**
 * 收集进行中的可观测任务（优先工作流 Run；也含忙会话 / 待授权 / 待审批）。
 * 供状态栏弹出列表；`activeSessionId` 仅用于标记 isActiveSession。
 */
export function collectBackgroundTasks(
  sessions: Record<string, SessionState>,
  activeSessionId?: string | null,
): BackgroundTaskItem[] {
  const items: BackgroundTaskItem[] = [];
  for (const s of Object.values(sessions)) {
    if (!s || s.closed || s.meta?.archived) continue;
    const sessionId = s.meta?.sessionId;
    if (!sessionId) continue;
    const title = (s.meta.title || sessionId).trim() || sessionId;
    const isActiveSession = activeSessionId === sessionId;
    const wfState = s.workflow;
    const liveRuns = (wfState?.runOrder ?? [])
      .map((id) => wfState?.runs?.[id])
      .filter((run): run is WorkflowRunView => !!run && LIVE_RUN_STATUSES.has(run.status));
    for (const run of liveRuns) {
      const wf = (run.workflowName || run.runId).trim() || run.runId;
      items.push({
        id: `wf:${sessionId}:${run.runId}`,
        sessionId,
        runId: run.runId,
        kind: "workflow",
        label: `${title} · ${wf}`,
        status: run.status,
        workflowName: run.workflowName,
        startedAt: run.startedAt,
        isActiveSession,
      });
    }
    // 无 live Run 时才把会话级忙/授权记入，避免与工作流行重复刷屏
    if (liveRuns.length === 0) {
      if (s.busy || s.turnActive) {
        items.push({
          id: `busy:${sessionId}`,
          sessionId,
          kind: "busy",
          label: title,
          isActiveSession,
        });
      }
      if ((s.permissions?.length ?? 0) > 0) {
        items.push({
          id: `perm:${sessionId}`,
          sessionId,
          kind: "permission",
          label: `${title} · 待授权`,
          isActiveSession,
        });
      }
      if ((wfState?.gates?.length ?? 0) > 0) {
        items.push({
          id: `gate:${sessionId}`,
          sessionId,
          kind: "gate",
          label: `${title} · 待审批`,
          isActiveSession,
        });
      }
    } else if ((s.permissions?.length ?? 0) > 0) {
      items.push({
        id: `perm:${sessionId}`,
        sessionId,
        kind: "permission",
        label: `${title} · 待授权`,
        isActiveSession,
      });
    }
  }
  // 进行中优先；同组内新启动的在前
  items.sort((a, b) => {
    if (a.isActiveSession !== b.isActiveSession) return a.isActiveSession ? 1 : -1;
    return (b.startedAt ?? 0) - (a.startedAt ?? 0);
  });
  return items;
}

/** 将归档/只读会话中残留的非终态 Run 收尾为 cancelled/completed/failed。 */
export function finalizeStaleWorkflowRun(run: WorkflowRunView): WorkflowRunView {
  if (!LIVE_RUN_STATUSES.has(run.status)) return run;
  const statuses = run.order.map((id) => run.steps[id]?.status).filter(Boolean) as WorkflowStepStatus[];
  const anyFailed = statuses.some((s) => s === "failed");
  const anyLive = statuses.some((s) => LIVE_STEP_STATUSES.has(s));
  const terminalOk = new Set<WorkflowStepStatus>([
    "succeeded",
    "skipped",
    "failed",
    "cancelled",
    "superseded",
  ]);
  const allSettled = statuses.length > 0 && statuses.every((s) => terminalOk.has(s));

  let status: WorkflowRunStatus;
  if (anyFailed && !anyLive) status = "failed";
  else if (allSettled && !anyFailed) status = "completed";
  else status = "cancelled";

  const steps = { ...run.steps };
  for (const id of Object.keys(steps)) {
    const st = steps[id];
    if (st && LIVE_STEP_STATUSES.has(st.status)) {
      steps[id] = { ...st, status: "cancelled" };
    }
  }
  return { ...run, status, steps };
}

export function emptySession(sessionId: string): SessionState {
  return {
    meta: {
      sessionId,
      kernel: "llm",
      cwd: "",
      title: "新会话",
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
      running: true,
    },
    items: [],
    tools: {},
    toolOrder: [],
    plan: [],
    models: [],
    modes: [],
    busy: false,
    turnActive: false,
    permissions: [],
    autoAllowed: [],
    notices: [],
    closed: false,
    workflow: emptyWorkflow(),
    checkpoints: [],
    messageFeedback: {},
  };
}

/** 上下文用量百分比（无数据返回 null）。 */
export function usagePercent(s: Pick<SessionState, "usage">): number | null {
  const u = s.usage;
  if (!u || !u.contextWindow || u.contextWindow <= 0) return null;
  return Math.min(100, Math.round((u.usedTokens / u.contextWindow) * 100));
}

// —— 会话能力：会话级 MCP / Skills 白名单的纯函数 ——

/** 会话能力面板 tab。 */
/** 可按会话精细控制的维度。 */

/** 该会话某维度的白名单；undefined = 跟随全局（与「全禁」空数组区分）。 */
export function sessionCapList(
  settings: Pick<Settings, "sessionCaps"> | null | undefined,
  sessionId: string,
  kind: SessionCapKind,
): string[] | undefined {
  return settings?.sessionCaps?.[sessionId]?.[kind];
}

/** 本会话该维度的生效名单：白名单 ∩ 全局可用；白名单缺省则取全局可用全集。 */
export function effectiveSessionCaps(
  settings: Pick<Settings, "sessionCaps"> | null | undefined,
  sessionId: string,
  kind: SessionCapKind,
  available: string[],
): string[] {
  const allow = sessionCapList(settings, sessionId, kind);
  if (allow === undefined) return available;
  const keep = new Set(allow);
  return available.filter((n) => keep.has(n));
}

/** 勾选翻转后的白名单（首次勾选即从「跟随全局」物化为显式名单）。 */
export function toggledSessionCap(
  settings: Pick<Settings, "sessionCaps"> | null | undefined,
  sessionId: string,
  kind: SessionCapKind,
  name: string,
  available: string[],
): string[] {
  const current = effectiveSessionCaps(settings, sessionId, kind, available);
  return current.includes(name) ? current.filter((n) => n !== name) : [...current, name];
}

/** 能力快照（存 capsApplied，用于判断是否需要重启内核）。 */
export function sessionCapsSnapshot(caps: SessionCaps | undefined): string {
  return JSON.stringify([caps?.mcp ?? null, caps?.skills ?? null]);
}

/** 勾选与内核启动时的快照不一致 = 待重启生效；快照未知（重载恢复）时不谎报。 */
export function capsNeedRestart(applied: string | undefined, caps: SessionCaps | undefined): boolean {
  if (applied === undefined) return false;
  return applied !== sessionCapsSnapshot(caps);
}

/** 第 turnNo 条 user 消息（1 基）在 items 中的下标；不存在返回 -1。 */
export function truncateIndexAtTurn(
  items: SessionState["items"],
  turnNo: number,
): number {
  let seen = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].kind === "user") {
      seen += 1;
      if (seen === turnNo) return i;
    }
  }
  return -1;
}

/**
 * 套餐编排 AI prompt：套餐额度快照 + 预定义任务 → 工作计划编排请求。
 * 纯函数（可测）。用量数字均为本地账本估算口径，prompt 中如实标注。
 */
export function buildTimeMasterPrompt(input: {
  providers: Record<string, ProviderEntry>;
  /** 内核绑定表（settings.kernels：kernel → provider 条目 id） */
  kernels: Settings["kernels"];
  ledger: UsageLedgerEntry[];
  /** 预定义任务（schedule.kind === "manual" 的自动化规则） */
  manualTasks: AutomationRuleView[];
  projects: string[];
  projectDir: string;
  now: Date;
}): string {
  const { providers, kernels, ledger, manualTasks, projects, projectDir, now } = input;
  const fmtTokens = (n: number): string =>
    n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n);
  const fmtDate = (ms: number): string => {
    const d = new Date(ms);
    const pad = (x: number): string => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const quotaKindText = (kind: string): string =>
    kind === "weekly"
      ? "自然周"
      : kind === "monthly"
        ? "自然月"
        : kind === "lifetime"
          ? "长期/充值"
          : "滚动 5 小时";
  /** 绑定该 provider 的内核列表 */
  const boundKernelsOf = (providerId: string): string[] =>
    Object.keys(kernels).filter((k) => kernels[k]?.provider === providerId);

  const lines: string[] = [
    "你是我的套餐调度顾问。下面是各模型套餐的有效期与额度用量快照（本机用量账本估算，",
    "非账单口径），以及待办的预定义任务。请输出一份工作计划编排建议：",
    "1) 套餐调度策略：哪个任务该用哪个套餐/内核，避免额度冲突（同一窗口内多个任务挤在同一套餐）；",
    "2) 有效期提醒：临近到期且用量偏低的套餐，建议优先安排任务，避免错失使用时间；",
    "3) 风险点：已超支或接近上限的额度规则，给出降载/切换建议；",
    "4) 给出一张具体到「任务 → 套餐/内核 → 建议执行窗口」的排期表。",
    "",
    `## 当前项目目录`,
    projectDir,
    "",
    "## 套餐快照（本地估算）",
  ];

  const planned = Object.values(providers).filter((p) => p.plan);
  if (planned.length === 0) {
    lines.push("（尚无配置了套餐有效期/额度的条目）");
  }
  for (const p of planned) {
    const plan = p.plan!;
    const parts: string[] = [`- ${p.name}（${p.kind}${p.enabled ? "" : "，已停用"}）`];
    if (plan.startedAt || plan.expiresAt) {
      parts.push(
        `  有效期：${plan.startedAt ? fmtDate(plan.startedAt) : "未设"} ~ ${plan.expiresAt ? fmtDate(plan.expiresAt) : "未设"}` +
          (plan.expiresAt
            ? plan.expiresAt < now.getTime()
              ? "（已过期）"
              : `（剩余 ${Math.max(0, Math.ceil((plan.expiresAt - now.getTime()) / 86_400_000))} 天）`
            : ""),
      );
    }
    const bound = boundKernelsOf(p.id);
    parts.push(`  绑定内核：${bound.length > 0 ? bound.join(" / ") : "（未绑定）"}`);
    if (plan.quota.length === 0) {
      parts.push("  额度规则：未配置");
    }
    for (const s of quotaStatuses(ledger, p.id, plan.quota, now, { sinceMs: plan.startedAt })) {
      const left = remainingTokens(s);
      const cd = describeResetCountdown(s.resetAt, now);
      const cdText =
        cd == null
          ? ""
          : cd.unit === "day"
            ? `，约 ${cd.value} 天后重置`
            : cd.unit === "hour"
              ? `，约 ${cd.value} 小时后重置`
              : `，约 ${cd.value} 分钟后重置`;
      const waste = isQuotaWasteRisk(s, now) ? "，浪费风险：即将重置且用量偏低" : "";
      parts.push(
        `  额度[${quotaKindText(s.kind)}]：${fmtTokens(s.usedTokens)} / ${fmtTokens(s.limitTokens)} tokens` +
          `（${Math.round(s.ratio * 100)}%，剩余 ${fmtTokens(left)}${s.ratio >= 1 ? "，已超支" : s.ratio >= 0.8 ? "，接近上限" : ""}）` +
          (s.resetAt ? `，${fmtDate(s.resetAt)} 重置${cdText}` : "，滑动窗口无固定重置点") +
          waste,
      );
    }
    const billRule = plan.quota.find((q) => q.kind === "weekly" || q.kind === "monthly") ?? plan.quota[0];
    if (billRule) {
      const bill = providerModelBill(
        ledger,
        p.id,
        quotaWindowStart(billRule.kind, now, { sinceMs: plan.startedAt }),
      ).slice(0, 5);
      if (bill.length > 0) {
        parts.push(
          `  本窗口按模型：${bill.map((r) => `${r.model} ${fmtTokens(r.usedTokens)}（${r.sessions} 会话）`).join("；")}`,
        );
      }
    }
    lines.push(parts.join("\n"));
  }

  lines.push("", "## 预定义任务（手动触发，与项目关联）");
  if (manualTasks.length === 0) {
    lines.push("（暂无预定义任务）");
  }
  for (const task of manualTasks) {
    lines.push(
      `- ${task.name} @ ${task.cwd}` +
        (task.workflowName ? `（工作流 ${task.workflowName}）` : "") +
        (task.lastStatus ? `；上次运行 ${task.lastStatus}` : "；尚未运行") +
        (task.enabled ? "" : "；已停用"),
    );
  }

  lines.push("", "## 项目列表", ...(projects.length > 0 ? projects.map((p) => `- ${p}`) : ["（空）"]));
  return lines.join("\n");
}

export function buildStewardPrompt(input: {
  sessions: SessionState[];
  issues: ProjectIssuesResult | null;
  metrics: SystemMetricsSnapshot | null;
  projectDir: string;
  /** ControlPlane 形态启停（可选；缺省时写占位） */
  surfaces?: SurfaceStatus[] | null;
}): string {
  const { sessions, issues, metrics, projectDir, surfaces } = input;
  const lines: string[] = [
    "你是本项目的管理主理人（AI 管家）。以下是全局驾驶舱快照，请以管理视角完成巡检：",
    "1) 全局健康判断（一段话）；2) 指出阻塞与异常（卡住的会话/待授权/失败的工作流/高风险任务/异常形态）；",
    "3) 给出下一步优先级建议（Top 3，具体到可执行动作）。",
    "",
    `## 项目目录`,
    projectDir,
    "",
    "## ControlPlane 形态",
    surfaces == null
      ? "（未采样 / ControlPlane 不可用）"
      : formatSurfaceStatusesForSteward(surfaces),
    "",
    "## 会话快照",
  ];
  if (sessions.length === 0) {
    lines.push("（当前无活跃会话）");
  }
  for (const s of sessions) {
    const planTotal = s.plan.length;
    const planDone = s.plan.filter((p) => p.status === "completed").length;
    const turns = s.items.filter((it) => it.kind === "user").length;
    const wf = s.workflow.runOrder.length
      ? `；工作流 ${s.workflow.runOrder.length} 个 Run（最新：${s.workflow.runs[s.workflow.runOrder.at(-1)!]?.status ?? "?"}）`
      : "";
    const gates = s.workflow.gates.length ? `；等待审批 ${s.workflow.gates.length}` : "";
    lines.push(
      `- [${s.meta.kernel}] ${s.meta.title}：${s.closed ? "已结束" : s.busy ? "正在回复" : "空闲"}` +
        `；${turns} 轮对话/${s.toolOrder.length} 工具` +
        (planTotal ? `；计划 ${planDone}/${planTotal}` : "") +
        (s.permissions.length ? `；待授权 ${s.permissions.length}（注意）` : "") +
        (s.checkpoints.length ? `；检查点 ${s.checkpoints.length}` : "") +
        `${wf}${gates}`,
    );
  }
  lines.push("", "## 项目任务（bd）");
  if (issues?.ok) {
    const open = issues.issues.filter((i) => i.status !== "closed");
    lines.push(
      `共 ${issues.issues.length} 条（未关闭 ${open.length}）；` +
        `优先级分布 P1=${issues.issues.filter((i) => i.priority === 1).length} ` +
        `P2=${issues.issues.filter((i) => i.priority === 2).length} ` +
        `P3=${issues.issues.filter((i) => i.priority === 3).length}`,
    );
    for (const i of open.slice(0, 15)) {
      lines.push(`- [P${i.priority}][${i.status}] ${i.id} ${i.title}`);
    }
    if (issues.interactions.length > 0) {
      lines.push("", "最近动态：");
      for (const a of issues.interactions.slice(0, 8)) {
        lines.push(`- ${a.ts} ${a.actor} 把 ${a.issueId} 的 ${a.field} ${a.from ?? "?"} → ${a.to ?? "?"}`);
      }
    }
  } else {
    lines.push(`（不可用：${issues?.error ?? "未查询"}）`);
  }
  lines.push("", "## 系统指标");
  if (metrics) {
    const usedGB = ((metrics.memTotal - metrics.memFree) / 1024 ** 3).toFixed(1);
    const totalGB = (metrics.memTotal / 1024 ** 3).toFixed(1);
    lines.push(
      `负载 ${metrics.loadavg.map((l) => l.toFixed(2)).join(" / ")}；内存 ${usedGB}/${totalGB} GB`,
      `内核子进程 ${metrics.kernels.length} 个：` +
        (metrics.kernels.map((k) => `${k.kernel}(pid ${k.pid}${k.cpu !== undefined ? ` ${k.cpu}%` : ""})`).join("、") || "无"),
    );
  } else {
    lines.push("（未采样）");
  }
  return lines.join("\n");
}

/**
 * 用 session:list 回放事件重建会话（渲染端窗口重载 / bootstrap）。
 * 纯函数：不依赖 bridge；meta 以 list 条目为准，事件按序 applyEvent。
 */
/**
 * 回放前合并连续同类型 chunk：applyEvent 的 chunk 分支每次都拷贝 items 数组，
 * 重放 O(events × items)；合并后每段流式输出只走一次 reducer（语义等价——
 * 连续 assistant.chunk / thought.chunk 对最后一条流式条目就是纯文本追加）。
 */
function coalesceChunks(events: AgentEvent[]): AgentEvent[] {
  const out: AgentEvent[] = [];
  let pendingKind: "assistant.chunk" | "thought.chunk" | null = null;
  let buf = "";
  const flush = (): void => {
    if (pendingKind && buf) out.push({ type: pendingKind, text: buf } as AgentEvent);
    pendingKind = null;
    buf = "";
  };
  for (const e of events) {
    if (e.type === "assistant.chunk" || e.type === "thought.chunk") {
      if (pendingKind !== e.type) flush();
      pendingKind = e.type;
      buf += e.text;
    } else {
      flush();
      out.push(e);
    }
  }
  flush();
  return out;
}

export function rehydrateFromList(
  sessions: Record<string, SessionState>,
  sessionOrder: string[],
  activeSessionId: string | null,
  live: SessionListItem[],
): {
  sessions: Record<string, SessionState>;
  sessionOrder: string[];
  activeSessionId: string | null;
} {
  const next: Record<string, SessionState> = { ...sessions };
  const order = [...sessionOrder];
  for (const item of live) {
    const { events, ...meta } = item;
    let s: SessionState = { ...emptySession(item.sessionId), meta: { ...meta } };
    for (const e of coalesceChunks(events ?? [])) {
      s = applyEvent(s, e);
    }
    // 重载后不保留跨进程的进行中形态：回放末尾若停在 turn 中途则清掉
    s = {
      ...s,
      items: s.items.map((it) => (it.streaming ? { ...it, streaming: false } : it)),
      busy: false,
      turnActive: false,
      permissions: [],
    autoAllowed: [],
      notices: [],
      // 回放里的 closed 只反映历史事件，不适用；但主进程若报 running=false
      // （内核进程已退出/从未起来）必须如实呈断连态——否则死内核会话伪装成
      // live，既无横幅也无重启入口。running=true 才是真正的活跃
      closed: meta.running !== true,
      meta: { ...s.meta, ...meta, running: meta.running },
    };
    next[item.sessionId] = s;
    if (!order.includes(item.sessionId)) order.push(item.sessionId);
  }
  const active =
    activeSessionId && next[activeSessionId] ? activeSessionId : (order[0] ?? null);
  return { sessions: next, sessionOrder: order, activeSessionId: active };
}

/** workflow.* 事件兜底：未见过 runId 时懒建骨架（回放/迟到事件不丢步）。 */
function ensureWorkflowRun(wf: WorkflowState, runId: string): WorkflowState {
  if (wf.runs[runId]) {
    const pending = wf.launchParams?.[runId];
    if (pending && !wf.runs[runId].params) {
      return { ...wf, runs: { ...wf.runs, [runId]: { ...wf.runs[runId], params: pending } } };
    }
    return wf;
  }
  const pending = wf.launchParams?.[runId];
  const run: WorkflowRunView = {
    runId,
    status: "running",
    steps: {},
    order: [],
    shared: {},
    sharedUpdates: 0,
    startedAt: Date.now(),
    ...(pending ? { params: pending } : {}),
  };
  return { ...wf, runs: { ...wf.runs, [runId]: run }, runOrder: [...wf.runOrder, runId] };
}

export function attachWorkflowLaunchParams(
  sessions: Record<string, SessionState>,
  sessionId: string,
  runId: string | undefined,
  params: Record<string, unknown> | undefined,
): Record<string, SessionState> {
  if (!runId || !params || Object.keys(params).length === 0) return sessions;
  const sess = sessions[sessionId];
  if (!sess) return sessions;
  const wf = sess.workflow;
  const launchParams = { ...(wf.launchParams ?? {}), [runId]: params };
  const existing = wf.runs[runId];
  const runs = existing ? { ...wf.runs, [runId]: { ...existing, params } } : wf.runs;
  return {
    ...sessions,
    [sessionId]: { ...sess, workflow: { ...wf, launchParams, runs } },
  };
}

const WORKFLOW_PROMPT_PARAM_KEYS = [
  "prompt",
  "problem",
  "QUESTION",
  "question",
  "PROMPT",
  "PROBLEM",
] as const;

/** 去掉 prompt 别名，留给 Composer 草稿注入；其余参数原样武装。 */
export function stripWorkflowPromptParams(
  params?: Record<string, unknown>,
): Record<string, unknown> {
  if (!params) return {};
  const out: Record<string, unknown> = { ...params };
  for (const key of WORKFLOW_PROMPT_PARAM_KEYS) delete out[key];
  return out;
}

export function isWorkflowKernelId(kernel: string | undefined): boolean {
  return kernel === "workflow";
}

/** 再次提问时解析来源 Run（显式 runId → 同文案匹配 → 最近带 workflowName 的 Run）。 */
export function findWorkflowReaskSource(
  session: Pick<SessionState, "workflow">,
  prompt: string,
  runId?: string,
): WorkflowRunView | undefined {
  const wf = session.workflow;
  if (!wf) return undefined;
  if (runId) {
    const hit = wf.runs[runId];
    if (hit) return hit;
  }
  const trimmed = prompt.trim();
  if (trimmed) {
    for (let i = wf.runOrder.length - 1; i >= 0; i--) {
      const run = wf.runs[wf.runOrder[i]];
      if (!run) continue;
      if (resolveWorkflowUserPrompt(undefined, run.params) === trimmed) return run;
    }
  }
  for (let i = wf.runOrder.length - 1; i >= 0; i--) {
    const run = wf.runs[wf.runOrder[i]];
    if (run?.workflowName?.trim()) return run;
  }
  return undefined;
}

/** 把 run.updated 的 steps 快照 / dispatched / settled 合并进 run.steps（保持 order 首见序）。 */
function upsertStep(
  run: WorkflowRunView,
  stepId: string,
  patch: Partial<WorkflowStepView> & { status: WorkflowStepStatus },
): WorkflowRunView {
  const steps = { ...run.steps };
  const order = [...run.order];
  if (!steps[stepId]) order.push(stepId);
  steps[stepId] = { ...steps[stepId], stepId, ...patch };
  return { ...run, steps, order };
}

/** 步骤产出上界：防止超大输出撑爆会话态内存。 */
export const STEP_OUTPUT_MAX_CHARS = 8000;

/** workflow.step.settled 的 output 为 unknown：字符串直存，其余 JSON 化，统一截断。 */
function stringifyStepOutput(output: unknown): string {
  const text = typeof output === "string" ? output : JSON.stringify(output, null, 2) ?? String(output);
  return text.length > STEP_OUTPUT_MAX_CHARS ? text.slice(0, STEP_OUTPUT_MAX_CHARS) : text;
}

function modelRouteFromOutput(output: unknown): string | undefined {
  if (!output || typeof output !== "object") return undefined;
  const route = (output as { modelRoute?: unknown }).modelRoute;
  return typeof route === "string" && route.trim() ? route.trim() : undefined;
}

function stepInfoPatch(info: {
  type?: string;
  deps?: string[];
  title?: string;
  error?: string;
  role?: string;
  capability?: string;
  model?: string;
  modelRoute?: string;
  ref?: string;
  unifyOutput?: boolean;
}): Partial<WorkflowStepView> {
  return {
    ...(info.type !== undefined ? { stepType: info.type } : {}),
    ...(info.deps !== undefined ? { deps: info.deps } : {}),
    ...(info.title !== undefined ? { title: info.title } : {}),
    ...(info.error !== undefined ? { error: info.error } : {}),
    ...(info.role !== undefined ? { role: info.role } : {}),
    ...(info.capability !== undefined ? { capability: info.capability } : {}),
    ...(info.ref !== undefined ? { ref: info.ref } : {}),
    ...(info.model !== undefined ? { model: info.model } : {}),
    ...(info.modelRoute !== undefined ? { modelRoute: info.modelRoute } : {}),
    ...(info.unifyOutput ? { unifyOutput: true } : {}),
  };
}

/** 问题简述（自动标题）：压空白、截断到 max 字符。 */
export function briefTitle(text: string, max = 24): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

/** 是否仍为系统占位标题（可被首条用户消息自动摘要覆盖）。 */
export function isSessionTitlePlaceholder(title: string, cwd: string): boolean {
  const t = title.trim();
  if (!t || t === "新会话") return true;
  const base = cwd.split(/[\\/]/).pop() || cwd;
  if (t === base) return true;
  // 工作流默认标题「工作流 · <项目名>」及翻译变体前缀
  if (/^(工作流|Workflow|Flux|Workflows?)\s*[·•\-—]\s*/i.test(t)) return true;
  return false;
}

export function isWorkflowSessionKernel(kernel: string | undefined): boolean {
  return kernel === "workflow";
}

/** 统一事件 → 会话状态（纯函数）。 */
/**
 * 最近一个工具是否在该条目之后启动（5ms 容差与 buildTimeline 一致）。
 * 用于判断流式 assistant 正文是否被工具调用隔断——隔断后续文本须另起条目，
 * 否则工具卡片在时间线上会沉到总结文本下面。
 */
function toolStartedAfter(s: SessionState, it: { ts: number }): boolean {
  if (s.toolOrder.length === 0) return false;
  const lastTool = s.tools[s.toolOrder[s.toolOrder.length - 1]];
  return !!lastTool && lastTool.startedAt > it.ts + 5;
}

export function applyEvent(s: SessionState, event: AgentEvent): SessionState {
  switch (event.type) {
    case "session.started": {
      // 事件先于 createSession resolve 到达时，用事件内核纠正骨架占位值
      const kernel =
        event.kernel && isKnownKernelEventId(event.kernel) ? event.kernel : s.meta.kernel;
      const title = s.meta.title === "新会话" && s.meta.cwd === "" && event.cwd
        ? event.cwd.split(/[\\/]/).pop() || event.cwd
        : s.meta.title;
      return {
        ...s,
        meta: {
          ...s.meta,
          kernel,
          running: true,
          cwd: event.cwd || s.meta.cwd,
          title,
          workspaceId: s.meta.workspaceId || (event.cwd ? workspaceIdFromCwd(event.cwd) : s.meta.workspaceId),
        },
        closed: false,
      };
    }

    case "session.config": {
      const next = { ...s };
      if (event.models) next.models = event.models;
      if (event.currentModel !== undefined) next.currentModel = event.currentModel;
      if (event.modes) next.modes = event.modes;
      if (event.currentMode !== undefined) next.currentMode = event.currentMode;
      if (event.kernelCaps) next.meta = { ...next.meta, kernelCaps: event.kernelCaps };
      return next;
    }

    case "user.message": {
      // 自动标题：占位标题且未钉住时用首问简述，并 soft-pin，避免跟进问题反复改标题
      const canAuto =
        !s.meta.titlePinned && isSessionTitlePlaceholder(s.meta.title, s.meta.cwd);
      const nextTitle = canAuto ? briefTitle(event.text) : s.meta.title;
      const pinned = canAuto && nextTitle !== s.meta.title ? true : s.meta.titlePinned;
      return {
        ...s,
        meta: {
          ...s.meta,
          title: nextTitle,
          ...(pinned ? { titlePinned: true } : {}),
          lastActiveAt: Date.now(),
        },
        items: [...s.items, { kind: "user", text: event.text, ts: Date.now() }],
      };
    }

    case "turn.started": {
      const items = [...s.items];
      if (items.length === 0 || items[items.length - 1].kind !== "assistant" || !items[items.length - 1].streaming) {
        items.push({ kind: "assistant", text: "", ts: Date.now(), streaming: true });
      }
      // 新回合重置阶段与计时（否则会把上一回合的耗时算到这一回合头上）
      return { ...s, items, busy: true, turnActive: true, phase: undefined, timing: undefined };
    }

    case "turn.phase": {
      // 阶段事件带 timing 快照：合并而非覆盖，避免丢掉先到的字段
      const timing = { ...(s.timing ?? {}), ...event.timing };
      if (s.phase === event.phase && JSON.stringify(s.timing) === JSON.stringify(timing)) return s;
      return { ...s, phase: event.phase, timing };
    }

    case "assistant.chunk": {
      if (!s.turnActive) return s;
      let items = [...s.items];
      // 助手正文开始流出：此前的流式思考块在时序上已结束（思考在前、正文在后）
      if (event.text && items.some((it) => it.kind === "thought" && it.streaming)) {
        items = items.map((it) => (it.kind === "thought" && it.streaming ? { ...it, streaming: false } : it));
      }
      const last = items[items.length - 1];
      if (last && last.kind === "assistant" && last.streaming && !toolStartedAfter(s, last)) {
        items[items.length - 1] = { ...last, text: last.text + event.text };
      } else if (last && last.kind === "assistant" && last.streaming && last.text === "") {
        // turn.started 空占位被工具隔开：复用占位但推后 ts，使其排在工具卡片之后
        items[items.length - 1] = { ...last, text: event.text, ts: Date.now() };
      } else {
        // 工具介入后的正文另起条目，否则工具卡片会沉到总结下面（buildTimeline 按 ts 归并）
        items.push({ kind: "assistant", text: event.text, ts: Date.now(), streaming: true });
      }
      return { ...s, items };
    }

    case "assistant.done": {
      const items = [...s.items];
      const last = items[items.length - 1];
      if (last && last.kind === "assistant" && last.streaming && !toolStartedAfter(s, last)) {
        items[items.length - 1] = { ...last, text: event.text || last.text, streaming: false };
      } else if (last && last.kind === "assistant" && last.streaming && last.text === "") {
        items[items.length - 1] = { ...last, text: event.text || last.text, streaming: false, ts: Date.now() };
      } else {
        items.push({ kind: "assistant", text: event.text, ts: Date.now() });
      }
      return { ...s, items };
    }

    case "thought.chunk": {
      if (!s.turnActive) return s;
      const items = [...s.items];
      const lastIdx = items.length - 1;
      const last = items[lastIdx];
      if (last && last.kind === "thought" && last.streaming) {
        items[lastIdx] = { ...last, text: last.text + event.text };
        return { ...s, items };
      }
      // turn.started 的空 assistant 占位（或正文流式中的 assistant）挡在末尾时，
      // 合并进前一个流式思考块，否则每个 token 都会新开一个「思考过程」块。
      // 不变式保证：assistant 正文流出时已关闭之前的流式思考，prev 若仍流式
      // 必属于当前思考段（kimi 先思考后作答 / 思考-正文交错两种形态均覆盖）。
      const prevIdx = items.length - 2;
      const prev = items[prevIdx];
      if (
        last && last.kind === "assistant" && last.streaming &&
        prev && prev.kind === "thought" && prev.streaming
      ) {
        items[prevIdx] = { ...prev, text: prev.text + event.text };
        return { ...s, items };
      }
      // 新思考块：先关闭其它流式思考（单流式不变式），插到流式 assistant 之前
      const closed = items.map((it) => (it.kind === "thought" && it.streaming ? { ...it, streaming: false } : it));
      const tail = closed[closed.length - 1];
      const insertAt = tail && tail.kind === "assistant" && tail.streaming ? closed.length - 1 : closed.length;
      closed.splice(insertAt, 0, { kind: "thought", text: event.text, ts: Date.now(), streaming: true });
      return { ...s, items: closed };
    }

    case "tool.started": {
      const tool = { ...event.tool, kind: event.tool.kind };
      const tools = { ...s.tools, [tool.id]: tool };
      const toolOrder = [...s.toolOrder, tool.id];
      return { ...s, tools, toolOrder };
    }

    case "tool.updated": {
      const prev = s.tools[event.toolCallId];
      if (!prev) return s;
      return {
        ...s,
        tools: { ...s.tools, [event.toolCallId]: { ...prev, ...event.patch } },
      };
    }

    case "plan.updated":
      return { ...s, plan: event.entries };

    case "permission.requested": {
      if (s.permissions.some((p) => p.id === event.request.id)) return s;
      return { ...s, permissions: [...s.permissions, event.request] };
    }

    case "permission.resolved": {
      const permissions = s.permissions.filter((p) => p.id !== event.id);
      return permissions.length === s.permissions.length ? s : { ...s, permissions };
    }

    case "turn.completed": {
      const items = s.items.map((it) => (it.streaming ? { ...it, streaming: false } : it));
      return {
        ...s,
        items,
        busy: false,
        turnActive: false,
        // 终值 timing 留档（下一回合由 turn.phase 重置），供 UI 显示上一回合的耗时剖面
        ...(event.timing ? { timing: event.timing } : {}),
        meta: { ...s.meta, lastActiveAt: Date.now() },
      };
    }

    case "context.usage": {
      // 取窗口值：优先事件携带，其次当前 models 里已知值
      const cw = event.contextWindow ?? s.models.find((m) => m.id === s.currentModel)?.contextWindow;
      return { ...s, usage: { usedTokens: event.usedTokens, contextWindow: cw ?? s.usage?.contextWindow } };
    }

    case "status":
      if (s.closed) return s;
      return { ...s, busy: event.busy };

    case "notify": {
      const notice = {
        id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        level: event.level,
        message: event.message,
        ...(event.code ? { code: event.code } : {}),
        ts: Date.now(),
      };
      const isNoRouteErr = event.code === "no_route" || event.message.startsWith("无可用 LLM 路由");
      const prevNotices = isNoRouteErr
        ? s.notices.filter(
            (n) =>
              n.code !== "no_route" &&
              !n.message.startsWith("直连模型：未找到可用套餐路由") &&
              !n.message.startsWith("无可用 LLM 路由"),
          )
        : s.notices.filter((n) => n.message !== event.message);
      return { ...s, notices: [...prevNotices.slice(-4), notice] };
    }

    case "session.closed": {
      const items = s.items.map((it) => (it.streaming ? { ...it, streaming: false } : it));
      return { ...s, items, busy: false, turnActive: false, closed: true, meta: { ...s.meta, running: false } };
    }

    // —— 工作流扩展（workflow-kernel-spec §4.1；全部幂等 upsert）——
    case "workflow.capabilities":
      return {
        ...s,
        workflow: {
          ...s.workflow,
          capabilities: { stepTypes: event.stepTypes, features: event.features },
        },
      };

    case "workflow.run.started": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      let run: WorkflowRunView = {
        ...wf.runs[event.runId],
        workflowName: event.workflowName ?? wf.runs[event.runId].workflowName,
        maxConcurrency: event.maxConcurrency ?? wf.runs[event.runId].maxConcurrency,
        status: "running",
        startedAt: Date.now(),
        ...(event.dynamicMode === "conventional" || event.dynamicMode === "seedless"
          ? { dynamicMode: event.dynamicMode }
          : {}),
      };
      for (const info of event.topology ?? []) {
        run = upsertStep(run, info.id, {
          status: info.status,
          ...stepInfoPatch(info),
        });
      }
      return {
        ...s,
        workflow: {
          ...wf,
          runs: {
            ...wf.runs,
            [event.runId]: run,
          },
        },
      };
    }

    case "workflow.run.updated": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      let run = { ...wf.runs[event.runId], status: event.status };
      for (const info of event.steps ?? []) {
        run = upsertStep(run, info.id, {
          status: info.status,
          ...stepInfoPatch(info),
        });
      }
      return { ...s, workflow: { ...wf, runs: { ...wf.runs, [event.runId]: run } } };
    }

    case "workflow.spec.patched": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      let run = { ...wf.runs[event.runId] };
      const prevOrder = run.order ?? [];
      const seen = new Set<string>();
      for (const info of event.steps) {
        seen.add(info.id);
        run = upsertStep(run, info.id, {
          status: info.status,
          ...stepInfoPatch(info),
        });
      }
      // 改图后移除已删除步骤（仅保留快照中的 id）
      const steps = { ...run.steps };
      for (const id of Object.keys(steps)) {
        if (!seen.has(id)) delete steps[id];
      }
      const order = event.steps.map((x) => x.id);
      const diff =
        event.diff ??
        inferPatchDiff(
          prevOrder,
          order,
        );
      const patchLog = [
        ...(run.patchLog ?? []),
        {
          rationale: event.rationale,
          at: Date.now(),
          stepIds: order,
          diff,
        },
      ].slice(-20);
      run = { ...run, steps, order, patchLog };
      return { ...s, workflow: { ...wf, runs: { ...wf.runs, [event.runId]: run } } };
    }

    case "workflow.run.completed": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      return {
        ...s,
        meta: { ...s.meta, lastActiveAt: Date.now() },
        workflow: {
          ...wf,
          runs: { ...wf.runs, [event.runId]: { ...wf.runs[event.runId], status: event.status } },
        },
      };
    }

    case "workflow.run.failed": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      return {
        ...s,
        meta: { ...s.meta, lastActiveAt: Date.now() },
        workflow: {
          ...wf,
          runs: { ...wf.runs, [event.runId]: { ...wf.runs[event.runId], status: "failed", error: event.error } },
        },
      };
    }

    case "workflow.step.dispatched": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      const run = upsertStep(wf.runs[event.runId], event.stepId, {
        status: "running",
        dispatchId: event.dispatchId,
        ...(event.stepType !== undefined ? { stepType: event.stepType } : {}),
      });
      return { ...s, workflow: { ...wf, runs: { ...wf.runs, [event.runId]: run } } };
    }

    case "workflow.step.settled": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      const prev = wf.runs[event.runId];
      const modelRoute = modelRouteFromOutput(event.output);
      const run = upsertStep(prev, event.stepId, {
        status: event.status,
        settledAt: Date.now(),
        ...(event.dispatchId !== undefined ? { dispatchId: event.dispatchId } : {}),
        ...(event.error !== undefined ? { error: event.error } : {}),
        ...(event.output !== undefined ? { output: stringifyStepOutput(event.output) } : {}),
        ...(modelRoute ? { modelRoute } : {}),
      });
      return { ...s, workflow: { ...wf, runs: { ...wf.runs, [event.runId]: run } } };
    }

    case "workflow.step.blocked": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      const prev = wf.runs[event.runId];
      const run = upsertStep(prev, event.stepId, {
        status: "failed",
        settledAt: Date.now(),
        error: event.reason ? `step.check denied: ${event.reason}` : "step.check denied",
      });
      return { ...s, workflow: { ...wf, runs: { ...wf.runs, [event.runId]: run } } };
    }

    case "workflow.shared.updated": {
      const wf = ensureWorkflowRun(s.workflow, event.runId);
      const prev = wf.runs[event.runId];
      return {
        ...s,
        workflow: {
          ...wf,
          runs: {
            ...wf.runs,
            [event.runId]: { ...prev, shared: event.shared, sharedUpdates: prev.sharedUpdates + 1 },
          },
        },
      };
    }

    case "workflow.gate.requested": {
      if (s.workflow.gates.some((g) => g.id === event.request.id)) return s;
      return { ...s, workflow: { ...s.workflow, gates: [...s.workflow.gates, event.request] } };
    }

    case "workflow.gate.resolved": {
      const gates = s.workflow.gates.filter((g) => g.id !== event.gateId);
      return gates.length === s.workflow.gates.length ? s : { ...s, workflow: { ...s.workflow, gates } };
    }

    default:
      return s;
  }
}
