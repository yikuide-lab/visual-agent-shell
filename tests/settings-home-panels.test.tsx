// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { SettingsModal } from "../src/renderer/components/SettingsModal";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";
import type { DesktopBridge } from "../src/shared/bridge";

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: {
      ...({} as DesktopBridge),
      workflowTemplatesList: async () => ({ templates: [] }),
      workflowSettingsGet: async () => defaultWorkflowSettings(),
      workflowModelRoutes: async () => ({ routes: [] }),
      awfNode: async () => ({
        enabled: false,
        online: false,
        name: "VAS 本机",
        capabilities: ["task", "coding"],
        concurrency: 1,
        advertisePalette: true,
      }),
      automationWorkflows: async () => ({ names: [] }),
      kernelList: async () => [],
      awfProxy: async () => ({ ok: false, error: "offline" }),
      ...bridge,
    } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    dashboardOpen: false,
    marketOpen: false,
    workflowOpen: false,
    workflowStudioPage: "studio",
    settingsOpen: false,
    terminalOpen: false,
    paletteOpen: false,
    terminals: {},
    creating: false,
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.removeItem("vas.settingsNavCollapsed");
  localStorage.removeItem("vas.settingsMaximized");
});

afterEach(() => {
  cleanup();
  useStore.setState({
    workflowOpen: false,
    workflowStudioPage: "studio",
    marketOpen: false,
    settingsOpen: false,
    dashboardOpen: false,
    kernelHubOpen: false,
    workflowDesignerOpen: false,
    workflowDesignFocus: null,
  });
});

