import { describe, expect, it } from "vitest";
import {
  EMPTY_STUDY_UNDO_STACK,
  planStudyUndo,
  pushStudyUndo,
  shouldHandleStudyUndoKey,
} from "../src/shared/study-annotation-undo";

describe("study annotation undo stack", () => {
  it("无实际变化不入栈", () => {
    const s = pushStudyUndo(EMPTY_STUDY_UNDO_STACK, { before: "a", after: "a" });
    expect(s).toHaveLength(0);
  });

  it("多步撤销：依次回到更早的正文", () => {
    let s = pushStudyUndo(EMPTY_STUDY_UNDO_STACK, { before: "v0", after: "v1" });
    s = pushStudyUndo(s, { before: "v1", after: "v2" });
    s = pushStudyUndo(s, { before: "v2", after: "v3" });

    const p1 = planStudyUndo(s, "v3");
    expect(p1).toMatchObject({ kind: "ok", restoreBody: "v2" });
    if (p1.kind !== "ok") throw new Error("unreachable");
    const p2 = planStudyUndo(p1.rest, "v2");
    expect(p2).toMatchObject({ kind: "ok", restoreBody: "v1" });
    if (p2.kind !== "ok") throw new Error("unreachable");
    const p3 = planStudyUndo(p2.rest, "v1");
    expect(p3).toMatchObject({ kind: "ok", restoreBody: "v0" });
    if (p3.kind !== "ok") throw new Error("unreachable");
    expect(planStudyUndo(p3.rest, "v0")).toEqual({ kind: "empty" });
  });

  it("当前正文被外部改动 → 冲突，不允许覆盖", () => {
    const s = pushStudyUndo(EMPTY_STUDY_UNDO_STACK, { before: "v0", after: "v1" });
    expect(planStudyUndo(s, "v1-外部修改")).toEqual({ kind: "conflict" });
  });

  it("条数上限：丢弃最旧记录", () => {
    let s = EMPTY_STUDY_UNDO_STACK;
    for (let i = 0; i < 7; i += 1) {
      s = pushStudyUndo(s, { before: `b${i}`, after: `a${i}` }, { maxEntries: 5 });
    }
    expect(s).toHaveLength(5);
    expect(s[0]!.before).toBe("b2");
    expect(s[4]!.after).toBe("a6");
  });

  it("字节上限：丢弃最旧，但至少保留最新一条", () => {
    const big = "x".repeat(1000);
    let s = pushStudyUndo(EMPTY_STUDY_UNDO_STACK, { before: big, after: big + "1" }, { maxBytes: 5000 });
    s = pushStudyUndo(s, { before: big + "1", after: big + "2" }, { maxBytes: 5000 });
    s = pushStudyUndo(s, { before: big + "2", after: big + "3" }, { maxBytes: 5000 });
    expect(s.length).toBeLessThan(3);
    expect(s[s.length - 1]!.after).toBe(big + "3");
    const single = pushStudyUndo(EMPTY_STUDY_UNDO_STACK, { before: big, after: big + "!" }, { maxBytes: 10 });
    expect(single).toHaveLength(1);
  });

  it("shouldHandleStudyUndoKey：仅接管阅读区的 Cmd/Ctrl+Z", () => {
    const base = { key: "z", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
    expect(shouldHandleStudyUndoKey(base)).toBe(true);
    expect(shouldHandleStudyUndoKey({ ...base, ctrlKey: false, metaKey: true, key: "Z" })).toBe(true);
    expect(shouldHandleStudyUndoKey({ ...base, targetTag: "TEXTAREA" })).toBe(false);
    expect(shouldHandleStudyUndoKey({ ...base, targetTag: "input" })).toBe(false);
    expect(shouldHandleStudyUndoKey({ ...base, targetEditable: true })).toBe(false);
    expect(shouldHandleStudyUndoKey({ ...base, shiftKey: true })).toBe(false);
    expect(shouldHandleStudyUndoKey({ ...base, ctrlKey: false })).toBe(false);
    expect(shouldHandleStudyUndoKey({ ...base, key: "y" })).toBe(false);
    expect(shouldHandleStudyUndoKey({ ...base, isComposing: true })).toBe(false);
  });
});
