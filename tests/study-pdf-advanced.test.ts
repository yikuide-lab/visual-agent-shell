import { describe, expect, it } from "vitest";
import {
  applyDocLayoutDetections,
  bboxIoU,
  letterboxRgbToNchw,
  nmsDetections,
  parseDocLayoutDetections,
  runDocLayoutOnnxOnImage,
  sortRegionsReadingOrder,
  type DocLayoutOrtLike,
} from "../src/main/learning-doclayout-onnx";
import {
  detectLowTextPages,
  mergeOcrIntoPageTexts,
  ocrScannedPdfPages,
} from "../src/main/learning-ocr";
import { applyPdfjsDarkThemePatchToSource } from "../scripts/patch-pdfjs-dark-theme.mjs";

describe("DocLayout ONNX 版面引擎", () => {
  it("letterboxRgbToNchw 正确缩放与灰边填充", () => {
    const rgb = new Uint8Array(4 * 2 * 3).fill(255);
    const { tensor, meta } = letterboxRgbToNchw(rgb, 4, 2, 8);
    expect(tensor.length).toBe(3 * 8 * 8);
    expect(meta.scale).toBe(2);
    expect(meta.padX).toBe(0);
    expect(meta.padY).toBe(2);
    // 顶部灰边应为 114/255
    expect(tensor[0]).toBeCloseTo(114 / 255, 4);
    // 内容行应为 1.0
    expect(tensor[2 * 8]).toBeCloseTo(1.0, 4);
  });

  it("parseDocLayoutDetections + NMS 解析 [1, N, 6] 并映射回 PDF 坐标", () => {
    const meta = {
      srcWidth: 500,
      srcHeight: 1000,
      targetSize: 1000,
      scale: 1,
      padX: 250,
      padY: 0,
    };
    // 两个高度重叠的 title 框 + 一个 figure 框
    const raw = new Float32Array([
      250, 100, 750, 200, 0.92, 0, // title high score
      252, 102, 748, 198, 0.71, 0, // suppressed duplicate title
      260, 300, 740, 600, 0.85, 3, // figure
    ]);
    const dets = parseDocLayoutDetections(raw, [1, 3, 6], meta, 600, 800);
    expect(dets).toHaveLength(2);
    expect(dets[0]?.label).toBe("title");
    expect(dets[0]?.bbox.x0).toBeCloseTo(0, 1);
    expect(dets[0]?.bbox.x1).toBeCloseTo(600, 1);
    expect(dets[1]?.label).toBe("figure");
    expect(bboxIoU(dets[0]!.bbox, dets[1]!.bbox)).toBe(0);
    expect(nmsDetections(dets)).toHaveLength(2);
  });

  it("sortRegionsReadingOrder 正确处理双栏学术论文阅读顺序", () => {
    const regions = [
      { id: "r1", bbox: { x0: 320, y0: 120, x1: 560, y1: 200 } },
      { id: "title", bbox: { x0: 40, y0: 20, x1: 560, y1: 80 } },
      { id: "l2", bbox: { x0: 40, y0: 220, x1: 280, y1: 300 } },
      { id: "l1", bbox: { x0: 40, y0: 120, x1: 280, y1: 200 } },
    ];
    const sorted = sortRegionsReadingOrder(regions, 600);
    expect(sorted.map((r) => r.id)).toEqual(["title", "l1", "l2", "r1"]);
  });

  it("applyDocLayoutDetections 过滤 abandon 页眉页脚并提取 figure", () => {
    const blocks = [
      { page: 1, text: "Header 2026", bbox: { x0: 40, y0: 10, x1: 200, y1: 30 }, anchor: "p1-b0" },
      { page: 1, text: "Main body", bbox: { x0: 40, y0: 100, x1: 280, y1: 200 }, anchor: "p1-b1" },
    ];
    const dets = [
      { label: "abandon" as const, classId: 2, score: 0.9, bbox: { x0: 35, y0: 8, x1: 205, y1: 32 } },
      { label: "plain_text" as const, classId: 1, score: 0.9, bbox: { x0: 38, y0: 98, x1: 282, y1: 202 } },
      { label: "figure" as const, classId: 3, score: 0.88, bbox: { x0: 40, y0: 240, x1: 560, y1: 500 } },
    ];
    const res = applyDocLayoutDetections(1, blocks, dets, 600);
    expect(res.blocks).toHaveLength(1);
    expect(res.blocks[0]?.text).toBe("Main body");
    expect(res.blocks[0]?.regionKind).toBe("plain_text");
    expect(res.figures).toHaveLength(1);
    expect(res.figures[0]?.anchor).toBe("p1-figure0");
  });

  it("runDocLayoutOnnxOnImage 支持注入假 ORT 并完成端到端推理", async () => {
    const fakeOrt: DocLayoutOrtLike = {
      Tensor: class {
        constructor(
          public type: string,
          public data: Float32Array,
          public dims: readonly number[],
        ) {}
      },
      InferenceSession: {
        create: async () => ({
          inputNames: ["images"],
          outputNames: ["output0"],
          run: async () => ({
            output0: {
              data: new Float32Array([0, 0, 16, 16, 0.95, 0]),
              dims: [1, 1, 6],
            },
          }),
        }),
      },
    };
    const rgb = new Uint8Array(16 * 16 * 3).fill(128);
    const out = await runDocLayoutOnnxOnImage(rgb, 16, 16, 600, 800, {
      targetSize: 16,
      ort: fakeOrt,
    });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.detections).toHaveLength(1);
      expect(out.detections[0]?.label).toBe("title");
    }
  });
});