describe("设置项迁入主面板", () => {
  it("设置导航不再包含「工作流」与「AWF」", () => {
    seed();
    useStore.setState({ settingsOpen: true });
    render(<SettingsModal />);
    const labels = [...document.querySelectorAll(".settings-nav-item")].map((n) => (n.textContent ?? "").trim());
    expect(labels).not.toContain("工作流");
    expect(labels).not.toContain("AWF");
    expect(labels).toContain("中心");
    expect(labels).toContain("界面");
    expect(labels).toContain("外观");
    expect(labels).toContain("模块");
    expect(labels).toContain("插件");
  });

  it("设置「中心」提供工作流中心 / 内核中心入口，点击后打开主列并关闭设置", () => {
    seed();
    useStore.setState({
      settingsOpen: true,
      workflowOpen: false,
      kernelHubOpen: false,
        activeSessionId: null,
    });
    const view = render(<SettingsModal />);
    fireEvent.click(document.querySelector('[data-section="centers"]') as HTMLElement);
    expect(screen.getByTestId("settings-centers")).toBeTruthy();
    expect(screen.queryByTestId("settings-interface")).toBeNull();
    expect(screen.queryByTestId("settings-features")).toBeNull();

    fireEvent.click(screen.getByTestId("settings-open-workflow-center"));
    expect(useStore.getState().settingsOpen).toBe(false);
    expect(useStore.getState().workflowOpen).toBe(true);
    expect(useStore.getState().workflowStudioPage).toBe("studio");
    expect(useStore.getState().kernelHubOpen).toBe(false);

    useStore.setState({ settingsOpen: true, workflowOpen: false });
    view.rerender(<SettingsModal />);
    fireEvent.click(document.querySelector('[data-section="centers"]') as HTMLElement);
    fireEvent.click(screen.getByTestId("settings-open-kernel-center"));
    expect(useStore.getState().settingsOpen).toBe(false);
    expect(useStore.getState().kernelHubOpen).toBe(true);
    expect(useStore.getState().kernelHubPage).toBe("overview");
    expect(useStore.getState().workflowOpen).toBe(false);
  });

  it("Esc 关闭设置弹层（中心入口已改为打开主列，不再嵌套）", () => {
    seed();
    useStore.setState({ settingsOpen: true });
    render(<SettingsModal />);
    fireEvent.click(document.querySelector('[data-section="centers"]') as HTMLElement);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useStore.getState().settingsOpen).toBe(false);
  });

  it("设置「界面」仅含展示偏好；「模块」含套餐选路等功能开关", () => {
    seed();
    useStore.setState({ settingsOpen: true });
    render(<SettingsModal />);
    fireEvent.click(document.querySelector('[data-section="general"]') as HTMLElement);
    expect(screen.getByTestId("settings-interface")).toBeTruthy();
    expect(screen.getByText("显示语言")).toBeTruthy();
    expect(screen.getByText("显示思考过程")).toBeTruthy();
    expect(screen.queryByText("套餐额度选路")).toBeNull();
    expect(screen.queryByTestId("settings-open-workflow-center")).toBeNull();

    fireEvent.click(document.querySelector('[data-section="features"]') as HTMLElement);
    expect(screen.getByTestId("settings-features")).toBeTruthy();
    expect(screen.getByText("套餐额度选路")).toBeTruthy();
    expect(screen.getByText("套餐与额度面板")).toBeTruthy();
    expect(screen.getByText("免费模型搜索")).toBeTruthy();
    expect(screen.getByText("研读模块")).toBeTruthy();
    expect(screen.getByText("知识库导航")).toBeTruthy();
    expect(screen.getByText("日 Token 上限")).toBeTruthy();
    expect(screen.queryByText("显示语言")).toBeNull();
  });

  it("设置 → 工作流中心 / 内核中心：关闭设置并打开主列工作室/内核中心", async () => {
    seed();
    useStore.setState({
      settingsOpen: true,
      workflowOpen: false,
      kernelHubOpen: false,
        activeSessionId: null,
      marketOpen: true,
      sidebarCollapsed: false,
    });
    const { container, rerender } = render(<App />);
    expect(container.querySelector("[data-testid=app-sidebar]")).toBeNull();

    await screen.findByTestId("settings-modal");
    fireEvent.click(document.querySelector('[data-section="centers"]') as HTMLElement);
    fireEvent.click(screen.getByTestId("settings-open-workflow-center"));
    expect(useStore.getState().settingsOpen).toBe(false);
    expect(useStore.getState().workflowOpen).toBe(true);
    rerender(<App />);
    expect(await screen.findByTestId("workflow-studio")).toBeTruthy();
    expect(screen.queryByTestId("settings-modal")).toBeNull();

    useStore.setState({ settingsOpen: true, workflowOpen: false });
    rerender(<App />);
    await screen.findByTestId("settings-modal");
    fireEvent.click(document.querySelector('[data-section="centers"]') as HTMLElement);
    fireEvent.click(screen.getByTestId("settings-open-kernel-center"));
    expect(useStore.getState().settingsOpen).toBe(false);
    expect(useStore.getState().kernelHubOpen).toBe(true);
    rerender(<App />);
    expect(await screen.findByTestId("kernel-hub")).toBeTruthy();
    expect(screen.queryByTestId("settings-modal")).toBeNull();
  });

  it("无会话时关闭工作流中心 / 内核中心：回到欢迎初始态", async () => {
    seed();
    useStore.setState({
      activeSessionId: null,
      workflowOpen: true,
      workflowStudioPage: "studio",
      kernelHubOpen: false,
      settingsOpen: false,
    });
    const { rerender } = render(<App />);
    fireEvent.click(await screen.findByTestId("workflow-studio-close"));
    expect(useStore.getState().workflowOpen).toBe(false);
    rerender(<App />);
    expect(screen.queryByTestId("workflow-studio")).toBeNull();
    expect(screen.getByTestId("welcome-compose")).toBeTruthy();

    useStore.setState({ kernelHubOpen: true, workflowOpen: false });
    rerender(<App />);
    fireEvent.click(await screen.findByTestId("kernel-hub-close"));
    expect(useStore.getState().kernelHubOpen).toBe(false);
    rerender(<App />);
    expect(screen.queryByTestId("kernel-hub")).toBeNull();
    expect(screen.getByTestId("welcome-compose")).toBeTruthy();
  });

  it("侧栏不再单独放「市场」，工作流主视图含市场页", async () => {
    seed();
    useStore.setState({ workflowOpen: true });
    render(<App />);
    expect(screen.queryByTitle(/^AWF 市场/)).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "市场" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "社区" })).toBeTruthy());
    expect(useStore.getState().workflowStudioPage).toBe("market");
  });

  it("项目库点击工作流打开库内设计模式，不走 overlay；项目库页签保持高亮", async () => {
    seed({
      workflowScopedList: async () => ({
        workflows: [
          { name: "demo-flow", scope: "project", cwd: "/tmp/proj", effective: true, shadowed: false, enabled: true },
        ],
      }),
      workflowFileRead: async () => ({
        ok: true,
        content: "apiVersion: workflow-wise/v1\nkind: Workflow\nmetadata:\n  name: demo-flow\nspec:\n  steps: []\n",
      }),
    });
    useStore.setState({
      workflowOpen: true,
      workflowStudioPage: "studio",
      workflowDesignerOpen: false,
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        activeProjectPath: "/tmp/proj",
        recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }],
      },
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("wf-project-workflows")).toBeTruthy());
    expect(screen.queryByTestId("wf-library-open-design")).toBeNull();
    expect(screen.queryByTestId("wf-designer")).toBeNull();
    expect(screen.queryByTestId("wf-designer-window")).toBeNull();
    await waitFor(() => expect(screen.getByText("demo-flow")).toBeTruthy());
    fireEvent.click(screen.getByText("demo-flow"));
    expect(useStore.getState().workflowDesignerOpen).toBe(false);
    expect(useStore.getState().workflowStudioPage).toBe("design");
    expect(useStore.getState().workflowOpen).toBe(true);
    await waitFor(() => expect(screen.getByTestId("wf-designer")).toBeTruthy());
    expect(screen.queryByTestId("wf-studio-tab-design")).toBeNull();
    expect(screen.getByTestId("wf-studio-tab-studio").className).toMatch(/active/);
    expect(screen.getByTestId("wf-design-back-library")).toBeTruthy();
    // 设计壳顶栏进文档流，不与设计器主内容绝对叠压
    const chrome = screen.getByTestId("wf-design-chrome-corners");
    expect(chrome.className).toMatch(/wf-design-chrome/);
    expect(chrome.querySelector(".wf-design-chrome-tabs")).toBeTruthy();
    const studio = screen.getByTestId("workflow-studio");
    expect(studio.className).toMatch(/workflow-view--design/);
    expect(chrome.compareDocumentPosition(screen.getByTestId("wf-design-in-library")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("项目库「新建工作流」进入库内设计并载入可编辑脚手架", async () => {
    seed({
      automationWorkflows: async () => ({ names: [] }),
      // 磁盘尚无文件 → deep-link 走 inlineYaml 脚手架
      workflowFileRead: async () => ({ ok: false, error: "not found" }),
    });
    useStore.setState({
      workflowOpen: true,
      workflowStudioPage: "studio",
      workflowDesignerOpen: false,
      workflowDesignTarget: null,
      workflowDesignInlineYaml: null,
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        activeProjectPath: "/tmp/proj",
        recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }],
      },
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("wf-library-new-workflow")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-library-new-workflow"));
    expect(useStore.getState().workflowStudioPage).toBe("design");
    // designTarget / inlineYaml 会被 DesignControl deep-link 立刻消费；以可编辑画布为准
    await waitFor(() => expect(screen.getByTestId("wf-design-in-library")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("wf-designer")).toBeTruthy());
    await waitFor(() => expect(document.querySelector(".wf-designer-name")?.textContent).toBe("untitled"));
    expect(screen.getByTestId("wf-studio-tab-studio").className).toMatch(/active/);
    expect(screen.queryByTestId("wf-designer-window")).toBeNull();
    expect(screen.getByTestId("wf-design-chrome-corners").className).toMatch(/wf-design-chrome/);
    expect(screen.getByTestId("wf-design-back-library")).toBeTruthy();
    expect(screen.getByTestId("wf-studio-tab-run")).toBeTruthy();
  });

  it("离开设计模式有未保存改动时提示保存/放弃/取消", async () => {
    seed();
    useStore.setState({
      workflowOpen: true,
      workflowStudioPage: "design",
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        activeProjectPath: "/tmp/proj",
        recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }],
      },
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("wf-design-in-library")).toBeTruthy());
    // DesignControl 挂载后会把 dirty 置 false；此处模拟画布已改动（handler 已由控件注册）
    await waitFor(() => expect(useStore.getState().workflowDesignLeaveHandler).toBeTruthy());
    useStore.getState().setWorkflowDesignDirty(true);
    await waitFor(() => expect(useStore.getState().workflowDesignDirty).toBe(true));

    fireEvent.click(screen.getByTestId("wf-studio-tab-run"));
    await waitFor(() => expect(screen.getByTestId("wf-design-leave-dialog")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("wf-design-leave-dialog")).getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("wf-design-leave-dialog")).toBeNull();
    expect(useStore.getState().workflowStudioPage).toBe("design");

    fireEvent.click(screen.getByTestId("wf-design-back-library"));
    await waitFor(() => expect(screen.getByTestId("wf-design-leave-dialog")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("wf-design-leave-dialog")).getByRole("button", { name: "放弃" }));
    await waitFor(() => expect(useStore.getState().workflowStudioPage).toBe("studio"));
    expect(screen.queryByTestId("wf-design-leave-dialog")).toBeNull();
  });

  it("工作流主视图「节点配置」展示能力绑定表单", async () => {
    seed();
    useStore.setState({ workflowOpen: true });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "节点配置" }));
    await waitFor(() => expect(screen.getByText("领域 × 难度 × 角色 → 模型")).toBeTruthy());
    expect(screen.getByRole("button", { name: "保存工作流设置" })).toBeTruthy();
    expect(screen.getByTestId("wf-refresh-physical-pwf")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-machine-tab-access"));
    await waitFor(() => expect(screen.getByText("AWF 桌面节点")).toBeTruthy());
    expect(screen.getByRole("button", { name: "注册并对接" })).toBeTruthy();
  });

  it("工作流主视图「协作」可开始 Loop 并查看成员", async () => {
    const collab = vi.fn(async (args: { op: string }) => {
      if (args.op === "loop.list") return { ok: true, loops: [] };
      if (args.op === "loop.start") {
        return {
          ok: true,
          loop: { loopId: "loop-a", workflowName: "untitled", status: "running", createdAt: "t", adminJid: "vas@desktop.local/control" },
          roster: { loopId: "loop-a", members: [], updatedAt: "t" },
        };
      }
      return { ok: false, error: "unhandled" };
    });
    seed({ workflowCollab: collab });
    useStore.setState({ workflowOpen: true });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "协作" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "开始 Loop" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "开始 Loop" }));
    await waitFor(() => expect(collab).toHaveBeenCalledWith(expect.objectContaining({ op: "loop.start" })));
    expect(screen.getByRole("tab", { name: "成员" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "自动恢复" })).toBeTruthy();
  });

  it("市场「社区」页可改 AWF API Base，并提供登录取 Token", async () => {
    const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
      const cur = useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST;
      const next = { ...cur, ...patch } as typeof DEFAULT_SETTINGS_FOR_TEST;
      useStore.setState({ settings: next });
      return next;
    });
    const awfAuth = vi.fn(async (args: { action: string; email?: string; password?: string }) => {
      if (args.action === "status") return { ok: true, hasSession: false };
      if (args.action === "login") {
        const cur = useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST;
        useStore.setState({
          settings: { ...cur, awf: { ...cur.awf, token: "jwt-from-login" } },
        });
        return { ok: true, hasSession: true, email: args.email, tokenFingerprint: "jwt-from…" };
      }
      return { ok: true, hasSession: false };
    });
    seed({ settingsSet, awfAuth, settingsGet: async () => useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST });
    useStore.setState({ workflowOpen: true, workflowStudioPage: "market" });
    render(<App />);
    expect(screen.getByText(/免登录可浏览并导入公开模板与共享工作流/)).toBeTruthy();
    expect(screen.queryByPlaceholderText("you@example.com")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "登录以分享 / 获取更多" }));
    expect(screen.queryByRole("button", { name: "平台" })).toBeNull();
    const input = await screen.findByPlaceholderText("https://awf.seedwill.com");
    fireEvent.change(input, { target: { value: "https://awf.example.test" } });
    await waitFor(() =>
      expect(useStore.getState().settings?.awf.baseUrl).toBe("https://awf.example.test"),
    );
    expect(screen.getByPlaceholderText("eyJhbGciOi…")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("you@example.com"), { target: { value: "u@test.local" } });
    fireEvent.change(screen.getByPlaceholderText("至少 6 位"), { target: { value: "secret1" } });
    fireEvent.click(screen.getByRole("button", { name: "登录并获取 Token" }));
    await waitFor(() => expect(awfAuth).toHaveBeenCalledWith(expect.objectContaining({ action: "login", email: "u@test.local" })));
    await waitFor(() => expect(useStore.getState().settings?.awf.token).toBe("jwt-from-login"));
  });
});

