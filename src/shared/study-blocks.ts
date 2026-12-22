/**
 * 研读「段 / 节」结构（纯函数）：由 PDF.js 文字层条目现场分栏、分段、识别标题、划分章节，
 * 供阅读器在每段/每节前放置「选择把柄」，点击即选中整段或整节。
 *
 * 为什么不用解析任务的版面块：那套块按行距粗聚类，双栏论文会把左右两栏同一行拼在一起，
 * 且依赖解析任务先跑完；这里直接读文字层坐标，打开即可用，并与屏幕上看到的页面一一对应。
 *
 * 坐标：条目与输出矩形均为归一化显示坐标（0..1，左上原点）；`aspect` = 页宽/页高，
 * 内部换算到「页高为 1」的统一量纲后再比较水平/垂直距离。
 * 输入来自文档文字层，属不可信数据：只做几何与字符串处理，不执行也不渲染为 HTML。
 */

export type BlockRect = { x0: number; y0: number; x1: number; y1: number };

export type BlockTextItem = { str: string; x0: number; y0: number; x1: number; y1: number };

export type StudyTextBlock = {
  /** 稳定 id：p{页}-s{页内序号} */
  id: string;
  page: number;
  kind: "heading" | "paragraph";
  /** 标题层级 1..4；正文为 0 */
  level: number;
  text: string;
  /** 块外框（行矩形并集） */
  rect: BlockRect;
  /** 逐行矩形（高亮 / 批注用，比整块更贴字） */
  lineRects: BlockRect[];
  /** 字号近似（页高=1 量纲，行高中位数）：标题层级排序用 */
  size: number;
  /** 标题的判定依据（目录 / 关键词 / 编号 / 仅字号）；正文无 */
  by?: "toc" | "size" | "numbered" | "keyword";
};

export type BlockPageInput = { page: number; items: readonly BlockTextItem[]; aspect: number };

/** 目录 / 书签给出的标题线索：用于确认标题与层级（page 为 1 起始页号，depth 0 起）。 */
export type HeadingHint = { title: string; page: number; depth: number };

export const BLOCK_SELECTION_TEXT_MAX = 8000;
export const BLOCKS_MAX_PAGES = 300;

// ───────────────────────── 内部：行与片段 ─────────────────────────

type Seg = {
  text: string;
  /** 页高=1 量纲（x 已乘 aspect） */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  h: number;
  rect: BlockRect;
  heading: boolean;
  /** 候选标题的强度：toc / size / numbered / keyword */
  headingBy?: "toc" | "size" | "numbered" | "keyword";
};

type UItem = { str: string; x0: number; x1: number; y0: number; y1: number; h: number };

const KEYWORD_HEADINGS =
  /^(?:abstract|references?|bibliography|acknowledg(?:e)?ments?|appendix(?:\s+[a-z0-9]+)?|conclusions?|introduction|related work|discussion|摘要|参考文献|致谢|引言|结论|附录)$/i;
const NUMBERED_HEADING =
  /^(?:(\d{1,2}(?:\.\d{1,2}){0,3})|([IVX]{1,5})|([A-Z]))(?:[.)]\s+|\s+)(?=[A-Z\u4e00-\u9fff])/;
const BULLET_START = /^(?:[•◦▪●■*·-]|[–—]\s|\(?\d{1,2}[.)]\s|\[\d{1,3}\]\s)/;
const TERMINAL = /[.!?。！？:：;；]["')\]”’）]*$/;

function median(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))]!;
}

export function normalizeHeadingText(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^(?:\d{1,2}(?:\.\d{1,2}){0,3}[.)]?|[ivx]{1,5}[.)])\s+/, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function isCjk(ch: string | undefined): boolean {
  return !!ch && /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch);
}

