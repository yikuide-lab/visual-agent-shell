import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildAttachmentExplainPrompt,
  buildFormulaLatexPrompt,
  buildStudyAttachments,
  findLatestLatexReply,
  hitAttachment,
  readFormulaLatex,
  sanitizeLatex,
  writeFormulaLatex,
} from "../src/shared/study-attachments";
import { resetStudyKvForTests } from "../src/shared/study-kv";
import { isFigurePlaceholder, needsTranslation } from "../src/shared/study-translate";
import { saveStudyCrop } from "../src/main/study-crop-store";

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetStudyKvForTests();
});

const layout = {
  blocks: [
    { page: 1, anchor: "p1-b0", bbox: { x0: 50, y0: 50, x1: 500, y1: 100 }, pageWidth: 600, pageHeight: 800 },
    { page: 1, anchor: "p1-b1", bbox: { x0: 150, y0: 400, x1: 450, y1: 440 }, pageWidth: 600, pageHeight: 800, regionKind: "isolate_formula" },
  ],
  figures: [
    { page: 1, anchor: "p1-fig0", bbox: { x0: 60, y0: 120, x1: 540, y1: 320 }, caption: "Figure 1: overview", fileName: "p1-fig0.png" },
    { page: 1, anchor: "p1-table0", bbox: { x0: 60, y0: 500, x1: 540, y1: 700 }, caption: "Table (page 1)" },
    // 纯图页：没有文字块可取页面尺寸 → 沿用文档里已知尺寸
    { page: 2, anchor: "p2-fig0", bbox: { x0: 0, y0: 0, x1: 600, y1: 400 } },
  ],
};

describe("buildStudyAttachments", () => {
  const list = buildStudyAttachments(layout);

  it("记录类别 / 页码 / 归一化区域 / 图注 / 位图文件", () => {
    const fig = list.find((a) => a.id === "p1-fig0")!;
    expect(fig).toMatchObject({ kind: "figure", page: 1, caption: "Figure 1: overview", fileName: "p1-fig0.png" });
    expect(fig.rect).toEqual({ x0: 0.1, y0: 0.15, x1: 0.9, y1: 0.4 });
    expect(list.find((a) => a.id === "p1-table0")!.kind).toBe("table");
    expect(list.find((a) => a.id === "p1-b1")).toMatchObject({ kind: "formula", page: 1 });
    expect(list.find((a) => a.id === "p2-fig0")!.rect).toEqual({ x0: 0, y0: 0, x1: 1, y1: 0.5 });
  });

  it("普通文本块不是附件；结果按页与纵向位置排序；过小区域丢弃", () => {
    expect(list.some((a) => a.id === "p1-b0")).toBe(false);
    expect(list.map((a) => a.id)).toEqual(["p1-fig0", "p1-b1", "p1-table0", "p2-fig0"]);
    expect(
      buildStudyAttachments({
        blocks: layout.blocks,
        figures: [{ page: 1, anchor: "tiny", bbox: { x0: 10, y0: 10, x1: 12, y1: 12 } }],
      }),
    ).toEqual([expect.objectContaining({ id: "p1-b1" })]);
  });

  it("命中：重叠时取面积最小者；区域外不命中", () => {
    const nested = [
      { id: "big", kind: "figure" as const, page: 1, rect: { x0: 0, y0: 0, x1: 1, y1: 1 } },
      { id: "small", kind: "formula" as const, page: 1, rect: { x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.5 } },
    ];
    expect(hitAttachment(nested, 1, 0.5, 0.45)?.id).toBe("small");
    expect(hitAttachment(nested, 1, 0.1, 0.1)?.id).toBe("big");
    expect(hitAttachment(nested, 2, 0.5, 0.5)).toBeNull();
    expect(hitAttachment(list, 1, 0.5, 0.9)).toBeNull();
  });
});

describe("提示词（仅点击时携带原图路径）", () => {
  const att = buildStudyAttachments(layout)[0]!;
  it("解释提示含页码、图注、图片路径与引用提示", () => {
    const p = buildAttachmentExplainPrompt(att, "/tmp/x/p1-fig0.png");
    expect(p).toContain("/tmp/x/p1-fig0.png");
    expect(p).toContain("Figure 1: overview");
    expect(p).toContain("[p1]");
  });
  it("公式提示要求只回 latex 块", () => {
    expect(buildFormulaLatexPrompt({ ...att, kind: "formula" }, "/tmp/f.png")).toContain("```latex");
  });
});

