/**
 * 编辑时动态校验：本地引擎 validateWorkflow + 可选 AWF 平台结果合并。
 */
import * as YAML from "yaml";
import { validateWorkflow } from "../../resources/workflow-engine/engine/models.js";
import { extractConceptualSteps } from "../shared/workflow-cdm";
import { edgeKey } from "../shared/workflow-canvas";
import { localizeEngineIssue } from "../shared/workflow-engine-messages";
import type { ReasonPart } from "../shared/route-suggest";

export interface LiveValidationIssue {
  path: string;
  message: string;
  /** 可本地化诊断；UI 优先 renderReasonParts */
  messageParts?: ReasonPart[];
  severity: "error" | "warning";
  stepId?: string;
  /** 依赖边 source→target */
  edge?: { from: string; to: string };
}

export interface LiveValidation {
  ok: boolean;
  parseError?: string;
  issues: LiveValidationIssue[];
  stepErrorIds: string[];
  edgeErrorKeys: string[];
}

export function stepIdFromValidatePath(path: string): string | undefined {
  const m = path.match(/^spec\.steps\.([A-Za-z0-9_-]+)(?:\.|$)/);
  return m?.[1];
}

function missingDepFromMessage(message: string): string | undefined {
  const m = message.match(/Dependency "([^"]+)" not found/i);
  return m?.[1];
}

export function annotateIssue(raw: {
  path: string;
  message: string;
  severity?: string;
  code?: string;
}): LiveValidationIssue {
  const severity: "error" | "warning" = raw.severity === "warning" ? "warning" : "error";
  const stepId = stepIdFromValidatePath(raw.path);
  // 依赖边仍从引擎英文原文解析（映射后 message 已是中文）
  const missing = missingDepFromMessage(raw.message);
  const edge = stepId && missing ? { from: missing, to: stepId } : undefined;
  // VAS 自产中文键（YAML 为空等）不经引擎映射
  const looksChinese = /[\u4e00-\u9fff]/.test(raw.message);
  if (looksChinese) {
    return { path: raw.path, message: raw.message, severity, stepId, edge };
  }
  const loc = localizeEngineIssue(raw);
  return {
    path: raw.path,
    message: loc.message,
    messageParts: loc.messageParts,
    severity,
    stepId,
    edge,
  };
}

export function issuesFromEngineErrors(
  errors: readonly { path: string; message: string; severity?: string; code?: string }[],
): LiveValidationIssue[] {
  return errors.map(annotateIssue);
}

/** 解析 AWF POST /api/workflows/validate 的常见 JSON 形态。 */
export function issuesFromAwfValidateJson(json: unknown): LiveValidationIssue[] {
  if (!json || typeof json !== "object") return [];
  const rec = json as Record<string, unknown>;
  const buckets: unknown[] = [];
  if (Array.isArray(rec.errors)) buckets.push(...rec.errors);
  const detail = rec.detail;
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    const d = detail as Record<string, unknown>;
    if (Array.isArray(d.errors)) buckets.push(...d.errors);
  }
  if (Array.isArray(detail)) buckets.push(...detail);
  const out: LiveValidationIssue[] = [];
  for (const item of buckets) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const path = typeof e.path === "string" ? e.path : ".";
    const message =
      typeof e.message === "string" ? e.message : typeof e.msg === "string" ? e.msg : "";
    if (!message) continue;
    const severity = e.severity === "warning" || e.severity === "error" ? e.severity : "error";
    out.push(annotateIssue({ path, message, severity }));
  }
  return out;
}

function indexIssues(issues: LiveValidationIssue[]): Pick<LiveValidation, "ok" | "issues" | "stepErrorIds" | "edgeErrorKeys"> {
  const hard = issues.filter((i) => i.severity === "error");
  const stepErrorIds = [...new Set(hard.map((i) => i.stepId).filter((id): id is string => Boolean(id)))];
  const edgeErrorKeys = [
    ...new Set(hard.filter((i) => i.edge).map((i) => edgeKey(i.edge!.from, i.edge!.to))),
  ];
  return { ok: hard.length === 0, issues, stepErrorIds, edgeErrorKeys };
}

export function validateWorkflowYamlLive(yaml: string): LiveValidation {
  const trimmed = yaml.trim();
  if (!trimmed) {
    return {
      ok: false,
      parseError: "YAML 为空",
      issues: [{ path: ".", message: "YAML 为空", severity: "error" }],
      stepErrorIds: [],
      edgeErrorKeys: [],
    };
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(yaml);
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    return {
      ok: false,
      parseError: message,
      issues: [{ path: ".", message, severity: "error" }],
      stepErrorIds: [],
      edgeErrorKeys: [],
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      parseError: "根节点必须是对象",
      issues: [{ path: ".", message: "根节点必须是对象", severity: "error" }],
      stepErrorIds: [],
      edgeErrorKeys: [],
    };
  }
  try {
    const result = validateWorkflow(parsed);
    const issues = issuesFromEngineErrors(result.errors ?? []);
    return { parseError: undefined, ...indexIssues(issues) };
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    const steps = extractConceptualSteps(parsed);
    return {
      ok: false,
      parseError: message,
      issues: [{ path: ".", message, severity: "error" }],
      stepErrorIds: steps.map((s) => s.id),
      edgeErrorKeys: [],
    };
  }
}

export function mergeLiveValidation(local: LiveValidation, awfIssues: LiveValidationIssue[]): LiveValidation {
  const seen = new Set(local.issues.map((i) => `${i.path}\0${i.message}`));
  const extra = awfIssues.filter((i) => !seen.has(`${i.path}\0${i.message}`));
  return { parseError: local.parseError, ...indexIssues([...local.issues, ...extra]) };
}
