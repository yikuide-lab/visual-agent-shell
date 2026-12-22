import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it } from "vitest";
import { loadPdfjsLegacy } from "../src/main/learning-pdf-layout";
import { writeAnnotatedPdf } from "../src/main/study-annotated-pdf";
import {
  applyNavOverrides,
  buildNavBase,
  buildNavManifest,
  canIndent,
  canOutdent,
  deleteNavNodes,
  diffNavOverrides,
  indentNavNodes,
  isValidNavOrder,
  navRangeIds,
  navTitleHash,
  normalizeNavDepths,
  outdentNavNodes,
  readNavOverrides,
  renameNavNode,
  restoreNavKinds,
  restoreNavTitles,
  sanitizeNavExport,
  toggleNavKinds,
  writeNavOverrides,
  type NavNode,
} from "../src/shared/study-nav-tree";
import { resetStudyKvForTests } from "../src/shared/study-kv";

const OUTLINE = [
  { title: "第一章", pageIndex: 1, depth: 0 },
  { title: "1.1 背景", pageIndex: 2, depth: 1 },
  { title: "1.2 方法", pageIndex: 4, depth: 1 },
  { title: "1.2.1 细节", pageIndex: 5, depth: 2 },
  { title: "第二章", pageIndex: 8, depth: 0 },
];

const ids = (...n: NavNode[]): Set<string> => new Set(n.map((x) => x.id));
const shape = (nodes: readonly NavNode[]): string[] => nodes.map((n) => `${n.depth}:${n.title}`);

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetStudyKvForTests();
});

describe("buildNavBase", () => {
  it("先序 + 合法 depth；id 稳定（同页同名带次序）", () => {
    const base = buildNavBase(
      [
        { title: "A", pageIndex: 1, depth: 0 },
        { title: "A", pageIndex: 1, depth: 1 },
      ],
      [],
    );
    expect(base.map((n) => n.id)).toEqual([`o:1:${navTitleHash("A")}:0`, `o:1:${navTitleHash("A")}:1`]);
    const again = buildNavBase(
      [
        { title: "A", pageIndex: 1, depth: 0 },
        { title: "A", pageIndex: 1, depth: 1 },
      ],
      [],
    );
    expect(again.map((n) => n.id)).toEqual(base.map((n) => n.id));
  });

  it("非法 depth 被夹紧（首项 0，每项 ≤ 前一项+1）", () => {
    const base = buildNavBase(
      [
        { title: "x", pageIndex: 1, depth: 3 },
        { title: "y", pageIndex: 2, depth: 5 },
        { title: "z", pageIndex: 3, depth: 0 },
      ],
      [],
    );
    expect(base.map((n) => n.depth)).toEqual([0, 1, 0]);
    expect(isValidNavOrder(base)).toBe(true);
  });

  it("书签放在最近的目录项之后并与其同级", () => {
    const base = buildNavBase(OUTLINE, [
      { page: 5, label: "书签A" },
      { page: 9, label: "书签B" },
    ]);
    expect(shape(base)).toEqual([
      "0:第一章",
      "1:1.1 背景",
      "1:1.2 方法",
      "2:1.2.1 细节",
      "2:书签A",
      "0:第二章",
      "0:书签B",
    ]);
    expect(base.find((n) => n.title === "书签A")!.kind).toBe("bookmark");
  });

  it("书签在所有目录项之前 → depth 0", () => {
    const base = buildNavBase([{ title: "第一章", pageIndex: 3, depth: 0 }], [{ page: 1, label: "封面" }]);
    expect(shape(base)).toEqual(["0:封面", "0:第一章"]);
  });
});

