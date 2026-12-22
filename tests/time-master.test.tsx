// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore, buildTimeMasterPrompt } from "../src/renderer/store";
import { planNeedsAttention } from "../src/renderer/components/TimeMasterSection";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ProviderEntry } from "../src/shared/providers";
import type { AutomationRuleView, UsageLedgerEntry } from "../src/shared/ipc";
import type { WorkflowModelRoute } from "../src/shared/workflow-settings";

/** 时间大师：prompt 组装（纯函数）+ 驾驶舱区块（套餐卡 / 预定义任务 / AI 编排）。 */

function provider(over: Partial<ProviderEntry> = {}): ProviderEntry {
  return {
    id: "p-glm",
    name: "GLM Coding Plan",
    kind: "anthropic",
    enabled: true,
    source: "builtin",
    options: { baseURL: "https://open.bigmodel.cn/api/anthropic", apiKey: "k" },
    models: { "glm-5.3": {} },
    defaultModelId: "glm-5.3",
    plan: {
      startedAt: Date.parse("2026-09-01T00:00:00"),
      expiresAt: Date.now() + 20 * 86_400_000,
      quota: [{ kind: "weekly", limitTokens: 100_000 }],
    },
    ...over,
  };
}

function manualTask(over: Partial<AutomationRuleView> = {}): AutomationRuleView {
  return {
    id: "auto-t1",
    name: "周五发布检查",
    cwd: "/tmp/proj",
    prompt: "跑一遍发布检查",
    schedule: { kind: "manual" },
    scheduleText: "手动运行",
    enabled: true,
    createdAt: 1,
    nextRunAt: Number.POSITIVE_INFINITY,
    ...over,
  };
}

const ledgerEntry: UsageLedgerEntry = {
  sessionId: "s1",
  providerId: "p-glm",
  kernel: "claude",
  usedTokens: 85_000,
  updatedAt: Date.now(),
};

describe("planNeedsAttention（自动编排触发条件）", () => {
  it("套餐 3 天内到期 → 告急", () => {
    const p = provider({ plan: { expiresAt: Date.now() + 2 * 86_400_000, quota: [] } });
    expect(planNeedsAttention(p, [], new Date())).toBe(true);
  });

  it("额度占比 ≥90% → 告急（85K/100K = 85% 不触发；95K 触发）", () => {
    const p = provider({ plan: { quota: [{ kind: "weekly", limitTokens: 100_000 }] } });
    expect(planNeedsAttention(p, [{ ...ledgerEntry, usedTokens: 85_000 }], new Date())).toBe(false);
    expect(planNeedsAttention(p, [{ ...ledgerEntry, usedTokens: 95_000 }], new Date())).toBe(true);
  });

  it("健康套餐（远期到期 + 低用量）→ 不告急；无套餐 → 不告急", () => {
    expect(planNeedsAttention(provider(), [ledgerEntry], new Date())).toBe(false);
    expect(planNeedsAttention(provider({ plan: undefined }), [ledgerEntry], new Date())).toBe(false);
  });
});

describe("buildTimeMasterPrompt（纯函数）", () => {
  const base = {
    kernels: { claude: { provider: "p-glm" } },
    ledger: [ledgerEntry],
    manualTasks: [manualTask()],
    projects: ["/tmp/proj"],
    projectDir: "/tmp/proj",
    now: new Date(),
  };

  it("包含套餐有效期、额度占比、绑定内核与预定义任务", () => {
    const text = buildTimeMasterPrompt({ ...base, providers: { "p-glm": provider() } });
    expect(text).toContain("套餐调度顾问");
    expect(text).toContain("GLM Coding Plan");
    expect(text).toContain("绑定内核：claude");
    expect(text).toContain("85.0K / 100.0K tokens（85%，剩余 15.0K");
    expect(text).toContain("周五发布检查 @ /tmp/proj");
    expect(text).toContain("（本地估算）");
    expect(text).toMatch(/本窗口按模型：/);
  });

  it("额度超支与临近到期有明确标注", () => {
    const p = provider({
      plan: {
        expiresAt: Date.now() + 3 * 86_400_000,
        quota: [{ kind: "rolling5h", limitTokens: 10_000 }],
      },
    });
    const text = buildTimeMasterPrompt({
      ...base,
      providers: { "p-glm": p },
      ledger: [{ ...ledgerEntry, usedTokens: 12_000 }],
    });
    expect(text).toContain("已超支");
    expect(text).toMatch(/剩余 [34] 天/);
    expect(text).toContain("滑动窗口无固定重置点");
  });

  it("空态：无套餐/无预定义任务给占位描述", () => {
    const text = buildTimeMasterPrompt({ ...base, providers: {}, manualTasks: [] });
    expect(text).toContain("（尚无配置了套餐有效期/额度的条目）");
    expect(text).toContain("（暂无预定义任务）");
  });
});

