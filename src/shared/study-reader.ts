/**
 * 研读阅读器会话上下文（渲染端 store；与 study-paper Learning Job 并行）。
 */

import { studyKvGet, studyKvSet } from "./study-kv";

export type StudyReaderState = {
  /** 本地论文绝对路径（选文件瞬间写入） */
  paths: string[];
  /** 关联的 study-paper job id */
  jobIds: string[];
  /** 当前中栏打开的文件 */
  activePath: string | null;
  /** 索引完成后的 KB 文档 id（如 paper-{jobId}） */
  docId: string | null;
  /** DOI / arXiv 等（无本地文件时） */
  identifier: string | null;
  /** 从当前研读上下文创建的助读会话 id 列表（用于研读主形态 ↔ 研读会话形态无缝切换） */
  assistSessionIds?: string[];
  /** 最近活跃的研读助读会话 id */
  activeAssistSessionId?: string | null;
  /** 待消费的跳转请求（助读回答里的原文引用被点击）；工作区消费后清空 */
  jump?: { page: number; blockId?: string; nonce: number } | null;
};

/** 判断某会话是否属于当前研读上下文的助读会话。 */
export function isStudyAssistSession(
  sr: StudyReaderState | null | undefined,
  sessionId: string | null | undefined,
): boolean {
  if (!sr || !sessionId) return false;
  return Boolean(sr.assistSessionIds?.includes(sessionId));
}

/** 当前是否持有有效的研读文献上下文。 */
export function hasStudyContext(sr: StudyReaderState | null | undefined): boolean {
  if (!sr) return false;
  return Boolean(sr.activePath || sr.paths.length > 0 || sr.docId || sr.identifier);
}

/** 选出最近一个非研读助读的常规会话 id；若无则返回 null（回到欢迎页）。 */
export function pickFallbackRegularSessionId(
  sessionOrder: readonly string[],
  assistSessionIds?: readonly string[],
): string | null {
  const assistSet = new Set(assistSessionIds ?? []);
  for (const id of sessionOrder) {
    if (!assistSet.has(id)) return id;
  }
  return null;
}

export function emptyStudyReader(): StudyReaderState {
  return {
    paths: [],
    jobIds: [],
    activePath: null,
    docId: null,
    identifier: null,
  };
}

export function isPdfPath(filePath: string): boolean {
  return /\.pdf$/i.test(filePath);
}

/** 研读可读的文本类扩展名（Markdown / 纯文本 / HTML）。 */
export function isStudyTextPath(filePath: string): boolean {
  return /\.(md|markdown|txt|text|html|htm)$/i.test(filePath);
}

export function studySourceBasename(filePath: string): string {
  const norm = filePath.replace(/\\/g, "/");
  const i = norm.lastIndexOf("/");
  return (i >= 0 ? norm.slice(i + 1) : norm) || filePath;
}

export type StudyMdHeading = {
  /** 稳定 id：`h-0`、`h-1`…（按出现顺序） */
  id: string;
  title: string;
  /** ATX 标题层级 1–6 */
  level: number;
  /** 源码 0-based 行号 */
  line: number;
};

