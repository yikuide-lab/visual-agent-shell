// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore, emptySession } from "../src/renderer/store";
import { ToolTimeline } from "../src/renderer/components/ToolTimeline";
import { KernelChips } from "../src/renderer/components/KernelChips";
import { SessionStarter } from "../src/renderer/components/SessionStarter";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ToolCallState } from "../src/shared/protocol";

/** 侧栏工具条 / 内核胶囊 / 工具时间线封顶。 */

function seed(bridge: Partial<DesktopBridge>, kernel = "llm"): void {
  const s1 = emptySession("s1");
  s1.meta = { ...s1.meta, kernel: kernel as never, cwd: "/tmp/proj", title: `${kernel} · proj` };
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }] },
    kernels: [
      { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
      { kernel: "pi", label: "Pi", protocol: "pi-rpc", available: true, defaultCommand: "pi" },
      { kernel: "claude", label: "Claude", protocol: "claude-stream", available: false, defaultCommand: "claude", hint: "npm i -g @anthropic-ai/claude-code" },
    ],
    sessions: { s1 },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    dashboardOpen: false,
    marketOpen: false,
    workflowOpen: false,
    sidebarCollapsed: false,
    settingsOpen: false,
    surfaceRegion: "full",
    terminalOpen: false,
    paletteOpen: false,
    terminals: {},
    creating: false,
    appNotices: [],
  });
}

beforeEach(() => {
  useStore.setState({ draftKernel: null, draftLlmModel: "" });
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  window.localStorage.removeItem("vas.panelWidth.sidebar");
});

describe("侧栏卷起", () => {
  it("可卷起侧栏以最大化右侧内容，并可再展开", () => {
    seed({});
    useStore.setState({ sidebarCollapsed: false });
    render(<App />);
    const sidebar = screen.getByTestId("app-sidebar");
    const rail = screen.getByTestId("nav-rail");
    // 全壳仅 NavRail 保留一枚品牌 Logo，侧栏不再重复放第二个 Logo
    expect(document.querySelectorAll(".nav-rail-brand img").length).toBe(1);
    expect(sidebar.querySelector(".brand-mark")).toBeNull();
    expect(sidebar.className).not.toMatch(/is-collapsed/);
    expect(sidebar.getAttribute("aria-expanded")).toBe("true");
    expect(sidebar.contains(screen.getByTestId("sidebar-collapse-toggle"))).toBe(true);
    fireEvent.click(screen.getByTestId("sidebar-collapse-toggle"));
    expect(useStore.getState().sidebarCollapsed).toBe(true);
    expect(sidebar.className).toMatch(/is-collapsed/);
    expect(sidebar.getAttribute("aria-expanded")).toBe("false");
    // 卷起后展开按钮挪入 NavRail，不留第二个空窄栏
    expect(rail.contains(screen.getByTestId("sidebar-collapse-toggle"))).toBe(true);
    // 卷起后主内容区仍在，侧栏宽度收窄
    expect(document.querySelector(".main-col")).toBeTruthy();
    fireEvent.click(screen.getByTestId("sidebar-collapse-toggle"));
    expect(useStore.getState().sidebarCollapsed).toBe(false);
    expect(sidebar.getAttribute("aria-expanded")).toBe("true");
    expect(sidebar.contains(screen.getByTestId("sidebar-collapse-toggle"))).toBe(true);
  });
});

describe("侧栏底栏文案", () => {
  it("工作流与驾驶舱横排，英文标签完整且按钮有足够高度", () => {
    seed({});
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }],
        ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "en" },
      },
    });
    render(<App />);
    const nav = screen.getByTestId("sidebar-nav");
    expect(nav.querySelector(".sidebar-footer-stack")).toBeNull();
    expect(nav.getAttribute("data-footer-mode")).toBe("labeled");
    const workflow = screen.getByTestId("sidebar-footer-workflow");
    const dashboard = screen.getByTestId("sidebar-footer-dashboard");
    expect(workflow.parentElement).toBe(nav);
    expect(dashboard.parentElement).toBe(nav);
    expect(workflow.textContent).toMatch(/Workflow/);
    expect(dashboard.textContent).toMatch(/Dashboard/);
    expect(screen.getByTestId("sidebar-footer-settings")).toBeTruthy();
  });

  it("侧栏拖窄时底栏只显示 icon，不渲染文案", () => {
    window.localStorage.setItem("vas.panelWidth.sidebar", "200");
    seed({});
    render(<App />);
    const nav = screen.getByTestId("sidebar-nav");
    expect(nav.getAttribute("data-footer-mode")).toBe("icon");
    expect(nav.className).toMatch(/is-icon-only/);
    const workflow = screen.getByTestId("sidebar-footer-workflow");
    expect(workflow.querySelector(".sidebar-footer-label")).toBeNull();
    expect(workflow.textContent?.trim()).toBe("");
    expect(workflow.getAttribute("aria-label")).toBeTruthy();
  });
});

