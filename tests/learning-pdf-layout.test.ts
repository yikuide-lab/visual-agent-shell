import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clusterTextItemsToBlocks,
  detectFigureRegions,
  layoutToMarkdown,
  writeFigureCrops,
  type PdfFigureRegion,
  type PdfLayoutResult,
} from "../src/main/learning-pdf-layout";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("learning-pdf-layout clustering", () => {
  it("clusters items into reading-order blocks", () => {
    const blocks = clusterTextItemsToBlocks(
      1,
      [
        { str: "Hello", x: 72, y: 700, w: 40, h: 12 },
        { str: "world", x: 120, y: 700, w: 40, h: 12 },
        { str: "Next", x: 72, y: 640, w: 40, h: 12 },
        { str: "para", x: 120, y: 640, w: 40, h: 12 },
      ],
      792,
    );
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    expect(blocks[0]!.text).toMatch(/Hello/);
    expect(blocks[0]!.anchor).toMatch(/^p1-b/);
  });

  it("detects figure caption regions", () => {
    const blocks = [
      {
        page: 1,
        text: "Some body text about the method.",
        bbox: { x0: 72, y0: 100, x1: 500, y1: 140 },
        anchor: "p1-b0",
      },
      {
        page: 1,
        text: "Fig. 1 Overview of the system.",
        bbox: { x0: 72, y0: 420, x1: 400, y1: 440 },
        anchor: "p1-b1",
      },
    ];
    const figs = detectFigureRegions(1, blocks, 612, 792);
    expect(figs.length).toBeGreaterThanOrEqual(1);
    expect(figs[0]!.caption).toMatch(/Fig/i);
    expect(figs[0]!.anchor).toMatch(/fig/);
  });

  it("writes figure crops for png bytes and builds markdown", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-fig-"));
    tempDirs.push(dir);
    // 1x1 PNG
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const figures: PdfFigureRegion[] = [
      {
        page: 1,
        caption: "Figure 1 Tiny",
        bbox: { x0: 10, y0: 10, x1: 100, y1: 80 },
        anchor: "p1-fig0",
        imageBytes: png,
        imageKind: "png",
      },
    ];
    const written = await writeFigureCrops(figures, dir);
    expect(written[0]!.fileName).toBe("p1-fig0.png");
    expect(fs.existsSync(path.join(dir, "figures", "p1-fig0.png"))).toBe(true);

    const layout: PdfLayoutResult = {
      pages: 1,
      blocks: [
        {
          page: 1,
          text: "Intro",
          bbox: { x0: 0, y0: 0, x1: 10, y1: 10 },
          anchor: "p1-b0",
        },
      ],
      figures: written,
      readingText: "",
    };
    const md = layoutToMarkdown(layout);
    expect(md).toContain("figures/p1-fig0.png");
    expect(md).toContain("Figure 1 Tiny");
  });
});
