/**
 * 研读批注 → 真 PDF 批注：纯函数（坐标换算 / 颜色 / 请求清洗）。
 * 渲染端与主进程共用；主进程用 pdf-lib 写入（见 src/main/study-annotated-pdf.ts）。
 */

import type { NormalizedRect, StudyHighlightColor } from "./study-reader";

/** 页面显示框（PDF 用户空间，未旋转）：CropBox，缺省为 MediaBox。 */
export type PdfPageBox = { x: number; y: number; width: number; height: number };

export type PdfRect = { x0: number; y0: number; x1: number; y1: number };

/** 与阅读器 CSS 高亮同色系，multiply 叠加下观感接近。 */
export const STUDY_HIGHLIGHT_RGB: Record<StudyHighlightColor, readonly [number, number, number]> = {
  yellow: [1, 0.92, 0.23],
  green: [0.55, 0.87, 0.45],
  blue: [0.5, 0.75, 1],
  pink: [1, 0.62, 0.8],
};

export function normalizePageRotation(angle: number): 0 | 90 | 180 | 270 {
  const a = (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
  return a as 0 | 90 | 180 | 270;
}

/**
 * 把「相对显示页面（已应用 /Rotate，左上原点）」的归一化矩形换算为 PDF 用户空间矩形。
 * 与 PDF.js 视口变换同构；处理 /Rotate 0/90/180/270 与原点不在 (0,0) 的 CropBox/MediaBox。
 */
export function normRectToPdfRect(
  r: NormalizedRect,
  box: PdfPageBox,
  rotation: number,
): PdfRect {
  const W = box.width;
  const H = box.height;
  const rot = normalizePageRotation(rotation);
  const pts: Array<[number, number]> = [
    [r.x0, r.y0],
    [r.x1, r.y1],
  ].map(([nx, ny]) => {
    switch (rot) {
      case 0:
        return [box.x + nx * W, box.y + (1 - ny) * H];
      case 90:
        return [box.x + ny * W, box.y + nx * H];
      case 180:
        return [box.x + (1 - nx) * W, box.y + ny * H];
      default:
        return [box.x + (1 - ny) * W, box.y + (1 - nx) * H];
    }
  }) as Array<[number, number]>;
  const [[ax, ay], [bx, by]] = pts as [[number, number], [number, number]];
  return {
    x0: Math.min(ax, bx),
    y0: Math.min(ay, by),
    x1: Math.max(ax, bx),
    y1: Math.max(ay, by),
  };
}

/** 合并同一行上相交或紧邻的矩形（getClientRects 常给出重叠重复框）；双栏同高左右分开。 */
export function mergeAdjacentRects(rects: readonly NormalizedRect[], gap = 0.004): NormalizedRect[] {
  const sorted = [...rects].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const out: NormalizedRect[] = [];
  for (const r of sorted) {
    const prev = out.find((o) => {
      const overlapY = Math.min(o.y1, r.y1) - Math.max(o.y0, r.y0);
      const minH = Math.min(o.y1 - o.y0, r.y1 - r.y0);
      if (minH <= 0 || overlapY / minH < 0.6) return false; // 不在同一行
      return r.x0 <= o.x1 + gap && r.x1 >= o.x0 - gap; // 相交或紧邻
    });
    if (prev) {
      prev.x0 = Math.min(prev.x0, r.x0);
      prev.y0 = Math.min(prev.y0, r.y0);
      prev.x1 = Math.max(prev.x1, r.x1);
      prev.y1 = Math.max(prev.y1, r.y1);
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/** 渲染端 → 主进程的导出请求项（已解析的高亮）。 */
export type StudyPdfExportAnnotation = {
  page: number;
  rects: NormalizedRect[];
  color: StudyHighlightColor;
  /** 笔记正文；仅高亮时为空 */
  note?: string;
};

const MAX_ANNOTATIONS = 5000;
const MAX_RECTS_PER_ANNOTATION = 64;
const MAX_NOTE_CHARS = 8000;
const COLORS = new Set<StudyHighlightColor>(["yellow", "green", "blue", "pink"]);

function finite01(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
}

/** 清洗不可信的导出请求：丢弃非法项（计入 dropped），限制数量与长度。 */
export function sanitizeExportAnnotations(raw: unknown): {
  items: StudyPdfExportAnnotation[];
  dropped: number;
} {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_ANNOTATIONS) : [];
  let dropped = Array.isArray(raw) ? Math.max(0, raw.length - list.length) : 0;
  const items: StudyPdfExportAnnotation[] = [];
  for (const it of list) {
    const o = it as Partial<StudyPdfExportAnnotation> | null;
    const page = o?.page;
    if (!o || typeof page !== "number" || !Number.isInteger(page) || page < 1) {
      dropped += 1;
      continue;
    }
    const rects: NormalizedRect[] = [];
    for (const r of Array.isArray(o.rects) ? o.rects.slice(0, MAX_RECTS_PER_ANNOTATION) : []) {
      const x0 = finite01(r?.x0);
      const y0 = finite01(r?.y0);
      const x1 = finite01(r?.x1);
      const y1 = finite01(r?.y1);
      if (x0 === null || y0 === null || x1 === null || y1 === null) continue;
      if (x1 - x0 < 0.001 || y1 - y0 < 0.001) continue;
      rects.push({ x0, y0, x1, y1 });
    }
    if (rects.length === 0) {
      dropped += 1;
      continue;
    }
    const color = COLORS.has(o.color as StudyHighlightColor) ? (o.color as StudyHighlightColor) : "yellow";
    const note = typeof o.note === "string" ? o.note.trim().slice(0, MAX_NOTE_CHARS) : "";
    items.push({ page, rects, color, ...(note ? { note } : {}) });
  }
  return { items, dropped };
}
