// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  caretOnFirstLine,
  caretOnLastLine,
  isArrowDown,
  isArrowUp,
  isComposerInput,
  isPageDown,
  isPageUp,
} from "../src/renderer/page-nav";

describe("page-nav", () => {
  it("认 key / code / keyCode", () => {
    expect(isPageUp({ key: "PageUp" })).toBe(true);
    expect(isPageUp({ key: "", code: "PageUp" })).toBe(true);
    expect(isPageUp({ keyCode: 33 })).toBe(true);
    expect(isPageDown({ key: "PageDown" })).toBe(true);
    expect(isPageDown({ code: "PageDown" })).toBe(true);
    expect(isPageDown({ which: 34 })).toBe(true);
    expect(isPageUp({ key: "ArrowUp" })).toBe(false);
  });

  it("ArrowUp/Down 认 key / code / keyCode", () => {
    expect(isArrowUp({ key: "ArrowUp" })).toBe(true);
    expect(isArrowUp({ key: "", code: "ArrowUp" })).toBe(true);
    expect(isArrowUp({ keyCode: 38 })).toBe(true);
    expect(isArrowDown({ key: "ArrowDown" })).toBe(true);
    expect(isArrowDown({ code: "ArrowDown" })).toBe(true);
    expect(isArrowDown({ which: 40 })).toBe(true);
    expect(isArrowUp({ key: "PageUp" })).toBe(false);
  });

  it("caretOnFirstLine / caretOnLastLine 行边界", () => {
    expect(caretOnFirstLine({ value: "", selectionStart: 0, selectionEnd: 0 })).toBe(true);
    // 空/空白内容即使选区异常也视为可召回
    expect(caretOnFirstLine({ value: "", selectionStart: 0, selectionEnd: 1 })).toBe(true);
    expect(caretOnFirstLine({ value: "   ", selectionStart: 0, selectionEnd: 1 })).toBe(true);
    // 全选可召回
    expect(caretOnFirstLine({ value: "hello", selectionStart: 0, selectionEnd: 5 })).toBe(true);
    expect(caretOnFirstLine({ value: "ab", selectionStart: 1, selectionEnd: 1 })).toBe(true);
    expect(caretOnFirstLine({ value: "a\nb", selectionStart: 0, selectionEnd: 0 })).toBe(true);
    expect(caretOnFirstLine({ value: "a\nb", selectionStart: 1, selectionEnd: 1 })).toBe(true);
    expect(caretOnFirstLine({ value: "a\nb", selectionStart: 2, selectionEnd: 2 })).toBe(false);
    // 部分选区（非全选）不抢历史
    expect(caretOnFirstLine({ value: "abcd", selectionStart: 1, selectionEnd: 3 })).toBe(false);

    expect(caretOnLastLine({ value: "", selectionStart: 0, selectionEnd: 0 })).toBe(true);
    expect(caretOnLastLine({ value: "ab", selectionStart: 0, selectionEnd: 0 })).toBe(true);
    expect(caretOnLastLine({ value: "a\nb", selectionStart: 2, selectionEnd: 2 })).toBe(true);
    expect(caretOnLastLine({ value: "a\nb", selectionStart: 0, selectionEnd: 0 })).toBe(false);
    expect(caretOnLastLine({ value: "ab", selectionStart: 0, selectionEnd: 1 })).toBe(false);
  });

  it("isComposerInput 用 tagName+标记，不依赖 instanceof", () => {
    const ta = document.createElement("textarea");
    ta.className = "composer-input";
    expect(isComposerInput(ta)).toBe(true);
    const ta2 = document.createElement("textarea");
    ta2.dataset.composerInput = "1";
    expect(isComposerInput(ta2)).toBe(true);
    expect(isComposerInput(document.createElement("textarea"))).toBe(false);
    expect(isComposerInput(document.createElement("input"))).toBe(false);
    expect(isComposerInput(null)).toBe(false);
  });
});
