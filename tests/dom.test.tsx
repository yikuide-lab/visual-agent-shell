// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { useStore } from "../src/renderer/store";
import { PermissionModal } from "../src/renderer/components/PermissionModal";
import { PlanCard } from "../src/renderer/components/PlanCard";
import { StatusBar } from "../src/renderer/components/StatusBar";
import { Composer } from "../src/renderer/components/Composer";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { PermissionRequest, SessionState } from "../src/shared/protocol";

function sessionState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    meta: {
      sessionId: "s1",
      kernel: "llm",
      cwd: "/tmp/proj",
      title: "mock · proj",
      createdAt: 1,
      lastActiveAt: 1,
      running: true,
    },
    items: [],
    tools: {},
    toolOrder: [],
    plan: [],
    models: [],
    modes: [],
    busy: false,
    turnActive: false,
    permissions: [],
    notices: [],
    closed: false,
    ...overrides,
  };
}

function permission(id: string, title: string): PermissionRequest {
  return {
    id,
    sessionId: "s1",
    title,
    options: [{ optionId: "allow_once", name: "允许", kind: "allow_once" }],
  };
}

function setBridge(partial: Partial<DesktopBridge>): void {
  useStore.setState({
    bridge: { ...( {} as DesktopBridge), ...partial } as DesktopBridge,
    connection: "ready",
    appNotices: [],
    archives: [],
    settings: {
      defaultKernel: "llm",
      kernels: {},
      customKernels: [],
      recentProjects: [],
      ui: { showThoughts: true, autoExpandTools: false },
      mcpServers: {},
      skills: { disabled: [], extraRoots: [] },
      plugins: { enabled: {}, sources: [] },
      awf: { baseUrl: "https://awf.seedwill.com" },
    },
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useStore.setState({ sessionMorph: {}, workflowOpen: false });
});

describe("PermissionModal（权限队列）", () => {
  it("展示队首请求，点击允许调用 bridge 并携带队首 id", async () => {
    const respond = vi.fn(async () => ({ ok: true as const }));
    setBridge({ sessionPermissionRespond: respond });
    const session = sessionState({ permissions: [permission("p1", "编辑文件"), permission("p2", "执行命令")] });
    render(<PermissionModal session={{ meta: session.meta, permissions: session.permissions }} />);
    expect(screen.getByText("编辑文件")).toBeTruthy();
    expect(screen.queryByText("执行命令")).toBeNull();
    // 队列深度提示
    expect(screen.getByText(/队列中还有 1 个/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "允许本次" }));
    expect(respond).toHaveBeenCalledWith({ sessionId: "s1", requestId: "p1", optionId: "allow_once" });
  });

  it("无权限请求时不渲染", () => {
    const session = sessionState();
    const { container } = render(
      <PermissionModal session={{ meta: session.meta, permissions: session.permissions }} />,
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("StatusBar", () => {
  it("有待授权请求时显示待授权状态与数量", () => {
    useStore.setState({
      appVersion: "0.1.0",
      kernels: [],
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      bridge: { ...( {} as DesktopBridge) } as DesktopBridge,
      connection: "ready",
    });
    const session = sessionState({ permissions: [permission("p1", "x")] });
    const { container } = render(<StatusBar session={session} />);
    expect(screen.getByText(/待授权 ×1/)).toBeTruthy();
    expect(screen.queryByText(/1 个授权请求/)).toBeNull();
    expect(container.querySelector(".status-warn .dot.warn")).toBeTruthy();
    expect(container.querySelector(".status-warn .dot.error")).toBeNull();
  });

  it("会话未忙碌且未结束时显示空闲", () => {
    useStore.setState({
      appVersion: "0.1.0",
      kernels: [],
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    });
    render(<StatusBar session={sessionState()} />);
    expect(screen.getByText("空闲")).toBeTruthy();
    expect(screen.queryByText("运行中")).toBeNull();
  });

  it("无会话时仅显示就绪与核心工具入口", () => {
    useStore.setState({
      appVersion: "9.9.9",
      kernels: [],
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    });
    render(<StatusBar session={undefined} />);
    expect(screen.getByText("就绪")).toBeTruthy();
    expect(screen.queryByText("v9.9.9")).toBeNull();
    expect(screen.queryByTestId("statusbar-language")).toBeNull();
    expect(screen.queryByTestId("statusbar-settings")).toBeNull();
    expect(screen.queryByTestId("statusbar-morph")).toBeNull();
  });

  it("无会话时点击导航轨设置入口打开 settingsOpen", async () => {
    const { NavRail } = await import("../src/renderer/components/NavRail");
    useStore.setState({
      appVersion: "0.1.0",
      kernels: [],
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      settingsOpen: false,
    });
    render(<NavRail />);
    fireEvent.click(screen.getByTestId("sidebar-footer-settings"));
    expect(useStore.getState().settingsOpen).toBe(true);
    expect(screen.getByTestId("sidebar-footer-settings").getAttribute("aria-pressed")).toBe("true");
  });

  it("点击导航轨 VAS Agent 入口切换 vasAgentOpen", async () => {
    const { NavRail } = await import("../src/renderer/components/NavRail");
    useStore.setState({
      appVersion: "0.1.0",
      kernels: [],
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      vasAgentOpen: false,
    });
    render(<NavRail />);
    const btn = screen.getByTestId("nav-rail-vas-agent");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(btn);
    expect(useStore.getState().vasAgentOpen).toBe(true);
  });

  it("从导航轨打开设置后 App 不渲染侧栏", async () => {
    const { App } = await import("../src/renderer/App");
    useStore.setState({
      bridge: { ...( {} as DesktopBridge) } as DesktopBridge,
      connection: "ready",
      appVersion: "0.1.0",
      kernels: [],
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      sessions: {},
      sessionOrder: [],
      activeSessionId: null,
      settingsOpen: false,
      dashboardOpen: false,
      kernelHubOpen: false,
      workflowOpen: false,
      marketOpen: false,
    });
    const { container } = render(<App />);
    expect(container.querySelector(".sidebar")).toBeNull();
    fireEvent.click(screen.getByTestId("sidebar-footer-settings"));
    expect(useStore.getState().settingsOpen).toBe(true);
    await waitFor(() => expect(container.querySelector(".settings-mask")).toBeTruthy(), { timeout: 3000 });
    expect(container.querySelector(".sidebar")).toBeNull();
  });

  it("工作流形态在 studio 激活时状态栏展示返回聊天", async () => {
    const { createDefaultMorph } = await import("../src/shared/shell-morph");
    const session = sessionState();
    useStore.setState({
      appVersion: "0.1.0",
      kernels: [],
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      sessions: { [session.meta.sessionId]: session },
      activeSessionId: session.meta.sessionId,
      sessionMorph: { [session.meta.sessionId]: { ...createDefaultMorph(session.meta.sessionId), focus: "library" } },
      workflowOpen: true,
      bridge: { ...( {} as DesktopBridge) } as DesktopBridge,
      connection: "ready",
    });
    render(<StatusBar session={session} />);
    // 状态栏不再承担导航，不渲染 statusbar-morph / morph-return-chat
    expect(screen.queryByTestId("statusbar-morph")).toBeNull();
    expect(screen.queryByTestId("morph-return-chat")).toBeNull();
  });

});

describe("Composer（重启会话）", () => {
  it("命令窗口开关：点击切换 terminalOpen，开态点亮", async () => {
    setBridge({});
    const s = sessionState();
    useStore.setState({ sessions: { "s-x": s }, sessionOrder: ["s-x"], activeSessionId: "s-x", terminalOpen: false });
    render(<Composer session={s} />);
    const btn = screen.getByTitle(/展开命令窗口/) as HTMLElement;
    expect(btn.className).not.toContain("on");
    fireEvent.click(btn);
    await waitFor(() => expect(useStore.getState().terminalOpen).toBe(true));
    expect((screen.getByTitle(/命令窗口/) as HTMLElement).className).toContain("on");
    fireEvent.click(screen.getByTitle(/隐藏命令窗口/));
    await waitFor(() => expect(useStore.getState().terminalOpen).toBe(false));
  });

  it("会话结束横幅点击重启 → 以 kernelSessionId 恢复", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-new", kernelSessionId: "acp-42" }));
    setBridge({ sessionCreate: create });
    const old = sessionState({
      closed: true,
      meta: {
        sessionId: "s-old",
        kernel: "opencode",
        cwd: "/tmp/proj",
        title: "opencode · proj",
        createdAt: 1,
        lastActiveAt: 1,
        running: false,
        kernelSessionId: "acp-42",
      },
      items: [{ kind: "user", text: "历史消息", ts: 1 }],
    });
    useStore.setState({ sessions: { "s-old": old }, sessionOrder: ["s-old"], activeSessionId: "s-old" });
    render(<Composer session={old} />);
    fireEvent.click(screen.getByRole("button", { name: /重启会话/ }));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        kernel: "opencode",
        cwd: "/tmp/proj",
        resumeKernelSession: "acp-42",
      }),
    );
    await waitFor(() => expect(useStore.getState().sessions["s-new"]).toBeDefined());
    // 本地历史迁移进新会话
    const next = useStore.getState().sessions["s-new"];
    expect(next.items[0]?.text).toBe("历史消息");
    expect(useStore.getState().activeSessionId).toBe("s-new");
    // 旧会话从列表移除
    expect(useStore.getState().sessions["s-old"]).toBeUndefined();
  });
});

describe("历史归档恢复", () => {
  it("openArchive 载入只读转写，恢复按钮以 kernelSessionId 创建会话", async () => {
    const load = vi.fn(async () => ({
      archive: {
        version: 1 as const,
        meta: {
          sessionId: "arch-1",
          kernel: "opencode" as const,
          cwd: "/tmp/proj",
          title: "opencode · proj",
          createdAt: 1,
          lastActiveAt: 1,
          running: false,
          kernelSessionId: "oc-99",
        },
        items: [{ kind: "user" as const, text: "旧消息", ts: 1 }],
        tools: {},
        toolOrder: [],
        plan: [],
        models: [],
        modes: [],
        archivedAt: 2,
      },
    }));
    const create = vi.fn(async () => ({ sessionId: "s-live", kernelSessionId: "oc-99" }));
    const del = vi.fn(async () => ({ ok: true as const }));
    // 恢复归档成功前会先把新会话刷盘（sessionArchive），失败则保留旧档不删 ——
    // 该 mock 必须在，否则会走到「刷盘失败」分支而跳过删除旧档。
    const arch = vi.fn(async () => ({ ok: true as const }));
    setBridge({ sessionArchiveLoad: load, sessionCreate: create, sessionArchiveDelete: del, sessionArchive: arch });

    await useStore.getState().openArchive("arch-1");
    const opened = useStore.getState().sessions["arch-1"];
    expect(opened).toBeDefined();
    expect(opened.meta.archived).toBe(true);
    expect(opened.closed).toBe(true);
    expect(opened.items[0]?.text).toBe("旧消息");
    expect(useStore.getState().activeSessionId).toBe("arch-1");

    await useStore.getState().restartSession("arch-1");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        kernel: "opencode",
        cwd: "/tmp/proj",
        resumeKernelSession: "oc-99",
      }),
    );
    const live = useStore.getState().sessions["s-live"];
    expect(live.items[0]?.text).toBe("旧消息");
    expect(live.meta.archived).toBeUndefined();
    // 恢复成功后清理旧归档
    expect(del).toHaveBeenCalledWith("arch-1");
    expect(useStore.getState().sessions["arch-1"]).toBeUndefined();
  });

  it("PlanCard 在全部完成时默认折叠并隐藏已完成项优先级，点击可展开", () => {
    const completedPlan = [
      { content: "Step 1", status: "completed" as const, priority: "high" as const },
      { content: "Step 2", status: "completed" as const, priority: "medium" as const },
    ];
    const { rerender } = render(<PlanCard plan={completedPlan} />);
    const toggle = screen.getByRole("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Step 1")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Step 1")).toBeTruthy();
    expect(screen.queryByText("高")).toBeNull();

    rerender(
      <PlanCard
        plan={[
          ...completedPlan,
          { content: "Step 3", status: "in_progress", priority: "high" },
        ]}
      />,
    );
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Step 3")).toBeTruthy();
    expect(screen.getByText("高")).toBeTruthy();
  });

  it("StatusBar 在英文界面下翻译内置模式名（如 编码 -> Coding）", () => {
    const s = sessionState({
      modes: [{ id: "coding", name: "编码" }],
      currentMode: "coding",
    });
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "en" },
      },
    });
    render(<StatusBar session={s} />);
    expect(screen.getByText("Coding")).toBeTruthy();
    expect(screen.queryByText("编码")).toBeNull();
  });
});
