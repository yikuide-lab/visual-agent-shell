// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, waitFor } from "@testing-library/react";
import { ChatView } from "../src/renderer/components/ChatView";
import { emptySession, type SessionState } from "../src/renderer/store";

/**
 * 时间线窗口化回归：挂载只渲染末尾 WINDOW_CHUNK 行 + 占位（挂载 O(全部行)
 * 的 React 协调是切项目卡死真身，bench 533ms → 46ms）；滚到顶/点占位扩展；
 * 切会话窗口重置。
 */

const WINDOW_CHUNK = 60;

function bigSession(id: string, items: number): SessionState {
  const s = emptySession(id);
  s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/proj", title: id };
  for (let i = 0; i < items; i++) {
    s.items.push({ kind: i % 5 === 0 ? "user" : "assistant", text: `消息 ${i}`, ts: i });
  }
  return s;
}

beforeEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanup());
afterEach(() => cleanup());

describe("ChatView 时间线窗口化", () => {
  it("300 条会话只渲染末尾 60 行 + 「展开更早的 240 条」占位", () => {
    const s = bigSession("s-win", 300);
    const { container } = render(<ChatView session={s} />);
    const rows = container.querySelectorAll(".msg-row");
    expect(rows.length).toBe(WINDOW_CHUNK);
    expect(screen.getByText(/展开更早的 240 条/)).toBeTruthy();
    // 末尾消息在、开头消息不在
    expect(container.textContent).toContain("消息 299");
    expect(container.textContent).not.toContain("消息 0\n");
  });

  it("点击占位扩展 60 行（累计 120 行，剩 180 条折叠）", () => {
    const s = bigSession("s-win2", 300);
    const { container } = render(<ChatView session={s} />);
    fireEvent.click(screen.getByText(/展开更早的 240 条/));
    expect(container.querySelectorAll(".msg-row").length).toBe(WINDOW_CHUNK * 2);
    expect(screen.getByText(/展开更早的 180 条/)).toBeTruthy();
  });

  it("滚动接近顶部自动扩展；切会话窗口重置回末尾", async () => {
    const s = bigSession("s-win3", 300);
    const { container, rerender } = render(<ChatView session={s} />);
    const scroller = container.querySelector(".chat-scroll") as HTMLDivElement;
    // 模拟接近顶部（jsdom 无真实布局）：实例级可写 scrollTop（锚定逻辑会写回）
    let st = 0;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => st,
      set: (v: number) => { st = v; },
    });
    Object.defineProperty(scroller, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
    act(() => {
      scroller.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(container.querySelectorAll(".msg-row").length).toBe(WINDOW_CHUNK * 2));

    // 切换到另一个会话：窗口重置（新会话只有末尾窗口）
    const s2 = bigSession("s-win4", 200);
    rerender(<ChatView session={s2} />);
    expect(container.querySelectorAll(".msg-row").length).toBe(WINDOW_CHUNK);
    expect(screen.getByText(/展开更早的 140 条/)).toBeTruthy();
  });

  it("不足一屏的短会话不出现占位（行为不变）", () => {
    const s = bigSession("s-short", 30);
    const { container } = render(<ChatView session={s} />);
    expect(container.querySelectorAll(".msg-row").length).toBe(30);
    expect(screen.queryByText(/展开更早的/)).toBeNull();
  });
});
