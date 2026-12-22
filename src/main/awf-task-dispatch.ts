/**
 * 工作流步骤跨机器执行：把 `dispatch: awf-executor` 的 llm/task 步骤提交到 AWF
 * `/api/executor-tasks`，长轮询到终态并映射回本地步骤结果。
 *
 * 设计要点：
 * - 只提交、不在本机兜底执行；远端失败/过期/取消一律让步骤失败。
 * - external_ref：`vas:run:<runId>:step:<stepId>:dispatch:<dispatchId>`；
 *   缺 dispatchId 时回落为 `vas:run:<runId>:step:<stepId>`（同一 Run 内稳定，重试复用同一远端任务）。
 * - 409 视为幂等命中：优先用响应里的 id，否则 GET ?external_ref= 取既有任务。
 * - 本地 abort：DELETE 任务（仅 queued 可取消；claimed 返回 409 时按已中止处理）。
 * - request / sleep / now / signal 全部可注入，单测不联网、不真等待。
 */

import type { AwfSettings } from "../shared/settings";
import type { AwfProxyResult } from "./awf";

const PAYLOAD_MAX_BYTES = 256 * 1024;
const DEFAULT_DEADLINE_SEC = 300;
const MIN_DEADLINE_SEC = 30;
const MAX_DEADLINE_SEC = 86_400;
const DEFAULT_LOCAL_TIMEOUT_MS = 360_000;
const MAX_LOCAL_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WAIT_SEC = 30;
const POLL_HTTP_TIMEOUT_MS = 35_000;
const EXTERNAL_REF_MAX = 240;
const LABELS_MAX = 32;
const LABEL_KEY_MAX = 64;
const LABEL_VALUE_MAX = 128;
const TERMINAL = new Set(["done", "failed", "expired", "cancelled"]);

export type AwfTaskRequest = (
  cfg: AwfSettings,
  path: string,
  opts?: { method?: string; body?: unknown; timeoutMs?: number },
) => Promise<AwfProxyResult>;

export interface AwfTaskDispatchInput {
  runId?: string;
  stepId?: string;
  dispatchId?: string;
  /** 内核侧生成的 external_ref；缺省由 run/step/dispatch 生成 */
  externalRef?: string;
  prompt: string;
  capability?: string;
  labels?: Record<string, string>;
  deadlineSec?: number;
  permissionPolicy?: string;
  /** 本地等待上限；缺省 deadline + 60s */
  timeoutMs?: number;
  /** 两次轮询之间的额外等待（平台本身有 wait_sec 长轮询，缺省 0） */
  pollIntervalMs?: number;
  /** 长轮询秒数（0–30，缺省 30） */
  waitSec?: number;
}

export type AwfTaskTerminalStatus =
  | "done"
  | "failed"
  | "expired"
  | "cancelled"
  | "aborted"
  | "timeout"
  | "not-configured"
  | "invalid"
  | "create-failed"
  | "error";

export interface AwfTaskDispatchResult {
  ok: boolean;
  externalRef: string;
  taskId?: string;
  status: AwfTaskTerminalStatus;
  output?: string;
  error?: string;
  attempts: number;
  claimedBy?: string;
  truncated?: boolean;
}

export interface AwfTaskDispatchDeps {
  request?: AwfTaskRequest;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
}

