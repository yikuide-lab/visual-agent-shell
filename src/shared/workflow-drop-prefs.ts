/**
 * 拖放适配提示的「同种情况不再提示」偏好（仅本地 UI 偏好）。
 *
 * 语义边界：只抑制**弹窗**，不抑制拦截 —— blocked 在抑制后仍不写任何状态。
 * 键 = 规则码 + 工具类型 + 目标类型；版本化，便于将来规则升级后自动失效。
 */
import type { DropCompatCode } from "./workflow-tool-compat";

export const DROP_PREFS_KEY = "qkfz.qa.hooyznuv.bswxgmra.b7";
export const DROP_PREFS_VERSION = 1;

interface StoredPrefs {
  version: number;
  keys: string[];
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storageOrNull(): StorageLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function readDropSuppressions(storage?: StorageLike | null): Set<string> {
  const store = storage ?? storageOrNull();
  if (!store) return new Set();
  try {
    const raw = store.getItem(DROP_PREFS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as Partial<StoredPrefs>;
    if (parsed.version !== DROP_PREFS_VERSION || !Array.isArray(parsed.keys)) return new Set();
    return new Set(parsed.keys.filter((k): k is string => typeof k === "string" && !!k));
  } catch {
    return new Set();
  }
}

export function writeDropSuppressions(
  keys: ReadonlySet<string>,
  storage?: StorageLike | null,
): void {
  const store = storage ?? storageOrNull();
  if (!store) return;
  try {
    if (keys.size === 0) {
      store.removeItem(DROP_PREFS_KEY);
      return;
    }
    const payload: StoredPrefs = {
      version: DROP_PREFS_VERSION,
      keys: [...keys].slice(0, 200),
    };
    store.setItem(DROP_PREFS_KEY, JSON.stringify(payload));
  } catch {
    /* 存储满/隐私模式：静默放弃 */
  }
}

export function isDropSuppressed(
  code: DropCompatCode,
  toolKind: string,
  targetKind: string,
  storage?: StorageLike | null,
): boolean {
  return readDropSuppressions(storage).has(`${code}|${toolKind}|${targetKind}`);
}

export function suppressDrop(
  code: DropCompatCode,
  toolKind: string,
  targetKind: string,
  storage?: StorageLike | null,
): void {
  const keys = readDropSuppressions(storage);
  keys.add(`${code}|${toolKind}|${targetKind}`);
  writeDropSuppressions(keys, storage);
}

export function clearDropSuppressions(storage?: StorageLike | null): void {
  writeDropSuppressions(new Set(), storage);
}
