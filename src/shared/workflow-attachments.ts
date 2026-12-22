/**
 * 工作流启动附件：仅当 llm / task / script / doc_edit 的提示或 inputs 引用文档类参数时才收集。
 * 收集结果写入同名 params，供 $DOCUMENTS / {{dataset}} 等替换。
 */
import * as YAML from "yaml";

const CONSUMER_TYPES = new Set(["llm", "task", "script", "doc_edit"]);

/** 小写规范名。大小写变体在替换根里都会写入。 */
const DOC_PARAMS = [
  "documents",
  "document",
  "dataset",
  "artifacts",
  "context",
  "files",
  "attachments",
] as const;

const DOC_PARAM_SET = new Set<string>(DOC_PARAMS);

export interface WorkflowDocSlot {
  stepId: string;
  stepType: string;
  params: string[];
}

export interface WorkflowAttachmentFile {
  path: string;
  content: string;
}

function canonicalDocParam(raw: string): string | undefined {
  const key = raw.trim().toLowerCase();
  return DOC_PARAM_SET.has(key) ? key : undefined;
}

function mentionedDocParams(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\$\{?([A-Za-z_][\w]*)\}?/g)) {
    const canon = canonicalDocParam(match[1] ?? "");
    if (canon) found.add(canon);
  }
  for (const match of text.matchAll(/\{\{\s*([A-Za-z_][\w]*)\s*\}\}/g)) {
    const canon = canonicalDocParam(match[1] ?? "");
    if (canon) found.add(canon);
  }
  return [...found];
}

/** 扫描 YAML。解析失败或没有文档型节点时返回空数组。 */
export function workflowDocumentSlots(yaml: string): WorkflowDocSlot[] {
  if (!yaml.trim()) return [];
  let parsed: unknown;
  try {
    parsed = YAML.parse(yaml);
  } catch {
    return [];
  }
  const steps = (parsed as { spec?: { steps?: unknown } } | null)?.spec?.steps;
  if (!Array.isArray(steps)) return [];
  const out: WorkflowDocSlot[] = [];
  for (const raw of steps) {
    if (!raw || typeof raw !== "object") continue;
    const step = raw as Record<string, unknown>;
    const stepType = typeof step.type === "string" ? step.type : "task";
    if (!CONSUMER_TYPES.has(stepType)) continue;
    const stepId = typeof step.id === "string" ? step.id.trim() : "";
    if (!stepId) continue;
    const params = new Set<string>();
    const texts: string[] = [];
    for (const field of ["prompt", "run", "question"] as const) {
      if (typeof step[field] === "string") texts.push(step[field]);
    }
    const inputs = step.inputs;
    if (inputs && typeof inputs === "object" && !Array.isArray(inputs)) {
      for (const [key, value] of Object.entries(inputs as Record<string, unknown>)) {
        const fromKey = canonicalDocParam(key);
        if (fromKey) params.add(fromKey);
        if (typeof value === "string") texts.push(value);
      }
    }
    for (const text of texts) {
      for (const key of mentionedDocParams(text)) params.add(key);
    }
    if (params.size > 0) out.push({ stepId, stepType, params: [...params] });
  }
  return out;
}

export function formatWorkflowAttachments(files: readonly WorkflowAttachmentFile[]): string {
  return files
    .filter((file) => file.content.trim() || file.path.trim())
    .map((file) => `### ${file.path}\n${file.content}`)
    .join("\n\n");
}

/** 把附件正文写入每个被引用的参数及其大写别名。调用方已有的键应后合并以保留手写 JSON。 */
export function attachmentParamsFromSlots(
  slots: readonly WorkflowDocSlot[],
  files: readonly WorkflowAttachmentFile[],
): Record<string, string> {
  const text = formatWorkflowAttachments(files);
  if (!text) return {};
  const out: Record<string, string> = {};
  for (const slot of slots) {
    for (const param of slot.params) {
      out[param] = text;
      out[param.toUpperCase()] = text;
    }
  }
  return out;
}
