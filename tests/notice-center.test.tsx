// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { TopBar } from "../src/renderer/components/TopBar";
import { useStore, NOTICE_TTL_MS, emptySession } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** 通知中心：通知条按级别自动淡出 + TopBar 铃铛（未读徽标/已读/清空）。 */

function seed(bridge: Partial<DesktopBridge> = {}, language: "en" | "zh-CN" = "zh-CN"): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language } },
    kernels: [],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    creating: false,
    appNotices: [],
    noticeLog: [],
    settingsOpen: false,
    marketOpen: false,
    windowMaximized: false,
  });
}

function push(level: "info" | "warning" | "error", message: string): void {
  useStore.setState((s) => ({
    appNotices: [
      ...s.appNotices.slice(-4),
      { id: `t-${Math.random()}`, level, message, ts: Date.now() },
    ],
    noticeLog: [...s.noticeLog, { id: `t-${Math.random()}`, level, message, ts: Date.now(), read: false }].slice(-20),
  }));
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("通知条自动淡出（真实 pushAppNotice 路径 + 假时钟）", () => {
  it("error 12s 后活动通知条移除，日志保留且未读", async () => {
    seed({
      // updateSettings 失败 → pushAppNotice(error)（真实通知管线）
      settingsSet: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    vi.useFakeTimers();
    await useStore.getState().updateSettings({ defaultKernel: "pi" as never });
    expect(useStore.getState().appNotices.length).toBe(1);
    expect(useStore.getState().noticeLog.length).toBe(1);
    // 未到 TTL：仍在
    await vi.advanceTimersByTimeAsync(NOTICE_TTL_MS.error - 100);
    expect(useStore.getState().appNotices.length).toBe(1);
    // 到期：活动条移除，日志保留未读
    await vi.advanceTimersByTimeAsync(200);
    expect(useStore.getState().appNotices.length).toBe(0);
    expect(useStore.getState().noticeLog.length).toBe(1);
    expect(useStore.getState().noticeLog[0].read).toBe(false);
    vi.useRealTimers();
  });
});

describe("TopBar 通知中心", () => {
  function sessionWithKernel() {
    const s = emptySession("s1");
    s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/x", title: "会话" };
    return s;
  }

  it("无通知不显示铃铛；有未读显示徽标数", () => {
    seed();
    useStore.setState({ sessions: { s1: sessionWithKernel() }, sessionOrder: ["s1"], activeSessionId: "s1" });
    const { rerender } = render(<TopBar session={useStore.getState().sessions["s1"]} />);
    expect(screen.queryByTitle(/通知中心/)).toBeNull();
    push("warning", "回收站有 2 条归档");
    rerender(<TopBar session={useStore.getState().sessions["s1"]} />);
    const bell = screen.getByTitle(/通知中心（未读 1）/) as HTMLElement;
    expect(bell.querySelector(".topbar-bell-badge")?.textContent).toBe("1");
  });

  it("点开铃铛：列出消息并全部标记已读（徽标消失）", async () => {
    seed();
    useStore.setState({ sessions: { s1: sessionWithKernel() }, sessionOrder: ["s1"], activeSessionId: "s1" });
    push("info", "消息一");
    push("error", "消息二");
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    fireEvent.click(screen.getByTitle(/通知中心/));
    expect(screen.getByText("消息一")).toBeTruthy();
    expect(screen.getByText("消息二")).toBeTruthy();
    // 须带 sg-dd，才有不透明底板/阴影，与底层内容可区分
    expect(document.querySelector(".sg-dd.notice-dd")).toBeTruthy();
    await waitFor(() => expect(useStore.getState().noticeLog.every((n) => n.read)).toBe(true));
    expect(document.querySelector(".topbar-bell-badge")).toBeNull();
  });

  it("清空日志后铃铛消失", async () => {
    seed();
    useStore.setState({ sessions: { s1: sessionWithKernel() }, sessionOrder: ["s1"], activeSessionId: "s1" });
    push("info", "一条");
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    fireEvent.click(screen.getByTitle(/通知中心/));
    fireEvent.click(screen.getByTitle("清空通知"));
    await waitFor(() => expect(useStore.getState().noticeLog.length).toBe(0));
    await waitFor(() => expect(screen.queryByTitle(/通知中心/)).toBeNull());
  });

  it("通知中心控件和已生成的应用通知随界面语言显示", () => {
    seed({}, "en");
    useStore.setState({ sessions: { s1: sessionWithKernel() }, sessionOrder: ["s1"], activeSessionId: "s1" });
    push("info", "会话已导出为 Markdown");
    render(<TopBar session={useStore.getState().sessions["s1"]} />);

    fireEvent.click(screen.getByTitle(/Notification center/));

    expect(screen.getByText("Notifications")).toBeTruthy();
    expect(screen.getByText("Session exported as Markdown")).toBeTruthy();
    expect(screen.getByText("Toasts disappear after a few seconds; the latest 20 remain here.")).toBeTruthy();
  });
});
