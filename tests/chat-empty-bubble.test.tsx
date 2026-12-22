// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { ChatView } from "../src/renderer/components/ChatView";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

/** 空 assistant 占位（turn.started 推入）不得渲染为整宽空气泡。 */

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useStore.setState({
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    sessions: {},
    sessionOrder: [],
    appNotices: [],
  });
});

describe("空 assistant 占位渲染", () => {
  it("流式空回复：渲染紧凑输入中指示，不渲染整宽空气泡与光标", () => {
    const s = emptySession("s1");
    s.turnActive = true;
    s.busy = true;
    s.items.push({ kind: "user", text: "q", ts: 1 });
    s.items.push({ kind: "assistant", text: "", ts: 2, streaming: true });
    render(<ChatView session={s} />);
    expect(document.querySelector(".typing-dots")).toBeTruthy();
    expect(document.querySelector(".assistant-bubble")).toBeNull();
    expect(document.querySelector(".cursor")).toBeNull();
  });

  it("纯工具回合的空回复（非流式）：完全不渲染", () => {
    const s = emptySession("s1");
    s.items.push({ kind: "user", text: "q", ts: 1 });
    s.items.push({ kind: "assistant", text: "", ts: 2 });
    render(<ChatView session={s} />);
    expect(document.querySelector(".msg-row.assistant")).toBeNull();
  });

  it("正文到达后恢复常规气泡", () => {
    const s = emptySession("s1");
    s.turnActive = true;
    s.busy = true;
    s.items.push({ kind: "assistant", text: "你好", ts: 1, streaming: true });
    render(<ChatView session={s} />);
    expect(document.querySelector(".assistant-bubble")).toBeTruthy();
    expect(document.querySelector(".typing-dots")).toBeNull();
    expect(document.querySelector(".cursor")).toBeTruthy();
  });
});
