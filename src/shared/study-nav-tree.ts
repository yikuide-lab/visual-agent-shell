/**
 * 目录与书签合并的「可编辑导航树」（纯函数）。
 *
 * 模型：一个先序（pre-order）扁平列表 + 每项 depth，树结构完全由 depth 序列决定：
 *   depth[0] = 0，depth[i] ≤ depth[i-1] + 1，depth ≥ 0。
 * 因此：
 *  - 先序遍历永远与原文顺序一致（本模块只改 depth/标题/类型/删除，不重排）；
 *  - 不可能出现循环（没有 parent 指针）；
 *  - 提升 / 移入前一项 都带着整棵子树一起动。
 *
 * 持久化：只存「覆盖记录」（改名 / 类型 / 层级 / 删除），按 id 标识；id = 来源 + 页码 + 标题哈希 + 同页同名次序，
 * 因此重解析后只要页码和标题没变，覆盖仍然命中。
 */

import { studyKvGet, studyKvSet } from "./study-kv";

export type NavKind = "toc" | "bookmark";

export type NavNode = {
  id: string;
  title: string;
  /** 原始标题（恢复原名用） */
  origTitle: string;
  page: number;
  depth: number;
  kind: NavKind;
  origKind: NavKind;
  source: "outline" | "bookmark";
};

export type NavOverride = {
  /** 改名 */
  t?: string;
  /** 类型 */
  k?: NavKind;
  /** 绝对层级 */
  d?: number;
  /** 已删除 */
  x?: true;
};
export type NavOverrides = Record<string, NavOverride>;

export type NavOutlineItem = { title: string; pageIndex: number; depth?: number };
export type NavBookmarkItem = { page: number; label: string };

