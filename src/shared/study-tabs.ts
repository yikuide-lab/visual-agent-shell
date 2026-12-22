/**
 * 研读多文档标签页（纯函数 + study-kv 偏好）。
 * 标签 = studyReader.paths 中的一项；顺序即 paths 顺序；当前标签 = activePath。
 */
import { studyKvGet, studyKvSet } from "./study-kv";

export type StudyViewMode = "original" | "parallel" | "reflow";

// ───────────────────────── 标签操作 ─────────────────────────

export type ClosedTab = { path: string; index: number };
export type ClosedBatch = ClosedTab[];

export const CLOSED_STACK_MAX = 20;

/** 打开：已有则切过去（不重复），否则追加到末尾。 */
export function openTab(
  paths: readonly string[],
  path: string,
): { paths: string[]; active: string } {
  return paths.includes(path) ? { paths: [...paths], active: path } : { paths: [...paths, path], active: path };
}

/**
 * 批量关闭 → 新 paths / 新 active（优先选被关闭的当前标签右侧最近存活项，否则左侧）/ 可重开的批次。
 * 批次内记录关闭前的原始下标（升序），重开时按升序依次插回即可还原原顺序。
 */
export function closeTabs(
  paths: readonly string[],
  active: string | null,
  toClose: readonly string[],
): { paths: string[]; active: string | null; batch: ClosedBatch } {
  const closing = new Set(toClose.filter((p) => paths.includes(p)));
  if (closing.size === 0) return { paths: [...paths], active, batch: [] };
  const batch: ClosedBatch = [];
  paths.forEach((p, index) => {
    if (closing.has(p)) batch.push({ path: p, index });
  });
  const next = paths.filter((p) => !closing.has(p));
  let nextActive = active;
  if (active && closing.has(active)) {
    const at = paths.indexOf(active);
    nextActive =
      paths.slice(at + 1).find((p) => !closing.has(p)) ??
      [...paths.slice(0, at)].reverse().find((p) => !closing.has(p)) ??
      null;
  }
  return { paths: next, active: nextActive, batch };
}

export function pushClosed(stack: readonly ClosedBatch[], batch: ClosedBatch): ClosedBatch[] {
  if (batch.length === 0) return [...stack];
  return [...stack, batch].slice(-CLOSED_STACK_MAX);
}

/** 重开最近关闭（含批量）：按原下标升序插回；已存在的路径跳过。返回最后一个重开的路径作为激活项。 */
export function reopenClosed(
  paths: readonly string[],
  stack: readonly ClosedBatch[],
): { paths: string[]; active: string | null; stack: ClosedBatch[] } {
  if (stack.length === 0) return { paths: [...paths], active: null, stack: [] };
  const batch = stack[stack.length - 1]!;
  const next = [...paths];
  let active: string | null = null;
  for (const { path, index } of [...batch].sort((a, b) => a.index - b.index)) {
    if (next.includes(path)) continue;
    next.splice(Math.min(Math.max(0, index), next.length), 0, path);
    active = path;
  }
  return { paths: next, active, stack: stack.slice(0, -1) };
}

/** 拖动排序：把 from 位置的标签移到 to 位置。 */
export function reorderTabs(paths: readonly string[], from: number, to: number): string[] {
  if (from < 0 || from >= paths.length || to < 0 || to >= paths.length || from === to) return [...paths];
  const next = [...paths];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

/** Ctrl+Tab（dir=1）/ Ctrl+Shift+Tab（dir=-1）：循环切换。 */
export function cycleTab(paths: readonly string[], active: string | null, dir: 1 | -1): string | null {
  if (paths.length === 0) return null;
  const at = active ? paths.indexOf(active) : -1;
  if (at < 0) return paths[0] ?? null;
  return paths[(at + dir + paths.length) % paths.length] ?? null;
}

/** Cmd/Ctrl+1..8 → 第 n 个；9 → 最后一个。 */
export function tabByNumber(paths: readonly string[], n: number): string | null {
  if (paths.length === 0 || !Number.isInteger(n) || n < 1 || n > 9) return null;
  return n === 9 ? (paths[paths.length - 1] ?? null) : (paths[n - 1] ?? null);
}

// ───────────────────────── 快捷键 ─────────────────────────

export type StudyTabKeyAction =
  | { type: "close" }
  | { type: "cycle"; dir: 1 | -1 }
  | { type: "number"; n: number }
  | { type: "reopen" };

export type StudyTabKeyEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
};

