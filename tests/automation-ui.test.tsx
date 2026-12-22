// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { AutomationRuleView } from "../src/shared/ipc";
import type { DesktopBridge } from "../src/shared/bridge";

/** 自动化中心（驾驶舱区）：规则列表 / 启停 / 立即运行 / 新建表单。 */

function ruleView(over: Partial<AutomationRuleView> = {}): AutomationRuleView {
  return {
    id: "r1",
    name: "每日构建报告",
    cwd: "/tmp/proj",
    workflowName: "report",
    schedule: { kind: "daily", hour: 9, minute: 0 },
    scheduleText: "每天 09:00",
    enabled: true,
    createdAt: 1,
    lastStatus: "ok",
    nextRunAt: Date.now() + 3600_000,
    ...over,
  };
}

function seed(bridge: Partial<DesktopBridge>): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }] },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    dashboardOpen: true, // 直接开驾驶舱
    marketOpen: false,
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
  localStorage.setItem("vas.cockpitTab", "all");
});

describe("自动化中心（驾驶舱）", () => {
  it("空态 + 新建：表单校验与保存载荷", async () => {
    const save = vi.fn(async () => ({ ok: true }));
    seed({
      automationList: vi.fn(async () => ({ rules: [], history: [] })),
      automationSave: save,
      automationWorkflows: vi.fn(async () => ({ names: ["deploy"] })),
    });
    render(<App />);
    await waitFor(() => expect(screen.getByText(/暂无自动化/)).toBeTruthy());

    fireEvent.click(screen.getByText("新建自动化"));
    await waitFor(() => expect(screen.getByText("新建自动化", { selector: ".automation-editor-head span" })).toBeTruthy());

    // 空名称提交被拦
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("名称与项目目录必填")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/名称/), { target: { value: "定时巡检" } });
    // 默认 prompt 模式（无工作流名）→ 提示词必填
    fireEvent.change(screen.getByPlaceholderText(/每次运行发送的提示词/), { target: { value: "跑一遍体检" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "定时巡检",
          cwd: "/tmp/proj",
          prompt: "跑一遍体检",
          schedule: { kind: "daily", hour: 9, minute: 0 },
          enabled: true,
        }),
      ),
    );
  });

  it("规则列表：启停开关 / 立即运行 / 删除 / 运行历史", async () => {
    const save = vi.fn(async () => ({ ok: true }));
    const runNow = vi.fn(async () => ({ ok: true }));
    const del = vi.fn(async () => ({ ok: true }));
    seed({
      automationList: vi.fn(async () => ({
        rules: [ruleView(), ruleView({ id: "r2", name: "停用的", enabled: false, workflowName: undefined, prompt: "x", lastStatus: "failed" })],
        history: [
          { id: "h1", ruleId: "r1", ruleName: "每日构建报告", startedAt: 1, endedAt: 2, status: "ok", sessionId: "s1" },
        ],
      })),
      automationSave: save,
      automationRunNow: runNow,
      automationDelete: del,
    });
    render(<App />);
    await waitFor(() =>
      expect(document.querySelector(".automation-rule-name")?.textContent).toContain("每日构建报告"),
    );
    expect(screen.getByText("停用的")).toBeTruthy();
    // 摘要：1/2 启用
    expect(screen.getByText("1/2 启用 · 0 运行中")).toBeTruthy();
    // 历史（规则名同时出现在规则行与历史行，取全部）
    expect(screen.getByText("运行历史")).toBeTruthy();
    expect(screen.getAllByText(/每日构建报告/).length).toBeGreaterThanOrEqual(2);

    // 启停（第一条规则）
    const switches = screen.getAllByTitle("停用");
    fireEvent.click(switches[0]);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: "r1", enabled: false })),
    );

    // 立即运行 / 删除（每条规则各有一组按钮，取第一组）
    const runButtons = screen.getAllByTitle("立即运行");
    fireEvent.click(runButtons[0]);
    await waitFor(() => expect(runNow).toHaveBeenCalledWith("r1"));
    fireEvent.click(screen.getAllByTitle("删除")[0]);
    await waitFor(() => expect(del).toHaveBeenCalledWith("r1"));
  });

  // 全局工作流可在自动化里被引用，scope 随规则落盘
  it("工作流模式可选全局库，选中后保存载荷带 workflowScope=global", async () => {
    const save = vi.fn(async () => ({ ok: true }));
    seed({
      automationList: vi.fn(async () => ({ rules: [], history: [] })),
      automationSave: save,
      automationWorkflows: vi.fn(async () => ({ names: ["deploy"] })),
      workflowScopedList: vi.fn(async () => ({
        workflows: [
          {
            name: "deploy",
            scope: "project",
            cwd: "/proj",
            effective: true,
            shadowed: false,
            enabled: true,
          },
          {
            name: "daily-report",
            scope: "global",
            effective: true,
            shadowed: false,
            enabled: true,
          },
          {
            name: "disabled-global",
            scope: "global",
            effective: true,
            shadowed: false,
            enabled: false,
          },
        ],
      })),
    });
    render(<App />);
    await waitFor(() => expect(screen.getByText(/暂无自动化/)).toBeTruthy());
    fireEvent.click(screen.getByText("新建自动化"));
    await waitFor(() => expect(screen.getByText("新建自动化", { selector: ".automation-editor-head span" })).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText(/名称/), { target: { value: "全局日报" } });
    // 模式选择器默认是「提示词」；切到 workflow 后才出现作用域与工作流下拉
    fireEvent.change(screen.getByDisplayValue("提示词"), { target: { value: "workflow" } });
    // 切到「全局工作流」分区
    fireEvent.change(screen.getByDisplayValue("本项目工作流"), { target: { value: "global" } });
    // 选全局那份
    const wfSelect = screen.getByDisplayValue(/选择工作流…/) as HTMLSelectElement;
    await waitFor(() => expect([...wfSelect.options].some((o) => o.value === "daily-report")).toBe(true));
    // disabled 不进运行选择器
    expect([...wfSelect.options].some((o) => o.value === "disabled-global")).toBe(false);
    fireEvent.change(wfSelect, { target: { value: "daily-report" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(save).toHaveBeenCalled());
    const payload = save.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.workflowName).toBe("daily-report");
    expect(payload.workflowScope).toBe("global");
  });
});
