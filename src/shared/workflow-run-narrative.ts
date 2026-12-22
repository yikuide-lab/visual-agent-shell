/**
 * 工作流执行解释记录（参考 dsh-desktop workflow-run-narrative）。
 * 把 Run 视图 + transcript 事件转成可滚动的人话时间线。
 */

import type { WorkflowGateRequest, WorkflowRunStatus, WorkflowStepStatus } from "./protocol";
import { formatDuration } from "./workflow-run-diagnostic";
import {
  dynamicModeLabelKey,
  type WorkflowDynamicMode,
} from "./workflow-supervisor-config";

export type NarrativeKind =
  | "run-start"
  | "run-done"
  | "run-fail"
  | "step-start"
  | "step-done"
  | "step-fail"
  | "gate"
  | "shared"
  | "patch"
  | "muted";

export type NarrativeTone = "info" | "success" | "error" | "warn" | "muted";

export interface NarrativeEntry {
  id: string;
  ts: number;
  kind: NarrativeKind;
  tone: NarrativeTone;
  stepId?: string;
  /** 归因：单次派发 id / 模型 / 提供方（transcript 缺省时不带） */
  dispatchId?: string;
  model?: string;
  provider?: string;
  title: string;
  raw?: string;
}

export interface NarrativeRun {
  runId: string;
  workflowName?: string;
  status: WorkflowRunStatus | string;
  error?: string;
  steps: Record<string, { stepId: string; stepType?: string; status: WorkflowStepStatus | string; error?: string; output?: string }>;
  order: string[];
  shared: Record<string, unknown>;
  startedAt: number;
  /** 启动时动态模式快照（与鸟瞰 chip / run.started 对齐） */
  dynamicMode?: WorkflowDynamicMode;
  patchLog?: {
    rationale?: string;
    at: number;
    stepIds: string[];
    diff?: { add: string[]; remove: string[]; rewrite: string[]; supersede?: string[] };
  }[];
}

export interface NarrativeTranscriptEvent {
  type?: string;
  ts?: number | string;
  stepId?: string;
  dispatchId?: string;
  model?: string;
  provider?: string;
  status?: string;
  error?: string;
  output?: unknown;
  data?: unknown;
  /** workflow.run.started 顶层快照 */
  dynamicMode?: WorkflowDynamicMode | string;
}

const TONE: Record<NarrativeKind, NarrativeTone> = {
  "run-start": "info",
  "run-done": "success",
  "run-fail": "error",
  "step-start": "info",
  "step-done": "success",
  "step-fail": "error",
  gate: "warn",
  shared: "muted",
  patch: "warn",
  muted: "muted",
};

export const STEP_TYPE_COLORS: Record<string, string> = {
  script: "#8b5cf6",
  task: "#3b82f6",
  llm: "#10b981",
  approval: "#f59e0b",
  sub_workflow: "#ec4899",
};

