/**
 * 工作流 Run 诊断报告（从 dsh-desktop 迁入，适配 VAS run/transcript 形状）。
 * Markdown 同时作为「诊断报告」导出与 AI 诊断的上下文块。
 */

import type { WorkflowGateRequest, WorkflowRunStatus, WorkflowStepStatus } from "./protocol";

export interface DiagnosticStep {
  stepId: string;
  stepType?: string;
  status: WorkflowStepStatus | string;
  error?: string;
  output?: string;
  title?: string;
  deps?: string[];
}

export interface DiagnosticRun {
  runId: string;
  workflowName?: string;
  status: WorkflowRunStatus | string;
  maxConcurrency?: number;
  error?: string;
  steps: Record<string, DiagnosticStep>;
  order: string[];
  shared: Record<string, unknown>;
  startedAt: number;
  params?: Record<string, unknown>;
}

export interface DiagnosticTranscriptEvent {
  type?: string;
  ts?: number | string;
  stepId?: string;
  /** 归因：单次派发 id（旧记录可能缺失） */
  dispatchId?: string;
  /** 归因：派发时解析出的模型 / 提供方（不可得则缺省） */
  model?: string;
  provider?: string;
  status?: string;
  error?: string;
  data?: unknown;
}

export interface RunDiagnosticOptions {
  maxOutputCharsPerStep?: number;
  includeFullOutputs?: boolean;
  generatedAt?: string;
}

const DEFAULT_MAX_OUTPUT_CHARS = 2000;

export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_m, key: string) => String(vars[key] ?? `{${key}}`));
}

export function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}…`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${m}m ${rem.toFixed(0)}s`;
}

function cell(value: string | number | undefined | null): string {
  if (value === undefined || value === null || value === "") return "—";
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function codeBlock(text: string): string {
  const safe = text.replace(/```/g, "'''");
  return ["```", safe, "```"].join("\n");
}

function statusText(status: string): string {
  switch (status) {
    case "completed":
    case "succeeded":
      return "已完成";
    case "running":
      return "运行中";
    case "failed":
      return "失败";
    case "pending":
    case "queued":
      return "待运行";
    case "skipped":
    case "cancelled":
      return "已跳过";
    case "awaiting_gate":
      return "等待审批";
    case "awaiting_input":
      return "等待输入";
    default:
      return status;
  }
}

function paramLine(params: Record<string, unknown> | undefined): string {
  if (!params) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const rendered = typeof value === "string" ? value : JSON.stringify(value);
    parts.push(`${key}=${truncateText(rendered, 240)}`);
  }
  return parts.join("\n");
}

export function orderedSteps(run: DiagnosticRun): DiagnosticStep[] {
  const seen = new Set<string>();
  const out: DiagnosticStep[] = [];
  for (const id of run.order) {
    const step = run.steps[id];
    if (!step) continue;
    seen.add(id);
    out.push(step);
  }
  for (const id of Object.keys(run.steps)) {
    if (seen.has(id)) continue;
    out.push(run.steps[id]!);
  }
  return out;
}

/** 需要重点看的步骤：失败、有错误、仍未完成。 */
export function interestingSteps(steps: readonly DiagnosticStep[]): DiagnosticStep[] {
  return steps.filter((step) => {
    if (step.status === "failed" || step.status === "cancelled") return true;
    if (step.error) return true;
    return false;
  });
}

export function buildAdviceHints(steps: readonly DiagnosticStep[]): string[] {
  const hints: string[] = [];
  const firstFailed = steps.find((step) => step.status === "failed" || step.status === "cancelled");
  if (firstFailed) hints.push(`首个失败步骤：${firstFailed.stepId}`);
  const timeoutSteps = steps.filter((step) => {
    const errors = (step.error ?? "").toLowerCase();
    return errors.includes("timeout") || errors.includes("etimedout") || errors.includes("timed out") || errors.includes("超时");
  });
  if (timeoutSteps.length > 0) {
    hints.push(`疑似超时：${timeoutSteps.map((s) => s.stepId).join(", ")}`);
  }
  const pending = steps.filter((step) => step.status === "pending" || step.status === "queued" || step.status === "running");
  if (pending.length > 0) {
    hints.push(`${pending.length} 个步骤未完成：${pending.map((s) => s.stepId).join(", ")}`);
  }
  if (hints.length === 0) hints.push("未发现明显失败或异常。");
  return hints;
}

export function parseTranscriptEvents(lines: readonly { parsed?: unknown; raw: string }[]): DiagnosticTranscriptEvent[] {
  const events: DiagnosticTranscriptEvent[] = [];
  for (const line of lines) {
    const p = line.parsed;
    if (p && typeof p === "object" && !Array.isArray(p)) {
      const o = p as Record<string, unknown>;
      events.push({
        type: typeof o.type === "string" ? o.type : undefined,
        ts: typeof o.ts === "number" || typeof o.ts === "string" ? (o.ts as number | string) : undefined,
        stepId: typeof o.stepId === "string" ? o.stepId : undefined,
        dispatchId: typeof o.dispatchId === "string" ? o.dispatchId : undefined,
        model: typeof o.model === "string" ? o.model : undefined,
        provider: typeof o.provider === "string" ? o.provider : undefined,
        status: typeof o.status === "string" ? o.status : undefined,
        error: typeof o.error === "string" ? o.error : undefined,
        data: o.data,
      });
      continue;
    }
    events.push({ type: "raw" });
  }
  return events;
}

function timelineLines(events: readonly DiagnosticTranscriptEvent[]): string[] {
  if (events.length === 0) return ["- 无执行事件"];
  return events.map((entry) => {
    const ts = entry.ts
      ? `\`${typeof entry.ts === "number" ? new Date(entry.ts).toISOString() : entry.ts}\``
      : "—";
    const step = entry.stepId ? ` **${entry.stepId}**` : "";
    const title = entry.type ?? "event";
    const extra = entry.error ? `\n${codeBlock(entry.error)}` : "";
    return `- ${ts}${step} — ${title}${extra}`;
  });
}

