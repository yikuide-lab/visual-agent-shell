/**
 * 从 transcript JSONL 派生每个工作流的用量（次数 / 成败 / 时长）。
 */

export type WorkflowUsageOutcome = "completed" | "failed" | "cancelled" | "running";

export interface TranscriptLikeEvent {
  type?: unknown;
  ts?: unknown;
  data?: unknown;
}

export interface WorkflowRunUsage {
  workflowName: string;
  outcome: WorkflowUsageOutcome;
  startedAt: number;
  endedAt: number;
}

export interface WorkflowUsageRow {
  workflowName: string;
  runs: number;
  completed: number;
  failed: number;
  cancelled: number;
  lastTs: number;
  totalDurationMs: number;
}

function eventTsMs(ts: unknown, fallback: number): number {
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (typeof ts === "string") {
    const n = Date.parse(ts);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function summarizeTranscriptRun(events: readonly TranscriptLikeEvent[]): WorkflowRunUsage | null {
  let workflowName = "";
  let startedAt = 0;
  let endedAt = 0;
  let outcome: WorkflowUsageOutcome = "running";
  for (const ev of events) {
    const type = typeof ev.type === "string" ? ev.type : "";
    const ts = eventTsMs(ev.ts, startedAt || Date.now());
    const data = asRecord(ev.data);
    if (type === "run.start") {
      const name = data && typeof data.workflowName === "string" ? data.workflowName.trim() : "";
      if (name) workflowName = name.slice(0, 80);
      startedAt = ts;
      if (!endedAt) endedAt = ts;
    }
    if (type === "run.complete") {
      outcome = "completed";
      endedAt = ts;
    } else if (type === "run.fail") {
      outcome = "failed";
      endedAt = ts;
    } else if (type === "run.abort") {
      outcome = "cancelled";
      endedAt = ts;
    }
  }
  if (!workflowName) return null;
  if (!startedAt) startedAt = endedAt || Date.now();
  if (!endedAt) endedAt = startedAt;
  return { workflowName, outcome, startedAt, endedAt };
}

export function aggregateWorkflowUsage(runs: readonly WorkflowRunUsage[]): WorkflowUsageRow[] {
  const map = new Map<string, WorkflowUsageRow>();
  for (const run of runs) {
    const prev = map.get(run.workflowName) ?? {
      workflowName: run.workflowName,
      runs: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      lastTs: 0,
      totalDurationMs: 0,
    };
    prev.runs += 1;
    if (run.outcome === "completed") prev.completed += 1;
    else if (run.outcome === "failed") prev.failed += 1;
    else if (run.outcome === "cancelled") prev.cancelled += 1;
    prev.lastTs = Math.max(prev.lastTs, run.endedAt);
    prev.totalDurationMs += Math.max(0, run.endedAt - run.startedAt);
    map.set(run.workflowName, prev);
  }
  return [...map.values()].sort((a, b) => b.lastTs - a.lastTs || a.workflowName.localeCompare(b.workflowName));
}
