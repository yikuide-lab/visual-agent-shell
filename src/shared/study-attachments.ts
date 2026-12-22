/**
 * 图表 / 表格 / 公式「附件」：由版面分析结果归一化而来。
 *
 * - 记录：类别、页码、归一化区域（0–1，左上原点）、图注、（若有）内嵌位图文件名；
 * - 悬停提示与点击命中（pure，便于测试）；
 * - 点击解释时才把原图裁切发给助读（避免每次都带图）；
 * - 公式：助读回复 ```latex 块 → 校验后存本地 → KaTeX 渲染，失败回退原图并可重试。
 *
 * 文档文本与模型回复都是不可信数据：LaTeX 仅作 KaTeX 渲染（trust:false），并拒绝危险命令。
 */
import { studyKvGet, studyKvSet } from "./study-kv";

export type StudyAttachmentKind = "figure" | "table" | "formula";

export type StudyAttachmentRect = { x0: number; y0: number; x1: number; y1: number };

export type StudyAttachment = {
  /** 稳定 id：与版面锚点一致（如 p3-fig0 / p3-b5）。 */
  id: string;
  kind: StudyAttachmentKind;
  page: number;
  rect: StudyAttachmentRect;
  caption?: string;
  /** 相对 figures/ 的内嵌位图文件名（若已写出）。 */
  fileName?: string;
};

type LayoutBlockLike = {
  page: number;
  anchor: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  regionKind?: string;
  pageWidth?: number;
  pageHeight?: number;
};

type LayoutFigureLike = {
  page: number;
  caption?: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  anchor: string;
  fileName?: string;
};

const MIN_SIDE = 0.01;

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

function normalize(
  bbox: LayoutFigureLike["bbox"],
  size: { w: number; h: number },
): StudyAttachmentRect | null {
  const r = {
    x0: clamp01(Math.min(bbox.x0, bbox.x1) / size.w),
    y0: clamp01(Math.min(bbox.y0, bbox.y1) / size.h),
    x1: clamp01(Math.max(bbox.x0, bbox.x1) / size.w),
    y1: clamp01(Math.max(bbox.y0, bbox.y1) / size.h),
  };
  return r.x1 - r.x0 >= MIN_SIDE && r.y1 - r.y0 >= MIN_SIDE ? r : null;
}

function isTableCaption(caption: string | undefined, anchor: string): boolean {
  return /^(?:table|表)/i.test(caption?.trim() ?? "") || /-table\d+$/.test(anchor);
}

/** 从版面结果构建附件：图/表来自 figures，公式来自 regionKind=isolate_formula 的块。 */
export function buildStudyAttachments(layout: {
  blocks?: readonly LayoutBlockLike[];
  figures?: readonly LayoutFigureLike[];
}): StudyAttachment[] {
  const blocks = layout.blocks ?? [];
  const sizes = new Map<number, { w: number; h: number }>();
  for (const b of blocks) {
    if (b.pageWidth && b.pageHeight && !sizes.has(b.page)) sizes.set(b.page, { w: b.pageWidth, h: b.pageHeight });
  }
  // 无文字的纯图页没有块可取页面尺寸：沿用文档里最先出现的页面尺寸（同一文档页面尺寸基本一致）
  const fallbackSize = sizes.values().next().value as { w: number; h: number } | undefined;
  const out: StudyAttachment[] = [];
  const seen = new Set<string>();
  const push = (a: StudyAttachment): void => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    out.push(a);
  };
  for (const f of layout.figures ?? []) {
    const size = sizes.get(f.page) ?? fallbackSize;
    if (!size || !f.anchor) continue;
    const rect = normalize(f.bbox, size);
    if (!rect) continue;
    push({
      id: f.anchor,
      kind: isTableCaption(f.caption, f.anchor) ? "table" : "figure",
      page: f.page,
      rect,
      ...(f.caption ? { caption: f.caption } : {}),
      ...(f.fileName ? { fileName: f.fileName } : {}),
    });
  }
  for (const b of blocks) {
    if (b.regionKind !== "isolate_formula" || !b.anchor) continue;
    const size = sizes.get(b.page);
    if (!size) continue;
    const rect = normalize(b.bbox, size);
    if (rect) push({ id: b.anchor, kind: "formula", page: b.page, rect });
  }
  return out.sort((a, b) => a.page - b.page || a.rect.y0 - b.rect.y0);
}

