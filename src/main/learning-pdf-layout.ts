/**
 * PDF 版面增强：优先可选 DocLayout-YOLO ONNX，未安装模型时自动回退 pdfjs 文本坐标聚块 + 图注启发式 + 内嵌图提取。
 * 见 docs/learning.md。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);
import {
  applyDocLayoutDetections,
  isDocLayoutModelAvailable,
  runDocLayoutOnnxOnImage,
  type DocLayoutDetection,
  type DocLayoutLabel,
} from "./learning-doclayout-onnx";
import { friendlyPdfOpenError } from "./pdf-open-error";

export type PdfBBox = { x0: number; y0: number; x1: number; y1: number };

export type PdfTextBlock = {
  page: number;
  text: string;
  bbox: PdfBBox;
  anchor: string;
  regionKind?: DocLayoutLabel;
  pageWidth?: number;
  pageHeight?: number;
};

export type PdfFigureRegion = {
  page: number;
  caption?: string;
  bbox: PdfBBox;
  anchor: string;
  /** 相对 figures/ 的文件名（若已写出） */
  fileName?: string;
  /** 内嵌图字节（png/jpeg）；写出后可清空 */
  imageBytes?: Uint8Array;
  imageKind?: "png" | "jpeg" | "raw";
};

export type PdfLayoutResult = {
  pages: number;
  blocks: PdfTextBlock[];
  figures: PdfFigureRegion[];
  /** 按阅读顺序拼接的正文（块级换行） */
  readingText: string;
  /** 本次实际采用的版面引擎 */
  layoutEngine?: "doclayout-onnx" | "heuristic";
};

type TextItemPos = {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

const FIG_CAPTION_RE =
  /^(?:figure|fig\.?|图|表|table)\s*[.:]?\s*\d+/i;

/** 将同页相近 y 的字符合并为行，再合并为块。 */
export function clusterTextItemsToBlocks(
  page: number,
  items: TextItemPos[],
  pageHeight: number,
): PdfTextBlock[] {
  if (items.length === 0) return [];
  // pdf 坐标系通常原点在左下；转为自上而下便于阅读
  const normalized = items
    .map((it) => ({
      ...it,
      yTop: pageHeight - it.y - it.h,
    }))
    .filter((it) => it.str.trim())
    .sort((a, b) => a.yTop - b.yTop || a.x - b.x);

  const lines: Array<{ y: number; items: typeof normalized; text: string; bbox: PdfBBox }> = [];
  for (const it of normalized) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(it.yTop - last.y) <= Math.max(2, it.h * 0.6)) {
      last.items.push(it);
      last.text = `${last.text}${needsSpace(last.text, it.str) ? " " : ""}${it.str}`;
      last.bbox = unionBBox(last.bbox, {
        x0: it.x,
        y0: it.yTop,
        x1: it.x + it.w,
        y1: it.yTop + it.h,
      });
    } else {
      lines.push({
        y: it.yTop,
        items: [it],
        text: it.str,
        bbox: { x0: it.x, y0: it.yTop, x1: it.x + it.w, y1: it.yTop + it.h },
      });
    }
  }

  const blocks: PdfTextBlock[] = [];
  let buf: (typeof lines)[number][] = [];
  const flush = (): void => {
    if (buf.length === 0) return;
    const text = buf.map((l) => l.text.trim()).filter(Boolean).join("\n");
    if (!text) {
      buf = [];
      return;
    }
    let bbox = buf[0]!.bbox;
    for (const l of buf.slice(1)) bbox = unionBBox(bbox, l.bbox);
    const idx = blocks.length;
    blocks.push({
      page,
      text,
      bbox,
      anchor: `p${page}-b${idx}`,
    });
    buf = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const prev = buf[buf.length - 1];
    const gap = prev ? line.y - prev.bbox.y1 : 0;
    if (prev && gap > Math.max(14, (prev.bbox.y1 - prev.bbox.y0) * 1.8)) {
      flush();
    }
    buf.push(line);
  }
  flush();
  return blocks;
}