function eventTs(event: NarrativeTranscriptEvent, fallback: number): number {
  if (typeof event.ts === "number" && Number.isFinite(event.ts)) return event.ts;
  if (typeof event.ts === "string") {
    const n = Date.parse(event.ts);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function rawFromUnknown(value: unknown): string | undefined {
  if (value == null) return undefined;
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (!text.trim()) return undefined;
  return text.length > 800 ? `${text.slice(0, 800)}…` : text;
}

function rawFromData(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return rawFromUnknown(data);
  const o = data as Record<string, unknown>;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(o)) {
    if (value == null) continue;
    if (key === "params" || key === "cwd" || key === "live") continue;
    const rendered = typeof value === "string" ? value : JSON.stringify(value);
    parts.push(`${key}: ${rendered.length > 400 ? `${rendered.slice(0, 400)}…` : rendered}`);
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

type PatchDiffBits = {
  add?: string[];
  remove?: string[];
  rewrite?: string[];
  supersede?: string[];
};

function formatDiffBits(diff?: PatchDiffBits | null): string[] {
  if (!diff) return [];
  const bits: string[] = [];
  if (diff.add?.length) bits.push(`+${diff.add.join(",")}`);
  if (diff.remove?.length) bits.push(`−${diff.remove.join(",")}`);
  if (diff.rewrite?.length) bits.push(`~${diff.rewrite.join(",")}`);
  if (diff.supersede?.length) bits.push(`†${diff.supersede.join(",")}`);
  return bits;
}

function patchTitle(rationale: string | undefined, diff?: PatchDiffBits | null): string {
  const bits = formatDiffBits(diff);
  const suffix = bits.length ? `（${bits.join(" ")}）` : "";
  return (rationale ? `监督者改图：${rationale}` : "监督者改图") + suffix;
}

function readPatchDiff(data: Record<string, unknown>): PatchDiffBits | undefined {
  const d = data.diff;
  if (d && typeof d === "object") {
    const o = d as Record<string, unknown>;
    return {
      add: Array.isArray(o.add) ? o.add.filter((x): x is string => typeof x === "string") : undefined,
      remove: Array.isArray(o.remove) ? o.remove.filter((x): x is string => typeof x === "string") : undefined,
      rewrite: Array.isArray(o.rewrite) ? o.rewrite.filter((x): x is string => typeof x === "string") : undefined,
      supersede: Array.isArray(o.supersede)
        ? o.supersede.filter((x): x is string => typeof x === "string")
        : undefined,
    };
  }
  // flat supervisor.patch payload
  if (data.add || data.remove || data.rewrite || data.supersede) {
    return {
      add: Array.isArray(data.add) ? data.add.filter((x): x is string => typeof x === "string") : undefined,
      remove: Array.isArray(data.remove) ? data.remove.filter((x): x is string => typeof x === "string") : undefined,
      rewrite: Array.isArray(data.rewrite)
        ? data.rewrite.filter((x): x is string => typeof x === "string")
        : undefined,
      supersede: Array.isArray(data.supersede)
        ? data.supersede.filter((x): x is string => typeof x === "string")
        : undefined,
    };
  }
  return undefined;
}

function isPatchTranscriptType(type: string): boolean {
  return type === "workflow.spec.patched" || type === "supervisor.patch" || type === "spec.patched";
}

function asDynamicMode(value: unknown): WorkflowDynamicMode | undefined {
  return value === "conventional" || value === "seedless" ? value : undefined;
}

/** 优先事件快照，其次 Run 视图（设计中途改 YAML 不影响已启动文案）。 */
function resolveDynamicMode(
  run: NarrativeRun,
  event?: NarrativeTranscriptEvent,
): WorkflowDynamicMode | undefined {
  if (event) {
    const top = asDynamicMode(event.dynamicMode);
    if (top) return top;
    if (event.data && typeof event.data === "object") {
      const fromData = asDynamicMode((event.data as Record<string, unknown>).dynamicMode);
      if (fromData) return fromData;
    }
  }
  return asDynamicMode(run.dynamicMode);
}

function runStartTitle(workflowName: string | undefined, mode?: WorkflowDynamicMode): string {
  const base = workflowName ? `工作流 ${workflowName} 开始运行` : "工作流开始运行";
  return mode ? `${base} · ${dynamicModeLabelKey(mode)}` : base;
}

function patchDedupKey(title: string, ts: number): string {
  // 同一秒内同 rationale 的 transcript / patchLog 视为一条
  return `${Math.floor(ts / 1000)}|${title}`;
}

export function lastEntryIndexForStep(entries: readonly NarrativeEntry[], stepId: string | null): number {
  if (!stepId) return -1;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]?.stepId === stepId) return i;
  }
  return -1;
}

export interface ScrollRevealInput {
  targetTopInView: number;
  targetHeight: number;
  viewportHeight: number;
  currentScrollTop: number;
  scrollHeight: number;
  slack?: number;
}

/** 只改列表自身 scrollTop，避免 scrollIntoView 拖动祖先（把右栏图带跑）。 */
export function scrollTopToReveal(input: ScrollRevealInput): number {
  const slack = input.slack ?? 8;
  const max = Math.max(0, input.scrollHeight - input.viewportHeight);
  const clamp = (value: number): number => Math.min(max, Math.max(0, Math.round(value)));
  const bottomInView = input.targetTopInView + input.targetHeight;
  const visible = input.targetTopInView >= -slack && bottomInView <= input.viewportHeight + slack;
  if (visible) return clamp(input.currentScrollTop);
  const centered =
    input.currentScrollTop + input.targetTopInView - (input.viewportHeight - input.targetHeight) / 2;
  return clamp(centered);
}