describe("LaTeX 清洗与采纳", () => {
  it("去包裹、限长、拒绝危险命令", () => {
    expect(sanitizeLatex("$$ E=mc^2 $$")).toBe("E=mc^2");
    expect(sanitizeLatex("\\[ a+b \\]")).toBe("a+b");
    expect(sanitizeLatex("\\input{/etc/passwd}")).toBeNull();
    expect(sanitizeLatex("\\href{javascript:alert(1)}{x}")).toBeNull();
    expect(sanitizeLatex("x".repeat(2001))).toBeNull();
    expect(sanitizeLatex("   ")).toBeNull();
  });

  it("只从 assistant 回复里取最近的 latex 块", () => {
    const items = [
      { kind: "assistant", text: "```latex\na^2\n```" },
      { kind: "user", text: "```latex\nevil\n```" },
      { kind: "assistant", text: "没有公式" },
      { kind: "assistant", text: "```tex\n\\frac{a}{b}\n```" },
    ];
    expect(findLatestLatexReply(items)).toBe("\\frac{a}{b}");
    expect(findLatestLatexReply([{ kind: "user", text: "```latex\nx\n```" }])).toBeNull();
    expect(findLatestLatexReply([{ kind: "assistant", text: "```latex\n\\input{x}\n```" }])).toBeNull();
  });

  it("按文档保存 / 清除 LaTeX，读取时再次校验", () => {
    writeFormulaLatex("doc", "p1-b1", "$$a+b$$");
    expect(readFormulaLatex("doc")).toEqual({ "p1-b1": "a+b" });
    expect(readFormulaLatex("other")).toEqual({});
    writeFormulaLatex("doc", "p1-b1", "\\input{x}");
    expect(readFormulaLatex("doc")).toEqual({ "p1-b1": "a+b" }); // 非法内容不覆盖
    writeFormulaLatex("doc", "p1-b1", null);
    expect(readFormulaLatex("doc")).toEqual({});
    // 手工塞入的非法值读取时被丢弃
    (globalThis as { localStorage: Storage }).localStorage.setItem(
      "vas.study-reader.formulas.v1:doc",
      JSON.stringify({ a: "\\input{x}", b: "ok" }),
    );
    resetStudyKvForTests();
    expect(readFormulaLatex("doc")).toEqual({ b: "ok" });
  });
});

describe("图表只翻译 Caption", () => {
  it("图片 / 图表占位 / 默认图题不送翻；真实图题照常翻译", () => {
    expect(isFigurePlaceholder("![Figure 1](figures/p1-fig0.png)")).toBe(true);
    expect(isFigurePlaceholder("*[图表区 p1-fig0]*")).toBe(true);
    expect(isFigurePlaceholder("*Figure (page 3)*")).toBe(true);
    expect(needsTranslation("![Figure 1 overview of the model](figures/a.png)")).toBe(false);
    expect(needsTranslation("*Figure 1: Overview of the proposed graph transformer.*")).toBe(true);
  });
});

describe("saveStudyCrop", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const png = (extra = 32): string =>
    "data:image/png;base64," + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(extra, 1)]).toString("base64");
  const base = (): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "vas-crop-"));
    dirs.push(d);
    return d;
  };

  it("保存 PNG 到文档目录下，返回路径位于 baseDir 内", () => {
    const dir = base();
    const r = saveStudyCrop(dir, { docKey: "/a/b.pdf", id: "p1-fig0", dataUrl: png() });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.path.startsWith(dir + path.sep)).toBe(true);
      expect(fs.readFileSync(r.path).subarray(0, 4).toString("hex")).toBe("89504e47");
    }
  });

  it("拒绝：路径穿越 id / 非 PNG / 非 data URL / 超大 / 空文档键", () => {
    const dir = base();
    expect(saveStudyCrop(dir, { docKey: "d", id: "../evil", dataUrl: png() }).ok).toBe(false);
    expect(saveStudyCrop(dir, { docKey: "d", id: "a/b", dataUrl: png() }).ok).toBe(false);
    expect(saveStudyCrop(dir, { docKey: "d", id: "ok", dataUrl: "data:image/png;base64," + Buffer.from("not a png at all......").toString("base64") }).ok).toBe(false);
    expect(saveStudyCrop(dir, { docKey: "d", id: "ok", dataUrl: "http://x/y.png" }).ok).toBe(false);
    expect(saveStudyCrop(dir, { docKey: "", id: "ok", dataUrl: png() }).ok).toBe(false);
    expect(saveStudyCrop(dir, { docKey: "d", id: "ok", dataUrl: "data:image/png;base64," + "A".repeat(12 * 1024 * 1024) }).ok).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