describe("侧栏顶部工具条", () => {
  it("两个动作按钮渲染：新建 / 搜索（自动化已移入驾驶舱）", () => {
    seed({});
    render(<App />);
    expect(screen.getByTitle(/新建会话 \((⌘|Ctrl\+)N\)/)).toBeTruthy();
    expect(screen.getByTitle(/搜索：全局命令面板/)).toBeTruthy();
    // 自动化按钮不再出现在侧栏
    expect(screen.queryByTitle(/自动化：为当前会话启动工作流/)).toBeNull();
  });

  it("搜索按钮打开全局命令面板（paletteOpen 提升 store）", async () => {
    seed({});
    render(<App />);
    fireEvent.click(screen.getByTitle(/搜索：全局命令面板/));
    await waitFor(() => {
      expect(useStore.getState().paletteOpen).toBe(true);
      expect(screen.getByPlaceholderText(/搜索 Agents \/ Files/)).toBeTruthy();
    });
  });

  it("无活动会话时工作流选择器请求给出提示且不发请求", async () => {
    seed({});
    useStore.setState({ activeSessionId: null, sessions: {}, sessionOrder: [] });
    render(<App />);
    useStore.getState().requestWorkflowPicker();
    await waitFor(() => expect(useStore.getState().appNotices.length).toBeGreaterThan(0));
    expect(useStore.getState().workflowPickerRequest).toBe(0);
  });

  it("工作流内核会话：选择器请求打开 Composer 工作流弹层（/workflow 通路保留）", async () => {
    seed(
      {
        fsList: vi.fn(async () => ({
          entries: [{ name: "deploy.yaml", type: "file" }],
        })),
      },
      "workflow",
    );
    render(<App />);
    useStore.getState().requestWorkflowPicker();
    await waitFor(() => expect(useStore.getState().workflowPickerRequest).toBe(1));
    await waitFor(() => expect(screen.getByText("启动目标（二选一）")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("deploy")).toBeTruthy());
  });
});

