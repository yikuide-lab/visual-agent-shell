/**
 * DocLayout-YOLO ONNX 版面分析引擎（可选本地模型 + 无模型自动回退）。
 *
 * 遵循 Electron/vitest ABI 约束：不强绑原生 onnxruntime-node；
 * 运行时优先动态加载 onnxruntime-web（WASM）或已安装的 onnxruntime-node，
 * 模型默认查找 `$VAS_DOCLAYOUT_ONNX` 或 `~/.vas/study-models/doclayout_yolo.onnx`。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PdfBBox, PdfFigureRegion, PdfTextBlock } from "./learning-pdf-layout";

export const DOCLAYOUT_LABELS = [
  "title",
  "plain_text",
  "abandon",
  "figure",
  "figure_caption",
  "table",
  "table_caption",
  "table_footnote",
  "isolate_formula",
  "formula_caption",
] as const;

export type DocLayoutLabel = (typeof DOCLAYOUT_LABELS)[number];

export type DocLayoutDetection = {
  label: DocLayoutLabel;
  classId: number;
  score: number;
  bbox: PdfBBox;
};

export type LetterboxMeta = {
  srcWidth: number;
  srcHeight: number;
  targetSize: number;
  scale: number;
  padX: number;
  padY: number;
};

export type DocLayoutOnnxResult =
  | { ok: true; detections: DocLayoutDetection[]; engine: "doclayout-onnx" }
  | { ok: false; reason: string };

export type DocLayoutSessionLike = {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run: (
    feeds: Record<string, unknown>,
  ) => Promise<Record<string, { data: Float32Array | number[]; dims: readonly number[] }>>;
};

export type DocLayoutOrtLike = {
  InferenceSession: {
    create: (modelPath: string) => Promise<DocLayoutSessionLike>;
  };
  Tensor: new (type: string, data: Float32Array, dims: readonly number[]) => unknown;
};

/** 解析 DocLayout ONNX 模型路径（支持环境变量覆盖）。 */
export function resolveDocLayoutModelPath(overridePath?: string): string {
  if (overridePath?.trim()) return path.resolve(overridePath.trim());
  const envPath = process.env.VAS_DOCLAYOUT_ONNX?.trim();
  if (envPath) return path.resolve(envPath);
  return path.join(os.homedir(), ".vas", "study-models", "doclayout_yolo.onnx");
}

export function isDocLayoutModelAvailable(overridePath?: string): boolean {
  const p = resolveDocLayoutModelPath(overridePath);
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** 将 RGB uint8 图像按等比 letterbox 填充为 [1, 3, targetSize, targetSize] Float32 NCHW（0..1）。 */
export function letterboxRgbToNchw(
  rgb: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  targetSize = 1024,
): { tensor: Float32Array; meta: LetterboxMeta } {
  const scale = Math.min(targetSize / Math.max(1, srcWidth), targetSize / Math.max(1, srcHeight));
  const resizedW = Math.max(1, Math.round(srcWidth * scale));
  const resizedH = Math.max(1, Math.round(srcHeight * scale));
  const padX = Math.floor((targetSize - resizedW) / 2);
  const padY = Math.floor((targetSize - resizedH) / 2);
  const plane = targetSize * targetSize;
  const tensor = new Float32Array(3 * plane);
  // YOLO 标准灰边 114/255
  tensor.fill(114 / 255);

  for (let y = 0; y < resizedH; y += 1) {
    const sy = Math.min(srcHeight - 1, Math.floor(y / scale));
    const dstRow = (y + padY) * targetSize + padX;
    for (let x = 0; x < resizedW; x += 1) {
      const sx = Math.min(srcWidth - 1, Math.floor(x / scale));
      const srcIdx = (sy * srcWidth + sx) * 3;
      const dstIdx = dstRow + x;
      tensor[dstIdx] = (rgb[srcIdx] ?? 0) / 255;
      tensor[plane + dstIdx] = (rgb[srcIdx + 1] ?? 0) / 255;
      tensor[2 * plane + dstIdx] = (rgb[srcIdx + 2] ?? 0) / 255;
    }
  }

  return {
    tensor,
    meta: { srcWidth, srcHeight, targetSize, scale, padX, padY },
  };
}

export function bboxIoU(a: PdfBBox, b: PdfBBox): number {
  const ix0 = Math.max(a.x0, b.x0);
  const iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1);
  const iy1 = Math.min(a.y1, b.y1);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);
  const areaB = Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
  const denom = areaA + areaB - inter;
  return denom > 0 ? inter / denom : 0;
}

