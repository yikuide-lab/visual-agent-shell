// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import {
  applyEvent,
  emptySession,
  emptyWorkflow,
  useStore,
  type SessionState,
} from "../src/renderer/store";
import { WorkflowPanel } from "../src/renderer/components/WorkflowPanel";
import { WorkflowGateModal } from "../src/renderer/components/WorkflowGateModal";
import type { AgentEvent } from "../src/shared/protocol";
import type { DesktopBridge } from "../src/shared/bridge";

/** 复刻 mock-workflow-agent 的真实事件序列（router → 并行评审 → awaiting gate）。 */
function sessionWithWorkflow(sessionId = "s1"): SessionState {
  let s = emptySession(sessionId);
  const seq: AgentEvent[] = [
    { type: "workflow.capabilities", stepTypes: ["script", "llm", "approval"], features: ["gates"] },
    { type: "workflow.run.started", runId: "r1", workflowName: "parallel-review", maxConcurrency: 2 },
    { type: "workflow.step.dispatched", runId: "r1", stepId: "router", dispatchId: "d1", stepType: "llm" },
    { type: "workflow.step.settled", runId: "r1", stepId: "router", dispatchId: "d1", status: "succeeded" },
    {
      type: "workflow.shared.updated",
      runId: "r1",
      shared: { vision_append: "目标：评审", router_plan: { plan: "x" } },
    },
    { type: "workflow.step.dispatched", runId: "r1", stepId: "review-security", dispatchId: "d2", stepType: "llm" },
    {
      type: "workflow.run.updated",
      runId: "r1",
      status: "awaiting_gate",
      steps: [
        { id: "router", type: "llm", status: "succeeded" },
        { id: "review-security", type: "llm", status: "running" },
        { id: "gate", type: "approval", status: "pending" },
      ],
    },
    {
      type: "workflow.gate.requested",
      request: {
        id: "g1",
        runId: "r1",
        stepId: "gate",
        question: "继续吗？",
        options: ["approved", "rejected"],
        token: "tok-1",
      },
    },
  ];
  for (const e of seq) s = applyEvent(s, e);
  return s;
}

