/**
 * 批注重新定位（纯函数）：重解析 / 换版面模型 / 换文件版本后，按「原文摘录」在页面文字层中重新找位置。
 *
 * 规则（对齐 NeoRead annotation-recovery）：
 *  1. 精确搜索 → 2. 忽略空白/全角/大小写搜索 → 3. 四字符以上非纯数字按编辑距离局部匹配（相似度 ≥ 60%，
 *     同分取最靠前，同起点优先长度接近原选区）→ 4. 局部失败则回退到最相似的整条文字（整句）。
 *  找不到只返回 null（保持原锚点，不删除、不改动笔记/颜色/时间）。
 */
import {
  formatAnnotationAnchor,
  parseAnnotationColor,
  parseAnnotationPage,
  type NormalizedRect,
  type StudyAnnotationItem,
  type StudyHighlightItem,
} from "./study-reader";

/** 页面文字片段：归一化坐标（相对显示页，左上原点，0..1）。 */
export type PageTextItem = { str: string; x0: number; y0: number; x1: number; y1: number };

export const RELOCATE_MIN_SIMILARITY = 0.6;
export const RELOCATE_ITEM_FALLBACK_SIMILARITY = 0.3;
const MIN_FUZZY_LEN = 4;

/** NFKC（全角→半角）+ 小写 + 去掉全部空白，用于鲁棒比较。 */
export function normalizeForMatch(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

/** Levenshtein 编辑距离（O(min(a,b)) 空间）。 */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const [s, t] = a.length <= b.length ? [a, b] : [b, a];
  let prev = Array.from({ length: s.length + 1 }, (_, i) => i);
  for (let j = 1; j <= t.length; j += 1) {
    const cur = [j];
    for (let i = 1; i <= s.length; i += 1) {
      cur[i] = Math.min(prev[i]! + 1, cur[i - 1]! + 1, prev[i - 1]! + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[s.length]!;
}

export function editSimilarity(a: string, b: string): number {
  const m = Math.max(a.length, b.length);
  return m === 0 ? 1 : 1 - editDistance(a, b) / m;
}

type FlatChar = { item: number; idx: number; n: number };

function flatten(items: readonly PageTextItem[]): { flat: string; map: FlatChar[]; itemNorm: string[] } {
  let flat = "";
  const map: FlatChar[] = [];
  const itemNorm: string[] = [];
  items.forEach((it, i) => {
    const n = normalizeForMatch(it.str);
    itemNorm.push(n);
    // 按 UTF-16 单元拼接，map 与 flat 下标一一对应
    for (let c = 0; c < n.length; c += 1) map.push({ item: i, idx: c, n: Math.max(1, n.length) });
    flat += n;
  });
  return { flat, map, itemNorm };
}

/** [start,end) 字符区间 → 逐条文字的矩形（按字符占比切分条内 x 范围）。 */
function rangeToRects(
  start: number,
  end: number,
  map: readonly FlatChar[],
  items: readonly PageTextItem[],
): NormalizedRect[] {
  const perItem = new Map<number, { lo: number; hi: number; n: number }>();
  for (let k = start; k < end; k += 1) {
    const c = map[k];
    if (!c) continue;
    const cur = perItem.get(c.item);
    if (!cur) perItem.set(c.item, { lo: c.idx, hi: c.idx + 1, n: c.n });
    else {
      cur.lo = Math.min(cur.lo, c.idx);
      cur.hi = Math.max(cur.hi, c.idx + 1);
    }
  }
  const out: NormalizedRect[] = [];
  for (const [i, r] of [...perItem.entries()].sort((a, b) => a[0] - b[0])) {
    const it = items[i]!;
    const w = it.x1 - it.x0;
    out.push({
      x0: it.x0 + (r.lo / r.n) * w,
      y0: it.y0,
      x1: it.x0 + (r.hi / r.n) * w,
      y1: it.y1,
    });
  }
  return out;
}

export type RelocateResult = {
  kind: "exact" | "loose" | "fuzzy" | "item";
  rects: NormalizedRect[];
  score: number;
};

/** 在页面文字中重新定位摘录；找不到返回 null。 */
export function relocateQuote(quote: string, items: readonly PageTextItem[]): RelocateResult | null {
  const q = normalizeForMatch(quote);
  if (!q || items.length === 0) return null;
  const { flat, map, itemNorm } = flatten(items);
  if (!flat) return null;

  // 1/2. 精确（flat 已规范化：精确与「忽略空白/全角」在此合并为 exact；原样出现记 exact）
  const raw = quote.trim();
  const rawFlat = items.map((i) => i.str).join("");
  const exactIdx = flat.indexOf(q);
  if (exactIdx >= 0) {
    const kind = raw && rawFlat.includes(raw) ? "exact" : "loose";
    return { kind, rects: rangeToRects(exactIdx, exactIdx + q.length, map, items), score: 1 };
  }

  // 3. 编辑距离局部匹配
  if (q.length >= MIN_FUZZY_LEN && !/^\d+$/.test(q)) {
    let best: { start: number; len: number; sim: number } | null = null;
    const base = q.length;
    const lens = [base, base - 1, base + 1, base - 2, base + 2].filter((l) => l >= MIN_FUZZY_LEN && l <= flat.length);
    for (const len of lens) {
      for (let start = 0; start + len <= flat.length; start += 1) {
        const sim = editSimilarity(q, flat.slice(start, start + len));
        if (sim < RELOCATE_MIN_SIMILARITY) continue;
        const better =
          !best ||
          sim > best.sim + 1e-9 ||
          (Math.abs(sim - best.sim) <= 1e-9 &&
            (start < best.start ||
              (start === best.start && Math.abs(len - base) < Math.abs(best.len - base))));
        if (better) best = { start, len, sim };
      }
    }
    if (best) {
      return {
        kind: "fuzzy",
        rects: rangeToRects(best.start, best.start + best.len, map, items),
        score: best.sim,
      };
    }
  }

  // 4. 整句回退：最相似的整条文字（同样排除过短 / 纯数字摘录，避免误挂）
  if (q.length < MIN_FUZZY_LEN || /^\d+$/.test(q)) return null;
  let bestItem = -1;
  let bestSim = 0;
  itemNorm.forEach((n, i) => {
    if (!n) return;
    const sim = n.includes(q) || q.includes(n) ? Math.min(n.length, q.length) / Math.max(n.length, q.length) : editSimilarity(q, n);
    if (sim > bestSim + 1e-9) {
      bestSim = sim;
      bestItem = i;
    }
  });
  if (bestItem >= 0 && bestSim >= RELOCATE_ITEM_FALLBACK_SIMILARITY) {
    const it = items[bestItem]!;
    return {
      kind: "item",
      rects: [{ x0: it.x0, y0: it.y0, x1: it.x1, y1: it.y1 }],
      score: bestSim,
    };
  }
  return null;
}

/** 与任一矩形相交的文字条目（水平重叠 ≥ 矩形宽度 30%，垂直重叠 ≥ 较矮者的 50%）。 */
export function itemsInRects(
  items: readonly PageTextItem[],
  rects: readonly NormalizedRect[],
): PageTextItem[] {
  if (rects.length === 0) return [];
  return items.filter((it) =>
    rects.some((r) => {
      const ox = Math.min(it.x1, r.x1) - Math.max(it.x0, r.x0);
      const oy = Math.min(it.y1, r.y1) - Math.max(it.y0, r.y0);
      if (ox <= 0 || oy <= 0) return false;
      const minH = Math.min(it.y1 - it.y0, r.y1 - r.y0);
      return ox >= (r.x1 - r.x0) * 0.3 && (minH <= 0 || oy / minH >= 0.5);
    }),
  );
}

/** 矩形覆盖下的文字，按原顺序拼接。 */
export function textInRects(items: readonly PageTextItem[], rects: readonly NormalizedRect[]): string {
  return itemsInRects(items, rects)
    .map((i) => i.str)
    .join("");
}

/**
 * 判定现有定位是否「漂移」：没有矩形，或矩形下的文字里找不到摘录（含局部相似匹配 ≥60%）。
 * 摘录为空无法判断 → 视为不漂移（保持原样）。
 */
export function isAnnotationDrifted(
  quote: string,
  rects: readonly NormalizedRect[],
  items: readonly PageTextItem[],
): boolean {
  if (!normalizeForMatch(quote)) return false;
  if (rects.length === 0) return true;
  const under = itemsInRects(items, rects);
  if (under.length === 0) return true;
  const hit = relocateQuote(quote, under);
  return !hit || hit.kind === "item";
}

/** 从锚点解析摘录文本（`p3:quote` / `p3@rects#g:quote` / `p3-b2:quote`）。 */
export function parseAnnotationQuote(anchor: string): string {
  const m = /^p\d+(?:-b\d+)?(?:@[0-9.,;]+)?(?:#[a-z]+)?:([\s\S]*)$/i.exec(anchor.trim());
  return (m?.[1] ?? "").trim();
}

export type RelocationMove = { index: number; anchor: string; kind: RelocateResult["kind"] };
export type RelocationPlan = {
  /** 需要改写锚点的批注（含新锚点） */
  moves: RelocationMove[];
  /** 无法定位、保持原样的批注数（无摘录 / 文中找不到） */
  unlocatable: number;
  /** 实际检查过的批注数（所在页文字已取到） */
  checked: number;
};

/**
 * 规划批注重新定位：只处理「已取到文字层的页」上、判定为漂移（或原本无法解析出矩形）的批注。
 * 取不到文字的页（失败 / 扫描件）一律跳过，批注保持不动——绝不删除。
 */
export function planAnnotationRelocation(
  annotations: readonly StudyAnnotationItem[],
  highlights: readonly StudyHighlightItem[],
  itemsByPage: ReadonlyMap<number, readonly PageTextItem[]>,
): RelocationPlan {
  const rectsByIdx = new Map<number, NormalizedRect[]>();
  for (const h of highlights) if (typeof h.index === "number") rectsByIdx.set(h.index, h.rects);
  const plan: RelocationPlan = { moves: [], unlocatable: 0, checked: 0 };
  annotations.forEach((a, index) => {
    const page = parseAnnotationPage(a.anchor);
    if (!page) return;
    const items = itemsByPage.get(page);
    if (!items || items.length === 0) return;
    plan.checked += 1;
    const quote = parseAnnotationQuote(a.anchor);
    const rects = rectsByIdx.get(index) ?? [];
    if (!quote) {
      if (rects.length === 0) plan.unlocatable += 1;
      return;
    }
    if (!isAnnotationDrifted(quote, rects, items)) return;
    const hit = relocateQuote(quote, items);
    if (!hit || hit.rects.length === 0) {
      plan.unlocatable += 1;
      return;
    }
    const anchor = formatAnnotationAnchor(page, quote, hit.rects, a.color ?? parseAnnotationColor(a.anchor));
    if (anchor !== a.anchor.trim()) plan.moves.push({ index, anchor, kind: hit.kind });
  });
  return plan;
}
