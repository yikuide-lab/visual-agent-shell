/**
 * 把研读批注写成真 PDF 批注（Highlight + 外观流 + 评论），输出原文副本；原文件不变。
 *
 * - 高亮写成 Highlight 批注：QuadPoints + /C 同色 + 外观流（Multiply 混合），
 *   Preview(PDFKit) / Acrobat / Chrome / Zotero 均按原色显示；笔记写入 /Contents（评论）。
 * - 坐标：归一化矩形（相对显示页，左上原点）→ PDF 用户空间，处理 /Rotate 与 CropBox/MediaBox 偏移。
 * - 单条批注「整条写入或整体跳过」（页码越界/无有效矩形计入 skipped），不会只写一部分。
 * - 加密 PDF 明确报错（不尝试绕过）。
 */

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
  type PDFRef,
} from "pdf-lib";
import {
  buildNavManifest,
  READER_NAVIGATION_KEY,
  sanitizeNavExport,
  type NavExportItem,
} from "../shared/study-nav-tree";
import {
  mergeAdjacentRects,
  normRectToPdfRect,
  STUDY_HIGHLIGHT_RGB,
  type PdfPageBox,
  type PdfRect,
  type StudyPdfExportAnnotation,
} from "../shared/study-pdf-annotate";

export type AnnotatedPdfResult =
  | { ok: true; bytes: Uint8Array; written: number; skipped: number; navWritten: number }
  | { ok: false; error: string };

export const ANNOTATED_PDF_AUTHOR = "VAS";

function fmt(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : "0";
}

function union(rects: readonly PdfRect[]): PdfRect {
  return {
    x0: Math.min(...rects.map((r) => r.x0)),
    y0: Math.min(...rects.map((r) => r.y0)),
    x1: Math.max(...rects.map((r) => r.x1)),
    y1: Math.max(...rects.map((r) => r.y1)),
  };
}

type OutlineNode = { item: NavExportItem; children: OutlineNode[]; ref: PDFRef };

function outlineCount(n: OutlineNode): number {
  return n.children.reduce((sum, c) => sum + 1 + outlineCount(c), 0);
}

/**
 * 写入标准 PDF Outline（替换原有 Outlines），并在 Info.ReaderNavigation 存类型清单。
 * 清单只含「类型 + 先序签名」，不含路径/正文；重导入时必须完整匹配才恢复类型。
 */
export function writeNavigationOutline(doc: PDFDocument, rawItems: readonly NavExportItem[]): number {
  const pages = doc.getPages();
  const items = sanitizeNavExport(rawItems, pages.length);
  if (items.length === 0) return 0;
  const ctx = doc.context;

  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const item of items) {
    const node: OutlineNode = { item, children: [], ref: ctx.nextRef() };
    while (stack.length > item.depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  }

  const outlinesRef = ctx.nextRef();
  const emit = (siblings: OutlineNode[], parentRef: PDFRef): void => {
    siblings.forEach((n, i) => {
      const page = pages[n.item.page - 1]!;
      const dict = ctx.obj({
        Parent: parentRef,
        Dest: [page.ref, PDFName.of("XYZ"), null, null, null],
      });
      dict.set(PDFName.of("Title"), PDFHexString.fromText(n.item.title));
      if (i > 0) dict.set(PDFName.of("Prev"), siblings[i - 1]!.ref);
      if (i < siblings.length - 1) dict.set(PDFName.of("Next"), siblings[i + 1]!.ref);
      if (n.children.length > 0) {
        dict.set(PDFName.of("First"), n.children[0]!.ref);
        dict.set(PDFName.of("Last"), n.children[n.children.length - 1]!.ref);
        dict.set(PDFName.of("Count"), ctx.obj(outlineCount(n)));
      }
      ctx.assign(n.ref, dict);
      emit(n.children, n.ref);
    });
  };
  emit(roots, outlinesRef);

  const rootDict = ctx.obj({
    Type: "Outlines",
    First: roots[0]!.ref,
    Last: roots[roots.length - 1]!.ref,
    Count: items.length,
  });
  ctx.assign(outlinesRef, rootDict);
  doc.catalog.set(PDFName.of("Outlines"), outlinesRef);
  let info = ctx.lookupMaybe(ctx.trailerInfo.Info, PDFDict);
  if (!info) {
    info = ctx.obj({});
    ctx.trailerInfo.Info = ctx.register(info);
  }
  info.set(PDFName.of(READER_NAVIGATION_KEY), PDFHexString.fromText(buildNavManifest(items)));
  return items.length;
}