function fromTranscript(run: NarrativeRun, events: readonly NarrativeTranscriptEvent[]): NarrativeEntry[] {
  const out: NarrativeEntry[] = [];
  events.forEach((event, index) => {
    const type = event.type ?? "";
    const ts = eventTs(event, run.startedAt + index);
    const step = event.stepId;
    const data = (event.data && typeof event.data === "object" ? event.data : event) as Record<string, unknown>;
    const err = (typeof event.error === "string" ? event.error : undefined) ?? (typeof data.error === "string" ? data.error : undefined);
    let kind: NarrativeKind = "muted";
    let title = type || "事件";
    let raw = rawFromData(event.data) ?? rawFromUnknown(event.output);

    if (type === "workflow.run.started" || type === "run.start") {
      kind = "run-start";
      title = runStartTitle(run.workflowName, resolveDynamicMode(run, event));
    } else if (type === "workflow.run.completed" || type === "run.complete") {
      kind = "run-done";
      title = "运行完成";
    } else if (type === "workflow.run.failed" || type === "run.fail") {
      kind = "run-fail";
      title = err ? `运行失败：${err}` : "运行失败";
      raw = err;
    } else if (type === "workflow.step.dispatched" || type === "dispatch.submit") {
      kind = "step-start";
      title = step ? `开始执行 ${step}` : "开始执行步骤";
    } else if (type === "workflow.step.settled" || type === "dispatch.settle") {
      const status = event.status ?? (typeof data.status === "string" ? data.status : undefined);
      const failed = status === "failed" || data.success === false;
      kind = failed ? "step-fail" : "step-done";
      if (failed) title = err ? `${step ?? "步骤"} 失败：${err}` : `${step ?? "步骤"} 失败`;
      else title = step ? `${step} 完成` : "步骤完成";
      raw = raw ?? rawFromUnknown(event.output) ?? err;
    } else if (type === "workflow.gate.requested") {
      kind = "gate";
      title = step ? `等待审批：${step}` : "等待审批";
    } else if (type === "workflow.gate.resolved") {
      kind = "gate";
      const decision = typeof data.decision === "string" ? data.decision : "";
      title = decision ? `审批结果：${decision}` : "审批已决议";
    } else if (type === "workflow.shared.updated") {
      kind = "shared";
      title = "Shared Vision 已更新";
    } else if (isPatchTranscriptType(type)) {
      kind = "patch";
      const rationale = typeof data.rationale === "string" ? data.rationale : undefined;
      const diff = readPatchDiff(data);
      title = patchTitle(rationale, diff);
      const bits = formatDiffBits(diff);
      if (bits.length) raw = bits.join("\n");
    } else if (type === "supervisor.route") {
      kind = "muted";
      const tier = typeof data.tier === "string" ? data.tier : "";
      const via = typeof data.via === "string" ? data.via : "";
      const model = typeof data.model === "string" ? data.model : "";
      const provider = typeof data.provider === "string" ? data.provider : "";
      const cap = typeof data.capability === "string" ? data.capability : "";
      const effort = typeof data.effort === "string" ? data.effort : "";
      const reason = typeof data.reason === "string" ? data.reason : "";
      const routeBits = [tier && `tier=${tier}`, effort && `effort=${effort}`, via && `via=${via}`, provider && `provider=${provider}`, model && `model=${model}`, cap && `cap=${cap}`, reason && `reason=${reason}`]
        .filter(Boolean)
        .join(" ");
      title = routeBits ? `监督路由：${routeBits}` : "监督路由";
      raw = routeBits || undefined;
    } else if (type === "budget.exceeded") {
      kind = "gate";
      title = "预算超限，等待决议（已暂停新派发）";
    } else if (type === "budget.resolved") {
      kind = "gate";
      const decision = typeof data.decision === "string" ? data.decision : "";
      title = /continue|approv|ok|yes|pass|apply/i.test(decision)
        ? "预算门已放行（本次运行不再限预算）"
        : "预算超限，运行已中止";
    } else if (type) {
      title = step ? `${type} · ${step}` : type;
    }

    const entry: NarrativeEntry = {
      id: `${ts}|${type}|${step ?? ""}|${index}`,
      ts,
      kind,
      tone: TONE[kind],
      title,
    };
    if (step) entry.stepId = step;
    if (typeof event.dispatchId === "string") entry.dispatchId = event.dispatchId;
    // model/provider 归因：优先顶层字段（4.2 起派发/LLM 事件），data 内字段兜底（如 supervisor.route）
    const model = typeof event.model === "string" ? event.model
      : typeof data.model === "string" ? data.model : undefined;
    const provider = typeof event.provider === "string" ? event.provider
      : typeof data.provider === "string" ? data.provider : undefined;
    if (model) entry.model = model;
    if (provider) entry.provider = provider;
    if (raw) entry.raw = raw;
    out.push(entry);
  });
  return out;
}

