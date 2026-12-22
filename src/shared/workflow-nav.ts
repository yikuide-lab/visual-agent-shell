/**
 * 运行态鸟瞰导航：当前路径（焦点邻域）与全景关键路径。
 * 纯函数，供 WorkflowBirdseye / 测试使用。
 */
import type { ConceptualStep } from "./workflow-cdm";
import type { WorkflowStepStatus } from "./protocol";

export type NavMode = "panorama" | "focus";

export interface NavStepStatus {
  id: string;
  status: WorkflowStepStatus | "unknown";
}

const ACTIVE: ReadonlySet<string> = new Set(["running", "queued", "pending"]);
const DONE: ReadonlySet<string> = new Set(["succeeded", "skipped", "cancelled", "superseded"]);

/** 反向邻接：id → 直接依赖它的下游 */
export function buildForwardAdj(steps: readonly ConceptualStep[]): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  for (const s of steps) adj.set(s.id, []);
  for (const s of steps) {
    for (const d of s.deps) {
      const list = adj.get(d) ?? [];
      list.push(s.id);
      adj.set(d, list);
    }
  }
  return adj;
}

/** 活跃焦点：running / queued，否则最近失败，否则首个 pending */
export function pickFocusIds(
  steps: readonly ConceptualStep[],
  statuses: Record<string, WorkflowStepStatus | undefined>,
): string[] {
  const running = steps.filter((s) => statuses[s.id] === "running" || statuses[s.id] === "queued").map((s) => s.id);
  if (running.length > 0) return running;
  const failed = steps.filter((s) => statuses[s.id] === "failed").map((s) => s.id);
  if (failed.length > 0) return failed;
  const pending = steps.filter((s) => !statuses[s.id] || statuses[s.id] === "pending").map((s) => s.id);
  return pending.slice(0, 3);
}

/** 焦点邻域：祖先 ∪ 焦点 ∪ 直接后继（地理导航「当前路段」） */
export function focusNeighborhood(
  steps: readonly ConceptualStep[],
  focusIds: readonly string[],
): Set<string> {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const forward = buildForwardAdj(steps);
  const out = new Set<string>(focusIds);
  const stack = [...focusIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const step = byId.get(id);
    if (!step) continue;
    for (const dep of step.deps) {
      if (!out.has(dep)) {
        out.add(dep);
        stack.push(dep);
      }
    }
  }
  for (const id of focusIds) {
    for (const next of forward.get(id) ?? []) out.add(next);
  }
  return out;
}

/**
 * 全景「建议路径」：从未完成的源走到汇的一条最长路径（按层深优先），
 * 再并上所有 running 节点。已成功边可作「已驶过」对比。
 */
export function panoramaCriticalPath(
  steps: readonly ConceptualStep[],
  statuses: Record<string, WorkflowStepStatus | undefined>,
): { path: string[]; driven: string[]; remaining: string[] } {
  if (steps.length === 0) return { path: [], driven: [], remaining: [] };
  const byId = new Map(steps.map((s) => [s.id, s]));
  const forward = buildForwardAdj(steps);
  const depth = new Map<string, number>();
  const memo = (id: string, visiting: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const kids = forward.get(id) ?? [];
    let best = 0;
    for (const k of kids) best = Math.max(best, 1 + memo(k, visiting));
    visiting.delete(id);
    depth.set(id, best);
    return best;
  };
  for (const s of steps) memo(s.id, new Set());

  const roots = steps.filter((s) => s.deps.length === 0);
  let start = roots[0]?.id ?? steps[0].id;
  let bestScore = -1;
  for (const r of roots) {
    const st = statuses[r.id];
    const score = (depth.get(r.id) ?? 0) + (ACTIVE.has(st ?? "pending") ? 100 : DONE.has(st ?? "") ? -10 : 0);
    if (score > bestScore) {
      bestScore = score;
      start = r.id;
    }
  }

  const path: string[] = [];
  let cur: string | undefined = start;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    path.push(cur);
    const kids: string[] = [...(forward.get(cur) ?? [])];
    if (kids.length === 0) break;
    kids.sort((a: string, b: string) => {
      const sa = statuses[a];
      const sb = statuses[b];
      const score = (id: string, st: WorkflowStepStatus | undefined) =>
        (depth.get(id) ?? 0) +
        (st === "running" || st === "queued" ? 50 : 0) +
        (st === "pending" || !st ? 10 : 0) +
        (st === "failed" ? 20 : 0) -
        (DONE.has(st ?? "") ? 5 : 0);
      return score(b, sb) - score(a, sa);
    });
    const next = kids[0];
    if (!next || !byId.has(next)) break;
    cur = next;
  }

  const driven = path.filter((id) => DONE.has(statuses[id] ?? ""));
  const remaining = path.filter((id) => !DONE.has(statuses[id] ?? ""));
  return { path, driven, remaining };
}

export function navVisibleIds(
  mode: NavMode,
  steps: readonly ConceptualStep[],
  statuses: Record<string, WorkflowStepStatus | undefined>,
): { visible: Set<string>; focus: string[]; path: string[] } {
  const focus = pickFocusIds(steps, statuses);
  const { path } = panoramaCriticalPath(steps, statuses);
  if (mode === "panorama") {
    return { visible: new Set(steps.map((s) => s.id)), focus, path };
  }
  const nb = focusNeighborhood(steps, focus);
  for (const id of path) nb.add(id);
  return { visible: nb, focus, path };
}

/**
 * 自动跟随：靠后的 running → queued → 等待门禁。
 * 多个步骤同时为 running 时取拓扑顺序中的最后一个，避免出错/自愈后呼吸仍停在更早的节点。
 */
export function liveFollowStepId(
  order: readonly string[],
  statuses: Record<string, WorkflowStepStatus | undefined>,
  pendingGateStepId?: string | null,
): string | undefined {
  const running = [...order].reverse().find((id) => statuses[id] === "running");
  if (running) return running;
  const queued = [...order].reverse().find((id) => statuses[id] === "queued");
  if (queued) return queued;
  if (pendingGateStepId && order.includes(pendingGateStepId)) return pendingGateStepId;
  return undefined;
}

export interface RelatedWorkflowDesignTarget {
  name: string;
  kind: "root" | "sub";
  /** 子工作流节点 id，便于设计器定位 */
  stepId?: string;
}

/** 运行拓扑中可打开设计器的工作流：当前 Run + 子工作流引用。 */
export function relatedWorkflowDesignTargets(run: {
  workflowName?: string;
  order: readonly string[];
  steps: Record<string, { stepType?: string; ref?: string; title?: string }>;
}): RelatedWorkflowDesignTarget[] {
  const out: RelatedWorkflowDesignTarget[] = [];
  const seen = new Set<string>();
  const push = (item: RelatedWorkflowDesignTarget): void => {
    const name = item.name.trim();
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push({ ...item, name });
  };
  if (run.workflowName) push({ name: run.workflowName, kind: "root" });
  for (const id of run.order) {
    const st = run.steps[id];
    if (st?.stepType !== "sub_workflow") continue;
    push({
      name: (st.ref || st.title || id).trim(),
      kind: "sub",
      stepId: id,
    });
  }
  return out;
}
