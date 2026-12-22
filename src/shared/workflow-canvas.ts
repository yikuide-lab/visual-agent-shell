/**
 * 手工设计画布：步骤图操作（调色板、连线、环检测）。
 * 行为对齐 dsh WorkflowCanvas，但不依赖 React Flow / dsh CLI。
 */
import {
  type ConceptualStep,
  extractConceptualSteps,
  parseWorkflowDoc,
  upsertConceptualStep,
} from "./workflow-cdm";

export const PALETTE_STEP_TYPES = [
  "script",
  "task",
  "agent",
  "llm",
  "doc_edit",
  "approval",
  "sub_workflow",
  "use",
  "knowledge",
] as const;
export type PaletteStepType = (typeof PALETTE_STEP_TYPES)[number];

/** 引擎/检查器类型下拉：不含调色板「Agent」别名。 */
export const ENGINE_STEP_TYPES = PALETTE_STEP_TYPES.filter(
  (t): t is Exclude<PaletteStepType, "agent"> => t !== "agent",
);

export const PALETTE_TYPE_LABEL: Record<PaletteStepType, string> = {
  script: "脚本",
  task: "任务",
  agent: "代理内核",
  llm: "LLM",
  doc_edit: "文档修改",
  approval: "审批",
  sub_workflow: "子工作流",
  use: "资源调用",
  knowledge: "知识检索",
};

/** 调色板 Agent 别名落盘用的默认内核。 */
export const DEFAULT_AGENT_STEP_KERNEL = "claude";

export const CANVAS_DND_TYPE = "application/vas-workflow-step-type";

/**
 * 弱连通分量：返回不在「以首步为起点」分量内的步骤 id（孤立/断连）。
 * 单步或空图视为连通。
 */
export function findDisconnectedWorkflowSteps(
  steps: readonly { id: string; deps?: readonly string[] }[],
): string[] {
  if (steps.length <= 1) return [];
  const ids = new Set(steps.map((s) => s.id));
  const adj = new Map<string, Set<string>>();
  for (const id of ids) adj.set(id, new Set());
  for (const s of steps) {
    for (const d of s.deps ?? []) {
      if (!ids.has(d) || d === s.id) continue;
      adj.get(s.id)!.add(d);
      adj.get(d)!.add(s.id);
    }
  }
  const start = steps[0]!.id;
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const n of adj.get(cur) ?? []) {
      if (!seen.has(n)) stack.push(n);
    }
  }
  return steps.filter((s) => !seen.has(s.id)).map((s) => s.id);
}

/** 非根却无 deps 的步骤（易造成画布「未连线」）。 */
export function findOrphanRootCandidates(
  steps: readonly { id: string; deps?: readonly string[] }[],
): string[] {
  if (steps.length <= 1) return [];
  const roots = steps.filter((s) => !(s.deps && s.deps.length > 0));
  if (roots.length <= 1) return [];
  // 保留第一个无 deps 的作为约定根，其余视为应补连线
  const keep = roots[0]!.id;
  return roots.filter((s) => s.id !== keep).map((s) => s.id);
}

export function allocateStepId(steps: readonly Pick<ConceptualStep, "id">[], prefix = "step"): string {
  const taken = new Set(steps.map((s) => s.id));
  let index = steps.length + 1;
  let candidate = `${prefix}-${index}`;
  while (taken.has(candidate)) {
    index += 1;
    candidate = `${prefix}-${index}`;
  }
  return candidate;
}

export function createBlankStep(type: PaletteStepType, id: string): ConceptualStep {
  // 「agent」仅为调色板别名：落盘 type 仍为 task + kernel。
  const engineType = type === "agent" ? "task" : type;
  const step: ConceptualStep = { id, type: engineType, deps: [] };
  if (type === "script") step.run = "echo hello";
  if (type === "llm") {
    step.prompt = "$PROBLEM";
    step.capability = "general";
  }
  if (type === "task") {
    step.capability = "coding";
    step.prompt = "$PROBLEM";
  }
  if (type === "agent") {
    step.capability = "coding";
    step.prompt = "$PROBLEM";
    step.kernel = DEFAULT_AGENT_STEP_KERNEL;
  }
  if (type === "approval") {
    step.question = "Accept?";
    step.options = ["approved", "rejected"];
    step.pass = ["approved"];
  }
  if (type === "sub_workflow") step.ref = "other-workflow";
  if (type === "use") {
    step.resource = "tool://local/web.search";
    step.action = "invoke";
    step.with = { operation: "search", args: { query: "$PROBLEM" } };
    step.timeout = 30;
  }
  if (type === "knowledge") {
    step.query = "$PROBLEM";
    step.scope = "project";
    step.limit = 5;
  }
  if (type === "doc_edit") {
    step.capability = "coding";
    step.inputs = {
      document: "$DOCUMENTS",
      suggestions: "",
      path: "",
    };
  }
  return step;
}

