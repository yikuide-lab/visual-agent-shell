/**
 * 托管策略加载器（对标 Claude Code sec-default）。
 *
 * 组织托管 hooks 来自 userData/managed-settings.json
 * （MDM/管理员下发，用户经设置 UI 不可写）。语义：
 * - 文件不存在 → 无托管 hooks（常态）；
 * - 文件存在但读取/解析失败 → readFailed（fail-closed：
 *   安全类决策事件直接拒绝，见 hooks-exec.runHooks）；
 * - 读取经 TTL memo 缓存，避免每事件一次磁盘 IO。
 */
import fs from "node:fs";
import path from "node:path";
import { sanitizeHooks, type HookConfig } from "./hooks";

export const MANAGED_SETTINGS_FILE = "managed-settings.json";

/** memo TTL（毫秒）。 */
export const MANAGED_POLICY_MEMO_MS = 5_000;

export interface ManagedPolicy {
  hooks: HookConfig[];
  /** 策略文件存在但读不出（fail-closed 标记） */
  readFailed: boolean;
}

const NO_POLICY: ManagedPolicy = { hooks: [], readFailed: false };

let memo: { at: number; policy: ManagedPolicy } | null = null;

export function readManagedPolicy(userDataPath: string): ManagedPolicy {
  const now = Date.now();
  if (memo && now - memo.at < MANAGED_POLICY_MEMO_MS) {
    return memo.policy;
  }
  const policy = load(path.join(userDataPath, MANAGED_SETTINGS_FILE));
  memo = { at: now, policy };
  return policy;
}

function load(file: string): ManagedPolicy {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return NO_POLICY;
    }
    // 存在但读不出：fail-closed
    return { hooks: [], readFailed: true };
  }
  try {
    const parsed = JSON.parse(raw) as { hooks?: unknown };
    return { hooks: sanitizeHooks(parsed?.hooks), readFailed: false };
  } catch {
    return { hooks: [], readFailed: true };
  }
}

/** 测试用：清 memo。 */
export function resetManagedPolicyMemoForTest(): void {
  memo = null;
}
