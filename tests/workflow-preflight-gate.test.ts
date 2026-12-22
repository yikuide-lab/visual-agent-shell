import { describe, expect, it, vi, beforeEach } from "vitest";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";

const UNBOUND = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: do it
`;

const VALID = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      capability: analysis
      prompt: do it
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
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, activeProjectPath: "/tmp/proj" },
    sessions: { s1: session },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    workflowPreflight: null,
    creating: false,
    kernels: [{ kernel: "workflow", available: true, label: "Workflow" } as never],
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("工作流启动统一 preflight 闸门", () => {
  it("assertWorkflowLaunchReady：物理未绑定 → 写入 workflowPreflight 并返回 false", async () => {
    seed({
      workflowSettingsGet: vi.fn(async () => defaultWorkflowSettings()),
    });
    const ok = await useStore.getState().assertWorkflowLaunchReady(UNBOUND, {
      workflowName: "demo",
      cwd: "/tmp/proj",
      resumeMode: "inline",
      yaml: UNBOUND,
      sessionId: "s1",
    });
    expect(ok).toBe(false);
    const pending = useStore.getState().workflowPreflight;
    expect(pending?.report.ok).toBe(false);
    expect(pending?.resumeMode).toBe("inline");
    expect(pending?.report.issues.some((i) => i.stepId === "plan")).toBe(true);
  });

  it("startWorkflow(yaml)：预检失败时不调用 sessionWorkflowStart", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r1" }));
    seed({
      workflowSettingsGet: vi.fn(async () => defaultWorkflowSettings()),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startWorkflow({ yaml: UNBOUND });
    expect(r.ok).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(useStore.getState().workflowPreflight?.workflowName).toBe("demo");
  });

  it("startWorkflow(yaml)：预检通过后调用 sessionWorkflowStart", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r1" }));
    const wf = defaultWorkflowSettings();
    wf.capabilityBindings = [
      { capability: "analysis", difficulty: "standard", models: ["openai/gpt-4o"] },
    ];
    seed({
      workflowSettingsGet: vi.fn(async () => wf),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startWorkflow({ yaml: VALID, params: { prompt: "hi" } });
    expect(r.ok).toBe(true);
    expect(start).toHaveBeenCalled();
    expect(useStore.getState().workflowPreflight).toBeNull();
  });

  it("startArmedWorkflow：读盘后走同一闸门", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r1" }));
    seed({
      workflowFileRead: vi.fn(async () => ({ ok: true as const, content: UNBOUND })),
      workflowSettingsGet: vi.fn(async () => defaultWorkflowSettings()),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startArmedWorkflow({
      workflowName: "demo",
      cwd: "/tmp/proj",
    });
    expect(r.ok).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(useStore.getState().workflowPreflight?.resumeMode).toBe("armed");
  });

  // 全局工作流内联启动（定义不在项目库，按名寻址必然失败）
  it("startArmedGlobalWorkflow：读全局正文并以 yaml 内联启动，不按名寻址", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r1" }));
    const wf = defaultWorkflowSettings();
    wf.capabilityBindings = [
      { capability: "analysis", difficulty: "standard", models: ["openai/gpt-4o"] },
    ];
    seed({
      workflowGlobalRead: vi.fn(async () => ({ ok: true as const, content: VALID })),
      workflowFileRead: vi.fn(async () => ({ ok: false as const, error: "不应读项目库" })),
      workflowSettingsGet: vi.fn(async () => wf),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startArmedGlobalWorkflow({
      name: "daily-report",
      cwd: "/tmp/proj",
    });
    expect(r.ok).toBe(true);
    // 以内联 yaml 启动，不传 workflowName（引擎只认 cwd，按名找不到）
    const arg = start.mock.calls[0][0] as Record<string, unknown>;
    expect(arg.yaml).toBe(VALID);
    expect(arg.workflowName).toBeUndefined();
  });

  it("startArmedGlobalWorkflow：全局库读不到时如实报错，不静默回落按名启动", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r1" }));
    seed({
      workflowGlobalRead: vi.fn(async () => ({ ok: false as const, error: "文件不存在: x" })),
      workflowSettingsGet: vi.fn(async () => defaultWorkflowSettings()),
      sessionWorkflowStart: start,
    });
    const r = await useStore.getState().startArmedGlobalWorkflow({
      name: "missing",
      cwd: "/tmp/proj",
    });
    expect(r.ok).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it("retryArmedWorkflow：inline 模式用暂存 yaml 调 startWorkflow", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r1" }));
    const wf = defaultWorkflowSettings();
    wf.capabilityBindings = [
      { capability: "analysis", difficulty: "standard", models: ["openai/gpt-4o"] },
    ];
    seed({
      workflowSettingsGet: vi.fn(async () => wf),
      sessionWorkflowStart: start,
    });
    useStore.setState({
      workflowPreflight: {
        workflowName: "demo",
        cwd: "/tmp/proj",
        resumeMode: "inline",
        yaml: VALID,
        sessionId: "s1",
        report: { ok: false, conceptOk: true, physicalOk: false, issues: [] },
      },
    });
    useStore.getState().retryArmedWorkflow();
    await vi.waitFor(() => expect(start).toHaveBeenCalled());
    expect(start.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "s1",
      yaml: VALID,
    });
  });
});
