// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { WorkspaceTabs } from "../src/renderer/components/WorkspaceTabs";
import { emptySession, useStore } from "../src/renderer/store";
import type { DesktopBridge } from "../src/shared/bridge";

function session(id: string, title: string, busy = false) {
  const s = emptySession(id);
  s.meta = { ...s.meta, cwd: "/proj", title };
  s.busy = busy;
  s.items = [{ kind: "user", text: "hi", ts: 1 }];
  return s;
}

function seed(sessions: ReturnType<typeof session>[], bridge?: Partial<DesktopBridge>): void {
  const map = Object.fromEntries(sessions.map((s) => [s.meta.sessionId, s]));
  useStore.setState({
    bridge: {
      sessionClose: vi.fn(async () => ({ ok: true as const })),
      sessionArchive: vi.fn(async () => ({ ok: true as const })),
      sessionArchives: vi.fn(async () => ({ archives: [] })),
      ...bridge,
    } as DesktopBridge,
    sessions: map,
    sessionOrder: sessions.map((s) => s.meta.sessionId),
    activeSessionId: sessions[0]?.meta.sessionId ?? null,
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
});
afterEach(() => {
  cleanup();
});

describe("WorkspaceTabs 关闭页签", () => {
  it("单会话不重复显示页签", () => {
    seed([session("only", "唯一会话")]);
    const { container } = render(<WorkspaceTabs />);
    expect(container.querySelector(".ws-tabs")).toBeNull();
  });

  it("已完成会话可直接关闭", async () => {
    const close = vi.fn(async () => ({ ok: true as const }));
    seed([session("done", "已完成"), session("other", "另一个")], { sessionClose: close });
    render(<WorkspaceTabs />);
    fireEvent.click(screen.getByTestId("ws-tab-close-done"));
    await waitFor(() => expect(close).toHaveBeenCalledWith("done"));
    expect(screen.queryByTestId("ws-tab-close-confirm")).toBeNull();
    expect(useStore.getState().sessions.done).toBeUndefined();
  });

  it("运行中关闭先确认，取消则保持会话", () => {
    seed([session("live", "运行中", true), session("other", "另一个")]);
    render(<WorkspaceTabs />);
    fireEvent.click(screen.getByTestId("ws-tab-close-live"));
    expect(screen.getByTestId("ws-tab-close-confirm")).toBeTruthy();
    fireEvent.click(screen.getByText("取消关闭"));
    expect(screen.queryByTestId("ws-tab-close-confirm")).toBeNull();
    expect(useStore.getState().sessions.live).toBeTruthy();
  });

  it("运行中确认强行关闭会关掉会话", async () => {
    const close = vi.fn(async () => ({ ok: true as const }));
    seed([session("live", "运行中", true), session("other", "另一个")], { sessionClose: close });
    render(<WorkspaceTabs />);
    fireEvent.click(screen.getByTestId("ws-tab-close-live"));
    fireEvent.click(screen.getByTestId("ws-tab-force-close"));
    await waitFor(() => expect(close).toHaveBeenCalledWith("live"));
    expect(useStore.getState().sessions.live).toBeUndefined();
  });

  it("右键菜单可关闭其他页签", async () => {
    const close = vi.fn(async () => ({ ok: true as const }));
    seed([session("a", "甲"), session("b", "乙"), session("c", "丙")], { sessionClose: close });
    render(<WorkspaceTabs />);
    fireEvent.contextMenu(screen.getByTestId("ws-tab-b"));
    expect(screen.getByTestId("ws-tab-ctx-menu")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ws-tab-ctx-close-others"));
    await waitFor(() => {
      expect(useStore.getState().sessions.a).toBeUndefined();
      expect(useStore.getState().sessions.c).toBeUndefined();
    });
    expect(useStore.getState().sessions.b).toBeTruthy();
  });

  it("右键菜单可关闭右侧页签", async () => {
    const close = vi.fn(async () => ({ ok: true as const }));
    seed([session("a", "甲"), session("b", "乙"), session("c", "丙")], { sessionClose: close });
    render(<WorkspaceTabs />);
    fireEvent.contextMenu(screen.getByTestId("ws-tab-a"));
    fireEvent.click(screen.getByTestId("ws-tab-ctx-close-right"));
    await waitFor(() => {
      expect(useStore.getState().sessions.b).toBeUndefined();
      expect(useStore.getState().sessions.c).toBeUndefined();
    });
    expect(useStore.getState().sessions.a).toBeTruthy();
  });

  it("关闭全部时运行中会话合并确认", async () => {
    const close = vi.fn(async () => ({ ok: true as const }));
    seed(
      [session("idle", "空闲"), session("live", "运行中", true), session("other", "另一个")],
      { sessionClose: close },
    );
    render(<WorkspaceTabs />);
    fireEvent.contextMenu(screen.getByTestId("ws-tab-idle"));
    fireEvent.click(screen.getByTestId("ws-tab-ctx-close-all"));
    await waitFor(() => expect(useStore.getState().sessions.idle).toBeUndefined());
    expect(useStore.getState().sessions.other).toBeUndefined();
    expect(screen.getByTestId("ws-tab-close-confirm")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ws-tab-force-close"));
    await waitFor(() => expect(useStore.getState().sessions.live).toBeUndefined());
  });
});

describe("WorkspaceTabs 键盘导航", () => {
  it("方向键与 Home/End 移动焦点并激活页签", () => {
    seed([session("a", "甲"), session("b", "乙"), session("c", "丙")]);
    render(<WorkspaceTabs />);
    const first = screen.getByTestId("ws-tab-a");
    const second = screen.getByTestId("ws-tab-b");
    const third = screen.getByTestId("ws-tab-c");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(useStore.getState().activeSessionId).toBe("b");
    expect(document.activeElement).toBe(second);
    expect(second.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
    fireEvent.keyDown(second, { key: "End" });
    expect(useStore.getState().activeSessionId).toBe("c");
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third, { key: "ArrowRight" });
    expect(useStore.getState().activeSessionId).toBe("a");
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(useStore.getState().activeSessionId).toBe("c");
    fireEvent.keyDown(third, { key: "Home" });
    expect(useStore.getState().activeSessionId).toBe("a");
    expect(document.activeElement).toBe(first);
  });

  it("Enter 与 Space 激活页签，关闭按钮按键不冒泡切换", () => {
    seed([session("a", "甲"), session("b", "乙")]);
    render(<WorkspaceTabs />);
    fireEvent.keyDown(screen.getByTestId("ws-tab-b"), { key: "Enter" });
    expect(useStore.getState().activeSessionId).toBe("b");
    fireEvent.keyDown(screen.getByTestId("ws-tab-a"), { key: " " });
    expect(useStore.getState().activeSessionId).toBe("a");
    fireEvent.keyDown(screen.getByTestId("ws-tab-close-b"), { key: "Enter" });
    expect(useStore.getState().activeSessionId).toBe("a");
  });
});