type TaskJson = {
  id?: string;
  status: string;
  output?: string;
  error?: string;
  truncated?: boolean;
  claimedBy?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function refPart(raw: unknown): string {
  const text = typeof raw === "string" ? raw : "";
  const safe = text.replace(/[^A-Za-z0-9._:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  return safe || "na";
}

/** 稳定的 external_ref；缺 dispatchId 时同一步骤/同一 Run 复用同一任务。 */
export function buildAwfExternalRef(input: {
  runId?: string;
  stepId?: string;
  dispatchId?: string;
}): string {
  const base = `vas:run:${refPart(input.runId)}:step:${refPart(input.stepId)}`;
  const ref = input.dispatchId
    ? `${base}:dispatch:${refPart(input.dispatchId)}`
    : base;
  return ref.slice(0, EXTERNAL_REF_MAX);
}

function taskIdOf(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return String(raw);
  if (typeof raw === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(raw.trim())) return raw.trim();
  return undefined;
}

function claimedByOf(j: Record<string, unknown>): string | undefined {
  for (const key of ["claimed_by", "claimedBy", "executor_name", "executorName"]) {
    const value = j[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 200);
  }
  const executorId = j.executor_id ?? j.executorId;
  if (typeof executorId === "number" && Number.isFinite(executorId)) return String(executorId);
  if (typeof executorId === "string" && executorId.trim()) return executorId.trim().slice(0, 200);
  return undefined;
}

/** 解析单条 task；结果字段既可平铺也可在 result 里。 */
export function parseAwfTaskJson(raw: unknown): TaskJson | null {
  if (!isRecord(raw)) return null;
  const task = isRecord(raw.task) ? raw.task : raw;
  const status = typeof task.status === "string" ? task.status.trim().toLowerCase() : "";
  if (!status) return null;
  const result = isRecord(task.result) ? task.result : task;
  const output = typeof result.output === "string" ? result.output : undefined;
  const error = typeof result.error === "string" ? result.error : undefined;
  return {
    ...(taskIdOf(task.id) ? { id: taskIdOf(task.id) } : {}),
    status,
    ...(output !== undefined ? { output } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(result.truncated === true ? { truncated: true } : {}),
    ...(claimedByOf(task) ? { claimedBy: claimedByOf(task) } : {}),
  };
}

function findTaskInList(json: unknown, _externalRef: string): TaskJson | null {
  if (!isRecord(json) || !Array.isArray(json.tasks)) return null;
  // 列表接口已按 external_ref 过滤；取首条即可（多平台版本可能不返回 external_ref 字段）。
  return parseAwfTaskJson(json.tasks[0]);
}

function sanitizeLabels(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    const k = key.trim();
    if (!/^[A-Za-z0-9._:-]{1,64}$/.test(k)) continue;
    if (typeof value !== "string") continue;
    const v = value.trim().slice(0, LABEL_VALUE_MAX);
    if (!v) continue;
    out[k.slice(0, LABEL_KEY_MAX)] = v;
    if (Object.keys(out).length >= LABELS_MAX) break;
  }
  return out;
}

function clampDeadline(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_DEADLINE_SEC;
  return Math.max(MIN_DEADLINE_SEC, Math.min(MAX_DEADLINE_SEC, Math.floor(raw)));
}

function clampWaitSec(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_WAIT_SEC;
  return Math.max(0, Math.min(30, Math.floor(raw)));
}

function clampTimeoutMs(raw: unknown, deadlineSec: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.max(1_000, Math.min(MAX_LOCAL_TIMEOUT_MS, Math.floor(raw)));
  }
  return Math.min(MAX_LOCAL_TIMEOUT_MS, deadlineSec * 1000 + 60_000 || DEFAULT_LOCAL_TIMEOUT_MS);
}

function errorText(result: AwfTaskDispatchResult, error: string): AwfTaskDispatchResult {
  return { ...result, ok: false, error };
}

export async function dispatchAwfTask(
  cfg: AwfSettings,
  input: AwfTaskDispatchInput,
  deps: AwfTaskDispatchDeps = {},
): Promise<AwfTaskDispatchResult> {
  const externalRef = (input.externalRef?.trim() || buildAwfExternalRef(input)).slice(
    0,
    EXTERNAL_REF_MAX,
  );
  const base: AwfTaskDispatchResult = {
    ok: false,
    externalRef,
    status: "invalid",
    attempts: 0,
  };
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  if (!prompt.trim()) return errorText(base, "远程任务缺少 prompt");
  if (!cfg.baseUrl?.trim() || !cfg.token?.trim()) {
    return errorText(
      { ...base, status: "not-configured" },
      "未配置 AWF 平台或未登录，无法跨机器执行",
    );
  }

  const request = deps.request;
  if (!request) return errorText({ ...base, status: "error" }, "AWF 请求实现缺失");
  const sleep = deps.sleep ?? sleepDefault;
  const now = deps.now ?? Date.now;
  const deadlineSec = clampDeadline(input.deadlineSec);
  const waitSec = clampWaitSec(input.waitSec);
  const timeoutMs = clampTimeoutMs(input.timeoutMs, deadlineSec);
  const pollIntervalMs =
    typeof input.pollIntervalMs === "number" && input.pollIntervalMs >= 0
      ? Math.min(input.pollIntervalMs, 30_000)
      : 0;
  const capability =
    typeof input.capability === "string" && input.capability.trim()
      ? input.capability.trim().slice(0, 40)
      : undefined;
  const labels = sanitizeLabels(input.labels);
  if (capability) {
    const capKey = `cap.${capability.replace(/[^A-Za-z0-9_.-]/g, "-")}`;
    if (!labels[capKey]) labels[capKey] = "1";
  }
  const permissionPolicy =
    typeof input.permissionPolicy === "string" && input.permissionPolicy.trim()
      ? input.permissionPolicy.trim().slice(0, 64)
      : undefined;

  const payload = {
    kind: "workflow-step",
    prompt,
    ...(capability ? { capability } : {}),
    ...(input.runId ? { run_id: input.runId } : {}),
    ...(input.stepId ? { step_id: input.stepId } : {}),
    ...(input.dispatchId ? { dispatch_id: input.dispatchId } : {}),
    ...(permissionPolicy ? { permission_policy: permissionPolicy } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(payload), "utf8") > PAYLOAD_MAX_BYTES) {
    return errorText(base, "远程任务 payload 超过 256KB");
  }

  const created = await request(cfg, "/api/executor-tasks", {
    method: "POST",
    body: {
      external_ref: externalRef,
      payload,
      labels,
      deadline_sec: deadlineSec,
      audience: { kind: "owner" },
    },
  });

  let taskId: string | undefined;
  if (created.ok) {
    taskId = taskIdOf(
      isRecord(created.json) ? created.json.id : undefined,
    );
    if (!taskId) return errorText({ ...base, status: "create-failed" }, "AWF 平台返回无效任务");
  } else if (created.status === 409) {
    // external_ref 幂等命中：先用 409 响应里的 id，缺省再按 external_ref 查。
    taskId = taskIdOf(isRecord(created.json) ? created.json.id : undefined);
    if (!taskId) {
      const found = await request(
        cfg,
        `/api/executor-tasks?external_ref=${encodeURIComponent(externalRef)}`,
        { method: "GET" },
      );
      if (!found.ok) {
        return errorText(
          { ...base, status: "create-failed" },
          found.error || "创建远程任务失败",
        );
      }
      taskId = findTaskInList(found.json, externalRef)?.id;
      if (!taskId) {
        return errorText({ ...base, status: "create-failed" }, "AWF 平台返回无效任务");
      }
    }
  } else {
    return errorText(
      { ...base, status: "create-failed" },
      created.error || "创建远程任务失败",
    );
  }

  const deadlineAt = now() + timeoutMs;
  let attempts = 0;
  let current: TaskJson | null = null;

  const cancelRemote = async (): Promise<void> => {
    if (!taskId) return;
    try {
      await request(cfg, `/api/executor-tasks/${encodeURIComponent(taskId)}`, {
        method: "DELETE",
        timeoutMs: 10_000,
      });
    } catch {
      // best-effort：取消失败不覆盖本地中止/超时结论
    }
  };

  while (now() < deadlineAt) {
    if (deps.signal?.aborted) {
      await cancelRemote();
      return errorText(
        { ok: false, externalRef, ...(taskId ? { taskId } : {}), status: "aborted", attempts },
        "本地中止，已请求取消远端任务",
      );
    }
    const polled = await request(
      cfg,
      `/api/executor-tasks/${encodeURIComponent(taskId)}?wait_sec=${waitSec}`,
      { method: "GET", timeoutMs: POLL_HTTP_TIMEOUT_MS },
    );
    attempts += 1;
    if (!polled.ok) {
      if (polled.status === 404) {
        return errorText(
          { ok: false, externalRef, taskId, status: "error", attempts },
          "查询远程任务失败",
        );
      }
      return errorText(
        { ok: false, externalRef, taskId, status: "error", attempts },
        polled.error || "查询远程任务失败",
      );
    }
    const parsed = parseAwfTaskJson(polled.json);
    if (!parsed) {
      return errorText(
        { ok: false, externalRef, taskId, status: "error", attempts },
        "查询远程任务返回无法解析",
      );
    }
    current = parsed;
    if (TERMINAL.has(parsed.status)) break;
    if (pollIntervalMs > 0) await sleep(pollIntervalMs);
  }

  if (!current || !TERMINAL.has(current.status)) {
    await cancelRemote();
    return errorText(
      { ok: false, externalRef, taskId, status: "timeout", attempts },
      "等待远端任务超时",
    );
  }

  const common = {
    externalRef,
    ...(taskId ? { taskId } : {}),
    attempts,
    ...(current.claimedBy ? { claimedBy: current.claimedBy } : {}),
    ...(current.truncated ? { truncated: true } : {}),
  };

  switch (current.status) {
    case "done":
      return {
        ok: true,
        ...common,
        status: "done",
        output: current.output ?? "",
      };
    case "failed":
      return errorText(
        { ok: false, ...common, status: "failed" },
        current.error || current.output || "远端任务执行失败",
      );
    case "expired":
      return errorText(
        { ok: false, ...common, status: "expired" },
        "远程任务过期（无人领取或超时）",
      );
    case "cancelled":
      return errorText(
        { ok: false, ...common, status: "cancelled" },
        "远程任务已取消",
      );
    default:
      return errorText(
        { ok: false, ...common, status: "error" },
        "查询远程任务返回无法解析",
      );
  }
}