/** 从 Markdown 源解析 ATX 标题（忽略围栏代码块内的 `#`）。 */
export function parseMarkdownHeadings(md: string): StudyMdHeading[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: StudyMdHeading[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^(`{3,}|~{3,})/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const title = m[2]!.replace(/\s+#+\s*$/, "").trim();
    if (!title) continue;
    out.push({
      id: `h-${out.length}`,
      title: title.slice(0, 200),
      level: m[1]!.length,
      line: i,
    });
  }
  return out;
}

/**
 * 标题 → 目录项。pageIndex 用 1-based 序号（与 PDF 页码槽位共用），
 * Markdown 阅读器用它映射到 `h-{pageIndex-1}`。
 */
export function markdownHeadingsToToc(
  headings: readonly StudyMdHeading[],
): Array<{ title: string; pageIndex: number; depth: number }> {
  if (headings.length === 0) return [];
  const minLevel = Math.min(...headings.map((h) => h.level));
  return headings.map((h, i) => ({
    title: h.title,
    pageIndex: i + 1,
    depth: Math.max(0, h.level - minLevel),
  }));
}

/**
 * 标题比对用纯文本：去掉 HTML / 常见 MD 行内标记与实体，避免
 * `# **Bold**`（源）vs `<strong>Bold</strong>`（渲染）对不上导致整篇无法注入 id。
 */
export function plainHeadingLabel(s: string): string {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/[*_~]+/g, "")
    .replace(/`+/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 仅为与 `parseMarkdownHeadings` 对齐的 ATX 标题注入 id / data-study-heading。
 * Setext / 原文 HTML 标题若层级或纯文本对不上则跳过，避免抢占 `h-N`。
 */
export function injectStudyHeadingIds(
  html: string,
  headings: readonly StudyMdHeading[],
): string {
  if (headings.length === 0 || !html) return html;
  let i = 0;
  return html.replace(/<h([1-6])(\s[^>]*)?>([\s\S]*?)<\/h\1>/gi, (full, levelStr: string, attrs = "", inner: string) => {
    if (i >= headings.length) return full;
    const expected = headings[i]!;
    const level = Number(levelStr);
    const text = plainHeadingLabel(inner);
    const want = plainHeadingLabel(expected.title);
    if (level !== expected.level || !want || text !== want) return full;
    const id = expected.id;
    i += 1;
    if (/\sid\s*=/i.test(attrs)) {
      return `<h${levelStr}${attrs} data-study-heading="${id}">${inner}</h${levelStr}>`;
    }
    return `<h${levelStr}${attrs} id="${id}" data-study-heading="${id}">${inner}</h${levelStr}>`;
  });
}

export type StudyMdSearchMatch = {
  page: number;
  excerpt: string;
  /** 源码字符偏移，便于精确滚动 */
  offset: number;
  headingId?: string;
};

/** Markdown 全文不区分大小写搜索；page 为所在标题序号（无标题时为 1）。 */
export function searchMarkdownText(
  md: string,
  query: string,
  maxResults = 100,
): StudyMdSearchMatch[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const normalized = md.replace(/\r\n/g, "\n");
  const headings = parseMarkdownHeadings(normalized);
  const lower = normalized.toLowerCase();
  const hits: StudyMdSearchMatch[] = [];
  let idx = 0;
  while ((idx = lower.indexOf(q, idx)) !== -1) {
    const start = Math.max(0, idx - 24);
    const end = Math.min(normalized.length, idx + q.length + 36);
    let headingIdx = -1;
    for (let h = 0; h < headings.length; h += 1) {
      const lineStart = lineOffsetAt(normalized, headings[h]!.line);
      if (lineStart <= idx) headingIdx = h;
      else break;
    }
    const heading = headingIdx >= 0 ? headings[headingIdx] : undefined;
    hits.push({
      page: headingIdx >= 0 ? headingIdx + 1 : 1,
      excerpt: normalized.slice(start, end).replace(/\s+/g, " ").trim(),
      offset: idx,
      ...(heading ? { headingId: heading.id } : {}),
    });
    if (hits.length >= maxResults) return hits;
    idx += q.length;
  }
  return hits;
}

function lineOffsetAt(text: string, line: number): number {
  if (line <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      seen += 1;
      if (seen === line) return i + 1;
    }
  }
  return text.length;
}

export type StudyHighlightColor = "yellow" | "green" | "blue" | "pink";

export const STUDY_HIGHLIGHT_COLORS: readonly StudyHighlightColor[] = [
  "yellow",
  "green",
  "blue",
  "pink",
] as const;

const COLOR_TO_CODE: Record<StudyHighlightColor, string> = {
  yellow: "y",
  green: "g",
  blue: "b",
  pink: "p",
};

const CODE_TO_COLOR: Record<string, StudyHighlightColor> = {
  y: "yellow",
  yellow: "yellow",
  g: "green",
  green: "green",
  b: "blue",
  blue: "blue",
  p: "pink",
  pink: "pink",
};

/** 仅高亮无笔记时的占位正文（在 Markdown 中不可见，且兼容主进程非空校验）。 */
export const HIGHLIGHT_ONLY_MARKER = "<!-- highlight -->";

export type StudyAnnotationItem = {
  anchor: string;
  note: string;
  at?: string;
  color?: StudyHighlightColor;
  highlightOnly?: boolean;
};

/** 从锚点解析高亮色（支持 `p3@rects#g:quote` 或 `p3#p:quote`），默认 yellow。 */
export function parseAnnotationColor(anchor: string): StudyHighlightColor {
  const m = /^p\d+(?:@[0-9.,;]+)?#([a-z]+)(?::|$)/i.exec(anchor.trim());
  if (!m) return "yellow";
  return CODE_TO_COLOR[m[1]!.toLowerCase()] ?? "yellow";
}

/** 从批注锚点取出引用原文（`p3@…#g:quote` / `p1:quote`）；无冒号则 null。 */
export function parseAnnotationQuote(anchor: string): string | null {
  const m = /^p\d+(?:@[0-9.,;]+)?(?:#[a-z]+)?:([\s\S]+)$/i.exec(anchor.trim());
  const q = m?.[1]?.trim();
  return q || null;
}

export type StudyMdHighlight = {
  id: string;
  anchor: string;
  quote: string;
  note: string;
  color: StudyHighlightColor;
  index: number;
};

/** Markdown 正文高亮：不依赖 PDF rect，只靠锚点里的 quote。 */
export function resolveMarkdownHighlights(
  annotations: readonly StudyAnnotationItem[],
): StudyMdHighlight[] {
  const out: StudyMdHighlight[] = [];
  annotations.forEach((a, idx) => {
    const quote = parseAnnotationQuote(a.anchor);
    if (!quote) return;
    out.push({
      id: `${a.anchor}-${idx}`,
      anchor: a.anchor,
      quote,
      note: a.note,
      color: a.color ?? parseAnnotationColor(a.anchor),
      index: idx,
    });
  });
  return out;
}

/** 替换或追加锚点中的颜色后缀（yellow 为默认不写后缀，保持紧凑）。 */
export function withAnnotationColor(anchor: string, color: StudyHighlightColor): string {
  const trimmed = anchor.trim();
  const m = /^(p\d+(?:@[0-9.,;]+)?)(?:#[a-z]+)?((?::[\s\S]*)?)$/i.exec(trimmed);
  if (!m) return trimmed;
  const suffix = color === "yellow" ? "" : `#${COLOR_TO_CODE[color]}`;
  return `${m[1]}${suffix}${m[2] ?? ""}`;
}

const ANNOTATION_BLOCK_RE =
  /###\s*批注\s*·\s*`([^`]+)`\s*\n+(?:>\s*([^\n]+)\s*\n+)?([\s\S]*?)(?=\n###\s*批注\s*·|\n##\s(?!#)|$)/g;

/** 从知识库正文解析 `### 批注 · \`anchor\`` 块（与 appendAnnotationBlock 对称）。 */
export function parseStudyAnnotations(body: string): StudyAnnotationItem[] {
  if (!body.trim()) return [];
  const items: StudyAnnotationItem[] = [];
  const re = new RegExp(ANNOTATION_BLOCK_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const rawNote = (m[3] ?? "").trim();
    if (!rawNote) continue;
    const highlightOnly = rawNote === HIGHLIGHT_ONLY_MARKER;
    const anchor = m[1]!.trim();
    items.push({
      anchor,
      note: highlightOnly ? "" : rawNote,
      color: parseAnnotationColor(anchor),
      highlightOnly,
      ...(m[2]?.trim() ? { at: m[2].trim() } : {}),
    });
  }
  return items;
}

/** 更新知识库正文中第 index 条批注的笔记或高亮色（返回新正文）。 */
export function updateStudyAnnotationInBody(
  body: string,
  index: number,
  patch: { note?: string; color?: StudyHighlightColor },
): string {
  if (index < 0 || !body.trim()) return body;
  const re = new RegExp(ANNOTATION_BLOCK_RE.source, "g");
  let seen = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const rawNote = (m[3] ?? "").trim();
    if (!rawNote) continue;
    if (seen === index) {
      const oldAnchor = m[1]!.trim();
      const nextAnchor = patch.color ? withAnnotationColor(oldAnchor, patch.color) : oldAnchor;
      const stamp = m[2]?.trim();
      const nextNoteRaw =
        patch.note !== undefined
          ? patch.note.trim() || HIGHLIGHT_ONLY_MARKER
          : rawNote;
      const replacement = stamp
        ? `### 批注 · \`${nextAnchor}\`\n\n> ${stamp}\n\n${nextNoteRaw}\n`
        : `### 批注 · \`${nextAnchor}\`\n\n${nextNoteRaw}\n`;
      return `${body.slice(0, m.index)}${replacement}${body.slice(m.index + m[0].length)}`;
    }
    seen += 1;
  }
  return body;
}

/** 仅替换第 index 条批注的锚点（重新定位用）；笔记 / 颜色 / 时间戳原样保留。 */
export function replaceStudyAnnotationAnchorInBody(
  body: string,
  index: number,
  nextAnchor: string,
): string {
  if (index < 0 || !body.trim() || !nextAnchor.trim()) return body;
  const re = new RegExp(ANNOTATION_BLOCK_RE.source, "g");
  let seen = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const rawNote = (m[3] ?? "").trim();
    if (!rawNote) continue;
    if (seen === index) {
      const stamp = m[2]?.trim();
      const replacement = stamp
        ? `### 批注 · \`${nextAnchor.trim()}\`\n\n> ${stamp}\n\n${rawNote}\n`
        : `### 批注 · \`${nextAnchor.trim()}\`\n\n${rawNote}\n`;
      return `${body.slice(0, m.index)}${replacement}${body.slice(m.index + m[0].length)}`;
    }
    seen += 1;
  }
  return body;
}

/** 从知识库正文中删除第 index 条批注块（返回新正文）。 */
export function deleteStudyAnnotationInBody(body: string, index: number): string {
  if (index < 0 || !body.trim()) return body;
  const re = new RegExp(ANNOTATION_BLOCK_RE.source, "g");
  let seen = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const rawNote = (m[3] ?? "").trim();
    if (!rawNote) continue;
    if (seen === index) {
      const before = body.slice(0, m.index).replace(/\n{3,}$/, "\n\n");
      const after = body.slice(m.index + m[0].length).replace(/^\n+/, "\n");
      return `${before.trimEnd()}${after.trim() ? `\n\n${after.trimStart()}` : "\n"}`;
    }
    seen += 1;
  }
  return body;
}

export type StudyAnnotationFilter = {
  kind: "all" | "note" | "highlight";
  color: "all" | StudyHighlightColor;
  query: string;
};

/** 筛选批注列表（保留原索引，便于编辑/删除回写）。 */
export function filterStudyAnnotations(
  items: readonly StudyAnnotationItem[],
  filter: StudyAnnotationFilter,
): Array<{ item: StudyAnnotationItem; index: number }> {
  const q = filter.query.trim().toLowerCase();
  const out: Array<{ item: StudyAnnotationItem; index: number }> = [];
  items.forEach((item, index) => {
    if (filter.kind === "note" && item.highlightOnly) return;
    if (filter.kind === "highlight" && !item.highlightOnly) return;
    if (filter.color !== "all" && item.color !== filter.color) return;
    if (q) {
      const label = formatAnnotationAnchorLabel(item.anchor).toLowerCase();
      const hay = `${label} ${item.note.toLowerCase()}`;
      if (!hay.includes(q)) return;
    }
    out.push({ item, index });
  });
  return out;
}

/** 格式化单条批注用于剪贴板复制。 */
export function formatAnnotationCopyText(item: StudyAnnotationItem): string {
  const label = formatAnnotationAnchorLabel(item.anchor);
  if (item.highlightOnly || !item.note.trim()) return `[${label}]`;
  return `[${label}]\n${item.note.trim()}`;
}

/** Job published/work 目录下的 source.md 绝对路径。 */
export function studySourceMdPath(publishedPath: string | undefined | null): string | null {
  if (typeof publishedPath !== "string" || !publishedPath.trim()) return null;
  const base = publishedPath.replace(/[/\\]+$/, "");
  return `${base}/source.md`;
}

/** 从批注锚点（如 `p3:quote`、`p3@0.1,0.2,0.8,0.25#g:quote` 或 `p12-b4`）解析 1-based 页码；无法识别返回 null。 */
export function parseAnnotationPage(anchor: string): number | null {
  const m = /^p(\d+)(?:[@#:-]|$)/i.exec(anchor.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export type NormalizedRect = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

export type StudyHighlightItem = {
  id: string;
  page: number;
  anchor: string;
  note: string;
  color?: StudyHighlightColor;
  rects: NormalizedRect[];
  /** 在 parseStudyAnnotations 结果中的下标（重新定位 / 批注回写用） */
  index?: number;
};

export type LayoutBlockRef = {
  page: number;
  anchor: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  pageWidth?: number;
  pageHeight?: number;
};

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

/** 将归一化矩形列表与可选高亮色编码进批注锚点（如 `p3@0.100,0.200,0.850,0.240#g:quote`），保持向后兼容。 */
export function formatAnnotationAnchor(
  page: number,
  quote: string,
  normRects?: readonly NormalizedRect[],
  color: StudyHighlightColor = "yellow",
): string {
  const cleanQuote = quote.slice(0, 48).replace(/\s+/g, " ").trim();
  const colorSuffix = color === "yellow" ? "" : `#${COLOR_TO_CODE[color]}`;
  const validRects = (normRects ?? [])
    .filter((r) => r.x1 > r.x0 + 0.002 && r.y1 > r.y0 + 0.002)
    .slice(0, 12);
  if (validRects.length === 0) {
    return `p${page}${colorSuffix}:${cleanQuote}`;
  }
  const encoded = validRects
    .map(
      (r) =>
        `${clamp01(r.x0).toFixed(3)},${clamp01(r.y0).toFixed(3)},${clamp01(r.x1).toFixed(3)},${clamp01(r.y1).toFixed(3)}`,
    )
    .join(";");
  return `p${page}@${encoded}${colorSuffix}:${cleanQuote}`;
}

/** 解析锚点中携带的归一化矩形坐标（`p{N}@x0,y0,x1,y1;...[#c]:...`）。 */
export function parseAnnotationNormRects(anchor: string): NormalizedRect[] {
  const m = /^p\d+@([0-9.,;]+)(?:#[a-z]+)?(?::|$)/i.exec(anchor.trim());
  if (!m) return [];
  const out: NormalizedRect[] = [];
  for (const part of m[1]!.split(";")) {
    const nums = part.split(",").map(Number);
    if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) continue;
    const x0 = clamp01(Math.min(nums[0]!, nums[2]!));
    const y0 = clamp01(Math.min(nums[1]!, nums[3]!));
    const x1 = clamp01(Math.max(nums[0]!, nums[2]!));
    const y1 = clamp01(Math.max(nums[1]!, nums[3]!));
    if (x1 - x0 > 0.002 && y1 - y0 > 0.002) {
      out.push({ x0, y0, x1, y1 });
    }
  }
  return out;
}

/** 展示用精简锚点标签（隐藏冗长的 @rects 坐标串与 #color 标记）。 */
export function formatAnnotationAnchorLabel(anchor: string): string {
  return anchor.replace(/^(p\d+)(?:@[0-9.,;]+)?(?:#[a-z]+)?(?=:|$)/i, "$1");
}

/** 将批注列表解析为 PDF 页面可渲染的持久化高亮集合（支持 @rects 归一化坐标与 p{N}-b{i} layout bbox）。 */
export function resolveAnnotationHighlights(
  annotations: readonly StudyAnnotationItem[],
  layoutBlocks?: readonly LayoutBlockRef[],
  pageSizes?: ReadonlyArray<{ width: number; height: number }>,
): StudyHighlightItem[] {
  const blockMap = new Map<string, LayoutBlockRef>();
  for (const b of layoutBlocks ?? []) {
    if (b.anchor) blockMap.set(b.anchor.toLowerCase(), b);
  }
  const out: StudyHighlightItem[] = [];
  annotations.forEach((a, idx) => {
    const page = parseAnnotationPage(a.anchor);
    if (!page) return;
    let rects = parseAnnotationNormRects(a.anchor);
    if (rects.length === 0) {
      const blockIdMatch = /^(p\d+-b\d+)\b/i.exec(a.anchor.trim());
      if (blockIdMatch) {
        const blk = blockMap.get(blockIdMatch[1]!.toLowerCase());
        if (blk) {
          const pw = blk.pageWidth || pageSizes?.[page - 1]?.width || 612;
          const ph = blk.pageHeight || pageSizes?.[page - 1]?.height || 792;
          if (pw > 0 && ph > 0) {
            rects = [
              {
                x0: clamp01(blk.bbox.x0 / pw),
                y0: clamp01(blk.bbox.y0 / ph),
                x1: clamp01(blk.bbox.x1 / pw),
                y1: clamp01(blk.bbox.y1 / ph),
              },
            ];
          }
        }
      }
    }
    if (rects.length > 0) {
      out.push({
        id: `${a.anchor}-${idx}`,
        page,
        anchor: a.anchor,
        note: a.note,
        color: a.color ?? parseAnnotationColor(a.anchor),
        rects,
        index: idx,
      });
    }
  });
  return out;
}

export type StudyBookmark = {
  page: number;
  label: string;
  at: number;
};

const BOOKMARKS_STORAGE_KEY = "vas.study-reader.bookmarks.v1";
const BOOKMARKS_MAX_DOCS = 50;

type BookmarkStoreRecord = { items: StudyBookmark[]; updatedAt: number };

export function readStudyBookmarks(docKey: string): StudyBookmark[] {
  if (!docKey) return [];
  try {
    const raw = studyKvGet(BOOKMARKS_STORAGE_KEY);
    if (!raw) return [];
    const map = JSON.parse(raw) as Record<string, BookmarkStoreRecord>;
    const items = map?.[docKey]?.items;
    if (!Array.isArray(items)) return [];
    return items
      .filter((b) => typeof b?.page === "number" && Number.isInteger(b.page) && b.page >= 1)
      .sort((a, b) => a.page - b.page);
  } catch {
    return [];
  }
}

export function writeStudyBookmarks(docKey: string, items: readonly StudyBookmark[]): void {
  if (!docKey) return;
  try {
    const raw = studyKvGet(BOOKMARKS_STORAGE_KEY);
    const map: Record<string, BookmarkStoreRecord> = raw
      ? (JSON.parse(raw) as Record<string, BookmarkStoreRecord>)
      : {};
    const sorted = [...items].sort((a, b) => a.page - b.page);
    if (sorted.length === 0) {
      delete map[docKey];
    } else {
      map[docKey] = { items: sorted, updatedAt: Date.now() };
    }
    const entries = Object.entries(map);
    if (entries.length > BOOKMARKS_MAX_DOCS) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      studyKvSet(
        BOOKMARKS_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(entries.slice(0, BOOKMARKS_MAX_DOCS))),
      );
      return;
    }
    studyKvSet(BOOKMARKS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage errors */
  }
}

/** 切换某页书签：已存在则移除，否则按页码有序插入。 */
export function toggleStudyBookmark(
  bookmarks: readonly StudyBookmark[],
  page: number,
  label?: string,
  now = Date.now(),
): StudyBookmark[] {
  if (!Number.isInteger(page) || page < 1) return [...bookmarks];
  if (bookmarks.some((b) => b.page === page)) {
    return bookmarks.filter((b) => b.page !== page);
  }
  const cleanLabel = label?.trim() || `p${page}`;
  return [...bookmarks, { page, label: cleanLabel, at: now }].sort((a, b) => a.page - b.page);
}

export type StudyLayoutPrefs = {
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  /** 平行对照模式下左栏 PDF 占比（30–70%） */
  parallelSplitPct: number;
};

export const DEFAULT_STUDY_LAYOUT: StudyLayoutPrefs = {
  leftWidth: 184,
  rightWidth: 276,
  leftCollapsed: false,
  rightCollapsed: false,
  parallelSplitPct: 54,
};

export function clampStudyLayoutPrefs(raw: Partial<StudyLayoutPrefs>): StudyLayoutPrefs {
  const clamp = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    leftWidth: clamp(raw.leftWidth, 150, 380, DEFAULT_STUDY_LAYOUT.leftWidth),
    rightWidth: clamp(raw.rightWidth, 220, 480, DEFAULT_STUDY_LAYOUT.rightWidth),
    leftCollapsed: Boolean(raw.leftCollapsed),
    rightCollapsed: Boolean(raw.rightCollapsed),
    parallelSplitPct: clamp(raw.parallelSplitPct, 30, 70, DEFAULT_STUDY_LAYOUT.parallelSplitPct),
  };
}

const LAYOUT_STORAGE_KEY = "vas.study-reader.layout.v1";

export function readStudyLayoutPrefs(): StudyLayoutPrefs {
  try {
    const raw = studyKvGet(LAYOUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STUDY_LAYOUT };
    return clampStudyLayoutPrefs(JSON.parse(raw) as Partial<StudyLayoutPrefs>);
  } catch {
    return { ...DEFAULT_STUDY_LAYOUT };
  }
}

export function writeStudyLayoutPrefs(prefs: StudyLayoutPrefs): void {
  try {
    studyKvSet(
      LAYOUT_STORAGE_KEY,
      JSON.stringify(clampStudyLayoutPrefs(prefs)),
    );
  } catch {
    /* ignore storage errors */
  }
}

/** 原版↔重排块级进度对齐：优先同页的 preferredBlockId，否则返回该页首个块或最近前序块。 */
export function findReflowBlockForPage(
  blocks: ReadonlyArray<{ id: string; page: number }>,
  page: number,
  preferredBlockId?: string | null,
): string | null {
  if (!blocks.length) return null;
  if (preferredBlockId) {
    const exact = blocks.find((b) => b.id === preferredBlockId && b.page === page);
    if (exact) return exact.id;
  }
  const onPage = blocks.find((b) => b.page === page);
  if (onPage) return onPage.id;
  let nearest: string | null = blocks[0]!.id;
  for (const b of blocks) {
    if (b.page <= page) nearest = b.id;
  }
  return nearest;
}

const PAPER_NOTE_STORAGE_KEY = "vas.study-reader.paper-notes.v1";
const PAPER_NOTE_MAX_DOCS = 50;

type PaperNoteRecord = { text: string; updatedAt: number };

export function readStudyPaperNote(docKey: string): string {
  if (!docKey) return "";
  try {
    const raw = studyKvGet(PAPER_NOTE_STORAGE_KEY);
    if (!raw) return "";
    const map = JSON.parse(raw) as Record<string, PaperNoteRecord>;
    return typeof map?.[docKey]?.text === "string" ? map[docKey]!.text : "";
  } catch {
    return "";
  }
}

export function writeStudyPaperNote(docKey: string, text: string): void {
  if (!docKey) return;
  try {
    const raw = studyKvGet(PAPER_NOTE_STORAGE_KEY);
    const map: Record<string, PaperNoteRecord> = raw
      ? (JSON.parse(raw) as Record<string, PaperNoteRecord>)
      : {};
    if (!text.trim()) {
      delete map[docKey];
    } else {
      map[docKey] = { text, updatedAt: Date.now() };
    }
    const entries = Object.entries(map);
    if (entries.length > PAPER_NOTE_MAX_DOCS) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      studyKvSet(
        PAPER_NOTE_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(entries.slice(0, PAPER_NOTE_MAX_DOCS))),
      );
      return;
    }
    studyKvSet(PAPER_NOTE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage errors */
  }
}

/** 构造划词学术翻译提示词（预填到助读会话输入框）。 */
export function buildSelectionTranslatePrompt(text: string, page: number): string {
  return `请将以下论文选段（p${page}）准确翻译为流畅的中文学术表达，并简要解释其中的关键术语：\n\n> ${text.slice(0, 1200)}`;
}

/** 研读助读默认问题模板（按每组 3 条轮换展示，键同时用于 i18n）。 */
export const STUDY_ASK_TEMPLATES: readonly string[] = [
  "总结本文的核心问题、主要方法与核心结论",
  "拆解本文的创新点，以及相比既有工作的关键差异",
  "梳理本文的实验设计、关键指标与主要消融结论",
  "逐条核查本文核心定理/公式的前提假设与证明思路",
  "指出本文的方法局限、隐含假设与可能的失效边界",
  "提炼本文最值得复现或借鉴的工程/算法细节",
  "结合当前选区或当前页，用通俗例子解释这一段的核心含义",
  "列出本文涉及的关键术语、符号定义及其对应关系",
  "基于本文结论，给出 3 个可验证的后续研究假设或改进方向",
] as const;

/** 按固定每组条数（默认 3 条）切片问题模板，支持循环翻页。 */
export function sliceStudyAskTemplates(
  pageIndex: number,
  pageSize = 3,
  templates: readonly string[] = STUDY_ASK_TEMPLATES,
): { items: string[]; page: number; totalPages: number; nextPage: number } {
  const size = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(templates.length / size));
  const page = ((Math.floor(pageIndex) % totalPages) + totalPages) % totalPages;
  const start = page * size;
  return {
    items: templates.slice(start, start + size),
    page,
    totalPages,
    nextPage: (page + 1) % totalPages,
  };
}

export type StudyAssistContextInput = {
  title: string;
  filePath?: string | null;
  sourceMdPath?: string | null;
  docId?: string | null;
  identifier?: string | null;
  currentPage?: number;
  bodyText?: string | null;
  selectionText?: string | null;
  maxBodyChars?: number;
};

/** 清洗 PDF 抽取文本中的二进制控制字符（保留 \t / \n / \r），防止内核 Read 工具将 source.md 拒判为非 UTF-8 二进制。 */
export function sanitizeStudyMarkdownText(raw: string): string {
  if (!raw) return "";
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const isBinaryCtrl =
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127;
    if (!isBinaryCtrl) out += raw[i];
  }
  return out;
}

export function isAbsoluteStudyFilePath(p: string | null | undefined): boolean {
  const s = (p ?? "").trim();
  if (!s) return false;
  return s.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(s) || s.startsWith("\\\\");
}

/**
 * 解析当前研读文献的真实本机绝对路径：
 * - 若 `studyReader.activePath` 已是绝对路径则直接返回；
 * - 若 `activePath` 缺失或仅含文件名，则从 `studyReader.paths` 与关联 `studyJobs[].body.paths` 中反查匹配文件名的绝对路径。
 */
export function resolveStudyReaderFilePath(
  studyReader: Pick<StudyReaderState, "activePath" | "paths">,
  studyJobs: ReadonlyArray<{ body: Record<string, unknown> }> = [],
): string | null {
  const active = studyReader.activePath?.trim() || null;
  if (active && isAbsoluteStudyFilePath(active)) return active;

  const candidates: string[] = [];
  for (const p of studyReader.paths ?? []) {
    if (typeof p === "string" && p.trim()) candidates.push(p.trim());
  }
  for (const j of studyJobs) {
    if (Array.isArray(j.body?.paths)) {
      for (const p of j.body.paths) {
        if (typeof p === "string" && p.trim()) candidates.push(p.trim());
      }
    }
  }

  const absCandidates = candidates.filter((c) => isAbsoluteStudyFilePath(c));
  if (active) {
    const base = studySourceBasename(active);
    const matched = absCandidates.find((c) => studySourceBasename(c) === base);
    if (matched) return matched;
  }
  return absCandidates[0] ?? active ?? candidates[0] ?? null;
}

/** 从关联的 study-paper 任务中解析已落盘的 `source.md` 绝对路径（支持 staging 与 published 阶段）。 */
export function resolveStudyReaderSourceMdPath(
  studyJobs: ReadonlyArray<{ body: Record<string, unknown> }>,
): string | null {
  for (const j of studyJobs) {
    const direct =
      typeof j.body?.sourceMdPath === "string" && j.body.sourceMdPath.trim()
        ? j.body.sourceMdPath.trim()
        : null;
    if (direct) return direct;
    const pub = studySourceMdPath(
      typeof j.body?.publishedPath === "string" ? j.body.publishedPath : null,
    );
    if (pub) return pub;
  }
  return null;
}

/** 构造直接嵌入提示词尾部的文献定位信息（显式携带源文件与抽取正文的绝对路径，避免模型仅凭文件名找不到文件）。 */
export function formatStudyAssistPromptContext(
  input: Pick<
    StudyAssistContextInput,
    "title" | "filePath" | "sourceMdPath" | "docId" | "identifier" | "currentPage"
  >,
): string {
  const filePath = input.filePath?.trim() || null;
  const sourceMdPath =
    input.sourceMdPath?.trim() && input.sourceMdPath.trim() !== filePath
      ? input.sourceMdPath.trim()
      : null;
  const title = input.title.trim() || (filePath ? studySourceBasename(filePath) : "研读文献");
  const details: string[] = [];
  if (filePath) details.push(`源文件绝对路径：${filePath}`);
  if (sourceMdPath) details.push(`抽取正文绝对路径：${sourceMdPath}`);
  if (input.docId?.trim()) details.push(`知识库文档 ID：${input.docId.trim()}`);
  if (input.identifier?.trim()) details.push(`DOI/标识：${input.identifier.trim()}`);
  if (typeof input.currentPage === "number" && input.currentPage >= 1) {
    details.push(`当前阅读页：p${input.currentPage}`);
  }
  // 让回答里的原文引用写成可点击跳转的形式（见 study-citation.ts）
  details.push("引用原文时请用 [p页码] 标注，如 [p12]");
  const suffix = details.length > 0 ? `；${details.join("；")}` : "";
  return `（研读助读：请结合当前文献《${title}》回答${suffix}）`;
}

/** 确保助读提示词正文中已包含文献绝对路径定位信息（幂等，不重复追加）。 */
export function ensureStudyAssistPromptHasPath(
  prompt: string,
  input: Pick<
    StudyAssistContextInput,
    "title" | "filePath" | "sourceMdPath" | "docId" | "identifier" | "currentPage"
  >,
): string {
  const trimmed = prompt.trim();
  const filePath = input.filePath?.trim() || null;
  const sourceMdPath = input.sourceMdPath?.trim() || null;
  if (
    (filePath && trimmed.includes(filePath)) ||
    (sourceMdPath && trimmed.includes(sourceMdPath))
  ) {
    return trimmed;
  }
  const footer = formatStudyAssistPromptContext(input);
  if (trimmed.includes(footer)) return trimmed;
  // 若已有旧版无路径的「（研读助读：请结合当前文献《…》回答）」尾注，直接替换为含绝对路径的完整尾注
  const legacyFooterRe = /（研读助读：请结合当前文献《[^》]+》回答）\s*$/;
  if (legacyFooterRe.test(trimmed)) {
    return trimmed.replace(legacyFooterRe, footer);
  }
  return trimmed ? `${trimmed}\n\n${footer}` : footer;
}

/**
 * 构造研读助读的会话上下文附件（供 Composer `attachments` 直接挂载）。
 * 无论正文是否已完成解析，都会携带标题、源文件绝对路径、抽取正文绝对路径、页码等元信息；已解析时附带截断后的正文内容。
 */
export function buildStudyAssistAttachment(
  input: StudyAssistContextInput,
): { path: string; content: string } {
  const maxChars = Math.max(500, input.maxBodyChars ?? 24_000);
  const filePath = input.filePath?.trim() || null;
  const sourceMdPath = input.sourceMdPath?.trim() || null;
  const attachPath =
    filePath ||
    sourceMdPath ||
    input.docId?.trim() ||
    input.title.trim() ||
    "study-document";
  const metaLines: string[] = [`# 研读文献上下文`, `- 标题：${input.title.trim() || attachPath}`];
  if (filePath) {
    metaLines.push(`- 源文件（绝对路径）：${filePath}`);
  }
  if (sourceMdPath && sourceMdPath !== filePath) {
    metaLines.push(`- 抽取正文（绝对路径，可直接用文本工具读取）：${sourceMdPath}`);
  }
  if (input.docId?.trim()) metaLines.push(`- 知识库文档 ID：${input.docId.trim()}`);
  if (input.identifier?.trim()) metaLines.push(`- DOI / 标识：${input.identifier.trim()}`);
  if (typeof input.currentPage === "number" && input.currentPage >= 1) {
    metaLines.push(`- 当前阅读页：p${input.currentPage}`);
  }

  const parts: string[] = [metaLines.join("\n")];
  const body = sanitizeStudyMarkdownText(input.bodyText?.trim() ?? "");
  if (body) {
    const truncated =
      body.length > maxChars
        ? `${body.slice(0, maxChars)}\n\n[… 正文过长，已截断至前 ${maxChars} 字符]`
        : body;
    parts.push(`## 文献正文\n\n${truncated}`);
  } else if (input.selectionText?.trim()) {
    parts.push(`## 当前选区\n\n${sanitizeStudyMarkdownText(input.selectionText.trim().slice(0, 2000))}`);
  }
  return {
    path: attachPath,
    content: parts.join("\n\n"),
  };
}

const REFLOW_TR_STORAGE_PREFIX = "vas.study-reflow-tr.v1:";

/** 读取指定文档的双语译文缓存（双语重排与页内平行对照共用）。 */
export function readStudyTranslations(docKey: string): Record<string, string> {
  if (!docKey) return {};
  try {
    const raw = studyKvGet(`${REFLOW_TR_STORAGE_PREFIX}${docKey}`);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** 写入指定文档的双语译文缓存。 */
export function writeStudyTranslations(docKey: string, map: Record<string, string>): void {
  if (!docKey) return;
  try {
    studyKvSet(`${REFLOW_TR_STORAGE_PREFIX}${docKey}`, JSON.stringify(map));
  } catch {
    /* ignore quota */
  }
}

export type StudyParallelPageGroup = {
  page: number;
  blocks: StudyReflowBlock[];
};

/** 将双语块按页码有序分组，供「页内平行对照（原文｜译文）」按页同步渲染。 */
export function groupReflowBlocksByPage(
  blocks: readonly StudyReflowBlock[],
): StudyParallelPageGroup[] {
  const map = new Map<number, StudyReflowBlock[]>();
  for (const b of blocks) {
    const arr = map.get(b.page) ?? [];
    arr.push(b);
    map.set(b.page, arr);
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, list]) => ({ page, blocks: list }));
}

/** 根据当前页码找出应高亮的 TOC 项索引（最后一个 pageIndex <= currentPage 的项）。 */
export function findActiveTocIndex(
  items: ReadonlyArray<{ pageIndex: number }>,
  currentPage: number,
): number {
  if (!items.length || currentPage < 1) return -1;
  let active = -1;
  for (let i = 0; i < items.length; i += 1) {
    if (items[i]!.pageIndex <= currentPage) active = i;
  }
  return active;
}

/** 将页码夹紧到 [1, totalPages]。 */
export function clampPageNumber(page: number, totalPages: number): number {
  if (totalPages < 1) return 1;
  const n = Math.floor(Number.isFinite(page) ? page : 1);
  return Math.min(totalPages, Math.max(1, n));
}

export const STUDY_PDF_MIN_SCALE = 0.4;
export const STUDY_PDF_MAX_SCALE = 3.0;

/** 参照 NeoRead 的指数滚轮缩放：保证放大/缩小互为倒数，并夹紧到安全范围。 */
export function computeWheelScale(
  currentScale: number,
  deltaY: number,
  deltaMode: number,
  viewportHeight = 800,
): number {
  const pxDelta =
    deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * viewportHeight : deltaY;
  const clampedDelta = Math.max(-100, Math.min(100, pxDelta));
  const factor = Math.exp((-clampedDelta / 100) * Math.log(1.2));
  const next = currentScale * factor;
  return Math.min(STUDY_PDF_MAX_SCALE, Math.max(STUDY_PDF_MIN_SCALE, Math.round(next * 1000) / 1000));
}

export type StudySearchMatch = {
  page: number;
  excerpt: string;
  /** Markdown：源码字符偏移 */
  offset?: number;
  /** Markdown：最近标题 id（`h-N`） */
  headingId?: string;
};

/** 跨页不区分大小写子串搜索（每页可命中多条，上限默认 100 条）。 */
export function searchPdfPages(
  pageTexts: ReadonlyMap<number, string>,
  query: string,
  maxResults = 100,
): StudySearchMatch[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const pages = [...pageTexts.keys()].sort((a, b) => a - b);
  const hits: StudySearchMatch[] = [];
  for (const page of pages) {
    const raw = pageTexts.get(page) ?? "";
    if (!raw) continue;
    const lower = raw.toLowerCase();
    let idx = 0;
    while ((idx = lower.indexOf(q, idx)) !== -1) {
      const start = Math.max(0, idx - 24);
      const end = Math.min(raw.length, idx + q.length + 36);
      hits.push({
        page,
        excerpt: raw.slice(start, end).replace(/\s+/g, " ").trim(),
      });
      if (hits.length >= maxResults) return hits;
      idx += q.length;
    }
  }
  return hits;
}

const PROGRESS_STORAGE_KEY = "vas.study-reader.progress.v1";
const PROGRESS_MAX_ENTRIES = 50;

type ProgressEntry = { page: number; at: number };

export function readStudyProgress(filePath: string): number | null {
  try {
    const raw = studyKvGet(PROGRESS_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, ProgressEntry>;
    const p = map?.[filePath]?.page;
    return typeof p === "number" && Number.isInteger(p) && p >= 1 ? p : null;
  } catch {
    return null;
  }
}

export function writeStudyProgress(filePath: string, page: number): void {
  if (!filePath || !Number.isInteger(page) || page < 1) return;
  try {
    const raw = studyKvGet(PROGRESS_STORAGE_KEY);
    const map: Record<string, ProgressEntry> = raw ? (JSON.parse(raw) as Record<string, ProgressEntry>) : {};
    map[filePath] = { page, at: Date.now() };
    const entries = Object.entries(map);
    if (entries.length > PROGRESS_MAX_ENTRIES) {
      entries.sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0));
      const trimmed = Object.fromEntries(entries.slice(0, PROGRESS_MAX_ENTRIES));
      studyKvSet(PROGRESS_STORAGE_KEY, JSON.stringify(trimmed));
      return;
    }
    studyKvSet(PROGRESS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage quota / private mode */
  }
}

/** 缩放量化到 1%：避免亚像素差异反复触发整页重绘，同时保证画布与 TextLayer 使用同一 scale。 */
export function quantizeStudyScale(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  const clamped = Math.min(STUDY_PDF_MAX_SCALE, Math.max(STUDY_PDF_MIN_SCALE, raw));
  return Math.round(clamped * 100) / 100;
}

/** 旧画布在新画布完成前按此比例临时缩放（整体 transform，字层与画布保持对齐）。 */
export function staleScaleRatio(newScale: number, contentScale: number): number {
  if (!(newScale > 0) || !(contentScale > 0)) return 1;
  return Math.round((newScale / contentScale) * 10000) / 10000;
}

export const STUDY_RESIZE_SETTLE_MS = 120;
export const STUDY_RESIZE_MIN_DELTA_PX = 12;

export type SettledWidthScheduler = {
  /** 报告最新容器宽度（拖动/动画期间只记录，不触发适配）。 */
  push: (width: number) => void;
  /** 布局拖动进行中置 true；松手置 false 后，等宽度稳定再适配一次。 */
  setBusy: (busy: boolean) => void;
  cancel: () => void;
};

/**
 * 容器宽度「稳定后只适配一次」：拖动分栏/侧栏期间保持比例不变，
 * 松手并稳定 `settleMs` 后，仅当相对上次已应用宽度变化 ≥ `minDelta` 才回调一次。
 */
export function createSettledWidthScheduler(opts: {
  initialWidth: number;
  apply: (width: number) => void;
  settleMs?: number;
  minDelta?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}): SettledWidthScheduler {
  const settleMs = opts.settleMs ?? STUDY_RESIZE_SETTLE_MS;
  const minDelta = opts.minDelta ?? STUDY_RESIZE_MIN_DELTA_PX;
  const setT = opts.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearT = opts.clearTimer ?? ((id) => globalThis.clearTimeout(id as number));
  let applied = opts.initialWidth;
  let latest: number | null = null;
  let busy = false;
  let timer: unknown = null;

  const clear = (): void => {
    if (timer !== null) {
      clearT(timer);
      timer = null;
    }
  };
  const schedule = (): void => {
    clear();
    timer = setT(() => {
      timer = null;
      if (busy || latest === null) return;
      if (Math.abs(latest - applied) < minDelta) return;
      applied = latest;
      opts.apply(latest);
    }, settleMs);
  };

  return {
    push(width) {
      if (!Number.isFinite(width) || width <= 0) return;
      latest = Math.round(width);
      if (!busy) schedule();
    },
    setBusy(next) {
      if (busy === next) return;
      busy = next;
      if (busy) clear();
      else if (latest !== null) schedule();
    },
    cancel: clear,
  };
}

const SCALE_STORAGE_KEY = "vas.study-reader.scale.v1";
const SCALE_MAX_ENTRIES = 50;

type ScaleEntry = { scale: number; at: number };

/** 读取某份 PDF 的手动缩放；null 表示未设置（按页宽自动适配）。 */
export function readStudyScale(filePath: string): number | null {
  if (!filePath) return null;
  try {
    const raw = studyKvGet(SCALE_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, ScaleEntry>;
    const s = map?.[filePath]?.scale;
    return typeof s === "number" && Number.isFinite(s) ? quantizeStudyScale(s) : null;
  } catch {
    return null;
  }
}

/** 写入某份 PDF 的手动缩放；传 null 清除记录（回到自动页宽）。 */
export function writeStudyScale(filePath: string, scale: number | null): void {
  if (!filePath) return;
  try {
    const raw = studyKvGet(SCALE_STORAGE_KEY);
    const map: Record<string, ScaleEntry> = raw ? (JSON.parse(raw) as Record<string, ScaleEntry>) : {};
    if (scale === null) {
      if (!(filePath in map)) return;
      delete map[filePath];
    } else {
      map[filePath] = { scale: quantizeStudyScale(scale), at: Date.now() };
    }
    const entries = Object.entries(map);
    const next =
      entries.length > SCALE_MAX_ENTRIES
        ? Object.fromEntries(
            entries.sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0)).slice(0, SCALE_MAX_ENTRIES),
          )
        : map;
    studyKvSet(SCALE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota / private mode */
  }
}

const ANNO_RECOVERY_KEY = "vas.study-reader.anno-recovery.v1";
const ANNO_RECOVERY_MAX = 100;

/** 批注重新定位：读取某文档上次已检查的签名（页数|版面块数|批注数）。 */
export function readAnnoRecoverySig(docKey: string): string | null {
  if (!docKey) return null;
  try {
    const raw = studyKvGet(ANNO_RECOVERY_KEY);
    if (!raw) return null;
    const v = (JSON.parse(raw) as Record<string, { sig: string; at: number }>)?.[docKey]?.sig;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

export function writeAnnoRecoverySig(docKey: string, sig: string): void {
  if (!docKey) return;
  try {
    const raw = studyKvGet(ANNO_RECOVERY_KEY);
    const map: Record<string, { sig: string; at: number }> = raw ? JSON.parse(raw) : {};
    map[docKey] = { sig, at: Date.now() };
    const entries = Object.entries(map);
    const next =
      entries.length > ANNO_RECOVERY_MAX
        ? Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, ANNO_RECOVERY_MAX))
        : map;
    studyKvSet(ANNO_RECOVERY_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

/** 构造 pdfjs-dist 静态资源（cmaps / standard_fonts）绝对 URL，兼容 dev 与 file:// 打包路径。 */
export function resolvePdfAssetUrls(baseHref?: string): {
  cMapUrl: string;
  cMapPacked: true;
  standardFontDataUrl: string;
} {
  const winLoc = (globalThis as { location?: { href?: string } }).location?.href;
  const href = baseHref || winLoc || "http://localhost/";
  try {
    return {
      cMapUrl: new URL("./pdf-assets/cmaps/", href).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("./pdf-assets/standard_fonts/", href).href,
    };
  } catch {
    return {
      cMapUrl: "./pdf-assets/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "./pdf-assets/standard_fonts/",
    };
  }
}

/** 仅允许 http / https / mailto 外链，防止 PDF 内链注入 javascript:/file: 等危险协议。 */
export function isSafePdfLinkUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:";
  } catch {
    return false;
  }
}

export type StudyNavEntry = {
  page: number;
  scrollTop: number;
};

/** 压入内链跳页历史（去重相邻同位，上限默认 30）。 */
export function pushNavHistory(
  stack: readonly StudyNavEntry[],
  entry: StudyNavEntry,
  max = 30,
): StudyNavEntry[] {
  const top = stack[stack.length - 1];
  if (top && top.page === entry.page && Math.abs(top.scrollTop - entry.scrollTop) < 8) {
    return [...stack];
  }
  const next = [...stack, entry];
  return next.length > max ? next.slice(next.length - max) : next;
}

export function popNavHistory(stack: readonly StudyNavEntry[]): {
  entry: StudyNavEntry | null;
  rest: StudyNavEntry[];
} {
  if (stack.length === 0) return { entry: null, rest: [] };
  return {
    entry: stack[stack.length - 1]!,
    rest: stack.slice(0, -1),
  };
}

/** 将 pdfjs viewport.convertToViewportRectangle 返回的 [x1,y1,x2,y2] 转为 CSS 定位盒。 */
export function viewportRectToBox(rect: readonly [number, number, number, number]): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const [x1, y1, x2, y2] = rect;
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export type StudyReflowBlock = {
  id: string;
  page: number;
  source: string;
  translation?: string;
  kind: "heading" | "paragraph";
};

/** 从抽取后的 Markdown（含 `<!-- page N -->` 注释）构建双语重排段落块。 */
export function buildReflowBlocksFromMarkdown(md: string): StudyReflowBlock[] {
  if (!md.trim()) return [];
  // 截断末尾批注章节，避免把用户批注当成原文重排
  const withoutAnnos = md.replace(/\n##\s+批注[\s\S]*$/m, "");
  const lines = withoutAnnos.split(/\r?\n/);
  const blocks: StudyReflowBlock[] = [];
  let page = 1;
  let perPageIdx = 0;
  let buf: string[] = [];

  const flush = (): void => {
    const text = buf.join("\n").trim();
    buf = [];
    if (!text) return;
    if (/^<!--[\s\S]*-->$/.test(text)) return;
    const isHeading = /^#{1,4}\s+/.test(text);
    blocks.push({
      id: `p${page}-b${perPageIdx}`,
      page,
      source: isHeading ? text.replace(/^#{1,4}\s+/, "").trim() : text,
      kind: isHeading ? "heading" : "paragraph",
    });
    perPageIdx += 1;
  };

  for (const line of lines) {
    const pageMatch = /^<!--\s*page\s+(\d+)/i.exec(line.trim());
    if (pageMatch) {
      flush();
      page = Math.max(1, Number(pageMatch[1]) || page);
      perPageIdx = 0;
      continue;
    }
    if (/^<!--.*-->$/.test(line.trim())) continue;
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^#{1,4}\s+/.test(line.trim())) {
      flush();
      buf.push(line.trim());
      flush();
      continue;
    }
    buf.push(line);
  }
  flush();
  return blocks;
}

/** 合并译文映射到重排块。 */
export function mergeBilingualTranslations(
  blocks: readonly StudyReflowBlock[],
  translations: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): StudyReflowBlock[] {
  const get = (id: string): string | undefined =>
    translations instanceof Map ? translations.get(id) : (translations as Record<string, string>)[id];
  return blocks.map((b) => {
    const tr = get(b.id)?.trim();
    return tr ? { ...b, translation: tr } : { ...b };
  });
}

/** 解析 LLM 批量翻译返回（支持 JSON 数组、```json 围栏或 `[p1-b0] 译文` 行格式）。 */
export function parseBilingualTranslationResponse(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const item of parsed) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as { id?: unknown }).id === "string" &&
          typeof (item as { translation?: unknown }).translation === "string"
        ) {
          out[(item as { id: string }).id.trim()] = (item as { translation: string }).translation.trim();
        }
      }
      if (Object.keys(out).length > 0) return out;
    } else if (parsed && typeof parsed === "object") {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) out[k.trim()] = v.trim();
      }
      if (Object.keys(out).length > 0) return out;
    }
  } catch {
    /* fallback to line format */
  }
  const out: Record<string, string> = {};
  for (const line of trimmed.split(/\r?\n/)) {
    const m = /^\[?(p\d+-b\d+)\]?\s*[:：-]?\s+(.+)$/i.exec(line.trim());
    if (m) out[m[1]!] = m[2]!.trim();
  }
  return out;
}