describe("会话启动器三合一", () => {
  it("新建按钮与项目胶囊及形态模板一并展示（D1-C：内核/模型胶囊收敛至 Welcome 与 Composer seat）", () => {
    seed({}, "pi");
    render(<App />);
    expect(screen.getByTitle(/新建会话 \((⌘|Ctrl\+)N\)/)).toBeTruthy();
    expect(screen.getByTestId("starter-compose")).toBeTruthy();
    expect(document.querySelectorAll(".starter-param-row .starter-capsule").length).toBe(1);
    expect(screen.getByTestId("starter-morph-summon")).toBeTruthy();
  });

  it("形态模板菜单首次打开时才加载工作流列表", async () => {
    const workflowScopedList = vi.fn(async () => ({ workflows: [] }));
    seed({ workflowScopedList });
    render(
      <SessionStarter
        effectiveKernel="llm"
        onKernelChange={vi.fn()}
        onStart={vi.fn()}
        creating={false}
        availableKernels={[{ kernel: "llm", label: "直连模型", available: true }]}
      />,
    );
    expect(workflowScopedList).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("starter-morph-summon"));
    await waitFor(() => expect(workflowScopedList).toHaveBeenCalledWith({ cwd: "/tmp/proj" }));
  });

  it("项目胶囊：下拉列出项目，选择写入 activeProjectPath（显式选中指针）", async () => {
    seed({
      settingsSet: vi.fn(async (patch: Record<string, unknown>) => ({
        ...(useStore.getState().settings as object),
        ...patch,
      })),
    });
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        recentProjects: [
          { path: "/tmp/proj", lastOpenedAt: 2 },
          { path: "/tmp/other", lastOpenedAt: 1 },
        ],
      },
    });
    render(<App />);
    // 打开项目菜单
    fireEvent.click(document.querySelector(".starter-param-row .starter-capsule") as HTMLElement);
    await waitFor(() => expect(screen.getByText("项目目录")).toBeTruthy());
    fireEvent.click(screen.getAllByTitle("/tmp/other").find((el) => el.closest(".starter-menu")) as HTMLElement);
    await waitFor(() =>
      expect(useStore.getState().settings?.activeProjectPath).toBe("/tmp/other"),
    );
    // 选中态跟随显式指针（而非数组首位）
    expect(document.querySelector(".starter-capsule")?.title).toBe("/tmp/other");
  });

  it("项目胶囊：失效目录标记「目录已丢失」并禁用，可从列表移除（同时清除活动指针）", async () => {
    const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
      const cur = useStore.getState().settings as unknown as Record<string, unknown>;
      const next = { ...cur, ...patch };
      if (patch.activeProjectPath === "") delete next.activeProjectPath;
      useStore.setState({ settings: next as never });
      return next;
    });
    seed({
      settingsSet,
      projectGitInfo: vi.fn(async ({ cwd }: { cwd: string }) =>
        cwd === "/tmp/gone" ? { ok: false, error: "目录不存在" } : { ok: true }),
    });
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        recentProjects: [
          { path: "/tmp/proj", lastOpenedAt: 2 },
          { path: "/tmp/gone", lastOpenedAt: 1 },
        ],
        activeProjectPath: "/tmp/gone",
      },
    });
    render(<App />);
    fireEvent.click(document.querySelector(".starter-param-row .starter-capsule") as HTMLElement);
    // 校验完成后失效项标记 + 禁用
    const item = (await screen.findByTitle(/\/tmp\/gone（目录已丢失）/)) as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    fireEvent.click(document.querySelector(".starter-menu .starter-menu-remove") as HTMLElement);
    await waitFor(() => {
      const s = useStore.getState().settings;
      expect(s?.recentProjects.map((p) => p.path)).toEqual(["/tmp/proj"]);
      expect(s?.activeProjectPath).toBeUndefined();
    });
  });
});