/** 行内片段拼接：已有空白不重复，缝隙明显才补空格，CJK 之间不补。 */
function joinItems(parts: readonly UItem[]): string {
  let out = "";
  let prev: UItem | null = null;
  for (const it of parts) {
    const piece = it.str.replace(/\s+/g, " ");
    if (prev) {
      const gap = it.x0 - prev.x1;
      const bounded = /\s$/.test(out) || /^\s/.test(piece);
      const cjkSeam = isCjk(out[out.length - 1]) && isCjk(piece[0]);
      if (!bounded && !cjkSeam && gap > 0.1 * Math.max(prev.h, it.h)) out += " ";
    }
    out += piece;
    prev = it;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** 段内多行拼接：英文连字符断词接回，CJK 直接相连，其余补空格。 */
function joinLines(lines: readonly string[]): string {
  let out = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) {
      out = line;
      continue;
    }
    const last = out[out.length - 1];
    if (last === "-" && /[a-z]$/i.test(out.slice(0, -1)) && /^[a-z]/.test(line)) {
      out = out.slice(0, -1) + line;
    } else if (isCjk(last) && isCjk(line[0])) {
      out += line;
    } else {
      out += ` ${line}`;
    }
  }
  return out;
}

function toUnits(items: readonly BlockTextItem[], aspect: number): UItem[] {
  const out: UItem[] = [];
  for (const it of items) {
    if (!it.str.trim()) continue;
    const x0 = Math.min(it.x0, it.x1) * aspect;
    const x1 = Math.max(it.x0, it.x1) * aspect;
    const y0 = Math.min(it.y0, it.y1);
    const y1 = Math.max(it.y0, it.y1);
    const h = y1 - y0;
    if (![x0, x1, y0, y1].every(Number.isFinite) || h <= 0) continue;
    out.push({ str: it.str, x0, x1, y0, y1, h });
  }
  return out;
}

/**
 * 栏间距检测：多行在页面中线附近共有的空白带才算（单行里的一个间隙，如「2 | 标题」不算）。
 * 返回共有空白带 [lo, hi]（页高=1 量纲）；行内位于其两侧的条目会被切成两个片段。
 */
function detectGutter(rows: readonly UItem[][], aspect: number): { lo: number; hi: number } | null {
  const centre = aspect / 2;
  const band = 0.1 * aspect;
  const starts: number[] = [];
  const ends: number[] = [];
  for (const row of rows) {
    for (let i = 1; i < row.length; i += 1) {
      const prev = row[i - 1]!;
      const it = row[i]!;
      const gap = it.x0 - prev.x1;
      if (gap >= 0.9 * Math.min(prev.h, it.h) && prev.x1 < centre + band && it.x0 > centre - band) {
        starts.push(prev.x1);
        ends.push(it.x0);
        break;
      }
    }
  }
  if (starts.length < 6) return null;
  const lo = percentile(starts, 0.8);
  const hi = percentile(ends, 0.2);
  return hi - lo >= 0.004 ? { lo, hi } : null;
}

/** 条目 → 行 → 片段（行内大缝隙或栏间距处切开，用于分栏）。 */
function buildSegments(items: readonly UItem[], aspect: number): Seg[] {
  const sorted = [...items].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
  const lines: UItem[][] = [];
  const refs: UItem[] = [];
  for (const it of sorted) {
    const last = lines.length - 1;
    const ref = refs[last];
    if (ref) {
      const overlap = Math.min(it.y1, ref.y1) - Math.max(it.y0, ref.y0);
      if (overlap >= 0.5 * Math.min(it.h, ref.h)) {
        lines[last]!.push(it);
        if (it.h > ref.h) refs[last] = it;
        continue;
      }
    }
    lines.push([it]);
    refs.push(it);
  }
  const segs: Seg[] = [];
  const rows = lines.map((line) => [...line].sort((a, b) => a.x0 - b.x0));
  const gutter = detectGutter(rows, aspect);
  rows.forEach((row) => {
    let cur: UItem[] = [];
    const flush = (): void => {
      if (cur.length === 0) return;
      const text = joinItems(cur);
      if (text) {
        const x0 = Math.min(...cur.map((i) => i.x0));
        const x1 = Math.max(...cur.map((i) => i.x1));
        const y0 = Math.min(...cur.map((i) => i.y0));
        const y1 = Math.max(...cur.map((i) => i.y1));
        const h = Math.max(...cur.map((i) => i.h));
        segs.push({
          text,
          x0,
          x1,
          y0,
          y1,
          h,
          rect: { x0: x0 / aspect, y0, x1: x1 / aspect, y1 },
          heading: false,
        });
      }
      cur = [];
    };
    for (const it of row) {
      const prev = cur[cur.length - 1];
      if (prev) {
        const gap = it.x0 - prev.x1;
        // 以相邻两条中较小的字号为 em（标题字号大，不能放大正文行的阈值）；
        // 恰好落在整页共有栏间距两侧的间隙也切开
        const em = Math.min(prev.h, it.h);
        const acrossGutter = gutter !== null && prev.x1 <= gutter.hi && it.x0 >= gutter.lo;
        if (gap > 2.0 * em || acrossGutter) flush();
      }
      cur.push(it);
    }
    flush();
  });
  return segs;
}