describe("结构编辑：先序一致、无循环", () => {
  const base = buildNavBase(OUTLINE, []);
  const [ch1, bg, method, detail, ch2] = base as [NavNode, NavNode, NavNode, NavNode, NavNode];

  it("提升带子树", () => {
    const next = outdentNavNodes(base, ids(method));
    expect(shape(next)).toEqual(["0:第一章", "1:1.1 背景", "0:1.2 方法", "1:1.2.1 细节", "0:第二章"]);
    expect(isValidNavOrder(next)).toBe(true);
    expect(next.map((n) => n.id)).toEqual(base.map((n) => n.id)); // 顺序不变
  });

  it("根节点不能再提升", () => {
    expect(canOutdent(base, ids(ch1))).toBe(false);
    expect(shape(outdentNavNodes(base, ids(ch1)))).toEqual(shape(base));
  });

  it("移入前一项带子树；已是子项则不可移", () => {
    expect(canIndent(base, ids(bg))).toBe(false); // bg 已是 ch1 的子项（depth 1 > ch1.depth 0）
    expect(canIndent(base, ids(ch2))).toBe(true);
    const next = indentNavNodes(base, ids(ch2));
    expect(shape(next)).toEqual(["0:第一章", "1:1.1 背景", "1:1.2 方法", "2:1.2.1 细节", "1:第二章"]);
    expect(canIndent(base, ids(ch1))).toBe(false); // 首项
  });

  it("父子同时选中只动一次（子树随根走）", () => {
    const next = outdentNavNodes(base, ids(method, detail));
    expect(shape(next)).toEqual(["0:第一章", "1:1.1 背景", "0:1.2 方法", "1:1.2.1 细节", "0:第二章"]);
  });

  it("连续同级多选移入前一项：逐级收拢且结果合法", () => {
    const flat = buildNavBase(
      [
        { title: "A", pageIndex: 1, depth: 0 },
        { title: "B", pageIndex: 2, depth: 0 },
        { title: "C", pageIndex: 3, depth: 0 },
      ],
      [],
    );
    const next = indentNavNodes(flat, new Set(flat.map((n) => n.id)));
    expect(isValidNavOrder(next)).toBe(true);
    expect(next.map((n) => n.depth)).toEqual([0, 1, 1]);
  });

  it("随机操作序列后始终满足先序约束且顺序不变", () => {
    let seed = 12345;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    let cur: NavNode[] = [...base];
    const order = base.map((n) => n.id);
    for (let i = 0; i < 200; i += 1) {
      const pick = new Set(cur.filter(() => rnd() < 0.35).map((n) => n.id));
      const op = Math.floor(rnd() * 3);
      cur = op === 0 ? outdentNavNodes(cur, pick) : op === 1 ? indentNavNodes(cur, pick) : cur;
      expect(isValidNavOrder(cur)).toBe(true);
      expect(cur.map((n) => n.id)).toEqual(order);
    }
  });

  it("批量删除：子项提升到最近保留的祖先", () => {
    // 删 1.2 方法 → 1.2.1 细节 提升为 第一章 的子项（depth 1）
    expect(shape(deleteNavNodes(base, ids(method)))).toEqual([
      "0:第一章",
      "1:1.1 背景",
      "1:1.2.1 细节",
      "0:第二章",
    ]);
    // 同时删 第一章 + 1.2 方法 → 其余顶层化
    expect(shape(deleteNavNodes(base, ids(ch1, method)))).toEqual([
      "0:1.1 背景",
      "0:1.2.1 细节",
      "0:第二章",
    ]);
    expect(isValidNavOrder(deleteNavNodes(base, ids(ch1, bg, method, detail, ch2)))).toBe(true);
  });

  it("改名 / 恢复原名 / 切换类型", () => {
    const renamed = renameNavNode(base, ch1.id, "  序章 ");
    expect(renamed[0]!.title).toBe("序章");
    expect(renameNavNode(base, ch1.id, "   ")[0]!.title).toBe("第一章"); // 空名忽略
    expect(restoreNavTitles(renamed, ids(ch1))[0]!.title).toBe("第一章");
    const toggled = toggleNavKinds(base, ids(ch1, bg));
    expect(toggled.map((n) => n.kind)).toEqual(["bookmark", "bookmark", "toc", "toc", "toc"]);
    expect(toggleNavKinds(toggled, ids(ch1))[0]!.kind).toBe("toc");
  });

  it("navRangeIds 含端点，方向无关", () => {
    expect(navRangeIds(base, bg.id, detail.id)).toEqual([bg.id, method.id, detail.id]);
    expect(navRangeIds(base, detail.id, bg.id)).toEqual([bg.id, method.id, detail.id]);
    expect(navRangeIds(base, "nope", bg.id)).toEqual([]);
  });

  it("normalizeNavDepths 对已合法序列返回原对象", () => {
    expect(normalizeNavDepths(base)[0]).toBe(base[0]);
  });
});

describe("覆盖记录：往返与重解析稳定", () => {
  it("diff → apply 还原编辑结果", () => {
    const base = buildNavBase(OUTLINE, [{ page: 5, label: "书签A" }]);
    let cur = renameNavNode(base, base[0]!.id, "序章");
    cur = outdentNavNodes(cur, ids(cur[2]!));
    cur = deleteNavNodes(cur, ids(cur[1]!));
    cur = toggleNavKinds(cur, ids(cur[0]!));
    const ov = diffNavOverrides(base, cur);
    expect(applyNavOverrides(base, ov)).toEqual(cur);
  });

  it("重解析（相同页码+标题）后覆盖仍命中；页码变化的项不命中", () => {
    const base = buildNavBase(OUTLINE, []);
    const cur = renameNavNode(base, base[1]!.id, "背景（改）");
    const ov = diffNavOverrides(base, cur);
    const reparsed = buildNavBase([...OUTLINE], []);
    expect(applyNavOverrides(reparsed, ov)[1]!.title).toBe("背景（改）");
    const moved = buildNavBase(
      OUTLINE.map((o) => (o.title === "1.1 背景" ? { ...o, pageIndex: 3 } : o)),
      [],
    );
    expect(applyNavOverrides(moved, ov)[1]!.title).toBe("1.1 背景");
  });

  it("持久化：读写 + 非法内容被清洗", () => {
    writeNavOverrides("doc1", { a: { t: "x", d: 2 }, b: { x: true } });
    expect(readNavOverrides("doc1")).toEqual({ a: { t: "x", d: 2 }, b: { x: true } });
    writeNavOverrides("doc1", {});
    expect(readNavOverrides("doc1")).toEqual({});
    // 手工写入脏数据
    (globalThis as { localStorage: Storage }).localStorage.setItem(
      "vas.study-reader.nav.v1",
      JSON.stringify({ d: { o: { z: { d: -1, k: "weird", t: "ok" }, y: 5 } } }),
    );
    resetStudyKvForTests();
    expect(readNavOverrides("d")).toEqual({ z: { t: "ok" } });
  });
});

