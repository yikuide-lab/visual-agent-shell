/**
 * 学习入库：按扩展名抽取纯文本（md/txt/html；pdf 文本层 + 可选版面）。
 */

import fs from "node:fs";
import path from "node:path";
import {
  analyzePdfLayout,
  layoutToMarkdown,
  loadPdfjsLegacy,
  writeFigureCrops,
  type PdfLayoutResult,
} from "./learning-pdf-layout";
import {
  detectLowTextPages,
  mergeOcrIntoPageTexts,
  ocrScannedPdfPages,
} from "./learning-ocr";
import { friendlyPdfOpenError } from "./pdf-open-error";

export type ExtractResult =
  | {
      ok: true;
      text: string;
      title: string;
      pages?: number;
      /** PDF 版面分析结果（块 / 图表） */
      layout?: PdfLayoutResult;
      /** 是否触发了扫描件 OCR */
      ocrPages?: number[];
    }
  | { ok: false; error: string };

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function titleFromPath(filePath: string): string {
  return path.basename(filePath, path.extname(filePath)).slice(0, 200) || "untitled";
}

async function extractPdfText(
  filePath: string,
  opts?: {
    layout?: boolean;
    figuresOutDir?: string;
    onProgress?: (p: { page: number; pages: number }) => void;
    ocr?: boolean;
    ocrPage?: (filePath: string, page: number) => Promise<string>;
  },
): Promise<ExtractResult> {
  try {
    if (opts?.layout !== false) {
      const layoutRes = await analyzePdfLayout(filePath, {
        onProgress: opts?.onProgress,
      });
      if (layoutRes.ok) {
        let layout = layoutRes.layout;
        if (opts?.figuresOutDir) {
          const figures = await writeFigureCrops(layout.figures, opts.figuresOutDir);
          layout = {
            ...layout,
            figures,
            readingText: layoutToMarkdown({ ...layout, figures }),
          };
        } else {
          layout = {
            ...layout,
            figures: layout.figures.map((f) => ({ ...f, imageBytes: undefined })),
            readingText: layoutToMarkdown({
              ...layout,
              figures: layout.figures.map((f) => ({ ...f, imageBytes: undefined })),
            }),
          };
        }

        // 检测扫描页 / 低文本页并尝试 OCR
        const byPage = new Map<number, string>();
        for (const b of layout.blocks) {
          const prev = byPage.get(b.page) ?? "";
          byPage.set(b.page, prev ? `${prev}\n\n${b.text}` : b.text);
        }
        const lowPages = opts?.ocr !== false ? detectLowTextPages(layout.pages, byPage) : [];
        let ocrUsedPages: number[] = [];
        if (lowPages.length > 0) {
          const ocrRes = await ocrScannedPdfPages(filePath, {
            pages: lowPages,
            onProgress: opts?.onProgress,
            ocrPage: opts?.ocrPage,
          });
          if (ocrRes.ok && ocrRes.pages.length > 0) {
            ocrUsedPages = ocrRes.pages.map((p) => p.page);
            const ocrPageSet = new Set(ocrUsedPages);
            const keptBlocks = layout.blocks.filter((b) => !ocrPageSet.has(b.page));
            for (const op of ocrRes.pages) {
              keptBlocks.push({
                page: op.page,
                text: op.text,
                bbox: { x0: 0, y0: 0, x1: 612, y1: 792 },
                anchor: `p${op.page}-ocr0`,
              });
            }
            keptBlocks.sort((a, b) => a.page - b.page);
            layout = {
              ...layout,
              blocks: keptBlocks,
              readingText: mergeOcrIntoPageTexts(layout.pages, byPage, ocrRes.pages),
            };
          } else if (!layout.readingText.trim() && !ocrRes.ok) {
            return { ok: false, error: `PDF 无可提取文本层（可能是扫描件）；${ocrRes.reason}` };
          }
        }

        const text = layout.readingText.trim() || layout.blocks.map((b) => b.text).join("\n\n").trim();
        if (!text) return { ok: false, error: "PDF 无可提取文本层（可能是扫描件）" };
        return {
          ok: true,
          text,
          title: titleFromPath(filePath),
          pages: layout.pages,
          layout,
          ...(ocrUsedPages.length > 0 ? { ocrPages: ocrUsedPages } : {}),
        };
      }
      // 版面失败时回退纯文本层
    }

    const pdfjs = await loadPdfjsLegacy();
    const data = new Uint8Array(fs.readFileSync(filePath));
    let doc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
    try {
      doc = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
    } catch (err) {
      throw friendlyPdfOpenError(err);
    }
    const parts: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const line = content.items
        .map((it) => ("str" in it && typeof it.str === "string" ? it.str : ""))
        .join(" ");
      if (line.trim()) parts.push(line.trim());
    }
    const text = parts.join("\n\n").trim();
    if (!text) return { ok: false, error: "PDF 无可提取文本层（可能是扫描件）" };
    return { ok: true, text, title: titleFromPath(filePath), pages: doc.numPages };
  } catch (err) {
    const msg = String(err);
    if (/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(msg)) {
      return { ok: false, error: "未安装 pdfjs-dist，无法解析 PDF。请安装依赖后重试。" };
    }
    return { ok: false, error: `PDF 解析失败: ${msg}` };
  }
}

/** 从本地文件抽取纯文本；PDF 默认启用版面分析。 */
export async function extractLearningSource(
  filePath: string,
  opts?: {
    layout?: boolean;
    figuresOutDir?: string;
    onProgress?: (p: { page: number; pages: number }) => void;
    ocr?: boolean;
    ocrPage?: (filePath: string, page: number) => Promise<string>;
  },
): Promise<ExtractResult> {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    return { ok: false, error: `文件不存在: ${abs}` };
  }
  const ext = path.extname(abs).toLowerCase();
  if (ext === ".pdf") return extractPdfText(abs, opts);

  let raw: string;
  try {
    raw = fs.readFileSync(abs, "utf8");
  } catch (err) {
    return { ok: false, error: `读取失败: ${String(err)}` };
  }

  if (ext === ".html" || ext === ".htm") {
    const text = stripHtml(raw);
    if (!text) return { ok: false, error: "HTML 无可用文本" };
    return { ok: true, text, title: titleFromPath(abs) };
  }

  if (ext === ".md" || ext === ".markdown" || ext === ".txt" || ext === ".text" || ext === "") {
    const text = raw.trim();
    if (!text) return { ok: false, error: "文件为空" };
    return { ok: true, text, title: titleFromPath(abs) };
  }

  return { ok: false, error: `暂不支持的格式: ${ext || "(无扩展名)"}` };
}

export function chunkTextForKnowledge(text: string, maxChars = 3500): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];
  const chunks: string[] = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(start + maxChars, normalized.length);
    if (end < normalized.length) {
      const slice = normalized.slice(start, end);
      const breakAt = Math.max(slice.lastIndexOf("\n\n"), slice.lastIndexOf("\n"), slice.lastIndexOf(" "));
      if (breakAt > maxChars * 0.4) end = start + breakAt;
    }
    const piece = normalized.slice(start, end).trim();
    if (piece) chunks.push(piece);
    start = end;
  }
  return chunks;
}
