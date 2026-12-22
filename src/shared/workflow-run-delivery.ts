/**
 * 工作流「交付结果」选取：优先 conclude/report/汇总类步骤输出，供 Run 卡片末尾高亮展示。
 * 模板若显式增加汇总节点（如 conclude-report）体验最佳；无匹配时回落末条长输出。
 */

export interface DeliveryStepView {
  stepId: string;
  stepType?: string;
  status?: string;
  output?: string;
  title?: string;
  unifyOutput?: boolean;
}

export interface WorkflowDelivery {
  stepId: string;
  title: string;
  /** 展示用正文（已做轻度清洗） */
  text: string;
  /** 若输出含 JSON 摘要则抽出（不含 LLM 包装字段） */
  jsonSummary?: unknown;
  /** 步骤输出包装里的物理路由，仅作元数据 */
  modelRoute?: string;
  /** 交付步骤打开了输出痕迹优化时，报告不附模型路由 */
  unifyOutput?: boolean;
}

const DELIVERY_ID_RE =
  /(conclude|summar|synth|report|deliver|final|consensus|汇编|汇总|结论|报告|交付|合成)/i;
const SKIP_ID_RE = /(fact.?check|verify|intake|data-plan|collect|gate|release|heal|supervisor)/i;

/** LLM 步骤输出包装键：不是业务「结构化摘要」。 */
const OUTPUT_ENVELOPE_KEYS = new Set([
  "text",
  "markdown",
  "content",
  "output",
  "modelRoute",
  "model",
  "usage",
  "tokens",
  "raw",
]);

function looksLikeSerializedJson(s: string): boolean {
  const t = s.trim();
  return t.startsWith("{") || t.startsWith("[");
}

function parseLeadingJson(raw: string): { json?: unknown; rest: string } | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  if (trimmed.startsWith("{")) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          const jsonPart = trimmed.slice(0, i + 1);
          try {
            return { json: JSON.parse(jsonPart), rest: trimmed.slice(i + 1).trim() };
          } catch {
            return null;
          }
        }
      }
    }
  }
  try {
    return { json: JSON.parse(trimmed), rest: "" };
  } catch {
    return null;
  }
}

function envelopeMarkdown(rec: Record<string, unknown>): string | undefined {
  for (const key of ["text", "markdown", "content", "output"] as const) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

function unwrapEnvelope(json: unknown): {
  json?: unknown;
  markdown?: string;
  modelRoute?: string;
} {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    return { json };
  }
  const rec = json as Record<string, unknown>;
  const modelRoute =
    typeof rec.modelRoute === "string"
      ? rec.modelRoute
      : typeof rec.model === "string"
        ? rec.model
        : undefined;
  const markdown = envelopeMarkdown(rec);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (!OUTPUT_ENVELOPE_KEYS.has(k)) extra[k] = v;
  }
  const jsonOut = Object.keys(extra).length > 0 ? extra : undefined;
  return { json: jsonOut, markdown, modelRoute };
}

function uniqueJoin(parts: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const t = p.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out.join("\n\n");
}

function trySplitJsonAndMarkdown(raw: string): {
  json?: unknown;
  rest: string;
  modelRoute?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { rest: "" };

  const markdownParts: string[] = [];
  let jsonSummary: unknown;
  let modelRoute: string | undefined;
  let remaining = trimmed;

  while (looksLikeSerializedJson(remaining)) {
    const split = parseLeadingJson(remaining);
    if (!split?.json) break;
    const u = unwrapEnvelope(split.json);
    if (u.modelRoute && !modelRoute) modelRoute = u.modelRoute;
    if (u.markdown) markdownParts.push(u.markdown);
    if (u.json != null) {
      if (
        jsonSummary &&
        typeof jsonSummary === "object" &&
        !Array.isArray(jsonSummary) &&
        typeof u.json === "object" &&
        !Array.isArray(u.json)
      ) {
        jsonSummary = { ...(jsonSummary as Record<string, unknown>), ...(u.json as Record<string, unknown>) };
      } else if (jsonSummary == null) {
        jsonSummary = u.json;
      }
    }
    remaining = split.rest;
    if (!remaining) break;
    // 后续仍是同一包装 JSON 时继续拆，避免正文里再贴一份
  }

  let rest = uniqueJoin(markdownParts);
  if (!rest) {
    rest = remaining;
  } else if (remaining && !looksLikeSerializedJson(remaining) && !rest.includes(remaining.slice(0, 80))) {
    rest = uniqueJoin([rest, remaining]);
  }
  return { json: jsonSummary, rest, modelRoute };
}

function scoreDeliveryStep(id: string, step: DeliveryStepView): number {
  if (step.status && step.status !== "succeeded") return -1;
  const out = typeof step.output === "string" ? step.output.trim() : "";
  if (out.length < 40) return -1;
  if (SKIP_ID_RE.test(id)) return -1;
  let score = Math.min(out.length / 200, 8);
  if (DELIVERY_ID_RE.test(id) || (step.title && DELIVERY_ID_RE.test(step.title))) score += 20;
  if (step.stepType === "llm" || step.stepType === "task") score += 2;
  return score;
}

