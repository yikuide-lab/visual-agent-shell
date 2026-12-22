import { PDFDocument, degrees } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadPdfjsLegacy } from "../src/main/learning-pdf-layout";
import { writeAnnotatedPdf } from "../src/main/study-annotated-pdf";
import {
  mergeAdjacentRects,
  normRectToPdfRect,
  sanitizeExportAnnotations,
  STUDY_HIGHLIGHT_RGB,
} from "../src/shared/study-pdf-annotate";

async function makePdf(opts: {
  pages?: number;
  rotate?: number;
  cropBox?: [number, number, number, number];
  mediaBox?: [number, number];
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const [mw, mh] = opts.mediaBox ?? [600, 800];
  for (let i = 0; i < (opts.pages ?? 1); i += 1) {
    const page = doc.addPage([mw, mh]);
    if (opts.rotate) page.setRotation(degrees(opts.rotate));
    if (opts.cropBox) page.setCropBox(...opts.cropBox);
  }
  return doc.save();
}

async function openPdfjs(bytes: Uint8Array) {
  const pdfjs = await loadPdfjsLegacy();
  return pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
}

describe("normRectToPdfRect：与 PDF.js 视口变换一致（旋转 + CropBox 偏移）", () => {
  const nr = { x0: 0.1, y0: 0.2, x1: 0.4, y1: 0.3 };
  for (const rotate of [0, 90, 180, 270]) {
    it(`/Rotate ${rotate}，CropBox 原点偏移`, async () => {
      const crop: [number, number, number, number] = [30, 50, 500, 700];
      const bytes = await makePdf({ rotate, cropBox: crop });
      const doc = await PDFDocument.load(bytes);
      const p = doc.getPage(0);
      const cb = p.getCropBox();
      const pdfRect = normRectToPdfRect(
        nr,
        { x: cb.x, y: cb.y, width: cb.width, height: cb.height },
        p.getRotation().angle,
      );

      // 用 PDF.js 把结果换回视口坐标，应等于 归一化 × 视口尺寸
      const pjs = await openPdfjs(bytes);
      const page = await pjs.getPage(1);
      const vp = page.getViewport({ scale: 1 });
      const [vx0, vy0, vx1, vy1] = vp.convertToViewportRectangle([
        pdfRect.x0,
        pdfRect.y0,
        pdfRect.x1,
        pdfRect.y1,
      ]);
      const got = {
        x0: Math.min(vx0, vx1) / vp.width,
        y0: Math.min(vy0, vy1) / vp.height,
        x1: Math.max(vx0, vx1) / vp.width,
        y1: Math.max(vy0, vy1) / vp.height,
      };
      expect(got.x0).toBeCloseTo(nr.x0, 4);
      expect(got.y0).toBeCloseTo(nr.y0, 4);
      expect(got.x1).toBeCloseTo(nr.x1, 4);
      expect(got.y1).toBeCloseTo(nr.y1, 4);
      await pjs.destroy();
    });
  }
});

describe("mergeAdjacentRects", () => {
  it("同一行相交/紧邻合并，双栏同高左右保持分开，不同行不合并", () => {
    const merged = mergeAdjacentRects([
      { x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.12 },
      { x0: 0.29, y0: 0.1, x1: 0.45, y1: 0.12 }, // 与前一个相交
      { x0: 0.6, y0: 0.1, x1: 0.8, y1: 0.12 }, // 右栏同高，分开
      { x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.22 }, // 下一行
    ]);
    expect(merged).toHaveLength(3);
    expect(merged[0]).toMatchObject({ x0: 0.1, x1: 0.45 });
  });
});

describe("sanitizeExportAnnotations", () => {
  it("丢弃非法项并计数，限制颜色与坐标范围", () => {
    const { items, dropped } = sanitizeExportAnnotations([
      { page: 1, rects: [{ x0: -1, y0: 0.1, x1: 2, y1: 0.2 }], color: "nope", note: "  hi  " },
      { page: 0, rects: [{ x0: 0, y0: 0, x1: 1, y1: 1 }] },
      { page: 2, rects: [] },
      { page: 3, rects: [{ x0: 0.1, y0: 0.1, x1: 0.1, y1: 0.1 }] },
      null,
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ page: 1, color: "yellow", note: "hi" });
    expect(items[0]!.rects[0]).toEqual({ x0: 0, y0: 0.1, x1: 1, y1: 0.2 });
    expect(dropped).toBe(4);
  });
});

describe("writeAnnotatedPdf：真 PDF 批注往返（pdf-lib 写 → PDF.js 读）", () => {
  it("高亮颜色与评论可被重新读取；越界页跳过计数；原文件字节不变", async () => {
    const src = await makePdf({ pages: 2 });
    const copy = new Uint8Array(src);
    const res = await writeAnnotatedPdf(src, [
      { page: 1, rects: [{ x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.13 }], color: "green", note: "这是笔记 note" },
      { page: 2, rects: [{ x0: 0.2, y0: 0.5, x1: 0.6, y1: 0.53 }], color: "pink" },
      { page: 9, rects: [{ x0: 0.2, y0: 0.5, x1: 0.6, y1: 0.53 }], color: "yellow" },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.written).toBe(2);
    expect(res.skipped).toBe(1);
    expect(Buffer.from(src).equals(Buffer.from(copy))).toBe(true);

    const pjs = await openPdfjs(res.bytes);
    const a1 = (await (await pjs.getPage(1)).getAnnotations()) as Array<Record<string, unknown>>;
    const h1 = a1.find((a) => a.subtype === "Highlight");
    expect(h1).toBeTruthy();
    expect(h1!.contentsObj).toMatchObject({ str: "这是笔记 note" });
    const green = STUDY_HIGHLIGHT_RGB.green.map((c) => Math.round(c * 255));
    expect(Array.from(h1!.color as ArrayLike<number>)).toEqual(green);
    expect((h1!.quadPoints as unknown[]).length).toBeGreaterThan(0);

    const a2 = (await (await pjs.getPage(2)).getAnnotations()) as Array<Record<string, unknown>>;
    const h2 = a2.find((a) => a.subtype === "Highlight");
    expect(h2).toBeTruthy();
    expect((h2!.contentsObj as { str?: string } | undefined)?.str ?? "").toBe("");
    await pjs.destroy();
  });

  it("旋转 90° 页面：批注 Rect 落在 PDF.js 视口对应位置", async () => {
    const src = await makePdf({ rotate: 90, cropBox: [20, 30, 400, 600] });
    const res = await writeAnnotatedPdf(src, [
      { page: 1, rects: [{ x0: 0.1, y0: 0.2, x1: 0.4, y1: 0.3 }], color: "yellow" },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const pjs = await openPdfjs(res.bytes);
    const page = await pjs.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const [h] = ((await page.getAnnotations()) as Array<{ rect: number[] }>).filter(Boolean);
    const [x0, y0, x1, y1] = vp.convertToViewportRectangle(h!.rect as [number, number, number, number]);
    expect(Math.min(x0, x1) / vp.width).toBeCloseTo(0.1, 2);
    expect(Math.min(y0, y1) / vp.height).toBeCloseTo(0.2, 2);
    expect(Math.max(x0, x1) / vp.width).toBeCloseTo(0.4, 2);
    expect(Math.max(y0, y1) / vp.height).toBeCloseTo(0.3, 2);
    await pjs.destroy();
  });

  it("损坏的 PDF 返回错误而非抛出", async () => {
    const res = await writeAnnotatedPdf(new Uint8Array([1, 2, 3]), []);
    expect(res.ok).toBe(false);
  });
});