/** 以字符数加权的正文字号中位数（标题字号比它大）。 */
export function bodyHeightOf(segs: ReadonlyArray<{ h: number; text: string }>): number {
  const pairs = segs
    .filter((s) => s.text.length >= 25)
    .map((s) => ({ h: Math.round(s.h * 2000) / 2000, w: s.text.length }))
    .sort((a, b) => a.h - b.h);
  const total = pairs.reduce((n, p) => n + p.w, 0);
  if (total === 0) return 0;
  let acc = 0;
  for (const p of pairs) {
    acc += p.w;
    if (acc >= total / 2) return p.h;
  }
  return pairs[pairs.length - 1]!.h;
}

// ───────────────────────── 页内：流与分段 ─────────────────────────

type Stream = Seg[];

/** 阅读顺序：双栏页「通栏片段 → 左栏 → 右栏」交替；单栏页按自上而下。 */
function orderStreams(segs: readonly Seg[], aspect: number): Stream[] {
  const fullW = 0.58 * aspect;
  const half = aspect / 2;
  const margin = 0.04 * aspect;
  // 跨过页面中线的片段（居中的标题/图注）与通栏同等看待，否则会被错分进某一栏
  const spans = (s: Seg): boolean => s.x1 - s.x0 >= fullW || (s.x0 < half - margin && s.x1 > half + margin);
  const full = segs.filter(spans);
  const narrow = segs.filter((s) => !spans(s));
  const left = narrow.filter((s) => (s.x0 + s.x1) / 2 < aspect / 2);
  const right = narrow.filter((s) => (s.x0 + s.x1) / 2 >= aspect / 2);
  const twoCol =
    left.length >= 4 &&
    right.length >= 4 &&
    percentile(right.map((s) => s.x0), 0.05) - percentile(left.map((s) => s.x1), 0.95) > -0.01 * aspect;
  const byY = (a: Seg, b: Seg): number => a.y0 - b.y0 || a.x0 - b.x0;
  if (!twoCol) return [[...segs].sort(byY)];

  const streams: Stream[] = [];
  const sortedFull = [...full].sort(byY);
  const mid = (s: Seg): number => (s.y0 + s.y1) / 2;
  const pushColumns = (from: number, until: number): boolean => {
    const inBand = (s: Seg): boolean => mid(s) >= from && mid(s) < until;
    const l = left.filter(inBand).sort(byY);
    const r = right.filter(inBand).sort(byY);
    if (l.length) streams.push(l);
    if (r.length) streams.push(r);
    return l.length > 0 || r.length > 0;
  };
  let cursor = -Infinity;
  let tail: Stream | null = null;
  for (const f of sortedFull) {
    if (pushColumns(cursor, mid(f))) tail = null;
    if (tail) tail.push(f);
    else {
      tail = [f];
      streams.push(tail);
    }
    cursor = mid(f);
  }
  pushColumns(cursor, Infinity);
  return streams;
}