/** 选取最适合作为「交付结果」的步骤；无合适候选返回 null。 */
export function pickDeliveryStep(
  order: string[],
  steps: Record<string, DeliveryStepView>,
): { stepId: string; step: DeliveryStepView; score: number } | null {
  let best: { stepId: string; step: DeliveryStepView; score: number } | null = null;
  for (const id of order) {
    const step = steps[id];
    if (!step) continue;
    const score = scoreDeliveryStep(id, step);
    if (score < 0) continue;
    if (!best || score >= best.score) best = { stepId: id, step, score };
  }
  return best;
}

export function buildWorkflowDelivery(input: {
  order: string[];
  steps: Record<string, DeliveryStepView>;
  workflowName?: string;
}): WorkflowDelivery | null {
  const hit = pickDeliveryStep(input.order, input.steps);
  if (!hit) return null;
  const raw = hit.step.output!.trim();
  const { json, rest, modelRoute } = trySplitJsonAndMarkdown(raw);
  const title =
    hit.step.title?.trim() ||
    (DELIVERY_ID_RE.test(hit.stepId) ? hit.stepId : "交付结果");
  return {
    stepId: hit.stepId,
    title,
    text: rest.slice(0, 12_000),
    jsonSummary: json,
    ...(hit.step.unifyOutput ? { unifyOutput: true } : modelRoute ? { modelRoute } : {}),
  };
}

/** 分析 / 问题类工作流：完成后应落盘 Markdown 报告。 */
const ANALYSIS_NAME_RE =
  /(analysis|question|review|report|diagnose|research|qa|分析|审查|研报|诊断|问题)/i;

export function shouldExportWorkflowAnalysisReport(input: {
  workflowName?: string;
  order: string[];
  steps: Record<string, DeliveryStepView>;
  status: string;
}): boolean {
  if (input.status !== "completed" && input.status !== "failed") return false;
  if (input.workflowName && ANALYSIS_NAME_RE.test(input.workflowName)) return true;
  const delivery = buildWorkflowDelivery(input);
  if (!delivery) return false;
  return DELIVERY_ID_RE.test(delivery.stepId) || DELIVERY_ID_RE.test(delivery.title);
}

/** 笔记文件名（对齐 notes.ts SAFE_NOTE_NAME）。 */
export function workflowAnalysisReportNoteName(workflowName: string | undefined, runId: string): string {
  const slug =
    (workflowName || "workflow")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "workflow";
  const short = runId.replace(/[^A-Za-z0-9_-]/g, "").slice(-16) || "run";
  let name = `wf-${slug}-${short}.md`;
  if (name.length > 83) name = `${name.slice(0, 79)}.md`;
  return name;
}

/** 将交付结果格式化为可打开的 Markdown 报告。 */
export function formatWorkflowDeliveryMarkdown(input: {
  workflowName?: string;
  runId: string;
  problem?: string;
  delivery: WorkflowDelivery;
  status: string;
}): string {
  const title = input.workflowName?.trim() || "工作流分析";
  const lines: string[] = [
    `# ${title}`,
    "",
    `- Run: \`${input.runId}\``,
    `- 状态: ${input.status}`,
  ];
  if (input.problem?.trim()) lines.push(`- 问题: ${input.problem.trim()}`);
  if (!input.delivery.unifyOutput && input.delivery.modelRoute?.trim()) {
    lines.push(`- 模型: \`${input.delivery.modelRoute.trim()}\``);
  }
  lines.push("", `## ${input.delivery.title}`, "");
  const body = input.delivery.text.trim();
  if (body) lines.push(body, "");
  if (input.delivery.jsonSummary != null) {
    lines.push(
      "### 结构化摘要",
      "",
      "```json",
      JSON.stringify(input.delivery.jsonSummary, null, 2),
      "```",
      "",
    );
  }
  return lines.join("\n");
}