/** 点击/悬停命中：多个重叠时取面积最小者（最具体）。 */
export function hitAttachment(
  list: readonly StudyAttachment[],
  page: number,
  nx: number,
  ny: number,
): StudyAttachment | null {
  let best: StudyAttachment | null = null;
  let bestArea = Infinity;
  for (const a of list) {
    if (a.page !== page) continue;
    const { x0, y0, x1, y1 } = a.rect;
    if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
    const area = (x1 - x0) * (y1 - y0);
    if (area < bestArea) {
      best = a;
      bestArea = area;
    }
  }
  return best;
}

export const ATTACHMENT_KIND_LABEL: Record<StudyAttachmentKind, string> = {
  figure: "插图",
  table: "表格",
  formula: "公式",
};

// ───────────────────────── 提示词与公式回复 ─────────────────────────

/** 点击「解释」时发给助读的提示词；原图以本地文件路径提供，仅此时才发送。 */
export function buildAttachmentExplainPrompt(att: StudyAttachment, imagePath: string): string {
  const kind = ATTACHMENT_KIND_LABEL[att.kind];
  return [
    `请解释这张${kind}（第 ${att.page} 页，区域 ${att.id}）：先说明它表达什么，再结合上下文说明要点。`,
    att.caption ? `图注：${att.caption}` : "",
    `原图文件（请查看该图片）：${imagePath}`,
    `引用原文时请用 [p${att.page}] 标注。`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** 公式单独任务：要求只回一个 ```latex 块。 */
export function buildFormulaLatexPrompt(att: StudyAttachment, imagePath: string): string {
  return [
    `请把这条公式（第 ${att.page} 页，区域 ${att.id}）转写为 LaTeX。`,
    "只输出一个 ```latex 代码块，内容仅为公式本身（不要 $$ 包裹、不要解释）。",
    `公式图片文件（请查看该图片）：${imagePath}`,
  ].join("\n");
}

export const LATEX_MAX_CHARS = 2000;
const LATEX_FORBIDDEN = /\\(?:input|include|write|openout|read|catcode|def|newcommand|renewcommand|href|url|includegraphics|immediate)\b/i;

/** 清洗 LaTeX：去 $$ / \[ \] 包裹，限长，拒绝危险命令。无效返回 null。 */
export function sanitizeLatex(raw: string): string | null {
  let s = raw.trim();
  s = s.replace(/^\$\$([\s\S]*)\$\$$/, "$1").replace(/^\\\[([\s\S]*)\\\]$/, "$1").replace(/^\$([\s\S]*)\$$/, "$1").trim();
  if (!s || s.length > LATEX_MAX_CHARS) return null;
  if (LATEX_FORBIDDEN.test(s)) return null;
  return s;
}

/** 在一组会话条目里取最近一条 assistant 回复里的 ```latex 块（清洗后）。 */
export function findLatestLatexReply(items: ReadonlyArray<{ kind: string; text: string }>): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i]!;
    if (it.kind !== "assistant") continue;
    const blocks = [...it.text.matchAll(/```(?:latex|tex)[ \t]*\r?\n([\s\S]*?)```/gi)];
    if (blocks.length === 0) continue;
    const latex = sanitizeLatex(blocks[blocks.length - 1]![1]!);
    if (latex) return latex;
  }
  return null;
}

// ───────────────────────── 公式 LaTeX 本地存储 ─────────────────────────

const FORMULA_KEY_PREFIX = "vas.study-reader.formulas.v1:";
const FORMULA_MAX = 2000;

export function readFormulaLatex(docKey: string): Record<string, string> {
  if (!docKey) return {};
  try {
    const raw = studyKvGet(`${FORMULA_KEY_PREFIX}${docKey}`);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") {
        const clean = sanitizeLatex(v);
        if (clean) out[k] = clean;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeFormulaLatex(docKey: string, id: string, latex: string | null): Record<string, string> {
  const cur = readFormulaLatex(docKey);
  if (latex === null) delete cur[id];
  else {
    const clean = sanitizeLatex(latex);
    if (!clean) return cur;
    cur[id] = clean;
  }
  const keys = Object.keys(cur);
  if (keys.length > FORMULA_MAX) for (const k of keys.slice(0, keys.length - FORMULA_MAX)) delete cur[k];
  if (docKey) studyKvSet(`${FORMULA_KEY_PREFIX}${docKey}`, JSON.stringify(cur));
  return cur;
}