function needsSpace(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (/\s$/.test(left) || /^\s/.test(right)) return false;
  if (/[[({]$/.test(left) || /^[),.\]};:!?]/.test(right)) return false;
  return true;
}

export function unionBBox(a: PdfBBox, b: PdfBBox): PdfBBox {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

/** 在文本块之间找大空隙，并结合图注行，生成图表候选区。 */
export function detectFigureRegions(
  page: number,
  blocks: PdfTextBlock[],
  pageWidth: number,
  pageHeight: number,
): PdfFigureRegion[] {
  const pageBlocks = blocks.filter((b) => b.page === page).sort((a, b) => a.bbox.y0 - b.bbox.y0);
  const figures: PdfFigureRegion[] = [];
  let figIdx = 0;

  for (let i = 0; i < pageBlocks.length; i += 1) {
    const block = pageBlocks[i]!;
    const firstLine = block.text.split("\n")[0]?.trim() ?? "";
    if (FIG_CAPTION_RE.test(firstLine)) {
      const prev = pageBlocks[i - 1];
      const y0 = prev ? prev.bbox.y1 + 4 : Math.max(0, block.bbox.y0 - pageHeight * 0.28);
      const y1 = Math.max(y0 + 24, block.bbox.y0 - 2);
      figures.push({
        page,
        caption: firstLine.slice(0, 240),
        bbox: {
          x0: Math.max(0, block.bbox.x0 - 8),
          y0,
          x1: Math.min(pageWidth, Math.max(block.bbox.x1 + 8, pageWidth * 0.85)),
          y1,
        },
        anchor: `p${page}-fig${figIdx}`,
      });
      figIdx += 1;
      continue;
    }

    const next = pageBlocks[i + 1];
    if (!next) continue;
    const gap = next.bbox.y0 - block.bbox.y1;
    if (gap < pageHeight * 0.12) continue;
    // 大空隙且下方像图注
    const nextFirst = next.text.split("\n")[0]?.trim() ?? "";
    if (!FIG_CAPTION_RE.test(nextFirst) && gap < pageHeight * 0.22) continue;
    figures.push({
      page,
      caption: FIG_CAPTION_RE.test(nextFirst) ? nextFirst.slice(0, 240) : undefined,
      bbox: {
        x0: pageWidth * 0.08,
        y0: block.bbox.y1 + 2,
        x1: pageWidth * 0.92,
        y1: next.bbox.y0 - 2,
      },
      anchor: `p${page}-fig${figIdx}`,
    });
    figIdx += 1;
  }

  return figures;
}

export function layoutToMarkdown(layout: PdfLayoutResult): string {
  const parts: string[] = [];
  let lastPage = 0;
  for (const block of layout.blocks) {
    if (block.page !== lastPage) {
      parts.push(`\n\n<!-- page ${block.page} -->\n`);
      lastPage = block.page;
    }
    parts.push(block.text);
    const figs = layout.figures.filter(
      (f) => f.page === block.page && f.bbox.y0 >= block.bbox.y1 - 2 && f.bbox.y0 <= block.bbox.y1 + 40,
    );
    for (const fig of figs) {
      parts.push(figureMarkdown(fig));
    }
  }
  // 未挂到块后的图
  for (const fig of layout.figures) {
    if (!parts.some((p) => p.includes(fig.anchor))) {
      parts.push(figureMarkdown(fig));
    }
  }
  return parts.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

function figureMarkdown(fig: PdfFigureRegion): string {
  const cap = fig.caption ? fig.caption.replace(/\n/g, " ") : `Figure (page ${fig.page})`;
  const img = fig.fileName ? `![${cap}](figures/${fig.fileName})` : `*[图表区 ${fig.anchor}]*`;
  return `<!-- ${fig.anchor} bbox=${fig.bbox.x0.toFixed(0)},${fig.bbox.y0.toFixed(0)},${fig.bbox.x1.toFixed(0)},${fig.bbox.y1.toFixed(0)} -->\n${img}\n\n*${cap}*`;
}

/** 将图表字节写入 outDir/figures，返回更新后的 figures（带 fileName）。 */
export async function writeFigureCrops(
  figures: PdfFigureRegion[],
  outDir: string,
): Promise<PdfFigureRegion[]> {
  const figDir = path.join(outDir, "figures");
  fs.mkdirSync(figDir, { recursive: true });
  const out: PdfFigureRegion[] = [];
  for (const fig of figures) {
    if (!fig.imageBytes || fig.imageBytes.byteLength < 32) {
      out.push({ ...fig, imageBytes: undefined });
      continue;
    }
    const bytes = Buffer.from(fig.imageBytes);
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    if (!isPng && !isJpeg) {
      out.push({ ...fig, imageBytes: undefined });
      continue;
    }
    const ext = isJpeg ? "jpg" : "png";
    const fileName = `${fig.anchor}.${ext}`;
    fs.writeFileSync(path.join(figDir, fileName), bytes);
    out.push({
      ...fig,
      fileName,
      imageBytes: undefined,
      imageKind: isJpeg ? "jpeg" : "png",
    });
  }
  return out;
}

export type PdfLayoutProgress = { page: number; pages: number };

async function rasterizePdfPageRgb(
  filePath: string,
  page: number,
  dpi = 144,
): Promise<{ rgb: Uint8Array; width: number; height: number } | null> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-doclayout-"));
  try {
    const outPrefix = path.join(tmpDir, "page");
    await execFileAsync(
      "pdftoppm",
      ["-png", "-r", String(dpi), "-f", String(page), "-l", String(page), filePath, outPrefix],
      { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
    );
    const pngName = fs.readdirSync(tmpDir).find((f) => f.endsWith(".png"));
    if (!pngName) return null;
    const sharpMod = await import("sharp");
    const { data, info } = await sharpMod.default(path.join(tmpDir, pngName))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { rgb: new Uint8Array(data), width: info.width, height: info.height };
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup */
    }
  }
}

const nativeDynamicImport = new Function("specifier", "return import(specifier)") as <T>(
  specifier: string,
) => Promise<T>;

/**
 * 在 CommonJS 主进程中安全加载纯 ESM 的 `pdfjs-dist/legacy/build/pdf.mjs`。
 * TypeScript `module: CommonJS` 会把静态 `import("...")` 降级为 `require()`，在 Electron 运行时触发 ERR_REQUIRE_ESM；
 * 同时先通过 `require.resolve` 解析绝对 file:// URL，避免 Electron 工作目录不在项目根目录时裸模块解析失败。
 */
export async function loadPdfjsLegacy(): Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> {
  try {
    const resolved = require.resolve("pdfjs-dist/legacy/build/pdf.mjs");
    return await nativeDynamicImport<typeof import("pdfjs-dist/legacy/build/pdf.mjs")>(
      pathToFileURL(resolved).href,
    );
  } catch {
    return await import("pdfjs-dist/legacy/build/pdf.mjs");
  }
}

/**
 * 分析 PDF 版面：文本块 + 图表候选；可选 DocLayout-YOLO ONNX 增强 + 尽量提取内嵌位图。
 * `onProgress` 用于学习 Job 进度（避免长时间停在 0/4）。
 */
export async function analyzePdfLayout(
  filePath: string,
  opts?: {
    onProgress?: (p: PdfLayoutProgress) => void;
    docLayoutOnnx?: boolean;
    docLayoutModelPath?: string;
    docLayoutDetectPage?: (
      page: number,
      pageWidth: number,
      pageHeight: number,
    ) => Promise<DocLayoutDetection[] | null>;
  },
): Promise<{ ok: true; layout: PdfLayoutResult } | { ok: false; error: string }> {
  try {
    const pdfjs = await loadPdfjsLegacy();
    const data = new Uint8Array(fs.readFileSync(filePath));
    let assetOpts: { cMapUrl?: string; cMapPacked?: boolean; standardFontDataUrl?: string } = {};
    try {
      const pdfRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
      assetOpts = {
        cMapUrl: `${pathToFileURL(path.join(pdfRoot, "cmaps")).href}/`,
        cMapPacked: true,
        standardFontDataUrl: `${pathToFileURL(path.join(pdfRoot, "standard_fonts")).href}/`,
      };
    } catch {
      /* fallback without bundled cmaps */
    }
    let doc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
    try {
      doc = await pdfjs.getDocument({ data, useSystemFonts: true, ...assetOpts }).promise;
    } catch (err) {
      throw friendlyPdfOpenError(err);
    }
    const blocks: PdfTextBlock[] = [];
    const figures: PdfFigureRegion[] = [];
    const pages = doc.numPages;
    const canTryOnnx =
      opts?.docLayoutOnnx !== false &&
      (Boolean(opts?.docLayoutDetectPage) || isDocLayoutModelAvailable(opts?.docLayoutModelPath));
    let usedOnnx = false;

    for (let p = 1; p <= pages; p += 1) {
      opts?.onProgress?.({ page: p, pages });
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: TextItemPos[] = [];
      for (const raw of content.items) {
        if (!("str" in raw) || typeof raw.str !== "string" || !raw.str) continue;
        const tr = "transform" in raw && Array.isArray(raw.transform) ? raw.transform : null;
        if (!tr || tr.length < 6) continue;
        const x = Number(tr[4]) || 0;
        const y = Number(tr[5]) || 0;
        const h = Math.abs(Number(tr[3]) || Number(tr[0]) || 10);
        const w =
          typeof (raw as { width?: number }).width === "number"
            ? Number((raw as { width: number }).width)
            : Math.max(h * raw.str.length * 0.45, 4);
        items.push({ str: raw.str, x, y, w, h });
      }
      let pageBlocks: PdfTextBlock[] = clusterTextItemsToBlocks(p, items, viewport.height).map(
        (b) => ({
          ...b,
          pageWidth: viewport.width,
          pageHeight: viewport.height,
        }),
      );
      let pageFigures = detectFigureRegions(p, pageBlocks, viewport.width, viewport.height);

      if (canTryOnnx) {
        try {
          let detections: DocLayoutDetection[] | null = null;
          if (opts?.docLayoutDetectPage) {
            detections = await opts.docLayoutDetectPage(p, viewport.width, viewport.height);
          } else {
            const raster = await rasterizePdfPageRgb(filePath, p);
            if (raster) {
              const res = await runDocLayoutOnnxOnImage(
                raster.rgb,
                raster.width,
                raster.height,
                viewport.width,
                viewport.height,
                { modelPath: opts?.docLayoutModelPath },
              );
              if (res.ok) detections = res.detections;
            }
          }
          if (detections && detections.length > 0) {
            const applied = applyDocLayoutDetections(p, pageBlocks, detections, viewport.width);
            pageBlocks = applied.blocks;
            if (applied.figures.length > 0) pageFigures = applied.figures;
            usedOnnx = true;
          }
        } catch {
          /* ONNX 异常时回退启发式 */
        }
      }

      blocks.push(...pageBlocks);
      figures.push(...pageFigures);

      // 内嵌图：operator list（可选；失败不影响文本版面）
      try {
        const embedded = await extractEmbeddedImages(pdfjs, page, p, figures.length);
        for (const emb of embedded) {
          const slot = figures.find((f) => f.page === p && !f.imageBytes);
          if (slot) {
            slot.imageBytes = emb.imageBytes;
            slot.imageKind = emb.imageKind;
            if (!slot.caption && emb.caption) slot.caption = emb.caption;
          } else {
            figures.push(emb);
          }
        }
      } catch {
        /* 内嵌图可选 */
      }
    }

    // raw RGBA → png（有宽高时）
    for (const fig of figures) {
      if (fig.imageKind !== "raw" || !fig.imageBytes) continue;
      // 无宽高元数据时无法编码，丢弃字节保留占位
      fig.imageBytes = undefined;
      fig.imageKind = undefined;
    }

    const readingText = layoutToMarkdown({
      pages,
      blocks,
      figures: figures.map((f) => ({ ...f, imageBytes: undefined })),
      readingText: "",
    });

    return {
      ok: true,
      layout: {
        pages,
        blocks,
        figures,
        readingText,
        layoutEngine: usedOnnx ? "doclayout-onnx" : "heuristic",
      },
    };
  } catch (err) {
    const msg = String(err);
    if (/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(msg)) {
      return { ok: false, error: "未安装 pdfjs-dist，无法解析 PDF 版面。请安装依赖后重试。" };
    }
    return { ok: false, error: `PDF 版面分析失败: ${msg}` };
  }
}

async function extractEmbeddedImages(
  pdfjs: { OPS: Record<string, number> },
  page: {
    getOperatorList: () => Promise<{ fnArray: number[]; argsArray: unknown[] }>;
    objs: { get: (name: string, callback?: (v: unknown) => void) => unknown };
  },
  pageNum: number,
  startIdx: number,
): Promise<PdfFigureRegion[]> {
  const opList = await page.getOperatorList();
  const paintIds = new Set(
    [pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageXObjectRepeat].filter(
      (n) => typeof n === "number",
    ),
  );
  const out: PdfFigureRegion[] = [];
  let local = 0;
  for (let i = 0; i < opList.fnArray.length; i += 1) {
    if (!paintIds.has(opList.fnArray[i]!)) continue;
    const args = opList.argsArray[i];
    const name = Array.isArray(args) ? String(args[0] ?? "") : "";
    if (!name) continue;
    const img = await getPageObj(page, name);
    const bytes = imageDataToBytes(img);
    if (!bytes) continue;
    let data = bytes.data;
    let kind = bytes.kind;
    if (kind === "raw" && bytes.width && bytes.height) {
      const png = await encodeRawRgbaPng(data, bytes.width, bytes.height);
      if (png) {
        data = png;
        kind = "png";
      } else {
        continue;
      }
    }
    if (kind === "raw") continue;
    out.push({
      page: pageNum,
      bbox: { x0: 0, y0: 0, x1: 0, y1: 0 },
      anchor: `p${pageNum}-embed${startIdx + local}`,
      imageBytes: data,
      imageKind: kind,
      caption: `Embedded image ${local + 1} (page ${pageNum})`,
    });
    local += 1;
    if (local >= 8) break;
  }
  return out;
}

function getPageObj(
  page: { objs: { get: (name: string, callback?: (v: unknown) => void) => unknown } },
  name: string,
): Promise<unknown> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: unknown): void => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    try {
      const sync = page.objs.get(name, (v) => done(v));
      if (sync !== undefined && sync !== null) done(sync);
    } catch {
      done(undefined);
    }
    setTimeout(() => done(undefined), 80);
  });
}

