// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { applyEvent, emptySession, useStore, type SessionState } from "../src/renderer/store";
import { WorkflowRunSection } from "../src/renderer/components/WorkflowRunSection";
import { WorkflowPanel } from "../src/renderer/components/WorkflowPanel";
import { ChatView } from "../src/renderer/components/ChatView";
import type { AgentEvent } from "../src/shared/protocol";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

function sessionWithRun(): SessionState {
  let s = emptySession("s1");
  const seq: AgentEvent[] = [
    {
      type: "workflow.run.started",
      runId: "r1",
      workflowName: "self-feedback",
      topology: [
        { id: "plan", type: "llm", status: "pending", deps: [] },
        { id: "execute", type: "task", status: "pending", deps: ["plan"] },
      ],
    },
    {
      type: "workflow.run.updated",
      runId: "r1",
      status: "running",
      steps: [
        { id: "plan", type: "llm", status: "running", deps: [] },
        { id: "execute", type: "task", status: "pending", deps: ["plan"] },
      ],
    },
  ];
  for (const e of seq) s = applyEvent(s, e);
  return s;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useStore.setState({
    bridge: {} as never,
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    appNotices: [],
    workflowTopologyOpen: false,
    workflowOpen: false,
    vasAgentOpen: true,
    notesOpen: true,
    sessionPanelOpen: true,
    resultPanelOpen: true,
    workflowStepFocus: null,
  });
});

describe("focusWorkflowRun（执行记录 → 拓扑侧栏）", () => {
  it("store：打开拓扑并让出 VAS Agent / 笔记 / 会话 / 结果侧栏", () => {
    useStore.getState().focusWorkflowRun({ sessionId: "s1", runId: "r1", stepId: "plan" });
    const s = useStore.getState();
    expect(s.workflowStepFocus).toEqual({ sessionId: "s1", runId: "r1", stepId: "plan" });
    expect(s.workflowTopologyOpen).toBe(true);
    expect(s.vasAgentOpen).toBe(false);
    expect(s.notesOpen).toBe(false);
    expect(s.sessionPanelOpen).toBe(false);
    expect(s.resultPanelOpen).toBe(false);
  });

  it("setWorkflowStepFocus 不强制打开拓扑、不关 VAS Agent（自动跟随用）", () => {
    useStore.getState().setWorkflowStepFocus({ sessionId: "s1", runId: "r1", stepId: "plan" });
    const s = useStore.getState();
    expect(s.workflowStepFocus?.stepId).toBe("plan");
    expect(s.workflowTopologyOpen).toBe(false);
    expect(s.vasAgentOpen).toBe(true);
  });

  it("点击 Run 名称：打开拓扑并关闭 vasAgentOpen", () => {
    const session = sessionWithRun();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    render(
      <>
        <WorkflowRunSection session={session} />
        <WorkflowPanel />
      </>,
    );
    expect(screen.queryByTestId("wf-topology-dock")).toBeNull();
    fireEvent.click(screen.getByTestId("wf-run-focus-r1"));
    const s = useStore.getState();
    expect(s.workflowTopologyOpen).toBe(true);
    expect(s.vasAgentOpen).toBe(false);
    expect(s.workflowStepFocus?.sessionId).toBe("s1");
    expect(s.workflowStepFocus?.runId).toBe("r1");
    // 拓扑打开后自动跟随当前 running 步骤（plan）
    expect(s.workflowStepFocus?.stepId).toBe("plan");
    expect(screen.getByTestId("wf-topology-dock")).toBeTruthy();
  });

  it("点击执行解释步骤：打开拓扑并高亮对应节点", () => {
    const session = sessionWithRun();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    render(
      <>
        <WorkflowRunSection session={session} />
        <WorkflowPanel />
      </>,
    );
    const entries = screen.getAllByTestId("wf-narrative-step-plan");
    fireEvent.click(entries[entries.length - 1]!);
    const s = useStore.getState();
    expect(s.workflowTopologyOpen).toBe(true);
    expect(s.vasAgentOpen).toBe(false);
    expect(s.workflowStepFocus?.stepId).toBe("plan");
    expect(screen.getByTestId("wf-topology-dock")).toBeTruthy();
    const planHit = screen.getByTestId("wf-bird-node-plan");
    expect(planHit.getAttribute("class") ?? "").toContain("is-selected");
    const planRect = planHit.querySelector("rect.wf-graph-node");
    expect(planRect?.getAttribute("class") ?? "").toContain("is-selected");
    expect(screen.getByTestId("wf-bird-node-plan-select-aura")).toBeTruthy();
  });

  it("钢琴轨点击 workflow section：打开拓扑并定位 run", () => {
    // startedAt 对齐消息时间，保证 Run 落在末回合；多回合触发 showRail
    let session = sessionWithRun();
    const run = session.workflow.runs.r1!;
    const startedAt = 10_500;
    session = {
      ...session,
      items: [
        { kind: "user", text: "跑一下", ts: 10_000 },
        { kind: "assistant", text: "好的", ts: 10_100 },
        { kind: "user", text: "再来一轮", ts: 20_000 },
        { kind: "assistant", text: "继续", ts: 20_100 },
        { kind: "user", text: "启动工作流", ts: 10_400 },
      ],
      workflow: {
        ...session.workflow,
        runs: {
          ...session.workflow.runs,
          r1: { ...run, startedAt },
        },
      },
    };
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    render(<ChatView session={session} />);
    expect(screen.getByTestId("chat-rail")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-rail-sec-wf-r1"));
    const s = useStore.getState();
    expect(s.workflowTopologyOpen).toBe(true);
    expect(s.vasAgentOpen).toBe(false);
    expect(s.workflowStepFocus?.sessionId).toBe("s1");
    expect(s.workflowStepFocus?.runId).toBe("r1");
  });

  it("workflow.run.started 入站时自动开拓扑并让出 VAS Agent", () => {
    const session = emptySession("s1");
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      vasAgentOpen: true,
      workflowTopologyOpen: false,
    });
    useStore.getState().handleEvent("s1", {
      type: "workflow.run.started",
      runId: "r-new",
      workflowName: "fresh",
      topology: [{ id: "a", type: "llm", status: "pending", deps: [] }],
    });
    const s = useStore.getState();
    expect(s.workflowTopologyOpen).toBe(true);
    expect(s.vasAgentOpen).toBe(false);
  });
});
