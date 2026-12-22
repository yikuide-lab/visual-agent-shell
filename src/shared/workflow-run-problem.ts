/**
 * 设计器 / 库「运行」前：是否需要用户提供问题（$PROBLEM 等占位）。
 */

import {
  workflowDocumentSlots,
  type WorkflowDocSlot,
} from "./workflow-attachments";

const PROBLEM_PLACEHOLDER_RE =
  /\$\{?(?:PROBLEM|PROMPT|QUESTION|problem|prompt|question)\}?\b|\{\{\s*(?:PROBLEM|PROMPT|QUESTION|problem|prompt|question)\s*\}\}/;

/** YAML 正文是否引用需启动时注入的问题/提示词占位符。 */
export function workflowNeedsRunProblem(yaml: string): boolean {
  return PROBLEM_PLACEHOLDER_RE.test(yaml);
}

const PROMPT_PARAM_KEYS = [
  "prompt",
  "problem",
  "QUESTION",
  "question",
  "PROMPT",
  "PROBLEM",
] as const;

/** 从启动参数中解析应注入 / 展示的「问题」文案。 */
export function resolveWorkflowUserPrompt(
  prompt?: string,
  params?: Record<string, unknown>,
): string {
  const direct = typeof prompt === "string" ? prompt.trim() : "";
  if (direct) return direct;
  if (!params) return "";
  for (const key of PROMPT_PARAM_KEYS) {
    const v = params[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export type WorkflowLaunchInputGate = {
  /** YAML 含 $PROBLEM 等占位 */
  needsProblem: boolean;
  /** 文档槽（附件） */
  slots: WorkflowDocSlot[];
  /** 缺用户问题且（需要问题或需要文档槽）→ 应拦截启动 */
  blocked: boolean;
};

/**
 * 统一启动前输入闸门：无 prompt/problem 且 YAML 需要问题或文档槽时 blocked。
 * 已有 prompt 时放行（附件可由 Composer 等另行提供）。
 */
export function workflowLaunchInputGate(
  yaml: string,
  opts?: { prompt?: string; params?: Record<string, unknown> },
): WorkflowLaunchInputGate {
  const needsProblem = workflowNeedsRunProblem(yaml);
  const slots = workflowDocumentSlots(yaml);
  const hasPrompt = Boolean(resolveWorkflowUserPrompt(opts?.prompt, opts?.params));
  return {
    needsProblem,
    slots,
    blocked: (needsProblem || slots.length > 0) && !hasPrompt,
  };
}