/** 生成用于会话内批量翻译的结构化提示词。 */
export function buildBilingualTranslatePrompt(
  blocks: readonly StudyReflowBlock[],
  targetLang = "中文",
): string {
  const payload = blocks.map((b) => ({ id: b.id, text: b.source }));
  return [
    `请将以下学术段落逐段翻译为${targetLang}，仅输出 JSON 数组（格式：[{"id":"...","translation":"..."}]），保持术语准确、不要遗漏 id：`,
    "",
    "```json",
    JSON.stringify(payload, null, 2),
    "```",
  ].join("\n");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export type AnnotatedPdfPageSnapshot = {
  page: number;
  dataUrl: string;
  width: number;
  height: number;
};

/**
 * 构建带高亮叠加层与批注脚注的打印级 HTML，供 Electron `export:html-to-pdf` 导出 Annotated-PDF。
 */
export function buildAnnotatedPdfExportHtml(opts: {
  title: string;
  annotations: readonly StudyAnnotationItem[];
  highlights: readonly StudyHighlightItem[];
  pageSnapshots?: readonly AnnotatedPdfPageSnapshot[];
  exportedAt?: string;
}): string {
  const exportedAt = opts.exportedAt ?? new Date().toISOString().slice(0, 19).replace("T", " ");
  const titleEsc = escapeHtml(opts.title || "Study Notes");

  const highlightsByPage = new Map<number, StudyHighlightItem[]>();
  for (const h of opts.highlights) {
    const list = highlightsByPage.get(h.page) ?? [];
    list.push(h);
    highlightsByPage.set(h.page, list);
  }

  const annosByPage = new Map<number, StudyAnnotationItem[]>();
  const unpagedAnnos: StudyAnnotationItem[] = [];
  for (const a of opts.annotations) {
    const p = parseAnnotationPage(a.anchor);
    if (p) {
      const list = annosByPage.get(p) ?? [];
      list.push(a);
      annosByPage.set(p, list);
    } else {
      unpagedAnnos.push(a);
    }
  }

  const summaryRows = opts.annotations
    .map((a, idx) => {
      const label = escapeHtml(formatAnnotationAnchorLabel(a.anchor));
      const note = escapeHtml(a.note);
      const at = a.at ? `<span class="meta">${escapeHtml(a.at)}</span>` : "";
      return `<li><div class="anno-head"><span class="badge">#${idx + 1}</span><code>${label}</code>${at}</div><p>${note}</p></li>`;
    })
    .join("\n");

  const pageSections = (opts.pageSnapshots ?? [])
    .slice()
    .sort((a, b) => a.page - b.page)
    .map((snap) => {
      const pageHighlights = highlightsByPage.get(snap.page) ?? [];
      const pageAnnos = annosByPage.get(snap.page) ?? [];
      const overlayHtml = pageHighlights
        .map((h, hIdx) =>
          h.rects
            .map(
              (r, rIdx) =>
                `<div class="hl-rect" style="left:${(r.x0 * 100).toFixed(3)}%;top:${(r.y0 * 100).toFixed(3)}%;width:${((r.x1 - r.x0) * 100).toFixed(3)}%;height:${((r.y1 - r.y0) * 100).toFixed(3)}%;">${
                  rIdx === 0 ? `<span class="hl-tag">${hIdx + 1}</span>` : ""
                }</div>`,
            )
            .join(""),
        )
        .join("");

      const notesHtml =
        pageAnnos.length > 0
          ? `<ol class="page-notes">${pageAnnos
              .map(
                (a) =>
                  `<li><code>${escapeHtml(formatAnnotationAnchorLabel(a.anchor))}</code>: ${escapeHtml(a.note)}</li>`,
              )
              .join("")}</ol>`
          : "";

      return `<section class="pdf-page-sheet">
  <div class="sheet-title">Page ${snap.page}</div>
  <div class="page-frame" style="aspect-ratio:${Math.max(1, snap.width)}/${Math.max(1, snap.height)};">
    <img src="${escapeHtml(snap.dataUrl)}" alt="Page ${snap.page}" />
    <div class="hl-layer">${overlayHtml}</div>
  </div>
  ${notesHtml}
</section>`;
    })
    .join("\n");

  const unpagedSection =
    unpagedAnnos.length > 0
      ? `<section class="summary"><h2>未定位批注</h2><ul>${unpagedAnnos
          .map((a) => `<li><code>${escapeHtml(a.anchor)}</code>: ${escapeHtml(a.note)}</li>`)
          .join("")}</ul></section>`
      : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${titleEsc} — Annotated PDF</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; color: #18181b; margin: 0; font-size: 12px; line-height: 1.55; }
  h1 { font-size: 18px; margin: 0 0 6px; }
  h2 { font-size: 14px; margin: 16px 0 8px; border-bottom: 1px solid #e4e4e7; padding-bottom: 4px; }
  .header-meta { color: #71717a; font-size: 11px; margin-bottom: 14px; }
  .summary ul { list-style: none; padding: 0; margin: 0; }
  .summary li { border: 1px solid #e4e4e7; border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; break-inside: avoid; }
  .anno-head { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; }
  .badge { background: #fef3c7; color: #92400e; font-weight: 600; padding: 1px 5px; border-radius: 4px; font-size: 10px; }
  code { background: #f4f4f5; padding: 1px 4px; border-radius: 3px; font-size: 11px; }
  .meta { color: #71717a; font-size: 10px; margin-left: auto; }
  .pdf-page-sheet { page-break-before: always; break-before: page; }
  .sheet-title { font-weight: 600; color: #52525b; margin-bottom: 6px; }
  .page-frame { position: relative; width: 100%; border: 1px solid #d4d4d8; overflow: hidden; }
  .page-frame img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .hl-layer { position: absolute; inset: 0; pointer-events: none; }
  .hl-rect { position: absolute; background: rgba(250, 204, 21, 0.35); border-bottom: 1.5px solid rgba(217, 119, 6, 0.8); }
  .hl-tag { position: absolute; top: -12px; left: 0; background: #d97706; color: #fff; font-size: 9px; padding: 0 3px; border-radius: 2px; line-height: 12px; }
  .page-notes { margin: 8px 0 0; padding-left: 18px; }
  .page-notes li { margin-bottom: 4px; }
</style>
</head>
<body>
  <header>
    <h1>${titleEsc}</h1>
    <div class="header-meta">Annotated PDF · ${escapeHtml(exportedAt)} · ${opts.annotations.length} annotations</div>
  </header>
  <section class="summary">
    <h2>批注汇总 (${opts.annotations.length})</h2>
    ${summaryRows ? `<ul>${summaryRows}</ul>` : "<p>暂无批注。</p>"}
  </section>
  ${unpagedSection}
  ${pageSections}
</body>
</html>`;
}

export type StudyPdfTheme = "light" | "sepia" | "dark";

export type PdfObjectPageColors = {
  background: string;
  foreground: string;
  mapColor: (color: string) => string;
};

function parseCssRgb(color: string): [number, number, number] | null {
  const c = color.trim().toLowerCase();
  if (c.startsWith("#")) {
    const hex = c.slice(1);
    if (hex.length === 3) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
    }
    if (hex.length === 6) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
    }
    return null;
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(c);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  let r: number;
  let g: number;
  let b: number;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = (v: number): string =>
    Math.round(Math.min(255, Math.max(0, v * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * 对象级 PDF 颜色重映射（配合 pdfjs-dist CanvasGraphics 补丁）：
 * 保留彩色标注/曲线色相，反转明度以适配暗黑背景，同时不影响位图图片。
 */
export function mapPdfObjectColor(color: string, theme: StudyPdfTheme): string {
  if (theme === "light") return color;
  const rgb = parseCssRgb(color);
  if (!rgb) return color;
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);

  if (theme === "dark") {
    // 极暗墨水 → 柔和浅灰白；极亮底色 → 暗黑纸底；中间色保持色相并反照明度
    if (s < 0.08) {
      if (l < 0.12) return "#e4e6eb";
      if (l > 0.92) return "#181a1f";
    }
    const mappedL = 0.11 + (1 - l) * 0.79;
    const mappedS = s > 0.1 ? Math.min(0.88, s * 1.05) : s;
    return hslToHex(h, mappedS, mappedL);
  }

  // sepia 护眼纸色
  if (s < 0.08) {
    if (l > 0.92) return "#f5efe2";
    if (l < 0.12) return "#2b241b";
  }
  const warmL = Math.min(0.92, Math.max(0.14, l * 0.94));
  return hslToHex(s < 0.08 ? 0.1 : h, s < 0.08 ? 0.22 : s, warmL);
}

/** 生成传给 pdfjs page.render({ pageColors }) 的对象级主题配置。 */
export function buildPdfPageColors(theme: StudyPdfTheme): PdfObjectPageColors | undefined {
  if (theme === "light") return undefined;
  if (theme === "dark") {
    return {
      background: "#181a1f",
      foreground: "#e4e6eb",
      mapColor: (c) => mapPdfObjectColor(c, "dark"),
    };
  }
  return {
    background: "#f5efe2",
    foreground: "#2b241b",
    mapColor: (c) => mapPdfObjectColor(c, "sepia"),
  };
}

const PDF_THEME_STORAGE_KEY = "vas.study-pdf-theme.v1";

export function readStudyPdfTheme(): StudyPdfTheme {
  try {
    const v = studyKvGet(PDF_THEME_STORAGE_KEY);
    if (v === "dark" || v === "sepia" || v === "light") return v;
  } catch {
    /* ignore */
  }
  return "light";
}

export function writeStudyPdfTheme(theme: StudyPdfTheme): void {
  try {
    studyKvSet(PDF_THEME_STORAGE_KEY, theme);
  } catch {
    /* ignore */
  }
}

const BLOCK_HANDLES_KEY = "vas.study-reader.block-handles.v1";

/** 段/节选择把柄是否显示（默认开）。 */
export function readStudyBlockHandles(): boolean {
  try {
    return studyKvGet(BLOCK_HANDLES_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeStudyBlockHandles(on: boolean): void {
  try {
    studyKvSet(BLOCK_HANDLES_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

export type StudyJobCandidate = {
  id: string;
  kind: string;
  status: string;
  phase?: string;
  body: Record<string, unknown>;
};

/**
 * 为当前研读阅读器筛选并排序关联的 study-paper 任务：
 * - 优先匹配显式登记在 `studyReader.jobIds`、或 `body.paths` 命中 `activePath`、或 `body.identifier` 命中 `identifier` 的任务；
 * - 排除属于其他文献的历史/待确认 `study-paper` 任务，避免跨文献串台；
 * - 按「命中当前 activePath/identifier 优先 → 最新加入 jobIds 优先」排序。
 */
export function selectStudyReaderJobs<T extends StudyJobCandidate>(
  jobs: readonly T[],
  studyReader: Pick<StudyReaderState, "jobIds" | "activePath" | "identifier">,
): T[] {
  const activePath = studyReader.activePath?.trim() || null;
  const identifier = studyReader.identifier?.trim() || null;
  const jobIds = studyReader.jobIds ?? [];

  const matchesPath = (j: T): boolean => {
    if (!activePath || !Array.isArray(j.body?.paths)) return false;
    return j.body.paths.some((p) => typeof p === "string" && p.trim() === activePath);
  };

  const hasConflictPath = (j: T): boolean => {
    if (!activePath || !Array.isArray(j.body?.paths) || j.body.paths.length === 0) return false;
    return !j.body.paths.some((p) => typeof p === "string" && p.trim() === activePath);
  };

  const matchesIdentifier = (j: T): boolean => {
    if (!identifier || typeof j.body?.identifier !== "string") return false;
    return j.body.identifier.trim() === identifier;
  };

  const hasConflictIdentifier = (j: T): boolean => {
    if (!identifier || typeof j.body?.identifier !== "string" || !j.body.identifier.trim()) {
      return false;
    }
    return j.body.identifier.trim() !== identifier;
  };

  const explicit = jobs.filter((j) => {
    if (matchesPath(j) || matchesIdentifier(j)) return true;
    if (jobIds.includes(j.id)) {
      if (hasConflictPath(j) || hasConflictIdentifier(j)) {
        return jobIds.at(-1) === j.id;
      }
      return true;
    }
    return false;
  });

  if (explicit.length > 0) {
    return explicit.slice().sort((a, b) => {
      const aDirect = matchesPath(a) || matchesIdentifier(a) ? 1 : 0;
      const bDirect = matchesPath(b) || matchesIdentifier(b) ? 1 : 0;
      if (aDirect !== bDirect) return bDirect - aDirect;
      const aIdx = jobIds.lastIndexOf(a.id);
      const bIdx = jobIds.lastIndexOf(b.id);
      if (aIdx !== bIdx) return bIdx - aIdx;
      return 0;
    });
  }

  return jobs.filter((j) => {
    if (j.kind !== "study-paper") return false;
    if ( j.status !== "running" && j.status !== "queued" && j.status !== "waiting") return false;
    if (hasConflictPath(j) || hasConflictIdentifier(j)) return false;
    if (activePath && typeof j.body?.identifier === "string" && j.body.identifier.trim()) {
      return false;
    }
    if (identifier && Array.isArray(j.body?.paths) && j.body.paths.length > 0) {
      return false;
    }
    return true;
  });
}

/**
 * 从当前研读任务列表中确定性解析唯一的知识库 `docId`：
 * 命中第一个已建索引的候选任务后立即返回，绝不在多个候选任务之间来回切换（防止 React useEffect 死循环）。
 */
export function resolveStudyReaderDocId(
  studyJobs: ReadonlyArray<Pick<StudyJobCandidate, "id" | "phase" | "status" | "body">>,
): string | null {
  for (const j of studyJobs) {
    const fromBody =
      typeof j.body?.sourceDocId === "string" && j.body.sourceDocId.trim()
        ? j.body.sourceDocId.trim()
        : null;
    const indexed =
      j.phase === "indexing" ||
      j.phase === "drafting" ||
      j.phase === "awaiting_confirm" ||
      j.phase === "published" ||
      j.status === "waiting" ||
      j.status === "complete";
    const docId = fromBody ?? (indexed ? `paper-${j.id}` : null);
    if (docId) return docId;
  }
  return null;
}
