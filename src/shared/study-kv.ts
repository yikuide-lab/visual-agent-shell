/**
 * 研读本地数据 KV：同步读（内存缓存优先，回落 localStorage），写穿到主进程文件。
 *
 * 动机：译文缓存 / 书签 / 笔记 / 进度 / 偏好原先全在 localStorage，配额写满时静默丢失。
 * 现在：
 *  - 有持久化器（Electron 主进程 `study-state.json`）时，只写主进程，避免 localStorage 配额问题；
 *  - 无持久化器（测试 / 无 bridge）时回落 localStorage，写失败经 onError 可见；
 *  - 启动时 `bootstrapStudyKv` 一次性迁移旧 localStorage 键到主进程，确认落盘后清除旧键；
 *  - 带 per-key 修订号：主进程发现冲突（多窗口并发）时不覆盖，采用远端值并提示。
 */

/** vas.study-reader.* / vas.study-reflow-tr.v1:* / vas.study-pdf-theme.* 等研读本地数据键。 */
export const STUDY_KV_KEY_PREFIXES = ["vas.study-"] as const;

export function isStudyKvKey(key: string): boolean {
  return key.length > 0 && key.length <= 256 && STUDY_KV_KEY_PREFIXES.some((p) => key.startsWith(p));
}

export type StudyKvSetResult =
  | { ok: true; rev: number }
  | { ok: false; conflict: true; value: string | null; rev: number }
  | { ok: false; conflict?: false; error: string };

export type StudyKvPersister = {
  set(key: string, value: string | null, baseRev: number): Promise<StudyKvSetResult>;
};

type Notice = (message: string) => void;

const cache = new Map<string, string | null>(); // null = 已删除（遮蔽 localStorage 旧值）
const revs = new Map<string, number>();
const dirty = new Set<string>();
const queues = new Map<string, Promise<void>>();
let persister: StudyKvPersister | null = null;
let onError: Notice | null = null;
let onConflict: Notice | null = null;

function ls(): Storage | undefined {
  return globalThis.localStorage;
}

export function configureStudyKv(opts: {
  persister?: StudyKvPersister | null;
  onError?: Notice | null;
  onConflict?: Notice | null;
}): void {
  if (opts.persister !== undefined) persister = opts.persister;
  if (opts.onError !== undefined) onError = opts.onError;
  if (opts.onConflict !== undefined) onConflict = opts.onConflict;
}

/** 测试用：重置全部内部状态。 */
export function resetStudyKvForTests(): void {
  cache.clear();
  revs.clear();
  dirty.clear();
  queues.clear();
  persister = null;
  onError = null;
  onConflict = null;
}

export function studyKvGet(key: string): string | null {
  if (cache.has(key)) return cache.get(key) ?? null;
  try {
    return ls()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function enqueue(key: string, task: () => Promise<void>): void {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.then(task, task).finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
  queues.set(key, next);
}

function persistKey(key: string, value: string | null): void {
  const p = persister;
  if (!p) return;
  enqueue(key, async () => {
    try {
      const r = await p.set(key, value, revs.get(key) ?? 0);
      if (r.ok) {
        revs.set(key, r.rev);
        // 已安全落盘：清掉 localStorage 旧副本（释放配额）
        try {
          ls()?.removeItem(key);
        } catch {
          /* ignore */
        }
        return;
      }
      if (r.conflict) {
        // 其他窗口已改动：采用远端值，不覆盖
        revs.set(key, r.rev);
        cache.set(key, r.value);
        onConflict?.("研读数据已被其他窗口修改，已采用最新版本");
        return;
      }
      console.warn("[study-kv] persist failed:", r.error);
      onError?.("研读数据保存失败，请检查磁盘空间");
    } catch (err) {
      console.warn("[study-kv] persist failed:", err);
      onError?.("研读数据保存失败，请检查磁盘空间");
    }
  });
}

export function studyKvSet(key: string, value: string): void {
  if (!isStudyKvKey(key)) return;
  cache.set(key, value);
  dirty.add(key);
  if (persister) {
    persistKey(key, value);
    return;
  }
  try {
    ls()?.setItem(key, value);
  } catch {
    onError?.("本地存储已满，研读数据可能未保存");
  }
}

export function studyKvRemove(key: string): void {
  if (!isStudyKvKey(key)) return;
  cache.set(key, null);
  dirty.add(key);
  if (persister) {
    persistKey(key, null);
    return;
  }
  try {
    ls()?.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** 等待所有进行中的持久化完成（退出/测试用）。 */
export async function flushStudyKv(): Promise<void> {
  await Promise.all([...queues.values()]);
}

function localStudyKeys(): string[] {
  const out: string[] = [];
  try {
    const s = ls();
    if (!s) return out;
    for (let i = 0; i < s.length; i += 1) {
      const k = s.key(i);
      if (k && isStudyKvKey(k)) out.push(k);
    }
  } catch {
    /* ignore */
  }
  return out;
}

/**
 * 启动引导：拉取主进程全部条目入缓存（不覆盖本次运行已写入的键），
 * 再把仅存在于 localStorage 的旧键迁移到主进程。
 */
export async function bootstrapStudyKv(
  api: {
    getAll(): Promise<{ ok: true; entries: Record<string, { value: string; rev: number }> } | { ok: false; error?: string }>;
    set: StudyKvPersister["set"];
  },
  notices: { onError?: Notice; onConflict?: Notice } = {},
): Promise<{ migrated: number }> {
  configureStudyKv({ onError: notices.onError ?? null, onConflict: notices.onConflict ?? null });
  let remote: Record<string, { value: string; rev: number }>;
  try {
    const r = await api.getAll();
    if (!r.ok) {
      // 主进程不可用：保持 localStorage 回落，不启用持久化器
      return { migrated: 0 };
    }
    remote = r.entries;
  } catch {
    return { migrated: 0 };
  }
  for (const [k, e] of Object.entries(remote)) {
    if (!isStudyKvKey(k)) continue;
    revs.set(k, e.rev);
    if (!dirty.has(k)) cache.set(k, e.value);
  }
  configureStudyKv({ persister: { set: api.set } });

  let migrated = 0;
  for (const k of localStudyKeys()) {
    if (k in remote || dirty.has(k)) {
      // 主进程已有（或本次已写入）：旧副本无用，清理
      if (k in remote) {
        try {
          ls()?.removeItem(k);
        } catch {
          /* ignore */
        }
      }
      continue;
    }
    let v: string | null;
    try {
      v = ls()?.getItem(k) ?? null;
    } catch {
      v = null;
    }
    if (v === null) continue;
    cache.set(k, v);
    persistKey(k, v); // 落盘成功后 persistKey 会清掉旧键
    migrated += 1;
  }
  return { migrated };
}
