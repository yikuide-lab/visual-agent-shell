// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { TopBar, shortPath, displayTitle } from "../src/renderer/components/TopBar";
import {
  applyEvent,
  briefTitle,
  emptySession,
  useStore,
  type SessionState,
} from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { KernelAvailability } from "../src/shared/protocol";

/** 顶栏信息带：目录图标项目卡 / 自动摘要标题 / 会话任务菜单（置顶/重命名/归档/打开/复制）。 */

const KERNELS: KernelAvailability[] = [
  { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
  { kernel: "pi", label: "pi", protocol: "pi-rpc", available: true, defaultCommand: "pi" },
];

const CWD = "/home/user/very/deeply/nested/projects/visual-agent-shell";

function sessionWith(overrides: Partial<SessionState> = {}): SessionState {
  return {
    ...emptySession("s1"),
    meta: {
      ...emptySession("s1").meta,
      kernel: "llm",
      cwd: CWD,
      title: "visual-agent-shell",
      running: true,
      kernelSessionId: "ks-1",
    },
    items: [{ kind: "user", text: "你好", ts: 1 }],
    ...overrides,
  };
}

function seed(bridge: Partial<DesktopBridge> = {}, session: SessionState = sessionWith()): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: DEFAULT_SETTINGS_FOR_TEST,
    kernels: KERNELS,
    sessions: { s1: session },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    archives: [],
    creating: false,
    appNotices: [],
    settingsOpen: false,
    marketOpen: false,
    windowMaximized: false,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("shortPath 纯函数", () => {
  it("短路径原样返回", () => {
    expect(shortPath("/tmp/proj")).toBe("/tmp/proj");
    expect(shortPath("/home/user/visual-agent-shell")).toBe("/home/user/visual-agent-shell");
  });
  it("长路径保头保尾：前缀与后缀来自原路径，总长受控", () => {
    const p = "/home/user/very/deeply/nested/projects/visual-agent-shell";
    const s = shortPath(p, 30);
    expect(s.length).toBeLessThanOrEqual(30);
    expect(s).toContain("…");
    expect(p.startsWith(s.split("…")[0])).toBe(true);
    expect(p.endsWith(s.split("…")[1])).toBe(true);
  });
  it("尾段尽量从 / 边界开始", () => {
    const s = shortPath("/home/user/some/deep/dir/tree/my-project-x", 28);
    expect(s.split("…")[1].startsWith("/")).toBe(true);
  });
});

describe("displayTitle 纯函数", () => {
  it("剥掉历史遗留的「内核 · 」前缀；其余原样", () => {
    expect(displayTitle("llm · proj", "llm")).toBe("proj");
    expect(displayTitle("自定义内核 · proj", "自定义内核")).toBe("proj");
    expect(displayTitle("我的复盘会话", "llm")).toBe("我的复盘会话");
    expect(displayTitle("llmx · proj", "llm")).toBe("llmx · proj"); // 前缀需完整匹配（llmx 不等于 llm）
  });
});

describe("自动标题（store 纯函数）", () => {
  it("briefTitle：压空白并截断", () => {
    expect(briefTitle("  帮我  修复\n登录  bug ")).toBe("帮我 修复 登录 bug");
    expect(briefTitle("一".repeat(30))).toBe(`${"一".repeat(24)}…`);
  });
  it("首条用户消息把占位标题（项目名）替换为问题简述", () => {
    const s = sessionWith();
    const next = applyEvent(s, { type: "user.message", text: "帮我修复登录跳转 bug" } as never);
    expect(next.meta.title).toBe("帮我修复登录跳转 bug");
  });
  it("titlePinned（手动重命名后）不再被自动覆盖", () => {
    const s = sessionWith({ meta: { ...sessionWith().meta, title: "我的复盘", titlePinned: true } });
    const next = applyEvent(s, { type: "user.message", text: "新问题" } as never);
    expect(next.meta.title).toBe("我的复盘");
  });
  it("已有内容标题（非占位）不覆盖", () => {
    const s = sessionWith({ meta: { ...sessionWith().meta, title: "首轮简述" } });
    const next = applyEvent(s, { type: "user.message", text: "第二轮" } as never);
    expect(next.meta.title).toBe("首轮简述");
  });
});

describe("TopBar 单行信息带", () => {
  it("状态与沙箱仅图标表达（tip 承载文字），标题无内核前缀", () => {
    seed();
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    const pill = document.querySelector(".topbar-status-pill") as HTMLElement;
    expect(pill).toBeTruthy();
    expect((pill.textContent ?? "").trim()).toBe(""); // 无文字
    expect(pill.getAttribute("title")).toContain("空闲");
    const badge = document.querySelector(".topbar-badge-icon") as HTMLElement;
    expect((badge.textContent ?? "").trim()).toBe(""); // 无「沙箱」文字
    expect(badge.getAttribute("title")).toContain("沙箱");
    expect(screen.getByText("visual-agent-shell", { selector: ".topbar-title" })).toBeTruthy();
  });

  it("目录图标悬浮出项目卡：分支 + 最近活动 + 活动统计", async () => {
    seed({ projectGitInfo: vi.fn(async () => ({ ok: true, branch: "feat/topbar", root: "/repo" })) });
    useStore.setState({
      archives: [
        {
          sessionId: "a1", kernel: "llm" as never, cwd: CWD, title: "旧归档",
          createdAt: 1, lastActiveAt: 2, archivedAt: 2, itemCount: 3,
        },
      ],
    });
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    fireEvent.mouseEnter(screen.getByTitle(/项目：/));
    await waitFor(() => expect(document.querySelector(".proj-card")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("feat/topbar")).toBeTruthy());
    expect(screen.getByText(/1 个会话 · 1 归档 · 1 条消息/)).toBeTruthy();
    expect(screen.getByText("最近活动")).toBeTruthy();
    // 路径在卡内（保头保尾），完整路径在 tip
    const path = document.querySelector(".proj-card-path") as HTMLElement;
    expect(path.getAttribute("title")).toBe(CWD);
  });

  it("项目卡：非 git 仓库 / preload 旧版缺 projectGitInfo 的兜底", async () => {
    seed(); // bridge 无 projectGitInfo
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    fireEvent.mouseEnter(screen.getByTitle(/项目：/));
    await waitFor(() => expect(screen.getByText("非 git 仓库")).toBeTruthy());
  });

  it("任务菜单：置顶 / 归档 / 文件浏览器 / Shell / 复制路径", async () => {
    const updateSettings = vi.fn(async (patch: Record<string, unknown>) => {
      useStore.setState((s) => ({ settings: { ...s.settings!, ...patch } as never }));
      return useStore.getState().settings;
    });
    const closeSession = vi.fn(async () => {});
    const openExternal = vi.fn(async () => ({ ok: true }));
    const openPath = vi.fn(async () => ({ ok: true }));
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    seed(
      {
        shellOpenExternal: openExternal,
        shellOpenPath: openPath,
      },
      sessionWith(),
    );
    useStore.setState({ updateSettings, closeSession } as never);
    render(<TopBar session={useStore.getState().sessions["s1"]} />);

    fireEvent.click(screen.getByTitle("会话任务菜单"));
    expect(screen.getByText("置顶会话")).toBeTruthy();
    // 置顶 → settings.pinnedSessions
    fireEvent.click(screen.getByText("置顶会话"));
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ pinnedSessions: ["s1"] })),
    );
    // 归档 → closeSession（有防误关确认，需确认后才执行）
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByTitle("会话任务菜单"));
    fireEvent.click(screen.getByText("归档会话"));
    await waitFor(() => expect(closeSession).toHaveBeenCalledWith("s1"));
    expect(confirmSpy).toHaveBeenCalled();
    // 文件浏览器 / Shell
    fireEvent.click(screen.getByTitle("会话任务菜单"));
    fireEvent.click(screen.getByText("在文件浏览器中打开"));
    await waitFor(() => expect(openPath).toHaveBeenCalledWith({ path: CWD }));
    fireEvent.click(screen.getByTitle("会话任务菜单"));
    fireEvent.click(screen.getByText("在 Shell 中打开"));
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith({ cwd: CWD }));
    // 复制路径
    fireEvent.click(screen.getByTitle("会话任务菜单"));
    fireEvent.click(screen.getByText("复制路径"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(CWD));
  });

  it("重命名：菜单进入编辑态，Enter 提交改名并置 titlePinned", async () => {
    seed();
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    fireEvent.click(screen.getByTitle("会话任务菜单"));
    fireEvent.click(screen.getByText("重命名会话"));
    const input = document.querySelector(".topbar-title-input") as HTMLInputElement;
    expect(input).toBeTruthy();
    fireEvent.change(input, { target: { value: "顶栏改造复盘" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const s = useStore.getState().sessions["s1"];
    expect(s.meta.title).toBe("顶栏改造复盘");
    expect(s.meta.titlePinned).toBe(true);
  });

  it("置顶后标题带 Pin 标记；菜单项变为「取消置顶」", async () => {
    seed();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, pinnedSessions: ["s1"] },
    });
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    expect(document.querySelector(".topbar-pin-mark")).toBeTruthy();
    fireEvent.click(screen.getByTitle("会话任务菜单"));
    expect(screen.getByText("取消置顶")).toBeTruthy();
  });

  it("状态 tip 反映运行中与待授权数量", () => {
    seed({}, sessionWith({ busy: true, permissions: [{ id: "p1" }] as never }));
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    expect(document.querySelector(".topbar-status-pill")?.getAttribute("title")).toBe(
      "状态：运行中 · 1 个待授权",
    );
  });

  it("面板切换菜单：勾选态 + 点击开关命令窗口/文件面板", async () => {
    seed();
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    fireEvent.click(screen.getByTitle("切换面板"));
    // 未打开时无勾选；点击「命令窗口」→ terminalOpen
    const item = screen.getByText("命令窗口", { selector: ".sg-dd-text" });
    expect(item.closest("button")?.className).not.toContain("cur");
    fireEvent.click(item);
    await waitFor(() => expect(useStore.getState().terminalOpen).toBe(true));
    // 菜单按钮点亮；重开菜单该项带勾
    expect(document.querySelector(".topbar-actions .topbar-icon-btn")?.className).toContain("on");
    fireEvent.click(screen.getByTitle("切换面板"));
    expect(screen.getByText("命令窗口", { selector: ".sg-dd-text" }).closest("button")?.className).toContain("cur");
    // 关掉
    fireEvent.click(screen.getByText("命令窗口", { selector: ".sg-dd-text" }));
    await waitFor(() => expect(useStore.getState().terminalOpen).toBe(false));
  });

  it("最大化按钮：调 IPC 并随返回状态切换图标 title", async () => {
    const toggle = vi.fn(async () => ({ maximized: true }));
    seed({ windowToggleMaximize: toggle });
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    expect(screen.getByTitle("最大化窗口")).toBeTruthy();
    fireEvent.click(screen.getByTitle("最大化窗口"));
    await waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useStore.getState().windowMaximized).toBe(true));
    // 状态翻转后按钮变为「还原窗口」
    await waitFor(() => expect(screen.getByTitle("还原窗口")).toBeTruthy());
  });

  it("会话菜单触发 Markdown 导出", async () => {
    const exportActiveSession = vi.fn();
    seed();
    useStore.setState({ exportActiveSession } as never);
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    fireEvent.click(screen.getByTitle("会话任务菜单"));
    fireEvent.click(screen.getByText("分享 / 导出会话为 Markdown"));
    await waitFor(() => expect(exportActiveSession).toHaveBeenCalledTimes(1));
  });

  it("会话菜单触发 HTML 导出", async () => {
    const exportActiveSessionHtml = vi.fn(async () => undefined);
    seed();
    useStore.setState({ exportActiveSessionHtml } as never);
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    fireEvent.click(screen.getByTitle("会话任务菜单"));
    fireEvent.click(screen.getByText("分享 / 导出会话为 HTML"));
    await waitFor(() => expect(exportActiveSessionHtml).toHaveBeenCalledTimes(1));
  });

  it("无会话态保留最大化按钮（面板/分享依赖会话不出现）", async () => {
    const toggle = vi.fn(async () => ({ maximized: true }));
    seed({ windowToggleMaximize: toggle });
    render(<TopBar session={undefined} />);
    fireEvent.click(screen.getByTitle("最大化窗口"));
    await waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));
    expect(screen.queryByTitle("切换面板")).toBeNull();
    expect(screen.queryByTitle(/分享 \/ 导出会话/)).toBeNull();
  });

  it("TopBar 收敛语言入口并保留 VAS Agent 面板菜单入口", async () => {
    const toggleVasAgent = vi.fn();
    seed();
    useStore.setState({ toggleVasAgent, vasAgentOpen: false } as never);
    render(<TopBar session={useStore.getState().sessions["s1"]} />);
    // 1. 语言切换已收敛至设置与欢迎页，顶栏不再渲染重复按钮
    expect(screen.queryByTitle("显示语言")).toBeNull();

    // 2. 面板切换含 VAS Agent
    fireEvent.click(screen.getByTitle("切换面板"));
    fireEvent.click(screen.getByText("VAS Agent（壳层助手）"));
    expect(toggleVasAgent).toHaveBeenCalledTimes(1);
  });

  it("非聊天视图激活时 TopBar 显示当前页面名称而非聊天会话标题", () => {
    seed();
    useStore.setState({ workflowOpen: true, settingsOpen: false, dashboardOpen: false, kernelHubOpen: false });
    const { rerender } = render(<TopBar session={useStore.getState().sessions["s1"]} />);
    expect(screen.getByText("工作流", { selector: ".topbar-title" })).toBeTruthy();

    useStore.setState({ workflowOpen: false, settingsOpen: true });
    rerender(<TopBar session={useStore.getState().sessions["s1"]} />);
    expect(screen.getByText("设置", { selector: ".topbar-title" })).toBeTruthy();

    useStore.setState({ settingsOpen: false });
    rerender(<TopBar session={useStore.getState().sessions["s1"]} />);
    expect(screen.getByText("visual-agent-shell", { selector: ".topbar-title" })).toBeTruthy();
  });
});