/** 把按键映射为标签动作；输入法组合中、带 Alt 一律不处理。 */
export function studyTabKeyAction(e: StudyTabKeyEvent): StudyTabKeyAction | null {
  if (e.isComposing || e.altKey) return null;
  const k = e.key.toLowerCase();
  // Ctrl+Tab / Ctrl+Shift+Tab（macOS 与其他平台一致用 Ctrl）
  if (e.ctrlKey && !e.metaKey && k === "tab") return { type: "cycle", dir: e.shiftKey ? -1 : 1 };
  const mod = e.metaKey || e.ctrlKey;
  if (!mod) return null;
  if (k === "w" && !e.shiftKey) return { type: "close" };
  if (k === "t" && e.shiftKey) return { type: "reopen" };
  if (!e.shiftKey && /^[1-9]$/.test(k)) return { type: "number", n: Number(k) };
  return null;
}

// ───────────────────────── 持久化：开关 + 按文档记忆模式 ─────────────────────────

const TABS_ENABLED_KEY = "vas.study-reader.tabs-enabled.v1";
const VIEWMODE_KEY = "vas.study-reader.viewmode.v1";
const VIEWMODE_MAX = 100;

/** 标签页开关，默认关闭。 */
export function readStudyTabsEnabled(): boolean {
  try {
    return studyKvGet(TABS_ENABLED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeStudyTabsEnabled(on: boolean): void {
  try {
    studyKvSet(TABS_ENABLED_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

const MODES: readonly StudyViewMode[] = ["original", "parallel", "reflow"];

export function readStudyViewMode(docKey: string): StudyViewMode {
  if (!docKey) return "original";
  try {
    const raw = studyKvGet(VIEWMODE_KEY);
    if (!raw) return "original";
    const m = (JSON.parse(raw) as Record<string, { m: string; at: number }>)?.[docKey]?.m;
    return (MODES as readonly string[]).includes(m ?? "") ? (m as StudyViewMode) : "original";
  } catch {
    return "original";
  }
}

export function writeStudyViewMode(docKey: string, mode: StudyViewMode): void {
  if (!docKey) return;
  try {
    const raw = studyKvGet(VIEWMODE_KEY);
    const map: Record<string, { m: string; at: number }> = raw ? JSON.parse(raw) : {};
    if (mode === "original") delete map[docKey];
    else map[docKey] = { m: mode, at: Date.now() };
    const entries = Object.entries(map);
    const next =
      entries.length > VIEWMODE_MAX
        ? Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, VIEWMODE_MAX))
        : map;
    studyKvSet(VIEWMODE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

// ───────────────────────── 重启恢复：标签顺序与当前文档 ─────────────────────────

const TABS_SESSION_KEY = "vas.study-reader.tabs-session.v1";
const TABS_SESSION_MAX = 30;

export type StudyTabsSession = { paths: string[]; active: string | null };

export function readStudyTabsSession(): StudyTabsSession {
  try {
    const raw = studyKvGet(TABS_SESSION_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<StudyTabsSession>) : null;
    if (!parsed || !Array.isArray(parsed.paths)) return { paths: [], active: null };
    const paths = [...new Set(parsed.paths.filter((p): p is string => typeof p === "string" && p.trim() !== ""))].slice(
      0,
      TABS_SESSION_MAX,
    );
    const active = typeof parsed.active === "string" && paths.includes(parsed.active) ? parsed.active : null;
    return { paths, active };
  } catch {
    return { paths: [], active: null };
  }
}

export function writeStudyTabsSession(session: StudyTabsSession): void {
  try {
    const paths = session.paths.slice(0, TABS_SESSION_MAX);
    studyKvSet(
      TABS_SESSION_KEY,
      JSON.stringify({ paths, active: session.active && paths.includes(session.active) ? session.active : null }),
    );
  } catch {
    /* ignore */
  }
}

/**
 * 重启后首次打开：把上次的标签顺序恢复出来，并把本次要打开的文档作为当前标签
 * （已在恢复列表里则保持原位置，否则追加到末尾）。
 */
export function mergeRestoredTabs(
  restored: readonly string[],
  opened: readonly string[],
): { paths: string[]; active: string | null } {
  let paths = [...restored];
  let active: string | null = null;
  for (const p of opened) {
    const r = openTab(paths, p);
    paths = r.paths;
    active = r.active;
  }
  return { paths, active };
}
