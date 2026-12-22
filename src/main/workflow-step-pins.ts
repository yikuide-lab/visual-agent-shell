/**
 * 本机步骤模型固定的落盘：`<userData>/workflow/step-pins.json`。
 *
 * 只由设计器写、启动时读；从不进入项目 YAML。读写都做 sanitize，
 * 损坏/越界一律回落空表（fail-closed，不影响工作流启动）。
 */
import fs from "node:fs";
import path from "node:path";
import {
  emptyStepPinsFile,
  normalizeStepPinsFile,
  stepPinsKey,
  type WorkflowStepPinsFile,
} from "../shared/workflow-step-pins";

export const WORKFLOW_STEP_PINS_FILE = "step-pins.json";

export function workflowStepPinsPath(userData: string): string {
  return path.join(userData, "workflow", WORKFLOW_STEP_PINS_FILE);
}

export function loadWorkflowStepPins(userData: string): WorkflowStepPinsFile {
  const file = workflowStepPinsPath(userData);
  try {
    if (!fs.existsSync(file)) return emptyStepPinsFile();
    return normalizeStepPinsFile(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return emptyStepPinsFile();
  }
}

export function saveWorkflowStepPins(
  userData: string,
  raw: unknown,
): WorkflowStepPinsFile {
  const normalized = normalizeStepPinsFile(raw);
  const dir = path.dirname(workflowStepPinsPath(userData));
  fs.mkdirSync(dir, { recursive: true });
  const file = workflowStepPinsPath(userData);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* 非 Unix：忽略 */
  }
  return normalized;
}

/** 按 uid → project:name → global:name 解析 key，返回命中的第一个。 */
export function resolveWorkflowStepPinsKey(
  file: WorkflowStepPinsFile,
  input: { uid?: string | null; name?: string | null; scope?: string | null },
): { key: string | null; pins: Record<string, string> } {
  const candidates: string[] = [];
  const byUid = stepPinsKey({ uid: input.uid });
  if (byUid) candidates.push(byUid);
  const name = input.name?.trim();
  if (name) {
    // 作用域显式时只查本层，避免项目工作流串用同名全局工作流的 pin。
    if (input.scope === "project" || input.scope === "global") {
      candidates.push(stepPinsKey({ name, scope: input.scope })!);
    } else {
      // 旧调用方未传 scope：按历史顺序尝试 project → global（仅兼容）。
      candidates.push(stepPinsKey({ name, scope: "project" })!);
      candidates.push(stepPinsKey({ name, scope: "global" })!);
    }
  }
  for (const key of candidates) {
    const pins = file.workflows[key];
    if (pins && Object.keys(pins).length > 0) {
      return {
        key,
        pins: Object.fromEntries(Object.entries(pins).map(([id, p]) => [id, p.model])),
      };
    }
  }
  return { key: candidates[0] ?? null, pins: {} };
}

export function readWorkflowStepPins(
  userData: string,
  input: { uid?: string | null; name?: string | null; scope?: string | null },
): { key: string | null; pins: Record<string, string> } {
  return resolveWorkflowStepPinsKey(loadWorkflowStepPins(userData), input);
}

/** 整表写入某个 key；空表即删除该 key。 */
export function writeWorkflowStepPins(
  userData: string,
  key: string,
  pins: Readonly<Record<string, string>>,
): { ok: true; key: string; pins: Record<string, string> } {
  const file = loadWorkflowStepPins(userData);
  const normalized: Record<string, { model: string; updatedAt: string }> = {};
  const now = new Date().toISOString();
  for (const [stepId, model] of Object.entries(pins)) {
    const m = typeof model === "string" ? model.trim() : "";
    if (!stepId || !m) continue;
    normalized[stepId] = { model: m, updatedAt: now };
  }
  if (Object.keys(normalized).length === 0) delete file.workflows[key];
  else file.workflows[key] = normalized;
  saveWorkflowStepPins(userData, file);
  return {
    ok: true,
    key,
    pins: Object.fromEntries(Object.entries(normalized).map(([id, p]) => [id, p.model])),
  };
}

/** IPC 读取入口：命中已有 key 返回其 pins；否则回显将要写入的 key 与空表。 */
export function stepPinsForInput(
  userData: string,
  input: { uid?: string | null; name?: string | null; scope?: string | null },
): { ok: true; key: string | null; pins: Record<string, string> } {
  const resolved = resolveWorkflowStepPinsKey(loadWorkflowStepPins(userData), input);
  if (resolved.key && Object.keys(resolved.pins).length > 0) {
    return { ok: true, key: resolved.key, pins: resolved.pins };
  }
  return { ok: true, key: stepPinsKey(input), pins: {} };
}

/** IPC 写入入口：优先 uid；无 uid 用 scope:name。 */
export function setStepPinsForInput(
  userData: string,
  input: { uid?: string | null; name?: string | null; scope?: string | null },
  pins: Readonly<Record<string, string>>,
): { ok: boolean; key: string | null; pins?: Record<string, string>; error?: string } {
  const key = stepPinsKey(input);
  if (!key) return { ok: false, key: null, error: "缺少工作流 uid 或名称" };
  try {
    const written = writeWorkflowStepPins(userData, key, pins);
    return { ok: true, key: written.key, pins: written.pins };
  } catch (err) {
    return { ok: false, key, error: String((err as Error)?.message ?? err) };
  }
}

/** 删除工作流时清理其 pin（uid 键 + name 键）；文件不存在时静默。 */
export function deleteStepPinsForInput(
  userData: string,
  input: { uid?: string | null; name?: string | null; scope?: string | null },
): void {
  const file = loadWorkflowStepPins(userData);
  const keys = new Set<string>();
  const byUid = stepPinsKey({ uid: input.uid });
  if (byUid) keys.add(byUid);
  const byName = stepPinsKey({ name: input.name, scope: input.scope ?? "project" });
  if (byName) keys.add(byName);
  let changed = false;
  for (const key of keys) {
    if (file.workflows[key]) {
      delete file.workflows[key];
      changed = true;
    }
  }
  if (changed) saveWorkflowStepPins(userData, file);
}