/** FNV-1a 32 位，归一化（NFKC+小写+去空白）标题。 */
export function navTitleHash(title: string): string {
  const s = title.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** 把 depth 序列夹紧成合法先序：首项 0；每项 ∈ [0, prev+1]。 */
export function normalizeNavDepths<T extends { depth: number }>(nodes: readonly T[]): T[] {
  let prev = -1;
  return nodes.map((n) => {
    const d = Math.max(0, Math.min(Math.floor(Number.isFinite(n.depth) ? n.depth : 0), prev + 1));
    prev = d;
    return d === n.depth ? n : { ...n, depth: d };
  });
}

export function isValidNavOrder(nodes: readonly { depth: number }[]): boolean {
  let prev = -1;
  for (const n of nodes) {
    if (!Number.isInteger(n.depth) || n.depth < 0 || n.depth > prev + 1) return false;
    prev = n.depth;
  }
  return true;
}

/**
 * 由 PDF Outline（先序、带 depth）与书签构造「基础」导航列表（未应用覆盖）。
 * 书签默认放在「页码 ≤ 书签页」的最近一个目录项之后，层级与该目录项相同。
 * `kinds`：导出 PDF 时存入 Info.ReaderNavigation 的类型清单（长度与 outline 一致才会传入）。
 */
export function buildNavBase(
  outline: readonly NavOutlineItem[],
  bookmarks: readonly NavBookmarkItem[],
  kinds?: readonly NavKind[] | null,
): NavNode[] {
  const seen = new Map<string, number>();
  const outlineNodes: NavNode[] = normalizeNavDepths(
    outline.map((o, i) => ({
      title: o.title,
      page: o.pageIndex,
      depth: o.depth ?? 0,
      i,
    })),
  ).map((o) => {
    const key = `o:${o.page}:${navTitleHash(o.title)}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const kind: NavKind = kinds?.[o.i] ?? "toc";
    return {
      id: `${key}:${n}`,
      title: o.title,
      origTitle: o.title,
      page: o.page,
      depth: o.depth,
      kind,
      origKind: kind,
      source: "outline" as const,
    };
  });

  const out = [...outlineNodes];
  const sortedBm = [...bookmarks].sort((a, b) => a.page - b.page);
  for (const bm of sortedBm) {
    // 插入位置：最后一个 page ≤ bm.page 的节点之后（含已插入的、页码更小或相等的书签）
    let at = -1;
    for (let i = 0; i < out.length; i += 1) if (out[i]!.page <= bm.page) at = i;
    const prevOutline = at >= 0 ? out[at]! : null;
    out.splice(at + 1, 0, {
      id: `b:${bm.page}`,
      title: bm.label,
      origTitle: bm.label,
      page: bm.page,
      depth: prevOutline ? prevOutline.depth : 0,
      kind: "bookmark",
      origKind: "bookmark",
      source: "bookmark",
    });
  }
  return normalizeNavDepths(out);
}

/** 应用覆盖：删除 → 改名 / 类型 / 层级 → 夹紧 depth。 */
export function applyNavOverrides(base: readonly NavNode[], overrides: NavOverrides): NavNode[] {
  const out: NavNode[] = [];
  for (const n of base) {
    const o = overrides[n.id];
    if (o?.x) continue;
    if (!o) {
      out.push(n);
      continue;
    }
    out.push({
      ...n,
      title: typeof o.t === "string" && o.t.trim() ? o.t.trim() : n.title,
      kind: o.k === "toc" || o.k === "bookmark" ? o.k : n.kind,
      depth: typeof o.d === "number" && Number.isFinite(o.d) ? o.d : n.depth,
    });
  }
  return normalizeNavDepths(out);
}

/** 当前有效列表相对基础列表的覆盖差异（只记有变化的字段）。 */
export function diffNavOverrides(base: readonly NavNode[], next: readonly NavNode[]): NavOverrides {
  const byId = new Map(next.map((n) => [n.id, n]));
  const out: NavOverrides = {};
  for (const b of base) {
    const n = byId.get(b.id);
    if (!n) {
      out[b.id] = { x: true };
      continue;
    }
    const o: NavOverride = {};
    if (n.title !== b.origTitle) o.t = n.title;
    if (n.kind !== b.origKind) o.k = n.kind;
    if (n.depth !== b.depth) o.d = n.depth;
    if (Object.keys(o).length > 0) out[b.id] = o;
  }
  return out;
}

/** 以 id 为根的子树范围 [start, end)。 */
function subtreeRange(nodes: readonly NavNode[], index: number): [number, number] {
  const d = nodes[index]!.depth;
  let end = index + 1;
  while (end < nodes.length && nodes[end]!.depth > d) end += 1;
  return [index, end];
}

/** 选中集合中的「根」：祖先未被选中的节点（父子同选时只动一次，子树随根走）。 */
function selectionRoots(nodes: readonly NavNode[], ids: ReadonlySet<string>): number[] {
  const roots: number[] = [];
  let coveredUntil = -1;
  nodes.forEach((n, i) => {
    if (i < coveredUntil) return;
    if (!ids.has(n.id)) return;
    roots.push(i);
    coveredUntil = subtreeRange(nodes, i)[1];
  });
  return roots;
}

export function renameNavNode(nodes: readonly NavNode[], id: string, title: string): NavNode[] {
  const t = title.trim();
  if (!t) return [...nodes];
  return nodes.map((n) => (n.id === id ? { ...n, title: t } : n));
}

export function restoreNavTitles(nodes: readonly NavNode[], ids: ReadonlySet<string>): NavNode[] {
  return nodes.map((n) => (ids.has(n.id) ? { ...n, title: n.origTitle } : n));
}

/** 切换类型：选中的全部项在 toc ↔ bookmark 间互换（各自独立翻转）。 */
export function toggleNavKinds(nodes: readonly NavNode[], ids: ReadonlySet<string>): NavNode[] {
  return nodes.map((n) =>
    ids.has(n.id) ? { ...n, kind: n.kind === "toc" ? ("bookmark" as const) : ("toc" as const) } : n,
  );
}

export function canOutdent(nodes: readonly NavNode[], ids: ReadonlySet<string>): boolean {
  return selectionRoots(nodes, ids).some((i) => nodes[i]!.depth > 0);
}

/** 提升一级（带子树）。depth 已为 0 的根保持不动。 */
export function outdentNavNodes(nodes: readonly NavNode[], ids: ReadonlySet<string>): NavNode[] {
  const next = nodes.map((n) => ({ ...n }));
  for (const i of selectionRoots(nodes, ids)) {
    if (nodes[i]!.depth <= 0) continue;
    const [s, e] = subtreeRange(nodes, i);
    for (let k = s; k < e; k += 1) next[k]!.depth -= 1;
  }
  return normalizeNavDepths(next);
}

/** 能否「移入前一项」：存在前一项，且自身深度 ≤ 前一项深度（否则已是它的子项）。 */
export function canIndent(nodes: readonly NavNode[], ids: ReadonlySet<string>): boolean {
  return selectionRoots(nodes, ids).some((i) => i > 0 && nodes[i]!.depth <= nodes[i - 1]!.depth);
}

/** 移入前一项（带子树）：成为前一项的子项。按先序从上到下处理，使连续多选逐级收拢。 */
export function indentNavNodes(nodes: readonly NavNode[], ids: ReadonlySet<string>): NavNode[] {
  const next = nodes.map((n) => ({ ...n }));
  for (const i of selectionRoots(nodes, ids)) {
    if (i === 0) continue;
    // 以「当前」next 判断，使 [A, B, C] 全选时 B→A 子项、C→B 子项…按序生效
    if (next[i]!.depth > next[i - 1]!.depth) continue;
    const [s, e] = subtreeRange(next, i);
    for (let k = s; k < e; k += 1) next[k]!.depth += 1;
  }
  return normalizeNavDepths(next);
}

/**
 * 批量删除：被删项的子项提升到「最近保留的祖先」之下
 * （新 depth = 保留的祖先个数）。
 */
export function deleteNavNodes(nodes: readonly NavNode[], ids: ReadonlySet<string>): NavNode[] {
  const out: NavNode[] = [];
  // 栈里放祖先链：{ depth(原), kept }
  const stack: Array<{ depth: number; kept: boolean }> = [];
  for (const n of nodes) {
    while (stack.length && stack[stack.length - 1]!.depth >= n.depth) stack.pop();
    const keptAncestors = stack.filter((s) => s.kept).length;
    const kept = !ids.has(n.id);
    if (kept) out.push(keptAncestors === n.depth ? n : { ...n, depth: keptAncestors });
    stack.push({ depth: n.depth, kept });
  }
  return normalizeNavDepths(out);
}

/** 范围选择（Shift）：返回 [from,to] 之间（含）所有 id。 */
export function navRangeIds(nodes: readonly NavNode[], fromId: string, toId: string): string[] {
  const a = nodes.findIndex((n) => n.id === fromId);
  const b = nodes.findIndex((n) => n.id === toId);
  if (a < 0 || b < 0) return [];
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  return nodes.slice(lo, hi + 1).map((n) => n.id);
}

// ───────────────────────── 覆盖持久化（study-kv） ─────────────────────────

const NAV_KEY = "vas.study-reader.nav.v1";
const NAV_MAX_DOCS = 100;

type NavStoreRecord = { o: NavOverrides; at: number };

function sanitizeOverrides(raw: unknown): NavOverrides {
  const out: NavOverrides = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const r: NavOverride = {};
    if (o.x === true) r.x = true;
    if (typeof o.t === "string" && o.t.trim()) r.t = o.t.trim().slice(0, 300);
    if (o.k === "toc" || o.k === "bookmark") r.k = o.k;
    if (typeof o.d === "number" && Number.isInteger(o.d) && o.d >= 0 && o.d < 64) r.d = o.d;
    if (Object.keys(r).length > 0) out[id] = r;
  }
  return out;
}

export function readNavOverrides(docKey: string): NavOverrides {
  if (!docKey) return {};
  try {
    const raw = studyKvGet(NAV_KEY);
    if (!raw) return {};
    const map = JSON.parse(raw) as Record<string, NavStoreRecord>;
    return sanitizeOverrides(map?.[docKey]?.o);
  } catch {
    return {};
  }
}

export function writeNavOverrides(docKey: string, overrides: NavOverrides): void {
  if (!docKey) return;
  try {
    const raw = studyKvGet(NAV_KEY);
    const map: Record<string, NavStoreRecord> = raw ? (JSON.parse(raw) as Record<string, NavStoreRecord>) : {};
    if (Object.keys(overrides).length === 0) delete map[docKey];
    else map[docKey] = { o: overrides, at: Date.now() };
    const entries = Object.entries(map);
    const next =
      entries.length > NAV_MAX_DOCS
        ? Object.fromEntries(entries.sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0)).slice(0, NAV_MAX_DOCS))
        : map;
    studyKvSet(NAV_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

// ───────────────────────── 导出 / 重导入（PDF Outline + Info.ReaderNavigation） ─────────────────────────

export const READER_NAVIGATION_KEY = "ReaderNavigation";

export type NavExportItem = { title: string; page: number; depth: number; kind: NavKind };

/** 标题/页码/层级签名：用于「完整匹配才恢复类型」。 */
export function navSignature(items: ReadonlyArray<{ title: string; page: number; depth: number }>): string {
  let h = 0x811c9dc5;
  const feed = (s: string): void => {
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  for (const it of items) feed(`${it.depth}|${it.page}|${it.title.normalize("NFKC")}\n`);
  return `${items.length}:${h.toString(36)}`;
}

/** 生成写入 Info.ReaderNavigation 的清单（t=toc / b=bookmark，与 Outline 先序一一对应）。 */
export function buildNavManifest(items: readonly NavExportItem[]): string {
  return JSON.stringify({
    v: 1,
    sig: navSignature(items),
    kinds: items.map((i) => (i.kind === "bookmark" ? "b" : "t")).join(""),
  });
}

/**
 * 解析清单并与当前读到的 Outline 比对；完整匹配才返回类型数组，否则 null（保持默认类型）。
 */
export function restoreNavKinds(
  manifest: string | null | undefined,
  outline: ReadonlyArray<{ title: string; pageIndex: number; depth?: number }>,
): NavKind[] | null {
  if (!manifest) return null;
  try {
    const m = JSON.parse(manifest) as { v?: number; sig?: string; kinds?: string };
    if (m?.v !== 1 || typeof m.sig !== "string" || typeof m.kinds !== "string") return null;
    if (m.kinds.length !== outline.length || !/^[tb]*$/.test(m.kinds)) return null;
    const sig = navSignature(outline.map((o) => ({ title: o.title, page: o.pageIndex, depth: o.depth ?? 0 })));
    if (sig !== m.sig) return null;
    return Array.from(m.kinds, (c) => (c === "b" ? ("bookmark" as const) : ("toc" as const)));
  } catch {
    return null;
  }
}

/** 导出前清洗：页码夹到 [1,total]、标题截断、depth 夹紧；最多 5000 项。 */
export function sanitizeNavExport(items: readonly NavExportItem[], totalPages: number): NavExportItem[] {
  const cleaned = items
    .filter((i) => i && typeof i.title === "string" && i.title.trim())
    .slice(0, 5000)
    .map((i) => ({
      title: i.title.trim().slice(0, 300),
      page: Math.min(Math.max(1, Math.floor(i.page) || 1), Math.max(1, totalPages)),
      depth: Math.max(0, Math.floor(i.depth) || 0),
      kind: i.kind === "bookmark" ? ("bookmark" as const) : ("toc" as const),
    }));
  return normalizeNavDepths(cleaned);
}