export function buildRunDiagnosticMarkdown(input: {
  run: DiagnosticRun;
  transcript: readonly DiagnosticTranscriptEvent[];
  gates?: readonly WorkflowGateRequest[];
  options?: RunDiagnosticOptions;
}): string {
  const { run, transcript } = input;
  const options = input.options ?? {};
  const maxOutputChars = options.includeFullOutputs
    ? Number.MAX_SAFE_INTEGER
    : (options.maxOutputCharsPerStep ?? DEFAULT_MAX_OUTPUT_CHARS);
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const steps = orderedSteps(run);
  const done = steps.filter((s) => s.status === "succeeded" || s.status === "skipped" || s.status === "cancelled").length;
  const elapsed = Date.now() - run.startedAt;
  const gates = (input.gates ?? []).filter((g) => g.runId === run.runId);

  const out: string[] = [];
  out.push(`# 运行诊断报告 — ${run.workflowName ?? "（未命名）"} · ${run.runId}`);
  out.push("");
  out.push(`> 生成时间: ${generatedAt}`);
  out.push("");

  out.push("## 概览");
  out.push("");
  out.push(`- 状态：${statusText(String(run.status))}`);
  out.push(`- 步骤：${done}/${steps.length} 完成`);
  out.push(`- 已运行：${formatDuration(elapsed)}`);
  if (run.maxConcurrency != null) out.push(`- 并发上限：${run.maxConcurrency}`);
  if (run.error) out.push(`- 错误：${run.error}`);
  const params = paramLine(run.params);
  if (params) {
    out.push("- 运行参数：");
    out.push(codeBlock(params));
  }
  const vision = typeof run.shared.vision_append === "string" ? run.shared.vision_append.trim() : "";
  if (vision) {
    out.push("- Shared Vision：");
    out.push(codeBlock(truncateText(vision, 1500)));
  }
  out.push("");

  out.push("## 步骤诊断");
  out.push("");
  out.push("| 步骤 | 类型 | 状态 | 依赖 | 错误 |");
  out.push("| --- | --- | --- | --- | --- |");
  for (const step of steps) {
    out.push(
      `| ${cell(step.stepId)} | ${cell(step.stepType ?? step.title)} | ${cell(statusText(String(step.status)))} | ${cell((step.deps ?? []).join(", "))} | ${cell(step.error)} |`,
    );
  }
  out.push("");

  const focus = interestingSteps(steps);
  out.push("## 失败与重试");
  out.push("");
  if (focus.length === 0) {
    out.push("无");
  } else {
    for (const step of focus) {
      out.push(`### ${step.stepId}`);
      out.push("");
      out.push(`- 状态：${statusText(String(step.status))}`);
      if (step.error) out.push(`- 错误：\n${codeBlock(truncateText(step.error, maxOutputChars))}`);
      if (step.output) out.push(`- 产出：\n${codeBlock(truncateText(step.output, maxOutputChars))}`);
      out.push("");
    }
  }

  out.push("## 执行时间线");
  out.push("");
  out.push(...timelineLines(transcript));
  out.push("");

  out.push("## 待审批门禁");
  out.push("");
  if (gates.length === 0) {
    out.push("无");
  } else {
    for (const g of gates) {
      out.push(`- **${g.stepId}**（${g.id}）：${g.question}`);
    }
  }
  out.push("");

  out.push("## 定位与建议");
  out.push("");
  for (const hint of buildAdviceHints(steps)) out.push(`- ${hint}`);
  out.push("");
  out.push("请输出修复/优化后的完整工作流 YAML（保持 metadata.uid 与 name，step id 尽量稳定）。");
  out.push("");
  return out.join("\n");
}

