/** OpenAI 兼容出口调用账本（userData/workflow/openai-api-calls.json）。 */

export interface WorkflowOpenAiCallRecord {
  ts: number;
  stream: boolean;
  model?: string;
  route?: string;
  status: number;
  durationMs: number;
  promptChars: number;
  error?: string;
}

const MAX_CALLS = 200;

export function normalizeOpenAiCallRecord(v: unknown): WorkflowOpenAiCallRecord | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const ts = typeof r.ts === "number" && Number.isFinite(r.ts) ? Math.round(r.ts) : 0;
  const status = typeof r.status === "number" && Number.isFinite(r.status) ? Math.round(r.status) : 0;
  if (!ts || !status) return null;
  const durationMs =
    typeof r.durationMs === "number" && Number.isFinite(r.durationMs) ? Math.max(0, Math.round(r.durationMs)) : 0;
  const promptChars =
    typeof r.promptChars === "number" && Number.isFinite(r.promptChars) ? Math.max(0, Math.round(r.promptChars)) : 0;
  const rec: WorkflowOpenAiCallRecord = {
    ts,
    stream: r.stream === true,
    status,
    durationMs,
    promptChars,
  };
  if (typeof r.model === "string" && r.model.trim()) rec.model = r.model.trim().slice(0, 120);
  if (typeof r.route === "string" && r.route.trim()) rec.route = r.route.trim().slice(0, 160);
  if (typeof r.error === "string" && r.error.trim()) rec.error = r.error.trim().slice(0, 240);
  return rec;
}

export function mergeOpenAiCallLog(
  existing: unknown,
  next: WorkflowOpenAiCallRecord,
): WorkflowOpenAiCallRecord[] {
  const list = Array.isArray(existing)
    ? existing.map(normalizeOpenAiCallRecord).filter((x): x is WorkflowOpenAiCallRecord => Boolean(x))
    : [];
  list.push(next);
  return list.slice(-MAX_CALLS);
}
