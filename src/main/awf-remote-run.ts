import type { AwfSettings } from "../shared/settings";
import { sanitizeRunSchedulingHint } from "../shared/scheduling-policy";
import { awfRequest } from "./awf";

/** 与 dsh remoteRunAndWait 对齐的平台终态。 */
export const AWF_REMOTE_RUN_TERMINAL = new Set(["finished", "failed", "waiting_gate", "completed"]);

const WORKFLOW_ID_RE = /^\d{1,12}$/;
const RUNNER_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_POLL_MS = 2_000;
const MAX_TIMEOUT_MS = 300_000;

export interface AwfRemoteRunInput {
  workflowId: unknown;
  /** 调度预留：仅透传，平台未消费时应忽略而非报错 */
  scheduling?: unknown;
  params?: unknown;
  timeoutMs?: unknown;
  pollIntervalMs?: unknown;
}

export interface AwfRemoteRunResult {
  ok: boolean;
  status?: string;
  runId?: number;
  runnerRunId?: string;
  resultText?: string;
  errorText?: string;
  gates?: ReadonlyArray<{ token: string; step_id?: string; resolved?: boolean }>;
  error?: string;
}

export interface AwfRemoteRunDeps {
  request?: typeof awfRequest;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseAwfWorkflowId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0 && raw <= 1e12) return raw;
  if (typeof raw === "string" && WORKFLOW_ID_RE.test(raw.trim())) return Number(raw.trim());
  return null;
}

function parseRunnerId(raw: unknown): string | null {
  if (typeof raw !== "string" || !RUNNER_ID_RE.test(raw)) return null;
  return raw;
}

function parseParams(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) continue;
    if (typeof v === "string") out[k] = v.slice(0, 8_000);
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
    if (Object.keys(out).length >= 32) break;
  }
  return out;
}

function parseGates(raw: unknown): AwfRemoteRunResult["gates"] {
  if (!Array.isArray(raw)) return undefined;
  const gates: Array<{ token: string; step_id?: string; resolved?: boolean }> = [];
  for (const g of raw) {
    if (typeof g !== "object" || g === null) continue;
    const token = (g as { token?: unknown }).token;
    if (typeof token !== "string" || !token) continue;
    const step = (g as { step_id?: unknown }).step_id;
    const resolved = (g as { resolved?: unknown }).resolved;
    gates.push({
      token,
      ...(typeof step === "string" ? { step_id: step } : {}),
      ...(typeof resolved === "boolean" ? { resolved } : {}),
    });
  }
  return gates.length ? gates : undefined;
}

export function mapAwfRunJson(json: unknown): {
  status: string;
  runId?: number;
  runnerRunId?: string;
  resultText?: string;
  errorText?: string;
  gates?: AwfRemoteRunResult["gates"];
} | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const j = json as Record<string, unknown>;
  const status = typeof j.status === "string" ? j.status : "";
  if (!status) return null;
  const runId = typeof j.id === "number" && Number.isFinite(j.id) ? j.id : undefined;
  const runnerRunId =
    parseRunnerId(j.runner_run_id) ?? parseRunnerId(j.run_id) ?? (runId !== undefined ? String(runId) : undefined);
  const resultText = typeof j.result_text === "string" ? j.result_text : undefined;
  const errorText = typeof j.error_text === "string" ? j.error_text : undefined;
  return {
    status,
    ...(runId !== undefined ? { runId } : {}),
    ...(runnerRunId ? { runnerRunId } : {}),
    ...(resultText !== undefined ? { resultText } : {}),
    ...(errorText !== undefined ? { errorText } : {}),
    ...(parseGates(j.gates) ? { gates: parseGates(j.gates) } : {}),
  };
}

function toResult(
  mapped: NonNullable<ReturnType<typeof mapAwfRunJson>>,
  extra?: { error?: string },
): AwfRemoteRunResult {
  const failed = mapped.status === "failed";
  const timedOut = extra?.error === "远程运行超时";
  return {
    ok: !failed && !timedOut,
    status: mapped.status,
    ...(mapped.runId !== undefined ? { runId: mapped.runId } : {}),
    ...(mapped.runnerRunId ? { runnerRunId: mapped.runnerRunId } : {}),
    ...(mapped.resultText !== undefined ? { resultText: mapped.resultText } : {}),
    ...(mapped.errorText !== undefined ? { errorText: mapped.errorText } : {}),
    ...(mapped.gates ? { gates: mapped.gates } : {}),
    ...(failed ? { error: mapped.errorText || "远程运行失败" } : extra?.error ? { error: extra.error } : {}),
  };
}

/**
 * POST /api/workflows/{id}/runs（auto_approve:false）并轮询 GET /api/workflows/runs/{runner_run_id}
 * 直至 finished | failed | waiting_gate | completed 或超时。
 */
export async function remoteRunAndWait(
  cfg: AwfSettings,
  input: AwfRemoteRunInput,
  deps: AwfRemoteRunDeps = {},
): Promise<AwfRemoteRunResult> {
  const workflowId = parseAwfWorkflowId(input.workflowId);
  if (workflowId === null) return { ok: false, error: "非法工作流 id" };

  const timeoutMs =
    typeof input.timeoutMs === "number" && input.timeoutMs > 0 && input.timeoutMs <= MAX_TIMEOUT_MS
      ? input.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const pollIntervalMs =
    typeof input.pollIntervalMs === "number" && input.pollIntervalMs >= 0 && input.pollIntervalMs <= 30_000
      ? input.pollIntervalMs
      : DEFAULT_POLL_MS;

  const request = deps.request ?? awfRequest;
  const sleep = deps.sleep ?? sleepMs;
  const now = deps.now ?? Date.now;

  const created = await request(cfg, `/api/workflows/${workflowId}/runs`, {
    method: "POST",
    // scheduling 为预留字段：只透传，非法值静默丢弃（平台未消费，不能因此让 Run 失败）
    body: {
      params: parseParams(input.params),
      auto_approve: false,
      ...(sanitizeRunSchedulingHint(input.scheduling) ? { scheduling: sanitizeRunSchedulingHint(input.scheduling) } : {}),
    },
  });
  if (!created.ok) return { ok: false, error: created.error ?? "创建远程 Run 失败", status: String(created.status ?? "") };
  const first = mapAwfRunJson(created.json);
  if (!first) return { ok: false, error: "平台返回无法解析" };

  let current = first;
  const pollKey = current.runnerRunId;
  const deadline = now() + timeoutMs;
  while (!AWF_REMOTE_RUN_TERMINAL.has(current.status) && now() < deadline) {
    if (!pollKey) break;
    if (pollIntervalMs > 0) await sleep(pollIntervalMs);
    const polled = await request(cfg, `/api/workflows/runs/${encodeURIComponent(pollKey)}`);
    if (polled.ok) {
      const mapped = mapAwfRunJson(polled.json);
      if (mapped) current = mapped;
    }
  }

  if (!AWF_REMOTE_RUN_TERMINAL.has(current.status)) {
    return toResult(current, { error: "远程运行超时" });
  }
  return toResult(current);
}
