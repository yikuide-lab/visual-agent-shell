// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { MarkdownBubble } from "../src/renderer/components/ChatView";

/**
 * 懒解析回归：切项目/切会话挂载长会话时，历史气泡不再全量同步解析
 * （此前每条气泡一次 marked+hljs+DOMPurify，数百条 = 秒级主线程阻塞 = 「切换卡死」）。
 */

type Entry = { target: Element; el: Element; cb: (entries: { isIntersecting: boolean }[]) => void };
let watched: Entry[] = [];

class IOStub {
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds: ReadonlyArray<number> = [];
  constructor(private readonly cb: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(target: Element): void {
    watched.push({ target, el: target, cb: this.cb });
  }
  unobserve(): void { /* 忽略 */ }
  disconnect(): void { /* 忽略 */ }
  takeRecords(): { isIntersecting: boolean }[] { return []; }
}

/** 手动把某元素标记为进入视口。 */
function markVisible(el: Element): void {
  watched = watched.filter((w) => {
    if (w.el !== el) return true;
    w.cb([{ isIntersecting: true }]);
    return false; // 组件会 disconnect（桩忽略），从队列移除
  });
}

beforeEach(() => {
  cleanup();
  watched = [];
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = IOStub;
});

afterEach(() => {
  cleanup();
  delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
});

describe("MarkdownBubble 懒解析", () => {
  it("历史气泡：视口外为纯文本占位，进入视口后解析为 HTML", () => {
    const { container } = render(<MarkdownBubble text="# 标题\n\n正文 **粗体**" />);
    const raw = container.querySelector(".assistant-bubble-raw");
    expect(raw).not.toBeNull();
    expect(raw?.textContent).toContain("# 标题"); // 原文占位（未解析）
    expect(container.querySelector("h1")).toBeNull();

    // 进入视口 → 解析出 <h1> 与 <strong>
    expect(watched.some((w) => w.el === raw)).toBe(true);
    act(() => markVisible(raw as Element));
    const html = container.querySelector(".assistant-bubble:not(.assistant-bubble-raw)");
    expect(html?.querySelector("h1")?.textContent).toContain("标题");
    expect(html?.querySelector("strong")?.textContent).toContain("粗体");
  });

  it("流式气泡：立即解析（不等视口）", () => {
    const { container } = render(<MarkdownBubble text="**正在流式**" streaming />);
    expect(container.querySelector(".assistant-bubble-raw")).toBeNull();
    expect(container.querySelector("strong")?.textContent).toBe("正在流式");
  });

  it("长会话挂载：100 条历史气泡全部占位，零 markdown 解析", () => {
    const spy = vi.fn();
    const items = Array.from({ length: 100 }, (_, i) => `# 标题${i}\n\n内容`);
    const { container } = render(
      <div>
        {items.map((t, i) => (
          <MarkdownBubble key={i} text={t} />
        ))}
      </div>,
    );
    void spy;
    expect(container.querySelectorAll(".assistant-bubble-raw")).toHaveLength(100);
    expect(container.querySelectorAll("h1")).toHaveLength(0);
  });
});
