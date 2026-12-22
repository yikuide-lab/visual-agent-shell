// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { buildBlockHandleLayer } from "../src/renderer/components/study/study-block-handles";
import { readStudyBlockHandles, writeStudyBlockHandles } from "../src/shared/study-reader";
import type { StudyTextBlock } from "../src/shared/study-blocks";

afterEach(() => {
  document.body.innerHTML = "";
});

function blk(id: string, kind: "heading" | "paragraph", y0: number, x0 = 0.1): StudyTextBlock {
  return {
    id,
    page: 1,
    kind,
    level: kind === "heading" ? 1 : 0,
    text: id,
    rect: { x0, y0, x1: x0 + 0.5, y1: y0 + 0.05 },
    lineRects: [],
    size: 0.01,
  };
}

const labels = { heading: "选中本节", paragraph: "选中此段", hint: "Shift+点击" };

describe("buildBlockHandleLayer", () => {
  it("每个块一个把柄：节标题为「§」，段为点阵；定位用百分比", () => {
    const wrap = document.createElement("div");
    document.body.appendChild(wrap);
    const els = buildBlockHandleLayer(wrap, [blk("h1", "heading", 0.1), blk("p1", "paragraph", 0.2)], 600, labels);
    expect(els.size).toBe(2);
    const handles = wrap.querySelectorAll<HTMLButtonElement>(".study-pdf-block-handle");
    expect(handles).toHaveLength(2);
    expect(handles[0]!.textContent).toBe("§");
    expect(handles[0]!.getAttribute("aria-label")).toBe("选中本节");
    expect(handles[1]!.textContent).toBe("");
    expect(handles[1]!.getAttribute("aria-label")).toBe("选中此段");
    expect(handles[1]!.title).toContain("Shift+点击");
    const box = els.get("p1")!;
    expect(parseFloat(box.style.top)).toBeCloseTo(20, 3);
    expect(box.style.top.endsWith("%")).toBe(true);
    expect(parseFloat(box.style.left)).toBeCloseTo(10, 3);
    expect(handles[1]!.dataset.blockId).toBe("p1");
    expect(handles[1]!.closest(".study-pdf-block")).toBe(box);
  });

  it("重建不叠层；空列表只清层", () => {
    const wrap = document.createElement("div");
    buildBlockHandleLayer(wrap, [blk("p1", "paragraph", 0.2)], 600, labels);
    buildBlockHandleLayer(wrap, [blk("p1", "paragraph", 0.2), blk("p2", "paragraph", 0.4)], 600, labels);
    expect(wrap.querySelectorAll(".study-pdf-block-layer")).toHaveLength(1);
    expect(wrap.querySelectorAll(".study-pdf-block")).toHaveLength(2);
    expect(buildBlockHandleLayer(wrap, [], 600, labels).size).toBe(0);
    expect(wrap.querySelectorAll(".study-pdf-block-layer")).toHaveLength(0);
  });

  it("左侧留白不足时把柄贴页边（不被裁出页容器）", () => {
    const wrap = document.createElement("div");
    buildBlockHandleLayer(wrap, [blk("a", "paragraph", 0.1, 0.01), blk("b", "paragraph", 0.2, 0.2)], 600, labels);
    const [a, b] = Array.from(wrap.querySelectorAll<HTMLElement>(".study-pdf-block-handle"));
    expect(parseFloat(a!.style.left)).toBeCloseTo(-4, 1); // 0.01*600-2
    expect(parseFloat(b!.style.left)).toBeCloseTo(-18, 1); // 上限 18px
  });
});

describe("把柄开关持久化", () => {
  it("默认开启；写入后可读回", () => {
    expect(readStudyBlockHandles()).toBe(true);
    writeStudyBlockHandles(false);
    expect(readStudyBlockHandles()).toBe(false);
    writeStudyBlockHandles(true);
    expect(readStudyBlockHandles()).toBe(true);
  });
});
