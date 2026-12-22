import { describe, expect, it, vi, beforeEach } from "vitest";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";

const PROBLEM_YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: multi-llm-problem-review-opt
spec:
  steps:
    - id: collect-context
      type: script
      run: echo "\${PROBLEM:-x}"
    - id: review
      type: llm
      capability: analysis
      deps: [collect-context]
      prompt: Analyze $PROBLEM
`;

const FIXED_YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: fixed-lint
spec:
  steps:
    - id: lint
      type: script
      run: echo ok
`;

function seed(bridge: Partial<DesktopBridge>): void {
  const session = emptySession("s1");
  session.meta = {
    ...session.meta,
    sessionId: "s1",
    kernel: "workflow",
    cwd: "/tmp/proj",
    title: "wf",
    createdAt: 1,
    lastActiveAt: 1,
    running: false,
  };
  const wf = defaultWorkflowSettings();
  wf.capabilityBindings = [
    { capability: "analysis", difficulty: "standard", models: ["openai/gpt-4o"] },
  ];
  useStore.setState({
    bridge: {
      workflowSettingsGet: vi.fn(async () => wf),
      ...bridge,
    } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, activeProjectPath: "/tmp/proj" },
    sessions: { s1: session },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    workflowPreflight: null,
    workflowProblemPrompt: null,
    creating: false,
    kernels: [{ kernel: "workflow", available: true, label: "Workflow" } as never],
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("工作流启动统一问题输入闸门", () => {
  it("startArmedWorkflow：无 prompt 且含 $PROBLEM → needsInput，不调用 sessionWorkflowStart", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r1" }));
    seed({
      workflowFileRead: vi.fn(async () => ({ ok: true as const, content: PROBLEM_YAML })),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startArmedWorkflow({
      workflowName: "multi-llm-problem-review-opt",
      cwd: "/tmp/proj",
    });
    expect(r.ok).toBe(false);
    expect(r.needsInput).toBe(true);
    expect(start).not.toHaveBeenCalled();
    const pending = useStore.getState().workflowProblemPrompt;
    expect(pending?.workflowName).toBe("multi-llm-problem-review-opt");
    expect(pending?.needsProblem).toBe(true);
  });

  it("confirmWorkflowProblemPrompt：注入 problem 后真正启动", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r-ok" }));
    seed({
      workflowFileRead: vi.fn(async () => ({ ok: true as const, content: PROBLEM_YAML })),
      sessionWorkflowStart: start,
    });
    await useStore.getState().startArmedWorkflow({
      workflowName: "multi-llm-problem-review-opt",
      cwd: "/tmp/proj",
    });
    expect(useStore.getState().workflowProblemPrompt).not.toBeNull();
    const confirmed = await useStore.getState().confirmWorkflowProblemPrompt("为何空跑？");
    expect(confirmed.ok).toBe(true);
    expect(confirmed.runId).toBe("r-ok");
    expect(useStore.getState().workflowProblemPrompt).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
    const call = start.mock.calls[0]?.[0] as { params?: Record<string, unknown> };
    expect(call.params?.problem).toBe("为何空跑？");
    expect(call.params?.prompt).toBe("为何空跑？");
  });

  it("已有 prompt 时直接启动（不弹窗）", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r2" }));
    seed({
      workflowFileRead: vi.fn(async () => ({ ok: true as const, content: PROBLEM_YAML })),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startArmedWorkflow({
      workflowName: "multi-llm-problem-review-opt",
      cwd: "/tmp/proj",
      prompt: "已填问题",
    });
    expect(r.ok).toBe(true);
    expect(r.needsInput).toBeUndefined();
    expect(useStore.getState().workflowProblemPrompt).toBeNull();
    expect(start).toHaveBeenCalled();
  });

  it("无 $PROBLEM 的固定工作流不拦截", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r3" }));
    seed({
      workflowFileRead: vi.fn(async () => ({ ok: true as const, content: FIXED_YAML })),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startArmedWorkflow({
      workflowName: "fixed-lint",
      cwd: "/tmp/proj",
    });
    expect(r.ok).toBe(true);
    expect(useStore.getState().workflowProblemPrompt).toBeNull();
    expect(start).toHaveBeenCalled();
  });

  it("startArmedGlobalWorkflow：同样走问题闸门", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r4" }));
    seed({
      workflowGlobalRead: vi.fn(async () => ({ ok: true as const, content: PROBLEM_YAML })),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startArmedGlobalWorkflow({
      name: "multi-llm-problem-review-opt",
      cwd: "/tmp/proj",
    });
    expect(r.needsInput).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(useStore.getState().workflowProblemPrompt?.yaml).toContain("$PROBLEM");
  });
});
