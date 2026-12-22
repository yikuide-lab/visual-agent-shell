// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore, emptySession, buildStewardPrompt } from "../src/renderer/store";
import type { SessionState } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ProjectIssuesResult, SystemMetricsSnapshot } from "../src/shared/ipc";

/** 驾驶舱：四区渲染、⌘D 切换、AI 巡检（steward prompt 组装）。 */

function seedSession(id: string, over: Partial<SessionState> = {}): SessionState {
  const s = emptySession(id);
  return {
    ...s,
    meta: { ...s.meta, kernel: "kimi", cwd: "/tmp/proj", title: `kimi · proj ${id}`, ...over.meta },
    items: [
      { kind: "user", text: "第一回合", ts: 1 },
      { kind: "assistant", text: "好的", ts: 2 },
    ],
    plan: [
      { content: "读代码", priority: "high", status: "completed" },
      { content: "改代码", priority: "high", status: "in_progress" },
    ],
    ...over,
    meta: { ...s.meta, kernel: "kimi", cwd: "/tmp/proj", title: `kimi · proj ${id}`, ...over.meta },
  };
}

const metrics: SystemMetricsSnapshot = {
  loadavg: [0.5, 0.4, 0.3],
  memTotal: 16 * 1024 ** 3,
  memFree: 8 * 1024 ** 3,
  app: [{ pid: 100, type: "Browser", cpu: 1.2, memory: 120 * 1024 ** 2 }],
  kernels: [{ sessionId: "s1", kernel: "kimi", pid: 200, cpu: 3.5, rssKB: 204800 }],
  sampledAt: 1,
};

const issues: ProjectIssuesResult = {
  ok: true,
  projectDir: "/tmp/proj",
  issues: [
    { id: "proj-1", title: "驾驶舱", status: "open", priority: 1, updatedAt: "2026-09-28T10:00:00Z" },
    { id: "proj-2", title: "打包", status: "in-progress", priority: 2, updatedAt: "2026-09-27T10:00:00Z" },
    { id: "proj-3", title: "已完成项", status: "closed", priority: 3 },
  ],
  interactions: [
    { ts: "2026-09-28T12:00:00Z", actor: "AI Assistant", issueId: "proj-1", field: "status", from: "open", to: "in-progress" },
  ],
};

function seed(bridge: Partial<DesktopBridge>): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, stewardScan: true },
      recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }],
    },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: { s1: seedSession("s1"), s2: seedSession("s2", { closed: true }) },
    sessionOrder: ["s1", "s2"],
    activeSessionId: "s1",
    dashboardOpen: false,
    workflowOpen: false,
    marketOpen: false,
    settingsOpen: false,
    creating: false,
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  window.localStorage.setItem("vas.cockpitTab", "all");
});