export async function writeAnnotatedPdf(
  source: Uint8Array,
  annotations: readonly StudyPdfExportAnnotation[],
  opts: { author?: string; now?: Date; navigation?: readonly NavExportItem[] } = {},
): Promise<AnnotatedPdfResult> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(source, { updateMetadata: false });
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (/encrypt/i.test(msg)) return { ok: false, error: "该 PDF 已加密，暂不支持导出批注" };
    return { ok: false, error: "无法解析 PDF" };
  }

  const author = opts.author ?? ANNOTATED_PDF_AUTHOR;
  const when = opts.now ?? new Date();
  const ctx = doc.context;
  const pages = doc.getPages();
  let written = 0;
  let skipped = 0;

  for (const ann of annotations) {
    const page = pages[ann.page - 1];
    if (!page || ann.rects.length === 0) {
      skipped += 1;
      continue;
    }
    const box = page.getCropBox();
    const pageBox: PdfPageBox = { x: box.x, y: box.y, width: box.width, height: box.height };
    if (!(pageBox.width > 0) || !(pageBox.height > 0)) {
      skipped += 1;
      continue;
    }
    const rotation = page.getRotation().angle;
    const pdfRects = mergeAdjacentRects(ann.rects).map((r) => normRectToPdfRect(r, pageBox, rotation));
    if (pdfRects.length === 0) {
      skipped += 1;
      continue;
    }

    const bbox = union(pdfRects);
    const rgb = STUDY_HIGHLIGHT_RGB[ann.color];
    const content =
      `/GS0 gs ${rgb.map(fmt).join(" ")} rg\n` +
      pdfRects
        .map((r) => `${fmt(r.x0)} ${fmt(r.y0)} ${fmt(r.x1 - r.x0)} ${fmt(r.y1 - r.y0)} re f`)
        .join("\n");
    const apRef: PDFRef = ctx.register(
      ctx.stream(content, {
        Type: "XObject",
        Subtype: "Form",
        BBox: [bbox.x0, bbox.y0, bbox.x1, bbox.y1],
        Resources: { ExtGState: { GS0: { Type: "ExtGState", BM: "Multiply", ca: 1, CA: 1 } } },
      }),
    );

    // QuadPoints 顺序（Acrobat/PDFKit 通用）：左上、右上、左下、右下
    const quad: number[] = [];
    for (const r of pdfRects) quad.push(r.x0, r.y1, r.x1, r.y1, r.x0, r.y0, r.x1, r.y0);

    const dict = ctx.obj({
      Type: "Annot",
      Subtype: "Highlight",
      Rect: [bbox.x0, bbox.y0, bbox.x1, bbox.y1],
      QuadPoints: quad,
      C: [...rgb],
      CA: 1,
      F: 4,
      Border: [0, 0, 0],
      AP: { N: apRef },
    });
    dict.set(ctx.obj("T"), PDFHexString.fromText(author));
    dict.set(ctx.obj("M"), PDFString.fromDate(when));
    dict.set(ctx.obj("CreationDate"), PDFString.fromDate(when));
    if (ann.note) dict.set(ctx.obj("Contents"), PDFHexString.fromText(ann.note));

    const annotRef = ctx.register(dict);
    const existing = page.node.Annots();
    if (existing instanceof PDFArray) existing.push(annotRef);
    else page.node.addAnnot(annotRef);
    written += 1;
  }

  const navWritten = opts.navigation?.length ? writeNavigationOutline(doc, opts.navigation) : 0;
  const bytes = await doc.save();
  return { ok: true, bytes, written, skipped, navWritten };
}