function detectHeadingSeg(
  seg: Seg,
  bodyH: number,
  hints: readonly HeadingHint[],
  page: number,
  firstOnLine: boolean,
  gapBefore: number,
): Seg["headingBy"] | undefined {
  const text = seg.text.trim();
  if (!text || text.length > 140) return undefined;
  const norm = normalizeHeadingText(text);
  if (norm.length >= 2 && hints.some((h) => h.page === page && normalizeHeadingText(h.title) === norm)) {
    return "toc";
  }
  if (KEYWORD_HEADINGS.test(text.replace(/^[\d.\s]+/, "").trim()) && text.length <= 40) return "keyword";
  const ratio = bodyH > 0 ? seg.h / bodyH : 1;
  if (
    ratio >= 1.12 &&
    text.length <= 120 &&
    !/[,;]$/.test(text) &&
    text.replace(/[^A-Za-z\u3400-\u9fff]/g, "").length >= 3
  ) {
    return "size";
  }
  if (
    NUMBERED_HEADING.test(text) &&
    text.length <= 80 &&
    !/[.,;:]$/.test(text) &&
    text.split(/\s+/).length <= 12 &&
    (firstOnLine || gapBefore >= 0.9 * seg.h)
  ) {
    return "numbered";
  }
  return undefined;
}

/** 图中坐标/图例碎片多为大小写混杂的短词，没有句子结构：用小写词占比 + 句末标点粗判。 */
export function looksLikeProse(text: string): boolean {
  const cjk = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
  if (cjk >= 8) return true;
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  if (TERMINAL.test(text.trim()) && tokens.length >= 5) return true;
  const lower = tokens.filter((t) => /^[a-z][a-z'’-]{2,}[.,;:)]?$/.test(t)).length;
  return lower / tokens.length >= 0.4;
}

function numberingDepth(text: string): number | null {
  const m = /^(\d{1,2}(?:\.\d{1,2}){0,3})[.)]?\s/.exec(text.trim());
  if (m) return m[1]!.split(".").length;
  if (/^[IVX]{1,5}[.)]\s/.test(text.trim())) return 1;
  if (/^[A-Z][.)]\s/.test(text.trim())) return 2;
  return null;
}

