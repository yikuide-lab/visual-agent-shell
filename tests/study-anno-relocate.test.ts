import { describe, expect, it } from "vitest";
import {
  editSimilarity,
  isAnnotationDrifted,
  normalizeForMatch,
  parseAnnotationQuote,
  planAnnotationRelocation,
  relocateQuote,
  type PageTextItem,
} from "../src/shared/study-anno-relocate";
import {
  parseStudyAnnotations,
  replaceStudyAnnotationAnchorInBody,
  resolveAnnotationHighlights,
} from "../src/shared/study-reader";

function line(str: string, y: number, x0 = 0.1, x1 = 0.9): PageTextItem {
  return { str, x0, y0: y, x1, y1: y + 0.02 };
}

const PAGE: PageTextItem[] = [
  line("Deep learning has transformed", 0.1),
  line("natural language processing in recent years", 0.13),
  line("全角ＡＢＣ　测试文本", 0.2),
  line("The quick brown fox jumps over the lazy dog", 0.3),
];

describe("normalizeForMatch / parseAnnotationQuote", () => {
  it("全角→半角、小写、去空白", () => {
    expect(normalizeForMatch("ＡＢＣ  d e")).toBe("abcde");
  });
  it("解析各种锚点的摘录", () => {
    expect(parseAnnotationQuote("p3:hello world")).toBe("hello world");
    expect(parseAnnotationQuote("p3@0.1,0.2,0.8,0.25#g:quote x")).toBe("quote x");
    expect(parseAnnotationQuote("p12-b4")).toBe("");
    expect(parseAnnotationQuote("p12-b4:块摘录")).toBe("块摘录");
  });
});

describe("relocateQuote", () => {
  it("精确匹配并按字符占比切分条内矩形", () => {
    const r = relocateQuote("quick brown", PAGE)!;
    expect(r.kind).toBe("exact");
    expect(r.rects).toHaveLength(1);
    expect(r.rects[0]!.y0).toBeCloseTo(0.3);
    expect(r.rects[0]!.x0).toBeGreaterThan(0.1);
    expect(r.rects[0]!.x1).toBeLessThan(0.9);
  });
  it("跨两条文字时返回两个矩形", () => {
    const r = relocateQuote("transformed natural language", PAGE)!;
    expect(r.kind).toBe("loose");
    expect(r.rects).toHaveLength(2);
  });
  it("忽略空白与全角差异", () => {
    const r = relocateQuote("abc 测试", PAGE)!;
    expect(r.kind).toBe("loose");
    expect(r.rects[0]!.y0).toBeCloseTo(0.2);
  });
  it("编辑距离局部匹配（OCR 轻微差异）", () => {
    const r = relocateQuote("quick brovvn fox", PAGE)!;
    expect(r.kind).toBe("fuzzy");
    expect(r.rects[0]!.y0).toBeCloseTo(0.3);
  });
  it("太短的摘录不做模糊匹配", () => {
    expect(relocateQuote("zzq", PAGE)).toBeNull();
  });
  it("纯数字不做模糊匹配", () => {
    expect(relocateQuote("20260", [line("版本 20250 发布", 0.1)])).toBeNull();
  });
  it("局部失败时整句回退", () => {
    const r = relocateQuote("brown fox leaps over some lazy hound", PAGE);
    expect(r).not.toBeNull();
    expect(r!.rects[0]!.y0).toBeCloseTo(0.3);
  });
  it("完全无关返回 null", () => {
    expect(relocateQuote("量子纠缠与黑洞信息悖论", PAGE)).toBeNull();
  });
  it("同分取最靠前", () => {
    const items = [line("abcdefgh one", 0.1), line("abcdefgh two", 0.5)];
    const r = relocateQuote("abcdefgx", items)!;
    expect(r.rects[0]!.y0).toBeCloseTo(0.1);
  });
});

describe("isAnnotationDrifted", () => {
  it("矩形下文字包含摘录 → 不漂移", () => {
    const hit = relocateQuote("lazy dog", PAGE)!;
    expect(isAnnotationDrifted("lazy dog", hit.rects, PAGE)).toBe(false);
  });
  it("矩形移到别处 → 漂移", () => {
    expect(isAnnotationDrifted("lazy dog", [{ x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.12 }], PAGE)).toBe(true);
  });
  it("无矩形 → 漂移；无摘录 → 不判定", () => {
    expect(isAnnotationDrifted("lazy dog", [], PAGE)).toBe(true);
    expect(isAnnotationDrifted("", [], PAGE)).toBe(false);
  });
});

describe("replaceStudyAnnotationAnchorInBody", () => {
  const body = [
    "## 其它",
    "",
    "### 批注 · `p1:Deep learning`",
    "",
    "> 2026-01-01",
    "",
    "第一条笔记",
    "",
    "### 批注 · `p2#g:lazy dog`",
    "",
    "第二条笔记",
    "",
  ].join("\n");
  it("只替换锚点，保留笔记与时间戳", () => {
    const next = replaceStudyAnnotationAnchorInBody(body, 1, "p2@0.1,0.3,0.5,0.32#g:lazy dog");
    const items = parseStudyAnnotations(next);
    expect(items).toHaveLength(2);
    expect(items[0]!.anchor).toBe("p1:Deep learning");
    expect(items[1]!.anchor).toBe("p2@0.1,0.3,0.5,0.32#g:lazy dog");
    expect(items[1]!.note).toBe("第二条笔记");
    expect(next).toContain("> 2026-01-01");
  });
  it("下标越界原样返回", () => {
    expect(replaceStudyAnnotationAnchorInBody(body, 9, "p1:x")).toBe(body);
  });
});

describe("planAnnotationRelocation", () => {
  const annos = [
    { anchor: "p1:quick brown fox", note: "无矩形", highlightOnly: false },
    { anchor: "p1@0.100,0.300,0.900,0.320:lazy dog", note: "位置正确", highlightOnly: false },
    { anchor: "p1@0.100,0.100,0.500,0.120:lazy dog", note: "位置漂移", highlightOnly: false },
    { anchor: "p1:量子纠缠与黑洞信息悖论", note: "找不到", highlightOnly: false },
    { anchor: "p2:不在已取页", note: "未取页", highlightOnly: false },
    { anchor: "p1-b4", note: "块锚点无摘录", highlightOnly: false },
  ] as Parameters<typeof planAnnotationRelocation>[0];

  it("只处理已取文字页上的漂移/无矩形批注，其余不动", () => {
    const highlights = resolveAnnotationHighlights(annos);
    const plan = planAnnotationRelocation(annos, highlights, new Map([[1, PAGE]]));
    expect(plan.moves.map((m) => m.index).sort()).toEqual([0, 2]);
    expect(plan.moves.find((m) => m.index === 2)!.anchor).toMatch(/^p1@.*:lazy dog$/);
    expect(plan.unlocatable).toBe(2); // 找不到 + 块锚点无摘录
    expect(plan.checked).toBe(5);
  });
  it("页文字为空 → 完全跳过", () => {
    const plan = planAnnotationRelocation(annos, [], new Map([[1, []]]));
    expect(plan).toEqual({ moves: [], unlocatable: 0, checked: 0 });
  });
});

describe("editSimilarity", () => {
  it("相同为 1，完全不同为 0", () => {
    expect(editSimilarity("abc", "abc")).toBe(1);
    expect(editSimilarity("abc", "xyz")).toBe(0);
  });
});