function seed(session: SessionState, bridge?: Partial<DesktopBridge>): void {
  useStore.setState({
    bridge: (bridge ?? {}) as DesktopBridge,
    sessions: { [session.meta.sessionId]: session },
    sessionOrder: [session.meta.sessionId],
    activeSessionId: session.meta.sessionId,
    appNotices: [],
    workflowTopologyOpen: true,
    workflowOpen: false,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("applyEvent · workflow.* 归约", () => {
  it("run/step/shared/gate 全链路归约", () => {
    const s = sessionWithWorkflow();
    expect(Object.keys(s.workflow.runs)).toEqual(["r1"]);
    const run = s.workflow.runs.r1;
    expect(run.workflowName).toBe("parallel-review");
    expect(run.maxConcurrency).toBe(2);
    expect(run.status).toBe("awaiting_gate");
    // order 按 dispatch/run.updated 首见序，run.updated 补齐了未派发的 gate 步骤
    expect(run.order).toEqual(["router", "review-security", "gate"]);
    expect(run.steps.router.status).toBe("succeeded");
    expect(run.steps["review-security"].status).toBe("running");
    expect(run.steps.gate.stepType).toBe("approval");
    expect(run.shared.router_plan).toEqual({ plan: "x" });
    expect(run.sharedUpdates).toBe(1);
    expect(s.workflow.gates.map((g) => g.id)).toEqual(["g1"]);
    expect(s.workflow.capabilities?.stepTypes).toContain("approval");
  });

  it("gate.resolved 幂等移除；重复事件返回原引用", () => {
    let s = sessionWithWorkflow();
    s = applyEvent(s, { type: "workflow.gate.resolved", gateId: "g1", decision: "approved" });
    expect(s.workflow.gates).toHaveLength(0);
    expect(applyEvent(s, { type: "workflow.gate.resolved", gateId: "g1", decision: "approved" })).toBe(s);
  });

  it("run.failed 记录错误、run.completed 更新状态", () => {
    let s = sessionWithWorkflow();
    s = applyEvent(s, { type: "workflow.run.failed", runId: "r1", error: "gate rejected" });
    expect(s.workflow.runs.r1.status).toBe("failed");
    expect(s.workflow.runs.r1.error).toBe("gate rejected");
    s = applyEvent(s, { type: "workflow.run.completed", runId: "r1", status: "completed" });
    expect(s.workflow.runs.r1.status).toBe("completed");
  });

  it("未知 runId 的 step/shared 事件懒建骨架不丢步", () => {
    let s = emptySession("s2");
    s = applyEvent(s, {
      type: "workflow.step.dispatched",
      runId: "rx",
      stepId: "a",
      dispatchId: "d",
      stepType: "script",
    });
    expect(s.workflow.runs.rx.order).toEqual(["a"]);
    expect(s.workflow.runs.rx.steps.a.status).toBe("running");
    s = applyEvent(s, { type: "workflow.shared.updated", runId: "rx", shared: { k: 1 } });
    expect(s.workflow.runs.rx.shared).toEqual({ k: 1 });
  });

  it("gate.requested 按 id 去重", () => {
    const s = sessionWithWorkflow();
    const dup = { ...s.workflow.gates[0] };
    const next = applyEvent(s, { type: "workflow.gate.requested", request: dup });
    expect(next).toBe(s);
  });
});

describe("WorkflowPanel", () => {
  it("渲染全局鸟瞰图，不含设计器 Tab", () => {
    seed(sessionWithWorkflow());
    render(<WorkflowPanel />);
    expect(screen.getByText("parallel-review")).toBeTruthy();
    expect(screen.getByText("等待审批")).toBeTruthy();
    expect(screen.getByTestId("wf-birdseye-r1")).toBeTruthy();
    expect(screen.getByTestId("wf-bird-node-router")).toBeTruthy();
    expect(screen.queryByText("设计器")).toBeNull();
  });

  it("无 Run 时不渲染", () => {
    seed({ ...emptySession("s3"), workflow: emptyWorkflow() });
    const { container } = render(<WorkflowPanel />);
    expect(container.innerHTML).toBe("");
  });
});

describe("WorkflowGateModal", () => {
  it("展示队首门禁；approved 经 bridge.sessionResolveGate 携 token 送回", async () => {
    const resolve = vi.fn(async () => ({ ok: true as const }));
    const session = sessionWithWorkflow();
    seed(session, { sessionResolveGate: resolve });
    render(<WorkflowGateModal session={session} />);
    expect(screen.getByText("继续吗？")).toBeTruthy();
    expect(screen.getByText(/tok-1/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "approved" }));
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith({
        sessionId: "s1",
        runId: "r1",
        gateId: "g1",
        decision: "approved",
        token: "tok-1",
      }),
    );
    // 乐观移除：store 侧队列已清空
    expect(useStore.getState().sessions.s1.workflow.gates).toHaveLength(0);
  });

  it("决议发送失败时回滚队列并给出应用通知", async () => {
    const resolve = vi.fn(async () => ({ ok: false, error: "内核不可达" }));
    const session = sessionWithWorkflow();
    seed(session, { sessionResolveGate: resolve });
    render(<WorkflowGateModal session={session} />);
    fireEvent.click(screen.getByRole("button", { name: "approved" }));
    await waitFor(() => {
      expect(useStore.getState().sessions.s1.workflow.gates.map((g) => g.id)).toEqual(["g1"]);
      expect(
        useStore.getState().appNotices.some((n) => n.message.includes("审批结果发送失败")),
      ).toBe(true);
    });
  });

  it("无门禁时不渲染", () => {
    const session = { ...emptySession("s4"), workflow: emptyWorkflow() };
    const { container } = render(<WorkflowGateModal session={session} />);
    expect(container.innerHTML).toBe("");
  });
});