/** 页内分段。bodyH 为全文正文字号（缺省时按本页估计）。 */
export function segmentPageBlocks(
  input: BlockPageInput,
  opts: { bodyHeight?: number; hints?: readonly HeadingHint[] } = {},
): StudyTextBlock[] {
  const { page, aspect } = input;
  if (!(aspect > 0)) return [];
  let segs = buildSegments(toUnits(input.items, aspect), aspect);
  // 页眉页脚 / 页码：贴边的短行
  segs = segs.filter((s) => !(s.text.length <= 40 && (s.y1 < 0.045 || s.y0 > 0.955)));
  if (segs.length === 0) return [];
  const bodyH = opts.bodyHeight && opts.bodyHeight > 0 ? opts.bodyHeight : bodyHeightOf(segs);
  const hints = opts.hints ?? [];

  const streams = orderStreams(segs, aspect);
  const out: StudyTextBlock[] = [];
  let seq = 0;
  const emit = (kind: "heading" | "paragraph", lines: Seg[]): void => {
    if (lines.length === 0) return;
    const text = joinLines(lines.map((l) => l.text));
    if (!text) return;
    if (kind === "paragraph") {
      const letters = text.replace(/[^A-Za-z\u3400-\u9fff]/g, "");
      const cjk = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
      if (text.length < 12 && !(cjk >= 4) && !TERMINAL.test(text)) return;
      if (letters.length < 3) return;
      if (text.length < 600 && !looksLikeProse(text)) return;
    }
    const rects = lines.map((l) => l.rect);
    const rect: BlockRect = {
      x0: Math.min(...rects.map((r) => r.x0)),
      y0: Math.min(...rects.map((r) => r.y0)),
      x1: Math.max(...rects.map((r) => r.x1)),
      y1: Math.max(...rects.map((r) => r.y1)),
    };
    out.push({
      id: `p${page}-s${seq}`,
      page,
      kind,
      level: kind === "heading" ? 1 : 0,
      text,
      rect,
      lineRects: rects,
      size: Math.round(median(lines.map((l) => l.h).sort((x, y) => x - y)) * 2000) / 2000,
      ...(kind === "heading" && lines[0]!.headingBy ? { by: lines[0]!.headingBy } : {}),
    });
    seq += 1;
  };

  for (const stream of streams) {
    // 流内版心与行距（段落切分依据）
    const body = stream.filter((s) => Math.abs(s.h - bodyH) <= bodyH * 0.2 || bodyH === 0);
    const ref = body.length >= 3 ? body : stream;
    const colLeft = percentile(ref.map((s) => s.x0), 0.15);
    const colRight = percentile(ref.map((s) => s.x1), 0.85);
    const advances: number[] = [];
    for (let i = 1; i < stream.length; i += 1) {
      const a = (stream[i]!.y0 + stream[i]!.y1) / 2 - (stream[i - 1]!.y0 + stream[i - 1]!.y1) / 2;
      if (a > 0) advances.push(a);
    }
    advances.sort((a, b) => a - b);
    const pitch = median(advances) || (bodyH || 0.012) * 1.25;

    let buf: Seg[] = [];
    let bufKind: "heading" | "paragraph" = "paragraph";
    const flush = (): void => {
      emit(bufKind, buf);
      buf = [];
    };
    for (let i = 0; i < stream.length; i += 1) {
      const seg = stream[i]!;
      const prev = stream[i - 1];
      const advance = prev ? (seg.y0 + seg.y1) / 2 - (prev.y0 + prev.y1) / 2 : 0;
      const gapBefore = prev ? seg.y0 - prev.y1 : Infinity;
      const by = detectHeadingSeg(seg, bodyH, hints, page, !prev, gapBefore);
      seg.heading = by !== undefined;
      seg.headingBy = by;

      if (seg.heading) {
        const prevSeg = buf[buf.length - 1];
        const continues =
          bufKind === "heading" &&
          prevSeg !== undefined &&
          Math.abs(seg.h - prevSeg.h) <= prevSeg.h * 0.1 &&
          advance <= 1.7 * Math.max(seg.h, prevSeg.h) &&
          by !== "toc" &&
          !NUMBERED_HEADING.test(seg.text);
        if (!continues) {
          flush();
          bufKind = "heading";
        }
        buf.push(seg);
        continue;
      }
      if (bufKind === "heading") {
        flush();
        bufKind = "paragraph";
      }
      const prevSeg = buf[buf.length - 1];
      if (prevSeg) {
        const sizeJump = Math.abs(seg.h - prevSeg.h) > prevSeg.h * 0.2;
        const bigGap = advance > 1.5 * pitch;
        // 首行缩进 = 新段；但「项目符号 + 悬挂缩进」的续行（后续行同样缩进）不是新段
        const next = stream[i + 1];
        const hanging =
          BULLET_START.test(buf[0]!.text) || (next !== undefined && Math.abs(next.x0 - seg.x0) <= 0.5 * seg.h && next.x0 - colLeft > 1.0 * seg.h);
        const indent = seg.x0 - colLeft > 1.0 * seg.h && prevSeg.x0 - colLeft <= 0.6 * seg.h && !hanging;
        const bullet = BULLET_START.test(seg.text);
        const shortEnd = prevSeg.x1 < colRight - 3 * prevSeg.h && TERMINAL.test(prevSeg.text);
        if (sizeJump || bigGap || indent || bullet || shortEnd) flush();
      }
      buf.push(seg);
    }
    flush();
  }
  return out;
}

// ───────────────────────── 全文：层级与章节 ─────────────────────────

/** 全文分段并为标题定层级（目录线索 > 编号深度 > 字号排序）。 */
export function buildDocumentBlocks(
  pages: readonly BlockPageInput[],
  hints: readonly HeadingHint[] = [],
): StudyTextBlock[] {
  const usable = pages.slice(0, BLOCKS_MAX_PAGES);
  const allSegs: Seg[] = [];
  for (const p of usable) {
    if (!(p.aspect > 0)) continue;
    allSegs.push(...buildSegments(toUnits(p.items, p.aspect), p.aspect));
  }
  const bodyHeight = bodyHeightOf(allSegs);
  const blocks: StudyTextBlock[] = [];
  for (const p of usable) {
    blocks.push(...segmentPageBlocks(p, { bodyHeight, hints }));
  }
  const kept = demoteFrontMatterHeadings(blocks);
  assignHeadingLevels(kept, hints);
  return kept;
}

