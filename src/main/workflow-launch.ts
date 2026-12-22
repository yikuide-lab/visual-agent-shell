/**
 * 工作流启动前的本机步骤 pin 注入（仅内存 YAML）。
 *
 * 两个启动漏斗都要过这里：
 * - 渲染端 session:workflow-start（设计器 / 库 / 武装发送）
 * - 主进程自动化定时运行
 *
 * 找不到 pin 时返回 `yaml: undefined`，调用方保持原来的按名寻址，不改变现有行为。
 */
import path from "node:path";
import * as YAML from "yaml";
import { readWithinCwd } from "./kernels/acp/fs-guard";
import { readGlobalWorkflow } from "./workflow-global-store";
import { PROJECT_WORKFLOW_DIR, isSafeWorkflowStem, type WorkflowScope } from "../shared/workflow-scope";
import { readWorkflowUid } from "../shared/workflow-identity";
import { applyStepModelPinsToYaml, pruneStepPinsForYaml } from "../shared/workflow-step-pins";
import { readWorkflowStepPins } from "./workflow-step-pins";

export interface ApplyLaunchPinsInput {
  userData: string;
  /** 已有正文（渲染端内联 / 自动化全局库）。 */
  yaml?: string;
  workflowName?: string;
  cwd?: string;
  scope?: WorkflowScope;
}

export interface ApplyLaunchPinsResult {
  /** 仅在有 pin 且成功注入时返回新 YAML；否则 undefined（调用方保持原路径）。 */
  yaml?: string;
  key: string | null;
  applied: string[];
}

function resolveYaml(input: ApplyLaunchPinsInput): string | undefined {
  if (typeof input.yaml === "string" && input.yaml.trim()) return input.yaml;
  const name = input.workflowName?.trim();
  if (!name || !isSafeWorkflowStem(name)) return undefined;
  if (input.scope === "global") {
    try {
      return readGlobalWorkflow(input.userData, name);
    } catch {
      return undefined;
    }
  }
  const cwd = input.cwd?.trim();
  if (!cwd) return undefined;
  try {
    return readWithinCwd(path.join(PROJECT_WORKFLOW_DIR, `${name}.yaml`), cwd);
  } catch {
    return undefined;
  }
}

export function applyLaunchStepPins(input: ApplyLaunchPinsInput): ApplyLaunchPinsResult {
  const yaml = resolveYaml(input);
  if (!yaml) return { key: null, applied: [] };
  const uid = readWorkflowUid(yaml);
  const resolved = readWorkflowStepPins(input.userData, {
    uid,
    name: input.workflowName,
    scope: input.scope ?? "project",
  });
  if (Object.keys(resolved.pins).length === 0) {
    return { key: resolved.key, applied: [] };
  }
  const pruned = pruneStepPinsForYaml(yaml, resolved.pins);
  const result = applyStepModelPinsToYaml(yaml, pruned);
  if (result.applied.length === 0) return { key: resolved.key, applied: [] };
  return { yaml: result.yaml, key: resolved.key, applied: result.applied };
}


function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 收集父工作流里的 sub_workflow ref（去重、限长），供注入全局库内容。 */
export function collectSubWorkflowRefs(yaml: string): string[] {
  let doc: unknown;
  try {
    doc = YAML.parse(yaml);
  } catch {
    return [];
  }
  const steps = asRecord(asRecord(doc).spec).steps;
  if (!Array.isArray(steps)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of steps) {
    const step = asRecord(raw);
    if (step.type !== "sub_workflow") continue;
    const ref = typeof step.ref === "string" ? step.ref.trim() : "";
    if (!ref || ref.length > 128 || seen.has(ref)) continue;
    seen.add(ref);
    out.push(ref);
  }
  return out;
}

/**
 * 全局库子工作流注入：引擎 `resolveSubWorkflowYaml` 先看 `params.workflows[ref]`。
 * 项目 `.vca/workflows/<ref>.yaml` 存在时优先项目（不注入），否则读取全局库。
 * 这样「全局库工作流」也能作为可拖的 sub_workflow，而不改引擎。
 */
export function injectGlobalSubWorkflowSources(input: {
  userData: string;
  cwd?: string;
  yaml?: string;
  params?: Record<string, unknown>;
}): Record<string, unknown> | undefined {
  const yaml = input.yaml;
  if (!yaml) return input.params;
  const refs = collectSubWorkflowRefs(yaml);
  if (refs.length === 0) return input.params;
  const existing = asRecord(input.params?.workflows);
  const workflows: Record<string, string> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (typeof value === "string") workflows[key] = value;
  }
  let added = false;
  const queue = [...refs];
  const seen = new Set(refs);
  // 递归补齐嵌套 sub_workflow 的全局来源；上限防环/防爆炸。
  const enqueueNested = (content: string): void => {
    for (const nested of collectSubWorkflowRefs(content)) {
      if (seen.has(nested)) continue;
      seen.add(nested);
      queue.push(nested);
    }
  };
  for (const content of Object.values(workflows)) enqueueNested(content);
  let processed = 0;
  while (queue.length > 0 && processed < 32) {
    const ref = queue.shift()!;
    processed += 1;
    if (workflows[ref]) continue;
    if (input.cwd) {
      try {
        const local = readWithinCwd(path.join(PROJECT_WORKFLOW_DIR, `${ref}.yaml`), input.cwd);
        enqueueNested(local);
        continue; // 项目内已有，引擎会自行解析
      } catch {
        /* 项目没有 → 尝试全局库 */
      }
    }
    try {
      const content = readGlobalWorkflow(input.userData, ref);
      workflows[ref] = content;
      added = true;
      enqueueNested(content);
    } catch {
      /* 全局也没有：留给引擎报 ref not found */
    }
  }
  if (!added) return input.params;
  return { ...(input.params ?? {}), workflows };
}
