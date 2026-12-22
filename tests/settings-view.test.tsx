// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ArchivedSession } from "../src/shared/ipc";
import { readStoredShellSurfaceRegion } from "../src/renderer/surface-region";

/** 设置焦点模式：打开时隐藏壳侧栏；欢迎区仍可继续历史会话。 */

function archive(id: string): ArchivedSession {
  return {
    version: 1,
    meta: {
      sessionId: id,
      kernel: "llm",
      cwd: "/tmp/proj",
      title: "旧项目会话",
      createdAt: 1,
      lastActiveAt: 2,
      running: false,
    },
    items: [],
    tools: {},
    toolOrder: [],
    plan: [],
    models: [],
    modes: [],
    archivedAt: 3,
  };
}

function seed(partial: Partial<DesktopBridge>, extra: Record<string, unknown> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...partial } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }] },
    kernels: [
      { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
      { kernel: "pi", label: "pi", protocol: "pi-rpc", available: true, defaultCommand: "pi" },
    ],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [
      {
        sessionId: "a1",
        kernel: "llm",
        cwd: "/tmp/proj",
        title: "旧项目会话",
        createdAt: 1,
        lastActiveAt: 2,
        archivedAt: 3,
        itemCount: 0,
      },
    ],
    settingsOpen: true,
    surfaceRegion: "full",
    marketOpen: false,
    workflowOpen: false,
    kernelHubOpen: false,
    creating: false,
    appNotices: [],
    ...extra,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // jsdom 未实现 scrollIntoView（ChatView 自动滚动依赖）
  Element.prototype.scrollIntoView = vi.fn();
});