function fromRunView(run: NarrativeRun, gates: readonly WorkflowGateRequest[]): NarrativeEntry[] {
  const out: NarrativeEntry[] = [];
  out.push({
    id: `${run.runId}|start`,
    ts: run.startedAt,
    kind: "run-start",
    tone: "info",
    title: runStartTitle(run.workflowName, resolveDynamicMode(run)),
  });
  let t = run.startedAt + 1;
  for (const id of run.order) {
    const st = run.steps[id];
    if (!st) continue;
    if (st.status === "pending" || st.status === "queued") continue;
    if (st.status === "running") {
      out.push({
        id: `${run.runId}|${id}|start`,
        ts: t++,
        kind: "step-start",
        tone: "info",
        stepId: id,
        title: `正在执行 ${id}`,
      });
      continue;
    }
    out.push({
      id: `${run.runId}|${id}|start`,
      ts: t++,
      kind: "step-start",
      tone: "info",
      stepId: id,
      title: `开始执行 ${id}`,
    });
    const failed = st.status === "failed";
    const superseded = st.status === "superseded";
    const skipped = st.status === "skipped" || st.status === "cancelled";
    out.push({
      id: `${run.runId}|${id}|end`,
      ts: t++,
      kind: failed ? "step-fail" : superseded || skipped ? "muted" : "step-done",
      tone: failed ? "error" : superseded || skipped ? "muted" : "success",
      stepId: id,
      title: failed
        ? st.error
          ? `${id} 失败：${st.error}`
          : `${id} 失败`
        : superseded
          ? `${id} 已退役（supersede）`
          : skipped
            ? `${id} 已跳过`
            : `${id} 完成`,
      ...(st.output || st.error ? { raw: st.output ?? st.error } : {}),
    });
  }
  for (const g of gates.filter((x) => x.runId === run.runId)) {
    out.push({
      id: `${run.runId}|gate|${g.id}`,
      ts: t++,
      kind: "gate",
      tone: "warn",
      stepId: g.stepId,
      title: `等待审批：${g.stepId} — ${g.question}`,
    });
  }
  for (const p of run.patchLog ?? []) {
    const diffBits = formatDiffBits(p.diff);
    out.push({
      id: `${run.runId}|patch|${p.at}`,
      ts: p.at,
      kind: "patch",
      tone: "warn",
      title: patchTitle(p.rationale, p.diff),
      raw: diffBits.length ? diffBits.join("\n") : undefined,
    });
  }
  const vision = typeof run.shared.vision_append === "string" ? run.shared.vision_append.trim() : "";
  if (vision) {
    out.push({
      id: `${run.runId}|shared`,
      ts: t++,
      kind: "shared",
      tone: "muted",
      title: "Shared Vision 已更新",
      raw: vision.length > 800 ? `${vision.slice(0, 800)}…` : vision,
    });
  }
  if (run.status === "completed") {
    out.push({
      id: `${run.runId}|done`,
      ts: t,
      kind: "run-done",
      tone: "success",
      title: "运行完成",
    });
  } else if (run.status === "failed") {
    out.push({
      id: `${run.runId}|fail`,
      ts: t,
      kind: "run-fail",
      tone: "error",
      title: run.error ? `运行失败：${run.error}` : "运行失败",
      raw: run.error,
    });
  }
  return out;
}