describe("CockpitPanel（驾驶舱）", () => {
  it("默认进入「此刻」单列视图，隐藏顶部 KPI 卡并聚合待处理与运行中会话", async () => {
    window.localStorage.removeItem("vas.cockpitTab");
    seed({
      systemMetrics: vi.fn(async () => metrics),
      projectIssues: vi.fn(async () => issues),
    });
    useStore.setState((st) => ({
      dashboardOpen: true,
      sessions: {
        ...st.sessions,
        s1: seedSession("s1", { busy: true }),
      },
    }));
    render(<App />);
    expect(await screen.findByTestId("cockpit-now-view")).toBeTruthy();
    expect(screen.queryByTestId("cockpit-kpi-grid")).toBeNull();
    expect(screen.getByText(/kimi · proj s1/, { selector: ".cockpit-card-title" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("cockpit-tab-all"));
    expect(screen.getByTestId("cockpit-kpi-grid")).toBeTruthy();
  });

  it("四区渲染：会话卡片（计划进度/状态）、系统监控（负载/内核进程表）、项目任务（计数/动态流）", async () => {
    seed({
      systemMetrics: vi.fn(async () => metrics),
      projectIssues: vi.fn(async () => issues),
    });
    useStore.setState({ dashboardOpen: true });
    render(<App />);

    // 区 1：两张会话卡 + 计划进度
    expect(await screen.findByText(/会话与进度/)).toBeTruthy();
    expect(screen.getByText(/kimi · proj s1/, { selector: ".cockpit-card-title" })).toBeTruthy();
    expect(screen.getAllByText(/计划 1\/2/).length).toBe(2); // 两张卡各有计划进度
    expect(screen.getByText(/已结束/)).toBeTruthy();

    // 区 2：系统监控（异步拉取后渲染）
    await waitFor(() => expect(screen.getByText(/0.50 \/ 0.40 \/ 0.30/)).toBeTruthy());
    expect(screen.getByText(/8.0 \/ 16.0 GB/)).toBeTruthy();
    expect(screen.getByText(/200 MB/)).toBeTruthy();

    // 区 3：项目任务（异步拉取后渲染）
    await waitFor(() =>
      expect(screen.getByText(/驾驶舱/, { selector: ".cockpit-issue-title" })).toBeTruthy(),
    );
    expect(screen.getByText(/项目任务/)).toBeTruthy();
    expect(screen.getByText("未关闭")).toBeTruthy();
    expect(screen.getByText(/status：open → in-progress/)).toBeTruthy();

    // 任务进度：完成率条 + 三状态分栏
    const progress = document.querySelector('[data-testid="cockpit-task-progress"]') as HTMLElement;
    expect(progress).toBeTruthy();
    expect(progress.textContent).toMatch(/完成率/);
    expect(progress.textContent).toMatch(/1\/3/);
    expect(progress.textContent).toMatch(/33%/);
    const todoCol = document.querySelector('[data-testid="cockpit-task-col-todo"]') as HTMLElement;
    const inProgCol = document.querySelector('[data-testid="cockpit-task-col-in-progress"]') as HTMLElement;
    const doneCol = document.querySelector('[data-testid="cockpit-task-col-done"]') as HTMLElement;
    expect(todoCol).toBeTruthy();
    expect(inProgCol).toBeTruthy();
    expect(doneCol).toBeTruthy();
    expect(todoCol.querySelectorAll(".cockpit-issue")).toHaveLength(1);
    expect(inProgCol.querySelectorAll(".cockpit-issue")).toHaveLength(1);
    expect(doneCol.querySelectorAll(".cockpit-issue")).toHaveLength(1);
    expect(todoCol.textContent).toMatch(/驾驶舱/);
    expect(inProgCol.textContent).toMatch(/打包/);
    expect(doneCol.textContent).toMatch(/已完成项/);
  });

  it("打开驾驶舱（toggleDashboard）会刷新项目任务", async () => {
    const projectIssues = vi.fn(async () => issues);
    seed({
      systemMetrics: vi.fn(async () => metrics),
      projectIssues,
    });
    render(<App />);
    expect(useStore.getState().dashboardOpen).toBe(false);
    useStore.getState().toggleDashboard();
    expect(useStore.getState().dashboardOpen).toBe(true);
    await waitFor(() => expect(projectIssues).toHaveBeenCalled());
  });

  it("点会话卡片跳转并收起驾驶舱", async () => {
    seed({
      systemMetrics: vi.fn(async () => metrics),
      projectIssues: vi.fn(async () => issues),
    });
    useStore.setState({ dashboardOpen: true });
    render(<App />);
    fireEvent.click(await screen.findByText(/kimi · proj s2/, { selector: ".cockpit-card-title" }));
    expect(useStore.getState().dashboardOpen).toBe(false);
    expect(useStore.getState().activeSessionId).toBe("s2");
  });

  it("AI 巡检：新建管理主理人会话并发送快照 prompt", async () => {
    const prompt = vi.fn(async () => ({ ok: true as const }));
    const create = vi.fn(async () => ({ sessionId: "s-new" }));
    seed({
      systemMetrics: vi.fn(async () => metrics),
      projectIssues: vi.fn(async () => issues),
      sessionPrompt: prompt,
      sessionCreate: create,
    });
    useStore.setState({ dashboardOpen: true });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /AI 检查/ }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    const sent = prompt.mock.calls[0][0] as { blocks: { type: string; text: string }[] };
    const text = sent.blocks[0].text;
    expect(text).toContain("管理主理人");
    expect(text).toContain("kimi · proj s1");
    expect(text).toContain("计划 1/2");
    expect(text).toContain("proj-1 驾驶舱");
    expect(text).toContain("未关闭 2");
    expect(text).toContain("0.50 / 0.40 / 0.30");
    // 发送成功后收起驾驶舱、激活新会话
    expect(useStore.getState().dashboardOpen).toBe(false);
    expect(useStore.getState().activeSessionId).toBe("s-new");
  });

  it("系统监控：异常指标（NaN/缺失）显示 —，绝不上屏 NaN", async () => {
    seed({
      systemMetrics: vi.fn(async () => ({
        ...metrics,
        memTotal: NaN,
        loadavg: [NaN, 0.4, 0.3] as [number, number, number],
        app: [{ pid: 1, type: "Browser", cpu: NaN, memory: NaN }],
        kernels: [{ sessionId: "s1", kernel: "kimi", pid: 200, cpu: NaN, rssKB: NaN }],
      })),
      projectIssues: vi.fn(async () => issues),
    });
    useStore.setState({ dashboardOpen: true });
    render(<App />);
    await waitFor(() => expect(document.querySelector(".cockpit-monitor")).toBeTruthy());
    expect(document.querySelector(".cockpit-monitor")!.textContent).not.toContain("NaN");
  });

  it("⌘D 切换驾驶舱", () => {
    seed({});
    render(<App />);
    fireEvent.keyDown(window, { key: "d", metaKey: true });
    expect(useStore.getState().dashboardOpen).toBe(true);
    fireEvent.keyDown(window, { key: "d", metaKey: true });
    expect(useStore.getState().dashboardOpen).toBe(false);
  });

  it("子面板可卷起/展开，折叠状态经 settingsSet 持久化", async () => {
    const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
      const cur = useStore.getState().settings!;
      const next = {
        ...cur,
        ...patch,
        ui: { ...cur.ui, ...((patch.ui as object | undefined) ?? {}) },
      };
      useStore.setState({ settings: next });
      return next;
    });
    seed({
      systemMetrics: vi.fn(async () => metrics),
      projectIssues: vi.fn(async () => issues),
      settingsSet,
    });
    useStore.setState({ dashboardOpen: true });
    render(<App />);

    // 默认全部展开：会话卡片可见
    const sessionsSec = document.querySelector('[data-section="sessions"]') as HTMLElement;
    expect(sessionsSec).toBeTruthy();
    expect(sessionsSec.classList.contains("collapsed")).toBe(false);
    expect(sessionsSec.querySelector(".cockpit-card")).toBeTruthy();

    // 点 chevron 卷起：内容卸载、容器标记 collapsed、持久化到 settings
    fireEvent.click(sessionsSec.querySelector(".cockpit-panel-toggle") as HTMLElement);
    await waitFor(() => expect(sessionsSec.classList.contains("collapsed")).toBe(true));
    expect(sessionsSec.querySelector(".cockpit-card")).toBeNull();
    await waitFor(() =>
      expect(useStore.getState().settings?.ui.cockpitCollapsed).toContain("sessions"),
    );

    // 再点展开恢复
    fireEvent.click(sessionsSec.querySelector(".cockpit-panel-toggle") as HTMLElement);
    await waitFor(() => expect(sessionsSec.classList.contains("collapsed")).toBe(false));
    expect(sessionsSec.querySelector(".cockpit-card")).toBeTruthy();
    await waitFor(() =>
      expect(useStore.getState().settings?.ui.cockpitCollapsed ?? []).not.toContain("sessions"),
    );
  });

  it("「此刻」视图按需要处理与运行中分组展示活跃会话", () => {
    seed({});
    const st = useStore.getState();
    const s1 = {
      ...st.sessions.s1,
      busy: false,
      permissions: [
        {
          id: "perm-1",
          toolCallId: "tc-1",
          title: " bash: rm -rf",
          options: [{ optionId: "allow", name: "允许", kind: "allow_once" as const }],
        },
      ],
    };
    const s2 = {
      ...st.sessions.s2,
      busy: true,
    };
    useStore.setState({
      dashboardOpen: true,
      sessions: { ...st.sessions, s1, s2 },
    });
    render(<App />);
    fireEvent.click(screen.getByTestId("cockpit-tab-now"));
    const attnGroup = screen.getByTestId("cockpit-now-attention");
    expect(attnGroup).toBeTruthy();
    expect(attnGroup.querySelector(".cockpit-now-group-head")?.textContent).toContain("需要处理");
    expect(screen.getByTestId("cockpit-now-running")).toBeTruthy();
  });
});

describe("buildStewardPrompt（纯函数）", () => {
  it("无会话/任务不可用时给占位描述", () => {
    const text = buildStewardPrompt({ sessions: [], issues: null, metrics: null, projectDir: "/p" });
    expect(text).toContain("（当前无活跃会话）");
    expect(text).toContain("（不可用：未查询）");
    expect(text).toContain("（未采样）");
    expect(text).toContain("ControlPlane 形态");
    expect(text).toContain("（未采样 / ControlPlane 不可用）");
  });

  it("含形态状态", () => {
    const text = buildStewardPrompt({
      sessions: [],
      issues: null,
      metrics: null,
      projectDir: "/p",
      surfaces: [{ kind: "api", enabled: true, running: true, endpoint: "http://127.0.0.1:3920" }],
    });
    expect(text).toContain("api: running");
  });
});