export function wouldCreateCycle(
  steps: readonly ConceptualStep[],
  sourceId: string,
  targetId: string,
): boolean {
  if (sourceId === targetId) return true;
  const adj = new Map<string, string[]>();
  for (const step of steps) {
    for (const dep of step.deps) {
      const list = adj.get(dep) ?? [];
      list.push(step.id);
      adj.set(dep, list);
    }
  }
  const stack = [targetId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === sourceId) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of adj.get(current) ?? []) stack.push(next);
  }
  return false;
}

export function connectSteps(
  steps: readonly ConceptualStep[],
  sourceId: string,
  targetId: string,
): ConceptualStep[] | null {
  if (!steps.some((s) => s.id === sourceId) || !steps.some((s) => s.id === targetId)) return null;
  if (wouldCreateCycle(steps, sourceId, targetId)) return null;
  return steps.map((step) => {
    if (step.id !== targetId) return step;
    if (step.deps.includes(sourceId)) return step;
    return { ...step, deps: [...step.deps, sourceId] };
  });
}

export function disconnectSteps(
  steps: readonly ConceptualStep[],
  sourceId: string,
  targetId: string,
): ConceptualStep[] {
  return steps.map((step) => {
    if (step.id !== targetId || !step.deps.includes(sourceId)) return step;
    return { ...step, deps: step.deps.filter((d) => d !== sourceId) };
  });
}

export function addBlankStepToYaml(
  yaml: string,
  type: PaletteStepType,
  envelopeName = "untitled",
): { yaml: string; id: string } {
  const seeded = yaml.trim()
    ? yaml
    : `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: ${envelopeName.replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "untitled"}
spec:
  steps: []
`;
  let steps: ConceptualStep[];
  try {
    steps = extractConceptualSteps(parseWorkflowDoc(seeded));
  } catch {
    steps = [];
  }
  const id = allocateStepId(steps);
  const blank = createBlankStep(type, id);
  return { yaml: upsertConceptualStep(seeded, blank), id };
}

export function connectEdgeInYaml(
  yaml: string,
  sourceId: string,
  targetId: string,
): { ok: true; yaml: string } | { ok: false; reason: "cycle" | "missing" } {
  let steps: ConceptualStep[];
  try {
    steps = extractConceptualSteps(parseWorkflowDoc(yaml));
  } catch {
    return { ok: false, reason: "missing" };
  }
  const next = connectSteps(steps, sourceId, targetId);
  if (!next) {
    const ids = new Set(steps.map((s) => s.id));
    return { ok: false, reason: !ids.has(sourceId) || !ids.has(targetId) ? "missing" : "cycle" };
  }
  const target = next.find((s) => s.id === targetId)!;
  return { ok: true, yaml: upsertConceptualStep(yaml, { id: targetId, deps: target.deps }) };
}

export function disconnectEdgeInYaml(yaml: string, sourceId: string, targetId: string): string {
  let steps: ConceptualStep[];
  try {
    steps = extractConceptualSteps(parseWorkflowDoc(yaml));
  } catch {
    return yaml;
  }
  const next = disconnectSteps(steps, sourceId, targetId);
  const target = next.find((s) => s.id === targetId);
  if (!target) return yaml;
  return upsertConceptualStep(yaml, { id: targetId, deps: target.deps });
}

export function isPaletteStepType(value: string): value is PaletteStepType {
  return (PALETTE_STEP_TYPES as readonly string[]).includes(value);
}

export function edgeKey(from: string, to: string): string {
  return `${from}->${to}`;
}

/**
 * 画布落点命中：给定内容坐标，返回命中的节点 id（含 8px 外扩容差）。
 * 多个命中时取中心最近者；无命中返回 null。纯函数，供拖放与单测复用。
 */
export function hitTestNode(
  positions: ReadonlyMap<string, { x: number; y: number }>,
  nodeW: number,
  nodeH: number,
  point: { x: number; y: number },
  pad = 8,
): string | null {
  let best: { id: string; dist: number } | null = null;
  for (const [id, pos] of positions) {
    if (
      point.x < pos.x - pad ||
      point.x > pos.x + nodeW + pad ||
      point.y < pos.y - pad ||
      point.y > pos.y + nodeH + pad
    ) {
      continue;
    }
    const cx = pos.x + nodeW / 2;
    const cy = pos.y + nodeH / 2;
    const dist = (point.x - cx) ** 2 + (point.y - cy) ** 2;
    if (!best || dist < best.dist) best = { id, dist };
  }
  return best?.id ?? null;
}