export function buildNarrative(input: {
  run: NarrativeRun;
  transcript?: readonly NarrativeTranscriptEvent[];
  gates?: readonly WorkflowGateRequest[];
}): NarrativeEntry[] {
  const fromTr = fromTranscript(input.run, input.transcript ?? []);
  if (fromTr.length === 0) {
    return fromRunView(input.run, input.gates ?? []);
  }

  // transcript ∪ patchLog：有 transcript 时仍并入改图日志，按时间/标题去重
  const seen = new Set<string>();
  const out: NarrativeEntry[] = [];
  for (const e of fromTr) {
    if (e.kind === "patch") seen.add(patchDedupKey(e.title, e.ts));
    out.push(e);
  }
  for (const p of input.run.patchLog ?? []) {
    const title = patchTitle(p.rationale, p.diff);
    const key = patchDedupKey(title, p.at);
    if (seen.has(key)) continue;
    seen.add(key);
    const diffBits = formatDiffBits(p.diff);
    out.push({
      id: `${input.run.runId}|patch|${p.at}`,
      ts: p.at,
      kind: "patch",
      tone: "warn",
      title,
      raw: diffBits.length ? diffBits.join("\n") : undefined,
    });
  }
  out.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  return out;
}

export function elapsedLabel(startedAt: number): string {
  return formatDuration(Math.max(0, Date.now() - startedAt));
}

function fence(text: string): string {
  return ["```", text.replace(/```/g, "'''"), "```"].join("\n");
}

/** 单条执行记录的可复制纯文本（标题 + 原始数据 / 步骤产出）。 */
export function formatNarrativeEntryText(
  entry: NarrativeEntry,
  run?: Pick<NarrativeRun, "steps">,
): string {
  const time = entry.ts ? new Date(entry.ts).toISOString() : "";
  const head = [time, entry.stepId, entry.title].filter(Boolean).join(" · ");
  const parts: string[] = [head];
  if (entry.raw?.trim()) parts.push(entry.raw.trim());
  if (entry.stepId && run?.steps[entry.stepId]) {
    const step = run.steps[entry.stepId]!;
    if (step.error?.trim() && step.error !== entry.raw) parts.push(`错误：${step.error.trim()}`);
    if (step.output?.trim() && step.output !== entry.raw) parts.push(step.output.trim());
  }
  return parts.join("\n\n");
}

/** 整段执行解释的可复制纯文本。 */
export function formatNarrativePlainText(input: {
  run: Pick<NarrativeRun, "runId" | "workflowName" | "status" | "error" | "steps">;
  entries: readonly NarrativeEntry[];
}): string {
  const header = [
    `工作流运行：${input.run.workflowName ?? input.run.runId}`,
    `Run：${input.run.runId}`,
    `状态：${input.run.status}`,
  ];
  if (input.run.error) header.push(`错误：${input.run.error}`);
  const body = input.entries.map((e) => formatNarrativeEntryText(e, input.run)).join("\n\n---\n\n");
  return `${header.join("\n")}\n\n${body}`;
}

/** 把用户勾选的执行解释条目格式化为诊断 Markdown。 */
export function formatNarrativeAsDiagnostic(input: {
  run: Pick<NarrativeRun, "runId" | "workflowName" | "status" | "error" | "steps">;
  entries: readonly NarrativeEntry[];
}): string {
  const lines: string[] = [
    `# 选用的执行记录 — ${input.run.workflowName ?? input.run.runId}`,
    "",
    `- Run：${input.run.runId}`,
    `- 状态：${input.run.status}`,
  ];
  if (input.run.error) lines.push(`- 错误：${input.run.error}`);
  lines.push("", "以下条目由用户从节点执行记录中挑选，作为诊断信息来源。", "");
  const seenSteps = new Set<string>();
  for (const entry of input.entries) {
    const time = entry.ts ? new Date(entry.ts).toISOString() : "";
    lines.push(`## ${time} · ${entry.stepId ?? "run"} · ${entry.title}`, "");
    if (entry.raw) {
      lines.push(fence(entry.raw), "");
    }
    if (entry.stepId && !seenSteps.has(entry.stepId)) {
      seenSteps.add(entry.stepId);
      const step = input.run.steps[entry.stepId];
      if (step?.error) lines.push(`- 步骤错误：`, fence(step.error), "");
      if (step?.output) {
        const out = step.output.length > 2000 ? `${step.output.slice(0, 2000)}…` : step.output;
        lines.push(`- 步骤产出：`, fence(out), "");
      }
    }
  }
  return lines.join("\n");
}
