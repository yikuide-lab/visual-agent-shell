// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { MarkdownBubble } from "../src/renderer/components/ChatView";

/**
 * 流式 Markdown 节流：bench 实测 50KB 累积文本全文重解析 ≈ 20ms/chunk，
 * 是流式期掉帧最大来源。规则：流式气泡 150ms 内不重复重解析（尾沿收敛），
 * 非流式气泡立即更新。
 */

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderedText(): string {
  return document.querySelector(".assistant-bubble")?.textContent ?? "";
}

describe("MarkdownBubble 流式节流（150ms）", () => {
  it("流式中：首个更新立即上屏，随后 150ms 窗口内的更新被推迟", () => {
    vi.useFakeTimers();
    const view = render(<MarkdownBubble text="a" streaming />);
    expect(renderedText()).toContain("a");

    // 首次流式更新立即（lastRenderAt 初始为 0）
    view.rerender(<MarkdownBubble text="ab" streaming />);
    expect(renderedText()).toContain("ab");

    // 窗口内第二个更新被节流
    view.rerender(<MarkdownBubble text="abc" streaming />);
    expect(renderedText()).toContain("ab");
    expect(renderedText()).not.toContain("abc");

    // 尾沿收敛：150ms 后最终文本一定上屏
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(renderedText()).toContain("abc");
  });

  it("非流式气泡立即更新（历史回看不受节流影响）", () => {
    const view = render(<MarkdownBubble text="one" />);
    expect(renderedText()).toContain("one");
    view.rerender(<MarkdownBubble text="two" />);
    expect(renderedText()).toContain("two");
  });

  it("流式结束（streaming=false）时立即收敛到最终文本", () => {
    vi.useFakeTimers();
    const view = render(<MarkdownBubble text="a" streaming />);
    view.rerender(<MarkdownBubble text="ab" streaming />);
    view.rerender(<MarkdownBubble text="abc" streaming />);
    // streaming 翻 false → 立即出最终文本，不等定时器
    view.rerender(<MarkdownBubble text="final" />);
    expect(renderedText()).toContain("final");
    void screen;
  });
});