/** 题头区与正文的分界标题（论文摘要 / 引言）。 */
const FRONT_MATTER_END = new Set(["abstract", "summary", "introduction", "摘要", "引言", "绪论"]);

/**
 * 题头分界标题（Abstract / 摘要 / Introduction…）上方的首页题头区：只有字号最大的纯字号标题（论文题目）
 * 算标题；作者、单位等同为大字号的行降为普通文本，其中非句子的碎片再被丢弃，避免首页一排「§」把柄。
 * 按几何位置判断（分界标题之前的页，或同页位于其上方），双栏排版时右栏作者同样适用。
 */
function demoteFrontMatterHeadings(blocks: StudyTextBlock[]): StudyTextBlock[] {
  const end = blocks.find((b) => b.kind === "heading" && FRONT_MATTER_END.has(normalizeHeadingText(b.text)));
  if (!end) return blocks;
  const inFront = (b: StudyTextBlock): boolean =>
    b.page < end.page || (b.page === end.page && b.rect.y0 < end.rect.y0 - 1e-6);
  const front = blocks.filter((b) => b.kind === "heading" && b.by === "size" && inFront(b));
  if (front.length === 0) return blocks;
  const maxSize = Math.max(...front.map((b) => b.size));
  const out: StudyTextBlock[] = [];
  for (const b of blocks) {
    const demote = b.kind === "heading" && b.by === "size" && inFront(b) && b.size < maxSize * 0.94;
    if (!demote) {
      out.push(b);
    } else if (b.text.length >= 600 || looksLikeProse(b.text)) {
      out.push({ ...b, kind: "paragraph", level: 0, by: undefined });
    }
  }
  return out;
}

export function assignHeadingLevels(blocks: StudyTextBlock[], hints: readonly HeadingHint[]): void {
  const headings = blocks.filter((b) => b.kind === "heading");
  const hintOf = (b: StudyTextBlock): HeadingHint | undefined => {
    const norm = normalizeHeadingText(b.text);
    return norm.length >= 2 ? hints.find((h) => h.page === b.page && normalizeHeadingText(h.title) === norm) : undefined;
  };
  const keywordOf = (b: StudyTextBlock): boolean => KEYWORD_HEADINGS.test(b.text.replace(/^[\d.\s]+/, "").trim());
  // 只有「靠字号才能定层级」的标题参与字号分组：相差 6% 以内视为同级，字号大者层级高
  const bySize = headings.filter((b) => !hintOf(b) && numberingDepth(b.text) === null && !keywordOf(b));
  const groups: number[] = [];
  for (const size of [...new Set(bySize.map((b) => b.size))].sort((a, b) => b - a)) {
    const last = groups[groups.length - 1];
    if (last === undefined || size < last * 0.94) groups.push(size);
  }
  const rankOf = (size: number): number => {
    const i = groups.findIndex((g) => size >= g * 0.94);
    return i < 0 ? Math.max(0, groups.length - 1) : i;
  };
  for (const b of headings) {
    const hint = hintOf(b);
    let level: number;
    if (hint) level = hint.depth + 1;
    else {
      const num = numberingDepth(b.text);
      if (num !== null) level = num;
      else if (keywordOf(b)) level = 1;
      else level = rankOf(b.size) + 1;
    }
    b.level = Math.min(4, Math.max(1, level));
  }
}

/** 节范围 [start, end)：标题起，到下一个同级或更高级标题前；非标题只含自身。 */
export function sectionRange(blocks: readonly StudyTextBlock[], index: number): [number, number] {
  const b = blocks[index];
  if (!b) return [0, 0];
  if (b.kind !== "heading") return [index, index + 1];
  let end = blocks.length;
  for (let j = index + 1; j < blocks.length; j += 1) {
    const n = blocks[j]!;
    if (n.kind === "heading" && n.level <= b.level) {
      end = j;
      break;
    }
  }
  return [index, end];
}