describe("扫描件 PDF OCR 流水线", () => {
  it("detectLowTextPages 准确找出低文本扫描页", () => {
    const map = new Map<number, string>([
      [1, "This page has plenty of extractable text content for normal reading."],
      [2, "   12  "],
    ]);
    expect(detectLowTextPages(3, map, 30)).toEqual([2, 3]);
  });

  it("ocrScannedPdfPages 支持自定义单页 OCR 并按页合并", async () => {
    const res = await ocrScannedPdfPages("/tmp/scan.pdf", {
      pages: [3, 1, 3],
      ocrPage: async (_f, p) => `OCR text page ${p}`,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.pages.map((p) => p.page)).toEqual([1, 3]);
      const merged = mergeOcrIntoPageTexts(
        3,
        new Map([[2, "Native text page 2"]]),
        res.pages,
      );
      expect(merged).toContain("<!-- page 1 (OCR) -->");
      expect(merged).toContain("Native text page 2");
      expect(merged).toContain("<!-- page 3 (OCR) -->");
    }
  });

  it("mergeOcrIntoPageTexts 在低文本页含页码/页眉时优先保留更完整的 OCR 文本", () => {
    const existing = new Map<number, string>([
      [1, "This native page has plenty of text and should remain untouched."],
      [2, "  12  "], // 扫描页仅含页码（< 30 字符）
    ]);
    const merged = mergeOcrIntoPageTexts(2, existing, [
      {
        page: 2,
        text: "Scanned page body recovered by OCR with full paragraph content.",
        engine: "custom",
      },
    ]);
    expect(merged).toContain("<!-- page 1 -->");
    expect(merged).toContain("This native page has plenty of text");
    expect(merged).toContain("<!-- page 2 (OCR) -->");
    expect(merged).toContain("Scanned page body recovered by OCR");
    expect(merged).not.toContain("<!-- page 2 -->\n\n12");
  });
});

describe("pdfjs-dist 对象级暗黑主题补丁脚本", () => {
  it("applyPdfjsDarkThemePatchToSource 正确打补丁（含 Type3/stencil mask）且幂等", () => {
    const sample = [
      "class CanvasGraphics {",
      '  beginDrawing() { this.ctx.fillStyle = background || "#ffffff"; }',
      "  #drawFilter() {",
      "    if (this.pageColors) {",
      "    }",
      "  }",
      "  _createMaskCanvas(img) {",
      "    const {",
      "      width,",
      "      height",
      "    } = img;",
      "    const fillColor = this.current.fillColor;",
      "    const isPatternFill = this.current.patternFill;",
      "  }",
      "  stroke(consumePath = true) {",
      "  }",
      "  fill(consumePath = true) {",
      "  }",
      "  showText(glyphs) {",
      "  }",
      "  paintImageMaskXObject(img) {",
      "    if (glyph) {",
      "      if (glyph.compiled) {",
      "        glyph.compiled(ctx);",
      "        return;",
      "      }",
      "    }",
      "  }",
      "  paintImageMaskXObjectGroup(images) {",
      "    const ctx = this.ctx;",
      "    const fillColor = this.current.fillColor;",
      "    const isPatternFill = this.current.patternFill;",
      "    for (const image of images) {",
      "    }",
      "  }",
      "  paintSolidColorImageMask() {",
      "  }",
      "}",
    ].join("\n");

    const first = applyPdfjsDarkThemePatchToSource(sample);
    expect(first.changed).toBe(true);
    expect(first.patched).toContain("VAS_OBJECT_DARK_THEME_PATCH_V2");
    expect(first.patched).toContain("this.#applyObjectColors(true, true);");
    expect(first.patched).toContain("if (this.pageColors && !this.pageColors.mapColor)");
    expect(first.patched).toContain(
      "const fillColor = isPatternFill ? this.current.fillColor : this.#objectColor(this.current.fillColor);",
    );
    expect(first.patched).toContain("this.#applyObjectColors(true, false);\n        glyph.compiled(ctx);");

    const second = applyPdfjsDarkThemePatchToSource(first.patched);
    expect(second.changed).toBe(false);
    expect(second.patched).toBe(first.patched);
  });

  it("loadPdfjsLegacy 可绕过 CJS 降级正常加载 pdfjs-dist legacy ESM", async () => {
    const { loadPdfjsLegacy } = await import("../src/main/learning-pdf-layout");
    const pdfjs = await loadPdfjsLegacy();
    expect(typeof pdfjs.getDocument).toBe("function");
  });
});