/** 同类 NMS 去重。 */
export function nmsDetections(
  dets: readonly DocLayoutDetection[],
  iouThreshold = 0.45,
): DocLayoutDetection[] {
  const sorted = [...dets].sort((a, b) => b.score - a.score);
  const kept: DocLayoutDetection[] = [];
  for (const cand of sorted) {
    const suppressed = kept.some(
      (k) => k.classId === cand.classId && bboxIoU(k.bbox, cand.bbox) > iouThreshold,
    );
    if (!suppressed) kept.push(cand);
  }
  return kept;
}

/**
 * 解析 DocLayout-YOLO 输出张量：
 * 支持 `[1, N, 6]`（[x1, y1, x2, y2, score, classId]）以及 `[1, 4+C, N]` 两种常见导出格式，
 * 并将坐标反变换回 PDF 页坐标系（pageWidth × pageHeight）。
 */
export function parseDocLayoutDetections(
  data: Float32Array | readonly number[],
  dims: readonly number[],
  meta: LetterboxMeta,
  pageWidth: number,
  pageHeight: number,
  opts?: { confThreshold?: number; iouThreshold?: number },
): DocLayoutDetection[] {
  const confThreshold = opts?.confThreshold ?? 0.25;
  const iouThreshold = opts?.iouThreshold ?? 0.45;
  const sx = pageWidth / Math.max(1, meta.srcWidth);
  const sy = pageHeight / Math.max(1, meta.srcHeight);

  const toPageBBox = (lx0: number, ly0: number, lx1: number, ly1: number): PdfBBox => {
    const imgX0 = Math.max(0, Math.min(meta.srcWidth, (lx0 - meta.padX) / meta.scale));
    const imgY0 = Math.max(0, Math.min(meta.srcHeight, (ly0 - meta.padY) / meta.scale));
    const imgX1 = Math.max(0, Math.min(meta.srcWidth, (lx1 - meta.padX) / meta.scale));
    const imgY1 = Math.max(0, Math.min(meta.srcHeight, (ly1 - meta.padY) / meta.scale));
    return {
      x0: Math.min(imgX0, imgX1) * sx,
      y0: Math.min(imgY0, imgY1) * sy,
      x1: Math.max(imgX0, imgX1) * sx,
      y1: Math.max(imgY0, imgY1) * sy,
    };
  };

  const raw: DocLayoutDetection[] = [];
  const d1 = dims.length === 3 ? dims[1]! : dims[0] ?? 0;
  const d2 = dims.length === 3 ? dims[2]! : dims[1] ?? 0;

  if (d2 === 6) {
    // [1, N, 6] -> [x1, y1, x2, y2, score, classId]
    for (let i = 0; i < d1; i += 1) {
      const off = i * 6;
      const score = Number(data[off + 4] ?? 0);
      if (score < confThreshold) continue;
      const classId = Math.round(Number(data[off + 5] ?? -1));
      const label = DOCLAYOUT_LABELS[classId];
      if (!label) continue;
      const bbox = toPageBBox(
        Number(data[off] ?? 0),
        Number(data[off + 1] ?? 0),
        Number(data[off + 2] ?? 0),
        Number(data[off + 3] ?? 0),
      );
      if (bbox.x1 - bbox.x0 < 2 || bbox.y1 - bbox.y0 < 2) continue;
      raw.push({ label, classId, score, bbox });
    }
  } else if (d1 >= 5 && d2 > 0) {
    // [1, 4+C, N] -> [cx, cy, w, h, cls0..clsC-1]
    const numClasses = d1 - 4;
    for (let j = 0; j < d2; j += 1) {
      let bestCls = -1;
      let bestScore = confThreshold;
      for (let c = 0; c < numClasses; c += 1) {
        const sc = Number(data[(4 + c) * d2 + j] ?? 0);
        if (sc >= bestScore) {
          bestScore = sc;
          bestCls = c;
        }
      }
      if (bestCls < 0) continue;
      const label = DOCLAYOUT_LABELS[bestCls];
      if (!label) continue;
      const cx = Number(data[0 * d2 + j] ?? 0);
      const cy = Number(data[1 * d2 + j] ?? 0);
      const w = Number(data[2 * d2 + j] ?? 0);
      const h = Number(data[3 * d2 + j] ?? 0);
      const bbox = toPageBBox(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
      if (bbox.x1 - bbox.x0 < 2 || bbox.y1 - bbox.y0 < 2) continue;
      raw.push({ label, classId: bestCls, score: bestScore, bbox });
    }
  }

  return nmsDetections(raw, iouThreshold);
}

/** 面向双栏论文的阅读顺序排序（按页宽中线分左栏/右栏，跨栏通栏元素按 y 插入）。 */
export function sortRegionsReadingOrder<T extends { bbox: PdfBBox }>(
  regions: readonly T[],
  pageWidth: number,
): T[] {
  if (regions.length <= 1) return [...regions];
  const mid = pageWidth * 0.5;
  const isFullWidth = (b: PdfBBox): boolean =>
    b.x0 < mid * 0.85 && b.x1 > mid * 1.15 && b.x1 - b.x0 > pageWidth * 0.55;

  const left: T[] = [];
  const right: T[] = [];
  const full: T[] = [];
  for (const r of regions) {
    if (isFullWidth(r.bbox)) full.push(r);
    else if ((r.bbox.x0 + r.bbox.x1) / 2 < mid) left.push(r);
    else right.push(r);
  }
  const byY = (a: T, b: T): number => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0;
  left.sort(byY);
  right.sort(byY);
  full.sort(byY);

  // 如果几乎全是单栏，直接按 y 排
  if (right.length === 0 || left.length === 0) {
    return [...regions].sort(byY);
  }

  // 通栏元素作为水平分割带：带前先左栏后右栏，再通栏
  const out: T[] = [];
  let li = 0;
  let ri = 0;
  for (const f of full) {
    const cutY = f.bbox.y0;
    while (li < left.length && left[li]!.bbox.y0 < cutY) out.push(left[li++]!);
    while (ri < right.length && right[ri]!.bbox.y0 < cutY) out.push(right[ri++]!);
    out.push(f);
  }
  while (li < left.length) out.push(left[li++]!);
  while (ri < right.length) out.push(right[ri++]!);
  return out;
}

/** 将 DocLayout 检测结果与文本块融合：标注语义类型、剔除页眉页脚(abandon)、补充图表区并重排阅读顺序。 */
export function applyDocLayoutDetections(
  page: number,
  blocks: readonly PdfTextBlock[],
  detections: readonly DocLayoutDetection[],
  pageWidth: number,
): { blocks: PdfTextBlock[]; figures: PdfFigureRegion[] } {
  if (detections.length === 0) {
    return { blocks: [...blocks], figures: [] };
  }

  const enriched: Array<PdfTextBlock & { regionKind?: DocLayoutLabel }> = [];
  for (const b of blocks) {
    let bestDet: DocLayoutDetection | null = null;
    let bestIoU = 0;
    for (const d of detections) {
      const iou = bboxIoU(b.bbox, d.bbox);
      if (iou > bestIoU) {
        bestIoU = iou;
        bestDet = d;
      }
    }
    if (bestDet && bestIoU >= 0.15) {
      if (bestDet.label === "abandon") continue;
      enriched.push({ ...b, regionKind: bestDet.label });
    } else {
      enriched.push({ ...b });
    }
  }

  const sortedBlocks = sortRegionsReadingOrder(enriched, pageWidth).map((b, idx) => ({
    ...b,
    anchor: `p${page}-b${idx}`,
  }));

  const figures: PdfFigureRegion[] = [];
  let figIdx = 0;
  for (const d of detections) {
    if (d.label !== "figure" && d.label !== "table") continue;
    figures.push({
      page,
      bbox: d.bbox,
      anchor: `p${page}-${d.label}${figIdx}`,
      caption: d.label === "table" ? `Table (page ${page})` : `Figure (page ${page})`,
    });
    figIdx += 1;
  }

  return { blocks: sortedBlocks, figures };
}

let cachedOrt: DocLayoutOrtLike | null | undefined;
const sessionCache = new Map<string, Promise<DocLayoutSessionLike>>();

async function loadOrtRuntime(override?: DocLayoutOrtLike): Promise<DocLayoutOrtLike | null> {
  if (override) return override;
  if (cachedOrt !== undefined) return cachedOrt;
  for (const modName of ["onnxruntime-web", "onnxruntime-node"]) {
    try {
      const mod = (await import(modName)) as unknown as DocLayoutOrtLike;
      if (typeof mod?.InferenceSession?.create === "function" && typeof mod?.Tensor === "function") {
        cachedOrt = mod;
        return cachedOrt;
      }
    } catch {
      /* try next runtime */
    }
  }
  cachedOrt = null;
  return null;
}

/** 对单页 RGB 图像执行 DocLayout-YOLO ONNX 推理。 */
export async function runDocLayoutOnnxOnImage(
  rgb: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  pageWidth: number,
  pageHeight: number,
  opts?: {
    modelPath?: string;
    targetSize?: number;
    confThreshold?: number;
    ort?: DocLayoutOrtLike;
  },
): Promise<DocLayoutOnnxResult> {
  const modelPath = resolveDocLayoutModelPath(opts?.modelPath);
  if (!opts?.ort && !isDocLayoutModelAvailable(modelPath)) {
    return { ok: false, reason: `DocLayout ONNX 模型不存在: ${modelPath}` };
  }
  const ort = await loadOrtRuntime(opts?.ort);
  if (!ort) {
    return { ok: false, reason: "未找到 ONNX Runtime（onnxruntime-web / onnxruntime-node）" };
  }
  try {
    let sessionPromise = sessionCache.get(modelPath);
    if (!sessionPromise || opts?.ort) {
      sessionPromise = ort.InferenceSession.create(modelPath);
      if (!opts?.ort) sessionCache.set(modelPath, sessionPromise);
    }
    const session = await sessionPromise;
    const targetSize = opts?.targetSize ?? 1024;
    const { tensor, meta } = letterboxRgbToNchw(rgb, srcWidth, srcHeight, targetSize);
    const inputName = session.inputNames[0] ?? "images";
    const inputTensor = new ort.Tensor("float32", tensor, [1, 3, targetSize, targetSize]);
    const outputs = await session.run({ [inputName]: inputTensor });
    const outName = session.outputNames[0] ?? Object.keys(outputs)[0];
    const out = outName ? outputs[outName] : undefined;
    if (!out) {
      return { ok: false, reason: "DocLayout ONNX 未返回输出张量" };
    }
    const detections = parseDocLayoutDetections(
      out.data,
      out.dims,
      meta,
      pageWidth,
      pageHeight,
      { confThreshold: opts?.confThreshold },
    );
    return { ok: true, detections, engine: "doclayout-onnx" };
  } catch (err) {
    return { ok: false, reason: `DocLayout ONNX 推理失败: ${String((err as Error)?.message ?? err)}` };
  }
}