describe("TimeMasterSection（驾驶舱区块）", () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    localStorage.setItem("vas.cockpitTab", "all");
  });

  function seed(bridge: Partial<DesktopBridge>, timeMaster: boolean): void {
    useStore.setState({
      bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
      connection: "ready",
      appVersion: "0.1.0",
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, timeMaster },
        recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }],
        kernels: { claude: { provider: "p-glm" } },
        providers: { "p-glm": provider() },
      },
      kernels: [
        { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
        { kernel: "claude", label: "Claude", protocol: "claude-stream", available: true, defaultCommand: "claude" },
      ],
      sessions: {},
      sessionOrder: [],
      activeSessionId: null,
      dashboardOpen: true,
      workflowOpen: false,
      settingsOpen: false,
      creating: false,
      appNotices: [],
      usageLedger: [ledgerEntry],
      automations: { rules: [manualTask()], history: [] },
    });
  }

  it("面板关闭时不挂载套餐与额度区块", () => {
    seed({}, false);
    render(<App />);
    expect(screen.queryByText("套餐与额度")).toBeNull();
  });

  it("面板开启时渲染套餐卡（额度条）与预定义任务", async () => {
    seed({ systemMetrics: vi.fn(async () => null), projectIssues: vi.fn() }, true);
    render(<App />);
    expect(await screen.findByText("套餐与额度")).toBeTruthy();
    expect(screen.getByText("GLM Coding Plan")).toBeTruthy();
    expect(screen.getByText(/剩余 \d+ 天/)).toBeTruthy();
    expect(screen.getByText(/85\.0K \/ 100\.0K/)).toBeTruthy();
    // 「周五发布检查」同时出现在自动化中心与套餐与额度预定义任务两处
    expect(screen.getAllByText("周五发布检查").length).toBeGreaterThanOrEqual(2);
  });

  it("AI 编排：用绑定套餐的内核建会话并发送编排 prompt", async () => {
    const prompt = vi.fn(async () => ({ ok: true as const }));
    const create = vi.fn(async () => ({ sessionId: "s-new" }));
    const routes: WorkflowModelRoute[] = [
      { value: "p-glm/glm-5.3", label: "GLM Coding Plan / glm-5.3", providerId: "p-glm", providerName: "GLM Coding Plan", modelId: "glm-5.3", kind: "anthropic" },
    ];
    seed(
      {
        systemMetrics: vi.fn(async () => null),
        projectIssues: vi.fn(),
        workflowModelRoutes: vi.fn(async () => ({ routes })),
        usageLedger: vi.fn(async () => ({ entries: [ledgerEntry] })),
        sessionCreate: create,
        sessionPrompt: prompt,
      },
      true,
    );
    render(<App />);
    await waitFor(() => expect(screen.getByRole("button", { name: /编排工作计划/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /编排工作计划/ }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    // 内核解析：providerId=p-glm → settings.kernels.claude.provider
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ kernel: "claude", model: "glm-5.3", cwd: "/tmp/proj" }));
    const sent = prompt.mock.calls[0][0] as { blocks: { type: string; text: string }[] };
    expect(sent.blocks[0].text).toContain("套餐调度顾问");
    expect(sent.blocks[0].text).toContain("周五发布检查");
    expect(useStore.getState().activeSessionId).toBe("s-new");
    expect(useStore.getState().dashboardOpen).toBe(false);
  });

  it("套餐未绑定内核时回落默认内核继续编排，并发警告通知（fallback 兜底）", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-new" }));
    const prompt = vi.fn(async () => ({ ok: true as const }));
    const routes: WorkflowModelRoute[] = [
      { value: "p-glm/glm-5.3", label: "GLM / glm-5.3", providerId: "p-glm", providerName: "GLM", modelId: "glm-5.3", kind: "anthropic" },
    ];
    seed(
      {
        systemMetrics: vi.fn(async () => null),
        projectIssues: vi.fn(),
        workflowModelRoutes: vi.fn(async () => ({ routes })),
        usageLedger: vi.fn(async () => ({ entries: [] })),
        sessionCreate: create,
        sessionPrompt: prompt,
      },
      true,
    );
    useStore.setState((s) => ({ settings: { ...s.settings!, kernels: {} } }));
    render(<App />);
    await waitFor(() => expect(screen.getByRole("button", { name: /编排工作计划/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /编排工作计划/ }));
    await waitFor(() =>
      expect(useStore.getState().appNotices.some((n) => n.message.includes("未找到绑定该套餐的内核"))).toBe(true),
    );
    // 兜底：不中止，回落 defaultKernel（mock）继续建会话
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ kernel: "llm", model: "glm-5.3" })));
  });

  it("自动触发预定义任务：开启后到期 manual 任务自动运行一次", async () => {
    const runNow = vi.fn(async () => ({ ok: true as const }));
    seed(
      {
        systemMetrics: vi.fn(async () => null),
        projectIssues: vi.fn(),
        automationRunNow: runNow,
        automationList: vi.fn(async () => ({ rules: [manualTask({ lastRunAt: Date.now() })], history: [] })),
      },
      true,
    );
    // manualTask 无 lastRunAt → 立即到期；开启自动触发
    useStore.setState((s) => ({ settings: { ...s.settings!, ui: { ...s.settings!.ui, timeMasterAutoRun: true } } }));
    render(<App />);
    await waitFor(() => expect(runNow).toHaveBeenCalledWith("auto-t1"));
    expect(runNow).toHaveBeenCalledTimes(1);
  });

  it("自动编排：套餐临期时自动生成工作计划（12h 节流写回设置）", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-auto" }));
    const prompt = vi.fn(async () => ({ ok: true as const }));
    const settingsSet = vi.fn(async (patch: { ui?: Record<string, unknown> }) => ({
      ...useStore.getState().settings!,
      ...patch,
      ui: { ...useStore.getState().settings!.ui, ...(patch.ui ?? {}) },
    }));
    seed(
      {
        systemMetrics: vi.fn(async () => null),
        projectIssues: vi.fn(),
        settingsSet,
        sessionCreate: create,
        sessionPrompt: prompt,
        usageLedger: vi.fn(async () => ({ entries: [] })),
      },
      true,
    );
    useStore.setState((s) => ({
      settings: {
        ...s.settings!,
        ui: { ...s.settings!.ui, timeMasterAutoPlan: true },
        providers: { "p-glm": provider({ plan: { startedAt: Date.parse("2026-09-01T00:00:00"), expiresAt: Date.now() + 2 * 86_400_000, quota: [] } }) },
      },
    }));
    render(<App />);
    await waitFor(() => expect(create).toHaveBeenCalled(), { timeout: 3000 });
    // route 为空 → 时间大师按最优套餐选路（p-glm 绑 claude）
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ kernel: "claude", cwd: "/tmp/proj", model: "glm-5.3" }),
    );
    expect(settingsSet.mock.calls.some((c) => typeof c[0]?.ui?.timeMasterLastAutoPlanAt === "number")).toBe(true);
  });
});
