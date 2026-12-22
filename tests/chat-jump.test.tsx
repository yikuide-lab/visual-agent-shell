// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ChatView } from "../src/renderer/components/ChatView";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

/** 会话头部/尾部快捷跳转箭头。 */

function buildSession(turns: number, fillerPerTurn = 40): ReturnType<typeof emptySession> {
  const s = emptySession("s-jump");
  s.meta = { ...s.meta, kernel: "pi", cwd: "/tmp/x", title: "长会话" };
  for (let t = 1; t <= turns; t += 1) {
    const base = t * 10_000;
    s.items.push({ kind: "user", text: `第${t}轮问题`, ts: base });
    for (let f = 0; f < fillerPerTurn; f += 1) {
      s.items.push({ kind: "assistant", text: `填充 ${t}-${f}`, ts: base + 10 + f });
    }
    s.items.push({ kind: "assistant", text: `第${t}轮回答`, ts: base + 500 });
  }
  return s;
}

function scrollEl(): HTMLDivElement {
  return document.querySelector(".chat-scroll") as HTMLDivElement;
}

beforeEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  useStore.setState({ settings: { ...DEFAULT_SETTINGS_FOR_TEST }, appNotices: [] });
});
afterEach(() => {
  cleanup();
});

describe("ChatView 头部/尾部快捷箭头", () => {
  it("贴底时显示跳到头部；点击后展开折叠并滚到顶", async () => {
    render(<ChatView session={buildSession(3)} />);
    expect(document.querySelector('[data-testid="chat-jump-top"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="chat-jump-bottom"]')).toBeNull();
    expect(document.querySelector(".timeline-spacer")).toBeTruthy();
    expect(document.querySelector('[data-rail-idx="1"]')).toBeNull();

    fireEvent.click(document.querySelector('[data-testid="chat-jump-top"]')!);

    await waitFor(() => {
      expect(document.querySelector(".timeline-spacer")).toBeNull();
      expect(document.querySelector('[data-rail-idx="1"]')).toBeTruthy();
    });
    expect(Element.prototype.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 0 }),
    );
  });

  it("离开底部后显示跳到尾部；点击触发滚底", async () => {
    render(<ChatView session={buildSession(3)} />);
    const el = scrollEl();
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(el, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(el, "scrollTop", { configurable: true, value: 200, writable: true });
    fireEvent.scroll(el);

    await waitFor(() => expect(document.querySelector('[data-testid="chat-jump-bottom"]')).toBeTruthy());
    const bottomBtn = document.querySelector('[data-testid="chat-jump-bottom"]');
    fireEvent.click(bottomBtn!);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("空会话不显示快捷箭头", () => {
    const s = emptySession("s-empty");
    s.meta = { ...s.meta, kernel: "pi", cwd: "/tmp/x", title: "空" };
    render(<ChatView session={s} />);
    expect(document.querySelector('[data-testid="chat-jump"]')).toBeNull();
  });
});