/** 从交付 JSON / 问题文案生成 Gemini 风格下一问（启发式，不调模型）。 */
export function buildWorkflowFollowUps(input: {
  problem?: string;
  delivery?: WorkflowDelivery | null;
  workflowName?: string;
  status?: string;
}): string[] {
  const out: string[] = [];
  const push = (s: string): void => {
    const t = s.trim();
    if (!t || out.includes(t) || out.length >= 4) return;
    out.push(t);
  };

  const json = input.delivery?.jsonSummary;
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const rec = json as Record<string, unknown>;
    const open = rec.open_questions ?? rec.openQuestions ?? rec.clarifying_questions;
    if (Array.isArray(open)) {
      for (const q of open) {
        if (typeof q === "string") push(q);
        else if (q && typeof q === "object" && typeof (q as { text?: string }).text === "string") {
          push((q as { text: string }).text);
        }
      }
    }
  }

  const problem = input.problem?.trim();
  if (problem) {
    push(`基于上轮交付结论，把「${problem.slice(0, 36)}${problem.length > 36 ? "…" : ""}」改写成一页业务摘要`);
    push("基于上轮交付结论，列出还需补充的数据或假设");
    push("基于上轮交付结论，指出置信度最低的三条判断，并说明如何验证");
  } else {
    push("基于上轮交付结论，用更短的篇幅重述核心结论与前提条件");
    push("基于上轮交付结论，指出置信度最低的三条判断，并说明如何验证");
  }

  if (input.status === "failed") {
    push("根据本次失败原因，给出最小修复方案并重跑");
  } else {
    push("基于上轮交付结论，设计下一轮可执行的验证或回测步骤");
  }

  return out.slice(0, 3);
}

const FOLLOWUP_CTX_JSON_MAX = 4_000;
const FOLLOWUP_CTX_TEXT_MAX = 6_000;

/** 推断跟进单步应使用的 capability（供能力→模型绑定选模）。 */
export function inferWorkflowFollowUpCapability(input: {
  workflowName?: string;
  order: string[];
  steps: Record<string, { capability?: string; role?: string }>;
  deliveryStepId?: string;
}): string {
  const fromDelivery = input.deliveryStepId
    ? input.steps[input.deliveryStepId]?.capability?.trim()
    : undefined;
  if (fromDelivery) return fromDelivery;
  for (let i = input.order.length - 1; i >= 0; i--) {
    const cap = input.steps[input.order[i]!]?.capability?.trim();
    if (cap) return cap;
  }
  if (input.workflowName && ANALYSIS_NAME_RE.test(input.workflowName)) return "analysis";
  return "analysis";
}

/** 单步 adhoc YAML：仅声明 capability，由本机能力→模型绑定解析路由。 */
export function buildWorkflowFollowUpYaml(capability: string): string {
  const cap = capability.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "analysis";
  return [
    "apiVersion: workflow-wise/v1",
    "kind: Workflow",
    "metadata:",
    `  name: follow-up-${cap}`,
    "  title: 工作流跟进作答",
    "  labels:",
    '    vas-follow-up: "on"',
    "spec:",
    "  steps:",
    "    - id: follow-up-answer",
    "      type: llm",
    `      capability: ${cap}`,
    "      title: 跟进作答",
    "      prompt: |",
    "        请基于下方上下文中的上轮工作流交付结论，回答用户的跟进问题。",
    "        不要声称缺少文档、报告或分析结果。",
    "",
    "        $QUESTION",
    "",
  ].join("\n");
}

/**
 * 把「下一问」与上轮交付结果绑在一起，避免跟进回合声称没有结论/报告。
 * 芯片展示仍用短问题；写入作曲器时用本函数展开。
 */
export function composeWorkflowFollowUpPrompt(input: {
  question: string;
  reportPath?: string;
  delivery?: WorkflowDelivery | null;
  workflowName?: string;
  problem?: string;
}): string {
  const question = input.question.trim();
  if (!question) return "";
  const hasCtx = Boolean(input.reportPath || input.delivery || input.problem?.trim());
  if (!hasCtx) return question;

  const parts: string[] = [
    question,
    "",
    "---",
    "【上下文：上轮工作流已产出结论。请直接基于下列材料作答，不要声称缺少文档/报告/分析结果。】",
  ];
  if (input.workflowName?.trim()) {
    parts.push(`工作流：${input.workflowName.trim()}`);
  }
  if (input.problem?.trim()) {
    parts.push(`原问题：${input.problem.trim()}`);
  }
  if (input.reportPath?.trim()) {
    parts.push(
      `分析报告路径：\`${input.reportPath.trim()}\`（若需全文可先读取该文件；下方已附摘要与正文片段）`,
    );
  }
  const delivery = input.delivery;
  if (delivery) {
    if (delivery.jsonSummary != null) {
      let jsonText: string;
      try {
        jsonText = JSON.stringify(delivery.jsonSummary, null, 2);
      } catch {
        jsonText = String(delivery.jsonSummary);
      }
      if (jsonText.length > FOLLOWUP_CTX_JSON_MAX) {
        jsonText = `${jsonText.slice(0, FOLLOWUP_CTX_JSON_MAX)}\n…`;
      }
      parts.push("", "### 结构化摘要", "", "```json", jsonText, "```");
    }
    const body = delivery.text.trim();
    if (body) {
      const clipped =
        body.length > FOLLOWUP_CTX_TEXT_MAX ? `${body.slice(0, FOLLOWUP_CTX_TEXT_MAX)}\n…` : body;
      parts.push("", `### ${delivery.title || "交付结果"}`, "", clipped);
    }
  }
  parts.push("");
  return parts.join("\n");
}
