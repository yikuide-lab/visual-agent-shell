// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore, emptySession, applyShellEvent, type TerminalConsoleState } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** 内置终端面板：⌘` 开合、命令执行走 bridge、流事件回显。 */

function seed(bridge: Partial<DesktopBridge>): void {
  const s1 = emptySession("s1");
  s1.meta = { ...s1.meta, kernel: "llm", cwd: "/tmp/proj", title: "mock · proj" };
  useStore.setState({
    bridge: {
      ...({} as DesktopBridge),
      shellExec: vi.fn(async () => ({ ok: true })),
      ...bridge,
    } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }] },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: { s1 },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    dashboardOpen: false,
    marketOpen: false,
    settingsOpen: false,
    terminalOpen: false,
    terminals: {},
    creating: false,
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("TerminalPanel（内置终端）", () => {
  it("toggleTerminal 开合；显示会话 cwd；执行命令经 shellExec 发送", async () => {
    const shellExec = vi.fn(async () => ({ ok: true }));
    seed({ shellExec });
    render(<App />);
    expect(screen.queryByLabelText("内置终端")).toBeNull();

    useStore.getState().toggleTerminal();
    await waitFor(() => expect(screen.getByLabelText("内置终端")).toBeTruthy());

    // cwd 显示为会话目录 basename
    const cwdChip = document.querySelector(".terminal-cwd");
    expect(cwdChip?.textContent).toBe("proj");
    expect(cwdChip?.getAttribute("title")).toBe("/tmp/proj");

    const input = screen.getByTestId("terminal-command-input") as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "echo hi" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(shellExec).toHaveBeenCalledWith({ consoleId: "s1", cwd: "/tmp/proj", command: "echo hi" }),
    );
    // 命令回显
    await waitFor(() => expect(screen.getByText("echo hi")).toBeTruthy());
  });

  it("shell 流事件回显：stdout / cwd / exit", async () => {
    const shellExec = vi.fn(async () => ({ ok: true }));
    seed({ shellExec });
    render(<App />);
    useStore.getState().toggleTerminal();
    await waitFor(() => expect(screen.getByLabelText("内置终端")).toBeTruthy());

    const input = screen.getByPlaceholderText(/输入命令/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "pwd" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(shellExec).toHaveBeenCalled();

    // 主进程事件流（与 bootstrap 订阅相同的归约函数）
    useStore.setState((st) => applyShellEvent(st, { consoleId: "s1", kind: "stdout", data: "/tmp/proj\n" }));
    useStore.setState((st) => applyShellEvent(st, { consoleId: "s1", kind: "exit", code: 0 }));
    await waitFor(() => expect(screen.getByText("〔退出码 0〕")).toBeTruthy());
    // stdout 行内容（store 层断言，规避 DOM 文本归一化歧义）
    expect(useStore.getState().terminals.s1.lines.some((l) => l.text === "/tmp/proj\n")).toBe(true);

    // cd 事件更新面板 cwd 标签
    useStore.setState((st) => applyShellEvent(st, { consoleId: "s1", kind: "cwd", cwd: "/tmp/proj/sub" }));
    await waitFor(() =>
      expect(document.querySelector(".terminal-cwd")?.getAttribute("title")).toBe("/tmp/proj/sub"),
    );
  });

  it("运行中输入禁用提示 + 终止按钮走 shellKill", async () => {
    const shellExec = vi.fn(async () => ({ ok: true }));
    const shellKill = vi.fn(async () => ({ ok: true }));
    seed({ shellExec, shellKill });
    render(<App />);
    useStore.getState().toggleTerminal();
    await waitFor(() => expect(screen.getByLabelText("内置终端")).toBeTruthy());

    const input = screen.getByPlaceholderText(/输入命令/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "sleep 5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByPlaceholderText(/命令运行中/)).toBeTruthy());

    fireEvent.click(screen.getByTitle("终止运行中的命令"));
    await waitFor(() => expect(shellKill).toHaveBeenCalledWith("s1"));
  });

  it("外部终端按钮经 shellOpenExternal（会话 cwd）", async () => {
    const shellOpenExternal = vi.fn(async () => ({ ok: true }));
    seed({ shellOpenExternal });
    render(<App />);
    useStore.getState().toggleTerminal();
    await waitFor(() => expect(screen.getByLabelText("内置终端")).toBeTruthy());
    fireEvent.click(screen.getByTitle(/在外部终端打开/));
    await waitFor(() => expect(shellOpenExternal).toHaveBeenCalledWith({ cwd: "/tmp/proj" }));
  });
});

describe("TerminalConsoleState 行为（store 直测）", () => {
  it("termExec 无项目 cwd 时提示且不发送", () => {
    seed({ });
    useStore.setState({ activeSessionId: null, sessions: {}, settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [] } });
    const shellExec = vi.fn(async () => ({ ok: true }));
    useStore.setState({ bridge: { ...(useStore.getState().bridge as DesktopBridge), shellExec } as DesktopBridge });
    useStore.getState().toggleTerminal();
    useStore.getState().termExec("echo x");
    expect(shellExec).not.toHaveBeenCalled();
    expect(useStore.getState().appNotices.length).toBeGreaterThan(0);
  });

  it("行数封顶 500（防长输出膨胀）", () => {
    seed({ });
    const lines = Array.from({ length: 520 }, (_, i) => ({ kind: "stdout" as const, text: `l${i}`, ts: i }));
    const t: TerminalConsoleState = { cwd: "/tmp/proj", lines, running: false };
    useStore.setState({ terminals: { s1: t } });
    // 新命令一行 + 两条输出 → slice(-499) 裁剪
    useStore.getState().termExec("echo tail");
    useStore.setState((st) => applyShellEvent(st, { consoleId: "s1", kind: "stdout", data: "tail" }));
    useStore.setState((st) => applyShellEvent(st, { consoleId: "s1", kind: "exit", code: 0 }));
    expect(useStore.getState().terminals.s1.lines.length).toBeLessThanOrEqual(502);
  });
});