export function buildDiagnosisPrompt(input: {
  workflowName: string;
  runId: string;
  diagnosticMarkdown: string;
}): string {
  const lead = `你是工作流诊断与修复助手。以下是工作流 ${input.workflowName} 的一次运行（run ${input.runId}）的诊断报告。请先定位根因，再给出修复或优化后的**完整工作流 YAML**。要求：保持 metadata.uid 与 metadata.name 不变；step id 尽量稳定（避免破坏历史运行记录关联）；只调整必要的 deps/提示词/失败策略/超时/重试；不要引入本机不存在的模型。`;
  return `${lead}\n\n${input.diagnosticMarkdown}`;
}

/** 把诊断生成的 YAML 钉回当前工作流的 uid/name，避免另存为新文件。 */
export function withWorkflowIdentity(
  yaml: string,
  identity: { uid?: string; name: string },
): string {
  let next = yaml;
  if (identity.uid) {
    if (/^(\s*)uid:\s*.+$/m.test(next)) {
      next = next.replace(/^(\s*)uid:\s*.+$/m, `$1uid: ${JSON.stringify(identity.uid)}`);
    } else if (/^metadata:\s*$/m.test(next)) {
      next = next.replace(/^metadata:\s*$/m, `metadata:\n  uid: ${JSON.stringify(identity.uid)}`);
    }
  }
  if (/^(\s*)name:\s*.+$/m.test(next)) {
    next = next.replace(/^(\s*)name:\s*.+$/m, `$1name: ${JSON.stringify(identity.name)}`);
  } else if (/^metadata:\s*$/m.test(next)) {
    next = next.replace(/^metadata:\s*$/m, `metadata:\n  name: ${JSON.stringify(identity.name)}`);
  }
  return next;
}

export function workflowNameFromYaml(yaml: string): string | undefined {
  const m = yaml.match(/^\s*name:\s*(.+)\s*$/m);
  if (!m) return undefined;
  const raw = m[1]!.trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1);
  }
  return raw;
}