describe("项目/会话切换联动（TopBar 与 starter 胶囊随之改变）", () => {
  function liveIn(id: string, cwd: string, lastActiveAt: number, kernel = "pi"): never {
    const s = emptySession(id);
    s.meta = { ...s.meta, kernel: kernel as never, cwd, title: id, lastActiveAt };
    // 非空对话（空对话关闭免确认、不归档）
    s.items = [{ kind: "user", text: "hi", ts: 1 }];
    return s as never;
  }

  function linkedSeed(): void {
    const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
      const cur = useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST;
      const next = { ...cur, ...patch } as never;
      useStore.setState({ settings: next });
      return next;
    });
    seed({ settingsSet });
    useStore.setState({
      bridge: { ...({} as DesktopBridge), settingsSet } as DesktopBridge,
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        recentProjects: [
          { path: "/tmp/proj-a", lastOpenedAt: 1 },
          { path: "/tmp/proj-b", lastOpenedAt: 2 },
          { path: "/tmp/proj-empty", lastOpenedAt: 3 },
        ],
        activeProjectPath: "/tmp/proj-a",
      },
      kernels: [
        { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
        { kernel: "pi", label: "Pi", protocol: "pi-rpc", available: true, defaultCommand: "pi" },
        { kernel: "qwen", label: "Qwen", protocol: "qwen-rpc", available: true, defaultCommand: "qwen" },
        { kernel: "claude", label: "Claude", protocol: "claude-stream", available: false, defaultCommand: "claude", hint: "npm i -g @anthropic-ai/claude-code" },
      ],
      sessions: {
        s1: liveIn("s1", "/tmp/proj-a", 5),
        s2: liveIn("s2", "/tmp/proj-b", 9, "qwen"),
        s3: liveIn("s3", "/tmp/proj-b", 20),
      },
      sessionOrder: ["s1", "s2", "s3"],
      activeSessionId: "s1",
    });
  }

  it("切换会话 → 项目指针跟随（starter 项目胶囊随之改变）", async () => {
    linkedSeed();
    render(<App />);
    expect(document.querySelector(".starter-capsule")?.title).toBe("/tmp/proj-a");
    // 侧栏会话行点击 s2（proj-b）
    fireEvent.click(screen.getByText("s2"));
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("s2"));
    await waitFor(() =>
      expect(useStore.getState().settings?.activeProjectPath).toBe("/tmp/proj-b"),
    );
    await waitFor(() => expect(document.querySelector(".starter-capsule")?.title).toBe("/tmp/proj-b"));
  });

  it("切换项目 → 激活该项目最近活跃的会话（TopBar 跟随）", async () => {
    linkedSeed();
    render(<App />);
    const cardB = [...document.querySelectorAll(".project-card")].find((c) =>
      (c.textContent ?? "").includes("proj-b"),
    ) as HTMLElement;
    fireEvent.click(cardB);
    // proj-b 有 s2/s3：激活 lastActiveAt 最新的 s3
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("s3"));
    await waitFor(() => expect(useStore.getState().settings?.activeProjectPath).toBe("/tmp/proj-b"));
  });

  it("项目卡支持 Enter/Space 切换，内部按钮不冒泡激活卡片", async () => {
    linkedSeed();
    render(<App />);
    const cardA = document.querySelector('.project-card[title="/tmp/proj-a"]') as HTMLElement;
    const cardB = document.querySelector('.project-card[title="/tmp/proj-b"]') as HTMLElement;
    expect(cardB.getAttribute("role")).toBe("button");
    expect(cardB.tabIndex).toBe(0);
    cardB.focus();
    fireEvent.keyDown(cardB, { key: "Enter" });
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("s3"));
    cardA.focus();
    fireEvent.keyDown(cardA, { key: " " });
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("s1"));
    fireEvent.keyDown(cardB.querySelector(".project-card-pin") as HTMLElement, { key: "Enter" });
    fireEvent.click(cardB.querySelector(".project-card-pin") as HTMLElement);
    expect(useStore.getState().activeSessionId).toBe("s1");
  });

  it("切换到无会话项目 → 取消选中（TopBar 回占位态）", async () => {
    linkedSeed();
    render(<App />);
    const cardE = [...document.querySelectorAll(".project-card")].find((c) =>
      (c.textContent ?? "").includes("proj-empty"),
    ) as HTMLElement;
    fireEvent.click(cardE);
    await waitFor(() => expect(useStore.getState().activeSessionId).toBeNull());
    expect(document.querySelector(".topbar .topbar-title")?.textContent).toBe(
      "Visual Agent Shell",
    );
    // 项目指针仍指向新项目（starter 就绪在该项目新建）
    await waitFor(() =>
      expect(useStore.getState().settings?.activeProjectPath).toBe("/tmp/proj-empty"),
    );
  });

  it("驾驶舱左侧停靠时点击当前项目 → 收起驾驶舱并落在该项目最近会话", async () => {
    linkedSeed();
    useStore.setState({ dashboardOpen: true });
    render(<App />);
    fireEvent.click(await screen.findByTestId("surface-region-left"));
    const cardA = [...document.querySelectorAll(".project-card")].find((c) =>
      (c.textContent ?? "").includes("proj-a"),
    ) as HTMLElement;
    fireEvent.click(cardA);
    // 当前项目（proj-a）有点击响应：不再是空操作，视图收起、落在 s1
    await waitFor(() => expect(useStore.getState().dashboardOpen).toBe(false));
    expect(useStore.getState().activeSessionId).toBe("s1");
    expect(useStore.getState().settings?.activeProjectPath).toBe("/tmp/proj-a");
  });

  it("工作流/内核中心打开时隐藏侧栏；关闭后按会话条件恢复", async () => {
    linkedSeed();
    const { container, rerender } = render(<App />);
    expect(screen.getByTestId("app-sidebar")).toBeTruthy();

    useStore.getState().toggleWorkflow();
    rerender(<App />);
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeNull();
    expect(useStore.getState().sidebarCollapsed).toBe(false);

    useStore.getState().toggleWorkflow();
    rerender(<App />);
    expect(screen.getByTestId("app-sidebar")).toBeTruthy();

    useStore.setState({ kernelHubOpen: true });
    rerender(<App />);
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeNull();

    useStore.setState({ kernelHubOpen: false });
    rerender(<App />);
    expect(screen.getByTestId("app-sidebar")).toBeTruthy();
    expect(useStore.getState().sidebarCollapsed).toBe(false);
  });

  it("会话行 × 关闭需确认：取消则保留，确认后归档并关闭", async () => {
    linkedSeed();
    const sessionArchive = vi.fn(async () => ({}));
    const sessionClose = vi.fn(async () => ({}));
    const sessionArchives = vi.fn(async () => ({ archives: [] }));
    useStore.setState({
      bridge: { ...useStore.getState().bridge, sessionArchive, sessionClose, sessionArchives } as DesktopBridge,
    });
    render(<App />);
    const row = Array.from(document.querySelectorAll(".session-item")).find((el) =>
      el.textContent?.includes("s2"),
    ) as HTMLElement;
    expect(row).toBeTruthy();
    const btn = row.querySelector(".session-close") as HTMLElement;
    // 取消确认（主题一致 ConfirmHost 弹窗）：会话保留，主进程不收到关闭
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId("vas-confirm-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("vas-confirm-cancel"));
    await waitFor(() => expect(screen.queryByTestId("vas-confirm-dialog")).toBeNull());
    expect(sessionClose).not.toHaveBeenCalled();
    expect(useStore.getState().sessions.s2).toBeTruthy();
    // 确认：归档 + 关闭 + 移出列表
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId("vas-confirm-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("vas-confirm-ok"));
    await waitFor(() => expect(sessionClose).toHaveBeenCalledWith("s2"));
    await waitFor(() => expect(useStore.getState().sessions.s2).toBeUndefined());
  });

  it("空对话 × 关闭免确认且不归档（直接放弃）", async () => {
    linkedSeed();
    // 造一个从未发言的空会话
    const empty = emptySession("s-empty");
    empty.meta = { ...empty.meta, kernel: "pi", cwd: "/tmp/proj-a", title: "s-empty", lastActiveAt: 30 };
    useStore.setState((state) => ({
      sessions: { ...state.sessions, "s-empty": empty },
      sessionOrder: [...state.sessionOrder, "s-empty"],
    }));
    const sessionArchive = vi.fn(async () => ({}));
    const sessionClose = vi.fn(async () => ({}));
    useStore.setState({
      bridge: { ...useStore.getState().bridge, sessionArchive, sessionClose } as DesktopBridge,
    });
    render(<App />);
    const row = document.querySelector(".session-item .session-title")?.textContent?.includes("s-empty")
      ? (Array.from(document.querySelectorAll(".session-item")).find((el) =>
          el.textContent?.includes("s-empty"),
        ) as HTMLElement)
      : null;
    expect(row).toBeTruthy();
    const btn = row!.querySelector(".session-close") as HTMLElement;
    const confirmSpy = vi.spyOn(window, "confirm");
    fireEvent.click(btn);
    // 免确认、不归档，直接关闭移除
    expect(confirmSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(sessionClose).toHaveBeenCalledWith("s-empty"));
    expect(sessionArchive).not.toHaveBeenCalled();
    await waitFor(() => expect(useStore.getState().sessions["s-empty"]).toBeUndefined());
  });

  it("「会话与历史」标题行刷新按钮 → 手动重新拉取归档列表", async () => {
    linkedSeed();
    const sessionArchives = vi.fn(async () => ({ archives: [] as never[] }));
    useStore.setState({
      bridge: { ...useStore.getState().bridge, sessionArchives } as DesktopBridge,
    });
    render(<App />);
    const btn = document.querySelector(".sg-refresh") as HTMLElement;
    expect(btn).toBeTruthy();
    expect(sessionArchives).not.toHaveBeenCalled();
    fireEvent.click(btn);
    await waitFor(() => expect(sessionArchives).toHaveBeenCalled());
  });

  it("starter 内核跟随活动会话（手动选择优先）", async () => {
    linkedSeed();
    render(<App />);
    // s1 内核 pi → 新建按钮 title 含 Pi
    expect((screen.getByTitle(/新建会话 \((⌘|Ctrl\+)N\)/) as HTMLElement).title).toContain("Pi");
    // 切到 qwen 内核的 s2 → 跟随为 Qwen
    fireEvent.click(screen.getByText("s2"));
    await waitFor(() =>
      expect((screen.getByTitle(/新建会话 \((⌘|Ctrl\+)N\)/) as HTMLElement).title).toContain("Qwen"),
    );
  });

  it("⌘N 快捷新建尊重项目指针（activeProjectPath 优先于列表第一个）", async () => {
    linkedSeed();
    const create = vi.fn(async () => ({ sessionId: "s-new" }));
    useStore.setState({
      bridge: { ...({} as DesktopBridge), sessionCreate: create } as DesktopBridge,
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        activeProjectPath: "/tmp/proj-b",
        recentProjects: [
          { path: "/tmp/proj-a", lastOpenedAt: 1 },
          { path: "/tmp/proj-b", lastOpenedAt: 2 },
        ],
      },
    });
    await useStore.getState().newSessionQuick();
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/tmp/proj-b" })),
    );
  });
});