function imageDataToBytes(img: unknown): {
  data: Uint8Array;
  kind: "png" | "jpeg" | "raw";
  width?: number;
  height?: number;
} | null {
  if (!img || typeof img !== "object") return null;
  const rec = img as {
    data?: Uint8Array | Uint8ClampedArray | number[];
    width?: number;
    height?: number;
  };
  if (!rec.data) return null;
  const raw = rec.data instanceof Uint8Array ? rec.data : Uint8Array.from(rec.data as number[]);
  if (raw[0] === 0x89 && raw[1] === 0x50) return { data: raw, kind: "png" };
  if (raw[0] === 0xff && raw[1] === 0xd8) return { data: raw, kind: "jpeg" };
  if (typeof rec.width === "number" && typeof rec.height === "number" && rec.width > 0) {
    return { data: raw, kind: "raw", width: rec.width, height: rec.height };
  }
  return null;
}

/** 用 sharp 把 raw RGBA 写成 png（需宽高）。 */
export async function encodeRawRgbaPng(
  data: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array | null> {
  try {
    const sharpMod = await import("sharp");
    const sharp = sharpMod.default;
    const buf = await sharp(Buffer.from(data), {
      raw: { width, height, channels: data.byteLength >= width * height * 4 ? 4 : 3 },
    })
      .png()
      .toBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}
