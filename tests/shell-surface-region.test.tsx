// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { emptySession, useStore } from "../src/renderer/store";
import { createDefaultMorph } from "../src/shared/shell-morph";
import type { DesktopBridge } from "../src/shared/bridge";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { readStoredShellSurfaceRegion, type ShellSurfaceKind } from "../src/renderer/surface-region";

const SURFACES: Array<{ kind: ShellSurfaceKind; panel: string }> = [
  { kind: "workflow", panel: "workflow-studio" },
  { kind: "dashboard", panel: "cockpit" },
  { kind: "kernelHub", panel: "kernel-hub" },
  { kind: "settings", panel: "settings-modal" },
];

function seedSurface(kind: ShellSurfaceKind): void {
  const session = emptySession("s1");
  const workflowMorph = {
    ...createDefaultMorph("s1"),
    modules: ["chat", "library"] as ("chat" | "library")[],
    focus: "library" as const,
  };
  useStore.setState({
    bridge: {
      workflowScopedList: vi.fn(async () => ({ workflows: [] })),
      workflowTemplatesList: vi.fn(async () => ({ templates: [] })),
      workflowUsageStats: vi.fn(async () => ({ ok: true as const, rows: [] })),
      systemMetrics: vi.fn(async () => ({
        loadavg: [0, 0, 0],
        memTotal: 1,
        memFree: 1,
        app: [],
        kernels: [],
        sampledAt: 1,
      })),
      projectIssues: vi.fn(async () => ({ ok: true as const, issues: [], interactions: [] })),
    } as unknown as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: { s1: session },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    sessionMorph: { s1: kind === "workflow" ? workflowMorph : createDefaultMorph("s1") },
    workflowOpen: kind === "workflow",
    workflowStudioPage: "studio",
    dashboardOpen: kind === "dashboard",
    kernelHubOpen: kind === "kernelHub",
    settingsOpen: kind === "settings",
    marketOpen: false,
    surfaceRegion: "full",
    sidebarCollapsed: false,
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
});

describe("壳级面板展示区域", () => {
  it.each(SURFACES)("$kind 提供相同四态控件并默认全屏", async ({ kind, panel }) => {
    seedSurface(kind);
    const { container } = render(<App />);
    expect(await screen.findByTestId(panel)).toBeTruthy();
    const group = await screen.findByTestId(`surface-regions-${kind}`);
    for (const region of ["full", "left", "center", "right"]) {
      expect(within(group).getByTestId(`surface-region-${region}`)).toBeTruthy();
    }
    expect(screen.getByTestId("shell-surface-layer").getAttribute("data-region")).toBe("full");
    expect(container.querySelector(".main-stage-base")?.classList.contains("is-surface-covered")).toBe(true);
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeNull();
  });

  it("左右与居中保留会话主区，切换入口沿用区域选择", async () => {
    seedSurface("workflow");
    const { container } = render(<App />);
    await screen.findByTestId("workflow-studio");

    fireEvent.click(screen.getByTestId("surface-region-left"));
    expect(screen.getByTestId("shell-surface-layer").getAttribute("data-region")).toBe("left");
    expect(container.querySelector(".main-stage-base")).not.toBeNull();
    expect(container.querySelector("[data-testid=app-sidebar]")).not.toBeNull();
    expect(localStorage.getItem("vas.shellSurfaceRegion")).toBe("left");

    await act(async () => {
      useStore.setState({ workflowOpen: false, dashboardOpen: true });
    });
    await screen.findByTestId("cockpit");
    expect(screen.getByTestId("shell-surface-layer").getAttribute("data-region")).toBe("left");
    expect(screen.getByTestId("surface-region-left").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("surface-region-center"));
    expect(screen.getByTestId("shell-surface-layer").getAttribute("data-region")).toBe("center");
    expect(container.querySelector(".main-stage-base")).not.toBeNull();

    await act(async () => {
      useStore.setState({ dashboardOpen: false, kernelHubOpen: true });
    });
    await screen.findByTestId("kernel-hub");
    expect(screen.getByTestId("shell-surface-layer").getAttribute("data-region")).toBe("center");

    fireEvent.click(screen.getByTestId("surface-region-right"));
    await act(async () => {
      useStore.setState({ kernelHubOpen: false, settingsOpen: true });
    });
    await screen.findByTestId("settings-modal");
    expect(screen.getByTestId("shell-surface-layer").getAttribute("data-region")).toBe("right");
    expect(container.querySelector(".main-stage-base")).not.toBeNull();

    fireEvent.click(screen.getByTestId("surface-region-full"));
    expect(container.querySelector(".main-stage-base")?.classList.contains("is-surface-covered")).toBe(true);
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeNull();
  });

  it("设置入口高亮一致，设置中切换驾驶舱立即生效", async () => {
    seedSurface("settings");
    render(<App />);
    await screen.findByTestId("settings-modal");
    fireEvent.click(screen.getByTestId("surface-region-left"));
    expect(screen.getByTestId("sidebar-footer-settings").getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      useStore.getState().toggleDashboard();
    });
    await screen.findByTestId("cockpit");
    expect(useStore.getState().settingsOpen).toBe(false);
    expect(screen.getByTestId("shell-surface-layer").getAttribute("data-region")).toBe("left");
    expect(screen.getByTestId("sidebar-footer-dashboard").classList.contains("active")).toBe(true);
  });

  it.each(SURFACES)("$kind 可使用 Escape 关闭当前面板", async ({ kind, panel }) => {
    seedSurface(kind);
    render(<App />);
    await screen.findByTestId(panel);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("shell-surface-layer")).toBeNull();
    expect(useStore.getState().surfaceRegion).toBe("full");
  });

  it("右侧栏与壳级面板互斥：点击配置与 VAS Agent 等入口不会多列叠挤", async () => {
    seedSurface("settings");
    useStore.setState({ surfaceRegion: "right", vasAgentOpen: false });
    render(<App />);
    await screen.findByTestId("settings-modal");

    // 配置开着时打开 VAS Agent → 自动收起配置，不同时出现四列
    act(() => {
      useStore.getState().toggleVasAgent();
    });
    expect(useStore.getState().vasAgentOpen).toBe(true);
    expect(useStore.getState().settingsOpen).toBe(false);

    // VAS Agent 开着时切去文件面板 → 让出 VAS Agent
    act(() => {
      useStore.getState().toggleFilePanel();
    });
    expect(useStore.getState().filePanelOpen).toBe(true);
    expect(useStore.getState().vasAgentOpen).toBe(false);

    // 右侧抽屉开着时再点击设置 / 驾驶舱 → 自动让出所有右侧抽屉
    act(() => {
      useStore.getState().toggleSettings();
    });
    expect(useStore.getState().settingsOpen).toBe(true);
    expect(useStore.getState().filePanelOpen).toBe(false);

    act(() => {
      useStore.getState().toggleNotes();
    });
    expect(useStore.getState().notesOpen).toBe(true);
    expect(useStore.getState().settingsOpen).toBe(false);

    act(() => {
      useStore.getState().toggleDashboard();
    });
    expect(useStore.getState().dashboardOpen).toBe(true);
    expect(useStore.getState().notesOpen).toBe(false);
  });

  it("两列布局：打开 VAS Agent 或伴随抽屉时隐藏项目/会话侧栏；关闭后恢复", async () => {
    localStorage.setItem("vas.shellSurfaceRegion", "right");
    expect(readStoredShellSurfaceRegion()).toBe("full");
    localStorage.setItem("vas.shellSurfaceRegion", "center");
    expect(readStoredShellSurfaceRegion()).toBe("center");

    seedSurface("settings");
    useStore.setState({ settingsOpen: false });
    const { container } = render(<App />);
    expect(container.querySelector("[data-testid=app-sidebar]")).not.toBeNull();

    // 打开 VAS Agent：隐藏项目/会话侧栏，VAS Agent 独占主区
    act(() => {
      useStore.getState().toggleVasAgent();
    });
    expect(container.querySelector(".app-shell")?.getAttribute("data-vas-stage")).toBe("true");
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeNull();
    expect(await screen.findByTestId("vas-agent-panel")).toBeTruthy();

    // 打开伴随文件抽屉：自动让出 VAS Agent 并保持侧栏隐藏（仅对话 + 抽屉两列）
    act(() => {
      useStore.getState().toggleFilePanel();
    });
    expect(useStore.getState().vasAgentOpen).toBe(false);
    expect(container.querySelector(".app-shell")?.getAttribute("data-vas-stage")).toBeNull();
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeNull();

    // 关闭抽屉后恢复「项目/会话列表 + 对话」两列
    act(() => {
      useStore.getState().toggleFilePanel();
    });
    expect(container.querySelector("[data-testid=app-sidebar]")).not.toBeNull();
  });
});