describe("内核常用参数模板", () => {
  it("点击预设 chip 追加 args（多 argv 片段），重复点击自动去重", async () => {
    const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
      const cur = useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST;
      const next = { ...cur, ...patch } as typeof DEFAULT_SETTINGS_FOR_TEST;
      useStore.setState({ settings: next });
      return next;
    });
    seed({
      settingsSet,
      kernelList: async () => [
        { kernel: "codex", label: "Codex CLI", protocol: "codex-json", available: true, defaultCommand: "codex" } as never,
      ],
    });
    useStore.setState({
      settingsOpen: true,
      kernels: [
        { kernel: "codex", label: "Codex CLI", protocol: "codex-json", available: true, defaultCommand: "codex" } as never,
      ],
    });
    render(<SettingsModal />);
    fireEvent.click(document.querySelector('[data-section="kernels"]') as HTMLElement);
    const chip = await screen.findByText("全自动模式（--full-auto）");
    fireEvent.click(chip);
    await waitFor(() =>
      expect(useStore.getState().settings?.kernels["codex"]?.args).toEqual(["--full-auto"]),
    );
    // 重复点击不产生重复参数
    fireEvent.click(screen.getByText("全自动模式（--full-auto）"));
    expect(useStore.getState().settings?.kernels["codex"]?.args).toEqual(["--full-auto"]);
    // 追加含值的双 argv 模板
    fireEvent.click(screen.getByText("只读沙箱（--sandbox read-only）"));
    await waitFor(() =>
      expect(useStore.getState().settings?.kernels["codex"]?.args).toEqual(["--full-auto", "--sandbox", "read-only"]),
    );
  });
});
