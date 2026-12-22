// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { ChatView } from "../src/renderer/components/ChatView";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

/** PageUp/PageDown 翻阅对话历史：全局生效；顶部再按 = 扩窗回溯（穿透窗口化折叠）。 */

function buildSession(turns: number, fillerPerTurn = 40): ReturnType<typeof emptySession> {
  const s = emptySession("s-page");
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

function key(k: "PageUp" | "PageDown", mods?: { meta?: boolean }): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key: k,
    code: k,
    cancelable: true,
    bubbles: true,
    metaKey: !!mods?.meta,
  });
}

beforeEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = vi.fn();
  useStore.setState({ settings: { ...DEFAULT_SETTINGS_FOR_TEST }, appNotices: [] });
});
afterEach(() => {
  cleanup();
});

describe("PageUp/PageDown 翻阅历史", () => {
  it("PageDown：向下翻页（scrollTop 增加）；带修饰键不拦截", () => {
    const el0 = scrollEl();
    void el0;
    render(<ChatView session={buildSession(3)} />);
    const el = scrollEl();
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => 0, set: vi.fn() });
    const setTop = Object.getOwnPropertyDescriptor(el, "scrollTop")!.set as ReturnType<typeof vi.fn>;
    const ev = key("PageDown");
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(setTop).toHaveBeenCalledWith(expect.any(Number));
    expect(setTop.mock.calls[0][0]).toBeGreaterThan(0);
    // 修饰键组合不处理（交给浏览器/其它快捷键）
    const evMeta = key("PageDown", { meta: true });
    window.dispatchEvent(evMeta);
    expect(evMeta.defaultPrevented).toBe(false);
  });

  it("顶部 PageUp：扩窗回溯——折叠行出现、占位块消失，可一路翻到最早一条", async () => {
    render(<ChatView session={buildSession(3)} />);
    const el = scrollEl();
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => 0, set: vi.fn() });
    expect(document.querySelector('[data-rail-idx="1"]')).toBeNull(); // 第 1 轮被折叠
    expect(document.querySelector(".timeline-spacer")).toBeTruthy();
    // 连按 PageUp 直至全部展开（每次扩 WINDOW_CHUNK）
    for (let i = 0; i < 8 && document.querySelector(".timeline-spacer"); i += 1) {
      window.dispatchEvent(key("PageUp"));
      // 让 useLayoutEffect 的锚定补偿与重渲染跑完（vi 真实计时器下 setExtra 立即生效）
      await Promise.resolve();
    }
    expect(document.querySelector('[data-rail-idx="1"]')).toBeTruthy(); // 最早一条已可见
    expect(document.querySelector(".timeline-spacer")).toBeNull();
  });

  it("全部展开后顶部 PageUp 不再动作（无折叠可扩）", () => {
    render(<ChatView session={buildSession(1, 1)} />); // 短会话：无折叠
    expect(document.querySelector(".timeline-spacer")).toBeNull();
    const el = scrollEl();
    const setTop = vi.fn();
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => 0, set: setTop });
    const ev = key("PageUp");
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(setTop).not.toHaveBeenCalled(); // from=0，无扩窗、无滚动
  });
});
