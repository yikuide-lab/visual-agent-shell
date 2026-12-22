// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import {
  collectBackgroundTasks,
  emptySession,
  useStore,
  type SessionState,
  type WorkflowRunView,
} from "../src/renderer/store";
import { StatusBarBackgroundTasks } from "../src/renderer/components/StatusBarBackgroundTasks";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

function liveRun(partial: Partial<WorkflowRunView> & { runId: string }): WorkflowRunView {
  return {
    runId: partial.runId,
    workflowName: partial.workflowName,
    status: partial.status ?? "running",
    steps: partial.steps ?? {},
    order: partial.order ?? [],
    shared: {},
    sharedUpdates: 0,
    startedAt: partial.startedAt ?? 1,
  };
}

describe("collectBackgroundTasks", () => {
  it("收集 live workflow runs，并标记活动会话", () => {
    const chat = emptySession("chat");
    chat.meta.title = "聊天";
    const wf = emptySession("wf");
    wf.meta.title = "WF";
    wf.workflow.runs = {
      r1: liveRun({ runId: "r1", workflowName: "deploy", status: "running", startedAt: 10 }),
    };
    wf.workflow.runOrder = ["r1"];
    const items = collectBackgroundTasks({ chat, wf }, "chat");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      sessionId: "wf",
      runId: "r1",
      kind: "workflow",
      isActiveSession: false,
      label: "WF · deploy",
    });
  });

  it("无 live Run 时计入 busy / 待授权", () => {
    const busy = { ...emptySession("b1"), busy: true, meta: { ...emptySession("b1").meta, title: "忙" } };
    const perm = emptySession("p1");
    perm.meta.title = "授权";
    perm.permissions = [
      { id: "req1", sessionId: "p1", title: "Bash", options: [{ id: "allow", label: "Allow" }] },
    ];
    const items = collectBackgroundTasks({ b1: busy, p1: perm }, null);
    expect(items.map((i) => i.kind).sort()).toEqual(["busy", "permission"]);
  });
});

describe("startArmedWorkflow headless", () => {
  beforeEach(() => {
    useStore.setState({
      bridge: {
        sessionCreate: vi.fn(async () => ({
          sessionId: "wf-new",
          kernelSessionId: "k1",
          cwd: "/proj",
        })),
        sessionWorkflowStart: vi.fn(async () => ({ ok: true, runId: "run-1" })),
        workflowFileRead: vi.fn(async () => ({
          ok: true,
          content: "apiVersion: workflow.vas/v1\nkind: Workflow\nmetadata:\n  name: demo\nspec:\n  steps: []\n",
        })),
        workflowStepPinsGet: vi.fn(async () => ({ ok: true, pins: {} })),
      } as unknown as DesktopBridge,
      connection: "ready",
      creating: false,
      kernels: [{ kernel: "workflow", label: "Workflow", available: true }],
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      sessions: {
        chat: {
          ...emptySession("chat"),
          meta: { ...emptySession("chat").meta, sessionId: "chat", cwd: "/proj", title: "聊天", kernel: "llm" },
        },
      },
      sessionOrder: ["chat"],
      activeSessionId: "chat",
      appNotices: [],
      workflowProblemPrompt: null,
      workflowPreflight: null,
    });
  });

  it("headless 启动后保留活动会话", async () => {
    // assertWorkflowLaunchReady 会走绑定/预检；最小桩：直接 spy
    const ready = vi.spyOn(useStore.getState(), "assertWorkflowLaunchReady").mockResolvedValue(true);
    await act(async () => {
      await useStore.getState().startArmedWorkflow({
        workflowName: "demo",
        cwd: "/proj",
        headless: true,
        skipProblemGate: true,
      });
    });
    expect(useStore.getState().activeSessionId).toBe("chat");
    expect(useStore.getState().bridge?.sessionWorkflowStart).toHaveBeenCalled();
    ready.mockRestore();
  });

  it("非活动会话的 run.started 不打开拓扑", () => {
    useStore.setState({
      activeSessionId: "chat",
      workflowTopologyOpen: false,
      sessions: {
        chat: emptySession("chat"),
        wf: emptySession("wf"),
      },
      sessionOrder: ["chat", "wf"],
    });
    act(() => {
      useStore.getState().handleEvent("wf", {
        type: "workflow.run.started",
        runId: "r9",
        workflowName: "bg",
      } as never);
    });
    expect(useStore.getState().workflowTopologyOpen).toBe(false);
    expect(useStore.getState().activeSessionId).toBe("chat");
  });
});

describe("StatusBarBackgroundTasks", () => {
  it("点击列表项 reveal 任务详情", () => {
    const wf: SessionState = emptySession("wf");
    wf.meta.title = "WF";
    wf.workflow.runs = { r1: liveRun({ runId: "r1", workflowName: "pipe" }) };
    wf.workflow.runOrder = ["r1"];
    const revealBackgroundTask = vi.fn();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      sessions: { wf },
      sessionOrder: ["wf"],
      activeSessionId: "other",
      revealBackgroundTask,
    });
    render(<StatusBarBackgroundTasks />);
    fireEvent.click(screen.getByTestId("statusbar-bg-tasks-btn"));
    expect(screen.getByTestId("statusbar-bg-tasks-list")).toBeTruthy();
    fireEvent.click(screen.getByTestId("statusbar-bg-task-wf:wf:r1"));
    expect(revealBackgroundTask).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "wf", runId: "r1" }),
    );
  });
});
