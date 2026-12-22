/**
 * 本机步骤模型固定（step pin）—— 设计器「把模型拖到 LLM 节点」的落盘形态。
 *
 * 为什么不在 YAML：CWF 必须可跨机移植（见 ADR 路由绑定）。pin 是**本机运行视图**，
 * 存在 `<userData>/workflow/step-pins.json`，启动时由主进程注入内存 YAML。
 * 发布/导出/换机都不会带上它；PWF 面板显示来源「本机步骤固定」。
 */
import * as YAML from "yaml";
import { readWorkflowUid } from "./workflow-identity";
import { LLM_STEP_TYPES } from "./workflow-cdm";

export interface WorkflowStepModelPin {
  model: string;
  updatedAt: string;
}

export interface WorkflowStepPinsFile {
  version: 1;
  workflows: Record<string, Record<string, WorkflowStepModelPin>>;
}

export const WORKFLOW_STEP_PINS_VERSION = 1;

export function emptyStepPinsFile(): WorkflowStepPinsFile {
  return { version: WORKFLOW_STEP_PINS_VERSION, workflows: {} };
}

/**
 * 工作流 key：优先 uid（重命名/复制后仍稳定），否则 `scope:name`（未保存草稿）。
 * 主进程解析时按 uid → project:name → global:name 依次尝试。
 */
export function stepPinsKey(input: {
  uid?: string | null;
  name?: string | null;
  scope?: string | null;
}): string | null {
  const uid = input.uid?.trim();
  if (uid) return `uid:${uid}`;
  const name = input.name?.trim();
  if (!name) return null;
  return `${input.scope?.trim() || "project"}:${name}`;
}

export function stepPinsKeyFromYaml(
  yaml: string,
  fallback: { name?: string | null; scope?: string | null } = {},
): string | null {
  return stepPinsKey({
    uid: readWorkflowUid(yaml),
    name: fallback.name,
    scope: fallback.scope,
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function normalizeStepPinsFile(raw: unknown): WorkflowStepPinsFile {
  const root = asRecord(raw);
  const workflows = asRecord(root.workflows);
  const out: WorkflowStepPinsFile = emptyStepPinsFile();
  for (const [key, value] of Object.entries(workflows)) {
    if (!key || key.length > 160) continue;
    const steps = asRecord(value);
    const normalized: Record<string, WorkflowStepModelPin> = {};
    for (const [stepId, pinRaw] of Object.entries(steps)) {
      if (!stepId || stepId.length > 64) continue;
      const pin = asRecord(pinRaw);
      const model = typeof pin.model === "string" ? pin.model.trim() : "";
      if (!model || model.length > 256) continue;
      normalized[stepId] = {
        model,
        updatedAt:
          typeof pin.updatedAt === "string" && pin.updatedAt
            ? pin.updatedAt
            : new Date(0).toISOString(),
      };
    }
    if (Object.keys(normalized).length > 0) out.workflows[key] = normalized;
  }
  return out;
}

/** 把 pin 覆盖到 YAML 的 llm/task 步骤（仅内存；返回新文本）。 */
export function applyStepModelPinsToYaml(
  yaml: string,
  pins: Readonly<Record<string, string>>,
): { yaml: string; applied: string[] } {
  const ids = Object.keys(pins);
  if (ids.length === 0) return { yaml, applied: [] };
  let root: unknown;
  try {
    root = YAML.parse(yaml);
  } catch {
    return { yaml, applied: [] };
  }
  const doc = asRecord(root);
  const spec = asRecord(doc.spec);
  const steps = Array.isArray(spec.steps) ? spec.steps : [];
  if (steps.length === 0) return { yaml, applied: [] };
  const applied: string[] = [];
  spec.steps = steps.map((raw) => {
    const s = asRecord(raw);
    const id = typeof s.id === "string" ? s.id : "";
    const type = typeof s.type === "string" ? s.type : "";
    const model = id ? pins[id]?.trim() : "";
    if (!id || !model || !LLM_STEP_TYPES.has(type)) return raw;
    applied.push(id);
    return { ...s, model };
  });
  if (applied.length === 0) return { yaml, applied: [] };
  doc.spec = spec;
  return { yaml: YAML.stringify(doc, { lineWidth: 0 }), applied };
}

/** 只保留当前 YAML 里仍存在且仍是 llm/task 的 pin，避免改名后残留。 */
export function pruneStepPinsForYaml(
  yaml: string,
  pins: Readonly<Record<string, string>>,
): Record<string, string> {
  let root: unknown;
  try {
    root = YAML.parse(yaml);
  } catch {
    return { ...pins };
  }
  const spec = asRecord(asRecord(root).spec);
  const steps = Array.isArray(spec.steps) ? spec.steps : [];
  const eligible = new Set(
    steps
      .map((raw) => asRecord(raw))
      .filter((s) => typeof s.id === "string" && LLM_STEP_TYPES.has(String(s.type ?? "")))
      .map((s) => String(s.id)),
  );
  const out: Record<string, string> = {};
  for (const [id, model] of Object.entries(pins)) {
    if (eligible.has(id) && model.trim()) out[id] = model.trim();
  }
  return out;
}