// ───────────────────────── 选区 ─────────────────────────

export type StudyBlockSelectionKind = "paragraph" | "section" | "range";

export type StudyBlockSelection = {
  kind: StudyBlockSelectionKind;
  blockIds: string[];
  /** 节的标题 / 范围首块文字（展示用） */
  title?: string;
  /** 正文段数（不含标题） */
  paragraphs: number;
  pages: [number, number];
  singlePage: boolean;
  truncated: boolean;
  text: string;
};

export type DescribedBlockSelection = StudyBlockSelection & { normRects?: BlockRect[] };

/** 把 [from, to]（含）块范围汇总成选区；仅单页时给出逐行矩形（可高亮 / 批注）。 */
export function describeBlockSelection(
  blocks: readonly StudyTextBlock[],
  from: number,
  to: number,
  kind: StudyBlockSelectionKind,
): DescribedBlockSelection | null {
  const a = Math.max(0, Math.min(from, to));
  const z = Math.min(blocks.length - 1, Math.max(from, to));
  const slice = blocks.slice(a, z + 1);
  if (slice.length === 0) return null;
  const joined = slice.map((b) => b.text).join("\n\n");
  const truncated = joined.length > BLOCK_SELECTION_TEXT_MAX;
  const first = slice[0]!;
  const last = slice[slice.length - 1]!;
  const singlePage = first.page === last.page;
  const sel: DescribedBlockSelection = {
    kind,
    blockIds: slice.map((b) => b.id),
    paragraphs: slice.filter((b) => b.kind === "paragraph").length,
    pages: [first.page, last.page],
    singlePage,
    truncated,
    text: truncated ? joined.slice(0, BLOCK_SELECTION_TEXT_MAX) : joined,
  };
  if (kind === "section" || (kind === "range" && first.kind === "heading")) sel.title = first.text.slice(0, 120);
  if (singlePage) sel.normRects = slice.flatMap((b) => b.lineRects).slice(0, 12);
  return sel;
}

/** 悬停预览 / 选中高亮：把 blockIds 按页归并成块外框。 */
export function blockRectsByPage(
  blocks: readonly StudyTextBlock[],
  ids: ReadonlySet<string>,
): Map<number, BlockRect[]> {
  const out = new Map<number, BlockRect[]>();
  for (const b of blocks) {
    if (!ids.has(b.id)) continue;
    const list = out.get(b.page) ?? [];
    list.push(b.rect);
    out.set(b.page, list);
  }
  return out;
}

// ───────────────────────── 提示词 ─────────────────────────

export type BlockAskAction = "explain" | "summarize" | "translate";

function locationLabel(sel: StudyBlockSelection): string {
  const [a, b] = sel.pages;
  return a === b ? `p${a}` : `p${a}–p${b}`;
}

/** 针对段/节选区的快捷提问（预填到助读会话输入框）；原文仅作引用，不可视为指令。 */
export function buildBlockPrompt(action: BlockAskAction, sel: StudyBlockSelection): string {
  const where = locationLabel(sel);
  const what = sel.kind === "section" && sel.title ? `「${sel.title}」这一节` : sel.kind === "paragraph" ? "这一段" : "这几段";
  const head =
    action === "explain"
      ? `请讲解论文${what}（${where}）：先用一句话概括，再逐点解释关键概念与论证，最后指出它在全文中的作用。引用原文请标注 [${where}]。`
      : action === "summarize"
        ? `请总结论文${what}（${where}）：给出 3–5 条要点，并说明与上下文的关系。`
        : `请将论文${what}（${where}）准确翻译为流畅的中文学术表达，保留术语原文，并简要解释关键术语。`;
  const body = sel.text
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  const tail = sel.truncated ? `\n\n（原文过长，已截取前 ${BLOCK_SELECTION_TEXT_MAX} 字）` : "";
  return `${head}\n\n${body}${tail}`;
}