describe("导出 Outline + Info.ReaderNavigation → 重导入", () => {
  async function makeSource(pages: number): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i += 1) doc.addPage([600, 800]);
    return doc.save();
  }

  async function readBack(bytes: Uint8Array) {
    const pdfjs = await loadPdfjsLegacy();
    const pjs = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
    type OutlineEntry = { title: string; dest: unknown; items?: OutlineEntry[] };
    const flat: Array<{ title: string; pageIndex: number; depth: number }> = [];
    const walk = async (items: OutlineEntry[], depth: number): Promise<void> => {
      for (const n of items) {
        const dest = Array.isArray(n.dest) ? n.dest : null;
        const idx = dest ? await pjs.getPageIndex(dest[0] as Parameters<typeof pjs.getPageIndex>[0]) : 0;
        flat.push({ title: n.title, pageIndex: idx + 1, depth });
        if (n.items?.length) await walk(n.items as OutlineEntry[], depth + 1);
      }
    };
    await walk(((await pjs.getOutline()) ?? []) as OutlineEntry[], 0);
    const md = await pjs.getMetadata();
    const custom = (md.info as { Custom?: Record<string, unknown> }).Custom;
    const manifest = typeof custom?.ReaderNavigation === "string" ? custom.ReaderNavigation : null;
    await pjs.destroy();
    return { flat, manifest };
  }

  it("写出标准 Outline，并能凭清单完整还原类型", async () => {
    const base = buildNavBase(OUTLINE, [{ page: 5, label: "书签A" }]);
    const cur = toggleNavKinds(renameNavNode(base, base[0]!.id, "序章"), ids(base[1]!));
    const nav = cur.map((n) => ({ title: n.title, page: n.page, depth: n.depth, kind: n.kind }));
    const res = await writeAnnotatedPdf(await makeSource(10), [], { navigation: nav });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.navWritten).toBe(cur.length);

    const { flat, manifest } = await readBack(res.bytes);
    expect(flat.map((f) => `${f.depth}:${f.pageIndex}:${f.title}`)).toEqual(
      cur.map((n) => `${n.depth}:${n.page}:${n.title}`),
    );
    expect(manifest).toBe(buildNavManifest(nav));
    expect(restoreNavKinds(manifest, flat)).toEqual(cur.map((n) => n.kind));
  });

  it("清单与 Outline 不完整匹配 → 不恢复类型", () => {
    const nav = [
      { title: "A", page: 1, depth: 0, kind: "bookmark" as const },
      { title: "B", page: 2, depth: 0, kind: "toc" as const },
    ];
    const manifest = buildNavManifest(nav);
    const same = [
      { title: "A", pageIndex: 1, depth: 0 },
      { title: "B", pageIndex: 2, depth: 0 },
    ];
    expect(restoreNavKinds(manifest, same)).toEqual(["bookmark", "toc"]);
    expect(restoreNavKinds(manifest, [{ title: "A", pageIndex: 1, depth: 0 }])).toBeNull();
    expect(restoreNavKinds(manifest, [same[0]!, { title: "B", pageIndex: 3, depth: 0 }])).toBeNull();
    expect(restoreNavKinds("not json", same)).toBeNull();
    expect(restoreNavKinds(null, same)).toBeNull();
  });

  it("页码越界被夹紧；空标题丢弃；没有导航则不写 Outline", async () => {
    expect(
      sanitizeNavExport(
        [
          { title: " ", page: 1, depth: 0, kind: "toc" },
          { title: "X", page: 99, depth: 4, kind: "toc" },
        ],
        3,
      ),
    ).toEqual([{ title: "X", page: 3, depth: 0, kind: "toc" }]);
    const res = await writeAnnotatedPdf(await makeSource(2), []);
    expect(res.ok && res.navWritten).toBe(0);
  });
});