describe("配置页焦点模式与会话入口", () => {
  it("切换界面语言会保存偏好并即时更新界面", async () => {
    const settingsSet = vi.fn(async (patch: Parameters<NonNullable<DesktopBridge["settingsSet"]>>[0]) => ({
      ...DEFAULT_SETTINGS_FOR_TEST,
      ...useStore.getState().settings!,
      ...patch,
      ui: { ...useStore.getState().settings!.ui, ...patch.ui },
    }));
    seed({ settingsSet });
    render(<App />);

    fireEvent.change(await screen.findByTestId("settings-language", {}, { timeout: 3000 }), { target: { value: "ja" } });

    await waitFor(() => expect(useStore.getState().settings?.ui.language).toBe("ja"));
    expect(settingsSet).toHaveBeenCalledWith(expect.objectContaining({ ui: expect.objectContaining({ language: "ja" }) }));
    expect(document.documentElement.lang).toBe("ja");
    expect(screen.getByRole("heading", { name: "インターフェース" })).toBeTruthy();
  });

  it("工作区设置：切换会话工作区后端并显示探测失败原因", async () => {
    localStorage.setItem("vca-settings-section", "workspace");
    const settingsSet = vi.fn(async (patch: Parameters<NonNullable<DesktopBridge["settingsSet"]>>[0]) => ({
      ...DEFAULT_SETTINGS_FOR_TEST,
      ...useStore.getState().settings!,
      ...patch,
      workspace: { ...useStore.getState().settings!.workspace!, ...patch.workspace },
    }));
    const workspaceStatus = vi.fn(async () => ({
      selected: "passthrough" as const,
      backends: [
        { id: "passthrough" as const, available: true },
        { id: "git-worktree" as const, available: false, reason: { code: "git_unavailable" as const } },
        { id: "layerfs" as const, available: false, reason: { code: "layerfs_unavailable" as const } },
      ],
    }));
    try {
      seed({ settingsSet, workspaceStatus });
      render(<App />);
      expect((await screen.findAllByText("会话工作区后端")).length).toBeGreaterThan(0);
      fireEvent.change(screen.getByDisplayValue("共用项目目录"), { target: { value: "git-worktree" } });
      await waitFor(() => expect(useStore.getState().settings?.workspace?.backend).toBe("git-worktree"));
      expect(settingsSet).toHaveBeenCalledWith(
        expect.objectContaining({ workspace: expect.objectContaining({ backend: "git-worktree" }) }),
      );
      expect((await screen.findAllByText(/未找到 git/)).length).toBeGreaterThan(0);
    } finally {
      localStorage.removeItem("vca-settings-section");
    }
  });

  it("工作区设置：列出已关闭会话的隔离树并可清理无改动项", async () => {
    localStorage.setItem("vca-settings-section", "workspace");
    const settingsSet = vi.fn(async (patch: Parameters<NonNullable<DesktopBridge["settingsSet"]>>[0]) => ({
      ...DEFAULT_SETTINGS_FOR_TEST,
      ...patch,
    }));
    const workspaceList = vi
      .fn()
      .mockResolvedValueOnce({
        workspaces: [
          {
            sessionId: "s-old",
            backend: "git-worktree",
            cwd: "/tmp/worktrees/h/s-old",
            requestedCwd: "/tmp/proj",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      })
      .mockResolvedValue({ workspaces: [] });
    const workspaceRemove = vi.fn(async () => ({ removed: true }));
    try {
      seed({ settingsSet, workspaceList, workspaceRemove });
      render(<App />);
      expect((await screen.findAllByText("已登记的隔离工作区")).length).toBeGreaterThan(0);
      expect(screen.getByText(/worktrees\/h\/s-old/)).toBeTruthy();
      fireEvent.click(screen.getByText("清理无改动"));
      await waitFor(() => expect(workspaceRemove).toHaveBeenCalledWith("s-old"));
      await waitFor(() => expect(screen.getByText("已清理")).toBeTruthy());
    } finally {
      localStorage.removeItem("vca-settings-section");
    }
  });

  it("设置打开时隐藏侧栏；关闭后按其余条件恢复", async () => {
    seed({ sessionCreate: vi.fn(async () => ({ sessionId: "s1" })) }, {
      marketOpen: true,
      sidebarCollapsed: false,
    });
    const { container } = render(<App />);
    const mask = container.querySelector(".settings-mask");
    expect(mask).toBeTruthy();
    expect(container.querySelector(".sidebar")).toBeNull();
    expect(container.querySelector("main.main-col")?.contains(mask!)).toBe(true);

    await act(async () => {
      useStore.setState({ settingsOpen: false });
    });
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeTruthy();
    expect(useStore.getState().sidebarCollapsed).toBe(false);
  });

  it("设置内打开内核中心 / 工作流中心后侧栏仍隐藏；关闭中心后恢复", async () => {
    // 用活动会话作为「其余条件」：关闭设置后侧栏应恢复
    const s1 = emptySession("s1");
    seed({}, {
      settingsOpen: true,
      sidebarCollapsed: false,
      kernelHubOpen: false,
      workflowOpen: false,
      sessions: { s1 },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    const { container } = render(<App />);
    expect(container.querySelector(".sidebar")).toBeNull();

    await act(async () => {
      useStore.getState().openSettingsKernelCenter("overview");
    });
    expect(useStore.getState().settingsOpen).toBe(false);
    expect(useStore.getState().kernelHubOpen).toBe(true);
    expect(await screen.findByTestId("kernel-hub")).toBeTruthy();
    expect(container.querySelector(".sidebar")).toBeNull();

    await act(async () => {
      useStore.getState().openSettingsWorkflowCenter();
    });
    expect(useStore.getState().settingsOpen).toBe(false);
    expect(useStore.getState().workflowOpen).toBe(true);
    expect(useStore.getState().kernelHubOpen).toBe(false);
    expect(await screen.findByTestId("workflow-studio")).toBeTruthy();
    expect(container.querySelector(".sidebar")).toBeNull();

    await act(async () => {
      useStore.getState().toggleWorkflow();
    });
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeTruthy();
  });

  it("点击历史会话 → 打开归档并收起配置页", async () => {
    const load = vi.fn(async () => ({ archive: archive("a1") }));
    seed({ sessionArchiveLoad: load });
    render(<App />);
    // 「旧项目会话」同时出现在欢迎页继续区与侧栏归档行：点欢迎页那行（对话框入口）
    const row = Array.from(document.querySelectorAll(".welcome-recent-row")).find((r) =>
      (r.textContent ?? "").includes("旧项目会话"),
    ) as HTMLElement;
    fireEvent.click(row);
    await waitFor(() => expect(load).toHaveBeenCalledWith("a1"));
    await waitFor(() => expect(useStore.getState().settingsOpen).toBe(false));
    expect(useStore.getState().activeSessionId).toBe("a1");
    expect(useStore.getState().sessions["a1"]?.meta.archived).toBe(true);
  });
});

describe("设置展示区域与导航收起", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("四态区域控件切换共享状态并写入 localStorage", () => {
    seed({});
    render(<App />);
    const layer = screen.getByTestId("shell-surface-layer");
    expect(layer.getAttribute("data-region")).toBe("full");
    expect(screen.getByTestId("surface-region-full").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("surface-region-left"));
    expect(layer.getAttribute("data-region")).toBe("left");
    expect(useStore.getState().surfaceRegion).toBe("left");
    expect(localStorage.getItem("vas.shellSurfaceRegion")).toBe("left");

    fireEvent.click(screen.getByTestId("surface-region-center"));
    expect(layer.getAttribute("data-region")).toBe("center");
    fireEvent.click(screen.getByTestId("surface-region-right"));
    expect(layer.getAttribute("data-region")).toBe("right");
    expect(localStorage.getItem("vas.shellSurfaceRegion")).toBe("right");
  });

  it("点击导航收起切换 nav-collapsed 并写入 localStorage", () => {
    seed({});
    const { container } = render(<App />);
    const shell = container.querySelector(".settings-shell");
    const nav = screen.getByTestId("settings-nav");
    expect(shell?.classList.contains("nav-collapsed")).toBe(false);
    expect(nav.getAttribute("data-collapsed")).toBe("0");

    fireEvent.click(screen.getByTestId("settings-nav-toggle"));
    expect(shell?.classList.contains("nav-collapsed")).toBe(true);
    expect(nav.getAttribute("data-collapsed")).toBe("1");
    expect(localStorage.getItem("vas.settingsNavCollapsed")).toBe("1");

    fireEvent.click(screen.getByTestId("settings-nav-toggle"));
    expect(shell?.classList.contains("nav-collapsed")).toBe(false);
    expect(localStorage.getItem("vas.settingsNavCollapsed")).toBe("0");
  });

  it("读取区域与导航的持久化偏好", () => {
    localStorage.setItem("vas.shellSurfaceRegion", "center");
    localStorage.setItem("vas.settingsNavCollapsed", "1");
    expect(readStoredShellSurfaceRegion()).toBe("center");
    seed({});
    const { container } = render(<App />);
    expect(container.querySelector(".settings-shell")?.classList.contains("nav-collapsed")).toBe(true);
  });
});

describe("打开会话自动切回会话视图（store）", () => {
  it("setActive 选中会话收起设置/市场视图，取消选中不收起", async () => {
    const create = vi.fn(async () => ({ sessionId: "s1" }));
    seed({ sessionCreate: create, sessionClose: vi.fn(async () => ({ ok: true as const })) });
    await useStore.getState().createSession({ kernel: "llm", cwd: "/tmp/p" });
    expect(useStore.getState().settingsOpen).toBe(false);

    useStore.setState({ settingsOpen: true, marketOpen: true });
    useStore.getState().setActive(null);
    expect(useStore.getState().settingsOpen).toBe(true);
    expect(useStore.getState().marketOpen).toBe(true);

    useStore.getState().setActive("s1");
    expect(useStore.getState().settingsOpen).toBe(false);
    expect(useStore.getState().marketOpen).toBe(false);
  });
});
