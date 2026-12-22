import { describe, expect, it } from "vitest";
import {
  REVISION_CONFIRMED_TAG,
  applyRevisionEdits,
  checkRevisionBase,
  collapseDiff,
  computeLineDiff,
  diffStats,
  findLatestRevisionProposal,
  isRevisionConfirmed,
  parseRevisionProposal,
  planRevision,
  revisionBaseVersion,
} from "../src/shared/study-revision";
import { appendAnnotationBlock } from "../src/main/learning-research";

const fence = (json: unknown): string => "说明\n```revision\n" + JSON.stringify(json) + "\n```\n";

describe("parseRevisionProposal", () => {
  it("取最后一个 revision 块，只读 find/replace/reason，忽略路径类字段", () => {
    const text =
      fence({ edits: [{ find: "旧", replace: "新" }] }) +
      fence({
        reason: "修错字",
        path: "/etc/passwd",
        docId: "other",
        edits: [{ find: "a", replace: "b", path: "/x" }],
      });
    const r = parseRevisionProposal(text);
    expect(r).toEqual({ ok: true, edits: [{ find: "a", replace: "b" }], reason: "修错字" });
  });

  it("拒绝：无块 / 非 JSON / 无 edits / 过多 / 空 find / 全无变化", () => {
    expect(parseRevisionProposal("没有").ok).toBe(false);
    expect(parseRevisionProposal("```revision\nnot json\n```").ok).toBe(false);
    expect(parseRevisionProposal(fence({ edits: [] })).ok).toBe(false);
    expect(parseRevisionProposal(fence({ edits: Array.from({ length: 51 }, (_, i) => ({ find: `f${i}`, replace: "x" })) })).ok).toBe(false);
    expect(parseRevisionProposal(fence({ edits: [{ find: "", replace: "x" }] })).ok).toBe(false);
    expect(parseRevisionProposal(fence({ edits: [{ find: "a", replace: 1 }] })).ok).toBe(false);
    expect(parseRevisionProposal(fence({ edits: [{ find: "a", replace: "a" }] })).ok).toBe(false);
    expect(parseRevisionProposal(fence({ edits: [{ find: "x".repeat(4001), replace: "y" }] })).ok).toBe(false);
  });

  it("findLatestRevisionProposal 只看 assistant 条目并取最近有效的", () => {
    const items = [
      { kind: "assistant", text: fence({ edits: [{ find: "a", replace: "b" }] }) },
      { kind: "user", text: fence({ edits: [{ find: "evil", replace: "x" }] }) },
      { kind: "assistant", text: "普通回答" },
    ];
    const r = findLatestRevisionProposal(items);
    expect(r?.edits).toEqual([{ find: "a", replace: "b" }]);
    expect(findLatestRevisionProposal([{ kind: "user", text: fence({ edits: [{ find: "a", replace: "b" }] }) }])).toBeNull();
  });
});

describe("applyRevisionEdits / planRevision", () => {
  const body = "# 标题\n\n第一段 teh 错字。\n\n第二段 公式 E=mc 2 。\n";

  it("应用多条编辑（与顺序无关）", () => {
    const r = applyRevisionEdits(body, [
      { find: "E=mc 2", replace: "E=mc^2" },
      { find: "teh", replace: "the" },
    ]);
    expect(r).toEqual({ ok: true, text: body.replace("teh", "the").replace("E=mc 2", "E=mc^2"), applied: 2 });
  });

  it("原子：任一条失败则整体拒绝，且不改动原文", () => {
    const r = applyRevisionEdits(body, [
      { find: "teh", replace: "the" },
      { find: "不存在", replace: "x" },
    ]);
    expect(r).toMatchObject({ ok: false, failedIndex: 1 });
  });

  it("find 多次出现 → 拒绝；区间重叠 → 拒绝", () => {
    expect(applyRevisionEdits("aa bb aa", [{ find: "aa", replace: "x" }]).ok).toBe(false);
    const r = applyRevisionEdits("abcdef", [
      { find: "abcd", replace: "1" },
      { find: "cdef", replace: "2" },
    ]);
    expect(r.ok).toBe(false);
  });

  it("替换内容是纯文本，不做 $ 特殊替换", () => {
    const r = applyRevisionEdits("price", [{ find: "price", replace: "$& $1" }]);
    expect(r).toMatchObject({ ok: true, text: "$& $1" });
  });

  it("planRevision：携带基线版本与 diff；修订不得改动批注", () => {
    const withAnno = appendAnnotationBlock(body, { anchor: "p1:teh", note: "我的批注 teh", at: "2026-01-01T00:00:00.000Z" });
    const ok = planRevision(withAnno, [{ find: "第一段 teh 错字", replace: "第一段 the 错字" }]);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.baseVersion).toBe(revisionBaseVersion(withAnno));
      expect(diffStats(ok.diff)).toEqual({ added: 1, removed: 1 });
    }
    // 编辑批注里的文字（该片段在批注中也出现，需唯一定位后才会触及批注）
    const bad = planRevision(withAnno, [{ find: "我的批注 teh", replace: "改过的批注" }]);
    expect(bad).toEqual({ ok: false, error: "修订不得改动批注，已拒绝" });
  });
});

describe("版本校验与保护标记", () => {
  it("checkRevisionBase：正文变化后拒绝", () => {
    const v = revisionBaseVersion("abc");
    expect(checkRevisionBase("abc", v)).toBe(true);
    expect(checkRevisionBase("abd", v)).toBe(false);
    expect(checkRevisionBase("abcd", v)).toBe(false);
  });

  it("isRevisionConfirmed", () => {
    expect(isRevisionConfirmed(["paper", REVISION_CONFIRMED_TAG])).toBe(true);
    expect(isRevisionConfirmed(["paper"])).toBe(false);
    expect(isRevisionConfirmed(undefined)).toBe(false);
  });
});

describe("computeLineDiff / collapseDiff", () => {
  it("相同文本全为 same；增删行正确", () => {
    expect(computeLineDiff("a\nb", "a\nb").every((r) => r.type === "same")).toBe(true);
    const rows = computeLineDiff("a\nb\nc", "a\nB\nc\nd");
    expect(rows.filter((r) => r.type === "del").map((r) => r.text)).toEqual(["b"]);
    expect(rows.filter((r) => r.type === "add").map((r) => r.text)).toEqual(["B", "d"]);
    expect(rows.filter((r) => r.type === "same").map((r) => r.text)).toEqual(["a", "c"]);
  });

  it("规模过大退化为整块替换且仍然正确", () => {
    const a = Array.from({ length: 2000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 2000 }, (_, i) => `b${i}`).join("\n");
    const rows = computeLineDiff(a, b);
    expect(diffStats(rows)).toEqual({ added: 2000, removed: 2000 });
  });

  it("collapseDiff 折叠远离改动的未改行", () => {
    const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const b = a.replace("l10", "L10");
    const view = collapseDiff(computeLineDiff(a, b), 2);
    expect(view.filter((r) => r.type === "gap")).toEqual([
      { type: "gap", hidden: 8 },
      { type: "gap", hidden: 7 },
    ]);
  });
});
