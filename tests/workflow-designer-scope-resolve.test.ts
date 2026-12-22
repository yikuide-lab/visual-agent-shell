// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ScopedWorkflow } from "../src/shared/workflow-scope";

function seed(over: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: {
      workflowScopedList: vi.fn(async () => ({ workflows: [] as ScopedWorkflow[] })),
      ...over,
    } as unknown as DesktopBridge,
    connection: "ready",
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      activeProjectPath: "/tmp/brain_dev",
      recentProjects: [{ path: "/tmp/brain_dev", lastOpenedAt: 1 }],
    },
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    workflowOpen: false,
    workflowDesignTarget: null,
    workflowDesignScopeTarget: "project",
    workflowDesignInlineYaml: null,
  });
}

beforeEach(() => {
  seed();
});

describe("openWorkflowDesigner 作用域解析", () => {
  it("未传 scope 且仅全局库存在 → 以 global 打开", async () => {
    const workflows: ScopedWorkflow[] = [
      {
        name: "multi-llm-problem-review-opt",
        scope: "global",
        effective: true,
        shadowed: false,
        enabled: true,
      },
    ];
    const workflowScopedList = vi.fn(async () => ({ workflows }));
    seed({ workflowScopedList });

    useStore.getState().openWorkflowDesigner({
      name: "multi-llm-problem-review-opt",
      layer: "cdm",
    });

    await vi.waitFor(() => {
      expect(useStore.getState().workflowDesignScopeTarget).toBe("global");
    });
    expect(useStore.getState().workflowDesignTarget).toBe("multi-llm-problem-review-opt");
    expect(useStore.getState().workflowOpen).toBe(true);
    expect(workflowScopedList).toHaveBeenCalledWith({ cwd: "/tmp/brain_dev" });
  });

  it("未传 scope 且项目库存在 → 仍以 project 打开（项目优先）", async () => {
    const workflows: ScopedWorkflow[] = [
      {
        name: "demo",
        scope: "project",
        cwd: "/tmp/brain_dev",
        effective: true,
        shadowed: true,
        enabled: true,
      },
    ];
    seed({ workflowScopedList: vi.fn(async () => ({ workflows })) });

    useStore.getState().openWorkflowDesigner({ name: "demo", layer: "cdm" });

    await vi.waitFor(() => {
      expect(useStore.getState().workflowDesignTarget).toBe("demo");
    });
    expect(useStore.getState().workflowDesignScopeTarget).toBe("project");
  });

  it("项目与全局都不存在 → 拒绝打开并通知", async () => {
    const workflowScopedList = vi.fn(async () => ({ workflows: [] as ScopedWorkflow[] }));
    seed({ workflowScopedList });
    useStore.setState({ appNotices: [], noticeLog: [], workflowOpen: false, workflowDesignTarget: null });

    useStore.getState().openWorkflowDesigner({ name: "ghost-wf", layer: "cdm" });

    await vi.waitFor(() => {
      expect(workflowScopedList).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(useStore.getState().noticeLog.length).toBeGreaterThan(0);
    });
    expect(useStore.getState().workflowOpen).toBe(false);
    expect(useStore.getState().workflowDesignTarget).toBeNull();
    const msg = useStore.getState().noticeLog.map((n) => n.message).join("\n");
    expect(msg).toMatch(/ghost-wf/);
    expect(msg).toMatch(/无法编辑|cannot be edited/i);
  });

  it("显式 scope=project 不查列表、同步打开", () => {
    const workflowScopedList = vi.fn(async () => ({ workflows: [] }));
    seed({ workflowScopedList });

    useStore.getState().openWorkflowDesigner({
      name: "demo",
      layer: "cdm",
      scope: "project",
    });

    expect(useStore.getState().workflowDesignScopeTarget).toBe("project");
    expect(useStore.getState().workflowDesignTarget).toBe("demo");
    expect(workflowScopedList).not.toHaveBeenCalled();
  });

  it("带 inlineYaml 时不要求磁盘存在", () => {
    const workflowScopedList = vi.fn(async () => ({ workflows: [] }));
    seed({ workflowScopedList });

    useStore.getState().openWorkflowDesigner({
      name: "draft",
      inlineYaml: "apiVersion: workflow-wise/v1\nkind: Workflow\n",
      layer: "cdm",
    });

    expect(useStore.getState().workflowDesignTarget).toBe("draft");
    expect(useStore.getState().workflowDesignInlineYaml).toMatch(/Workflow/);
    expect(workflowScopedList).not.toHaveBeenCalled();
  });
});
