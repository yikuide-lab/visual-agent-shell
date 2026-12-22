/** AI 诊断后的断点续跑：跳过已成功步骤，从失败步骤重新派发。 */

export interface WorkflowResumeCompletedStep {
  stepId: string;
  output?: unknown;
}

export interface WorkflowResumeSeed {
  fromRunId: string;
  retryStepId: string;
  completed: WorkflowResumeCompletedStep[];
  shared?: Record<string, unknown>;
}

export interface BreakpointResumePlan {
  canResume: boolean;
  reason?: string;
  retryStepId?: string;
  seed?: WorkflowResumeSeed;
}

const STEP_ID_MAX = 80;
const COMPLETED_MAX = 200;
const OUTPUT_CHARS_MAX = 8000;

export function listWorkflowYamlStepIds(yaml: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of yaml.matchAll(/^\s*-?\s*id:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/gm)) {
    const id = match[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function coerceResumeOutput(raw: string | undefined): unknown {
  if (raw == null || raw.trim() === "") return { resumed: true };
  const text = raw.length > OUTPUT_CHARS_MAX ? `${raw.slice(0, OUTPUT_CHARS_MAX)}…` : raw;
  const trimmed = text.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      /* 非 JSON 则当文本 */
    }
  }
  return { text };
}

export function buildBreakpointResumePlan(input: {
  fromRunId: string;
  order: readonly string[];
  steps: Record<string, { status?: string; output?: string } | undefined>;
  shared?: Record<string, unknown>;
  newStepIds: readonly string[];
}): BreakpointResumePlan {
  const newSet = new Set(input.newStepIds);
  const retryStepId =
    input.order.find((id) => input.steps[id]?.status === "failed" && newSet.has(id)) ??
    input.order.find((id) => {
      const st = input.steps[id]?.status;
      return (st === "running" || st === "queued") && newSet.has(id);
    });
  if (!retryStepId) {
    const hadFail = input.order.some((id) => input.steps[id]?.status === "failed");
    return {
      canResume: false,
      reason: hadFail ? "missing-retry-step" : "no-failed-step",
    };
  }
  const completed: WorkflowResumeCompletedStep[] = [];
  for (const id of input.order) {
    if (id === retryStepId || !newSet.has(id)) continue;
    if (input.steps[id]?.status !== "succeeded") continue;
    completed.push({ stepId: id, output: coerceResumeOutput(input.steps[id]?.output) });
  }
  return {
    canResume: true,
    retryStepId,
    seed: {
      fromRunId: input.fromRunId,
      retryStepId,
      completed,
      shared: input.shared && Object.keys(input.shared).length > 0 ? { ...input.shared } : undefined,
    },
  };
}

export function sanitizeWorkflowResumeSeed(raw: unknown): WorkflowResumeSeed | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const retryStepId = typeof o.retryStepId === "string" ? o.retryStepId.slice(0, STEP_ID_MAX) : "";
  const fromRunId = typeof o.fromRunId === "string" ? o.fromRunId.slice(0, 120) : "";
  if (!retryStepId || !fromRunId) return undefined;
  const completedRaw = Array.isArray(o.completed) ? o.completed.slice(0, COMPLETED_MAX) : [];
  const completed: WorkflowResumeCompletedStep[] = [];
  for (const item of completedRaw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.stepId !== "string" || rec.stepId.length === 0) continue;
    completed.push({
      stepId: rec.stepId.slice(0, STEP_ID_MAX),
      ...(rec.output !== undefined ? { output: rec.output } : {}),
    });
  }
  const shared =
    o.shared && typeof o.shared === "object" && !Array.isArray(o.shared)
      ? (o.shared as Record<string, unknown>)
      : undefined;
  return { fromRunId, retryStepId, completed, ...(shared ? { shared } : {}) };
}