describe("内核胶囊行", () => {
  it("可用内核直接平铺展示，点击选择；未安装项点击显示安装提示", async () => {
    const onChange = vi.fn();
    // 显式固定内核清单（用例自身的数据前提，不依赖其它用例留下的 store 状态）
    useStore.setState({
      kernels: [
        { kernel: "qwen", label: "Qwen", protocol: "qwen-rpc", available: true, defaultCommand: "qwen" },
        { kernel: "pi", label: "Pi", protocol: "pi-rpc", available: true, defaultCommand: "pi" },
        { kernel: "claude", label: "Claude", protocol: "claude-stream", available: false, defaultCommand: "claude", hint: "npm i -g @anthropic-ai/claude-code" },
      ],
    });
    const { rerender } = render(<KernelChips value={"pi" as never} onChange={onChange} />);
    const pills = Array.from(document.querySelectorAll(".kernel-pill")) as HTMLButtonElement[];
    expect(pills.length).toBe(3); // qwen + pi 可用，claude 未安装（mock 等内置核不平铺）
    expect(document.querySelector(".kernel-pill.selected")?.textContent).toContain("Pi");
    const claude = pills.find((p) => p.textContent?.includes("Claude")) as HTMLButtonElement;
    expect(claude.disabled).toBe(false);
    expect(claude.title).toContain("npm install -g");
    fireEvent.click(claude);
    expect(onChange).not.toHaveBeenCalledWith("claude");
    expect(screen.getByTestId("kernel-install-hint").textContent).toContain("npm install -g");
    fireEvent.click(screen.getByText("Qwen"));
    expect(onChange).toHaveBeenCalledWith("qwen");
    rerender(<KernelChips value={"qwen" as never} onChange={onChange} />);
    await waitFor(() =>
      expect(document.querySelector(".kernel-pill.selected")?.textContent).toContain("Qwen"),
    );
  });
});

describe("ToolTimeline 封顶", () => {
  it("60 个工具只渲染最近 40 个 chip + 「+20」折叠标记", () => {
    const s = emptySession("s-tl");
    for (let i = 0; i < 60; i++) {
      const t: ToolCallState = {
        id: `t-${i}`,
        title: `工具 ${i}`,
        kind: "edit",
        status: "completed",
        startedAt: i,
        updatedAt: i,
        content: [],
      };
      s.tools[t.id] = t;
      s.toolOrder.push(t.id);
    }
    const { container } = render(<ToolTimeline session={s} />);
    const chips = container.querySelectorAll(".timeline-chip");
    expect(chips.length).toBe(41); // +20 折叠标记 + 40 个
    expect(container.querySelector(".timeline-chip.s-more")?.textContent).toBe("+20");
    expect(container.textContent).toContain("工具 59");
    expect(container.textContent).not.toContain("工具 19"); // 更早的已折叠
  });
});
