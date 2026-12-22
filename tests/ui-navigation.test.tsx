// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { NavRail } from "../src/renderer/components/NavRail";
import { KernelSelect } from "../src/renderer/components/KernelSelect";
import { Sidebar } from "../src/renderer/components/Sidebar";
import { TopBar } from "../src/renderer/components/TopBar";

afterEach(() => {
  cleanup();
  try {
    localStorage.removeItem("vas.navRailExpanded");
  } catch {
    /* ignore */
  }
});

describe("NavRail 一级导航补齐与标签开关", () => {
  it("缺省仅会话/工作流/驾驶舱；开启模块后显示研读与知识库", () => {
    const toggleKnowledge = vi.fn();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "en" } },
      sessions: {},
      sessionOrder: [],
      studyHomeOpen: false,
      knowledgeOpen: false,
      workflowOpen: false,
      dashboardOpen: false,
      settingsOpen: false,
      kernelHubOpen: false,
      toggleKnowledge,
    });

    const { container, rerender } = render(<NavRail />);
    expect(screen.getByTestId("nav-rail-chat")).toBeTruthy();
    expect(screen.getByTestId("sidebar-footer-workflow")).toBeTruthy();
    expect(screen.queryByTestId("nav-rail-study")).toBeNull();
    expect(screen.queryByTestId("nav-rail-knowledge")).toBeNull();
    expect(screen.getByTestId("sidebar-footer-dashboard")).toBeTruthy();

    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        ui: {
          ...DEFAULT_SETTINGS_FOR_TEST.ui,
          language: "en",
          studyModule: true,
          knowledgeModule: true,
        },
      },
    });
    rerender(<NavRail />);
    expect(screen.getByTestId("nav-rail-study")).toBeTruthy();
    expect(screen.getByTestId("nav-rail-knowledge")).toBeTruthy();

    fireEvent.click(screen.getByTestId("nav-rail-study"));
    expect(useStore.getState().studyHomeOpen).toBe(true);

    fireEvent.click(screen.getByTestId("nav-rail-knowledge"));
    expect(toggleKnowledge).toHaveBeenCalledTimes(1);

    const rail = screen.getByTestId("nav-rail");
    expect(rail.classList.contains("is-expanded")).toBe(false);
    fireEvent.click(screen.getByTestId("nav-rail-labels-toggle"));
    expect(rail.classList.contains("is-expanded")).toBe(true);
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  });
});

describe("KernelSelect 去重同名协议徽标", () => {
  it("pi 内核不重复显示 PI 徽标", () => {
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "en" } },
      kernels: [
        { kernel: "pi", label: "pi", protocol: "pi-rpc", available: true },
        { kernel: "dsh", label: "DeepSeek Harness (dsh)", protocol: "acp", available: true },
      ],
    });
    const { container } = render(<KernelSelect value="pi" onChange={() => {}} />);
    expect(container.querySelector(".kernel-proto-badge")).toBeNull();
  });
});

describe("侧栏项目空态与顶栏语言入口去重", () => {
  it("Sidebar 无最近项目时不渲染重复的空态项目卡片", () => {
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [], activeProjectPath: "" },
      sessions: {},
      sessionOrder: [],
      archives: [],
      sidebarCollapsed: false,
      kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true }],
    });
    const { container } = render(<Sidebar />);
    expect(container.querySelector(".project-card.empty")).toBeNull();
  });

  it("TopBar 不再渲染独立的语言切换按钮", () => {
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "en" } },
      sessions: {},
      sessionOrder: [],
      noticeLog: [],
    });
    render(<TopBar />);
    expect(screen.queryByTitle("Display language")).toBeNull();
    expect(screen.queryByTitle("显示语言")).toBeNull();
  });
});
