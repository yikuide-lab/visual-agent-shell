// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { applyEvent, emptySession, useStore, type SessionState } from "../src/renderer/store";
import { WorkflowRunSection } from "../src/renderer/components/WorkflowRunSection";
import { WorkflowPanel } from "../src/renderer/components/WorkflowPanel";
import type { AgentEvent } from "../src/shared/protocol";

function sessionWithTopology(): SessionState {
  let s = emptySession("s1");
  const seq: AgentEvent[] = [
    {
      type: "workflow.run.started",
      runId: "r1",
      workflowName: "self-feedback",
      topology: [
        { id: "plan", type: "llm", status: "pending", deps: [] },
        { id: "execute", type: "task", status: "pending", deps: ["plan"] },
        { id: "reflect", type: "llm", status: "pending", deps: ["execute"] },
      ],
    },
    {
      type: "workflow.run.updated",
      runId: "r1",
      status: "running",
      steps: [
        { id: "plan", type: "llm", status: "running", deps: [] },
        { id: "execute", type: "task", status: "pending", deps: ["plan"] },
        { id: "reflect", type: "llm", status: "pending", deps: ["execute"] },
      ],
    },
  ];
  for (const e of seq) s = applyEvent(s, e);
  return s;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useStore.setState({
    bridge: {} as never,
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    appNotices: [],
    workflowTopologyOpen: true,
    workflowOpen: false,
  });
});

describe("WorkflowBirdseye", () => {
  it("renders birdseye with panorama/focus toggles", () => {
    const session = sessionWithTopology();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    render(<WorkflowPanel />);
    const bird = screen.getByTestId("wf-birdseye-r1");
    expect(bird).toBeTruthy();
    expect(bird.querySelector(".wf-birdseye-toolbar-primary")).toBeTruthy();
    expect(bird.querySelector(".wf-birdseye-toolbar-aside")).toBeTruthy();
    expect(screen.getByTestId("wf-bird-node-plan")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-nav-focus"));
    expect(screen.getByTestId("wf-nav-focus").className).toContain("active");
  });

  it("拓扑图设计按钮打开工作室设计页", () => {
    const session = sessionWithTopology();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      workflowOpen: false,
      workflowDesignerOpen: false,
    });
    render(<WorkflowPanel />);
    fireEvent.click(screen.getByTestId("wf-bird-open-design"));
    const s = useStore.getState();
    expect(s.workflowDesignerOpen).toBe(false);
    expect(s.workflowOpen).toBe(true);
    expect(s.workflowStudioPage).toBe("design");
    expect(s.workflowDesignTarget).toBe("self-feedback");
    expect(s.workflowDesignLayerTarget).toBe("cdm");
  });

  it("点击鸟瞰节点高亮对应执行解释", () => {
    const session = sessionWithTopology();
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
    fireEvent.click(screen.getByTestId("wf-bird-node-plan"));
    expect(useStore.getState().workflowStepFocus).toEqual({
      sessionId: "s1",
      runId: "r1",
      stepId: "plan",
      follow: "pinned",
    });
    const selected = screen.getAllByTestId("wf-narrative-step-plan").filter((el) => el.className.includes("is-selected"));
    expect(selected.length).toBeGreaterThan(0);
    expect(screen.getByTestId("wf-birdseye-svg").getAttribute("class") ?? "").toContain("has-step-selection");
    expect(screen.getByTestId("wf-bird-node-plan").getAttribute("class") ?? "").toContain("is-selected");
    expect(screen.getByTestId("wf-bird-node-plan-select-aura")).toBeTruthy();
    const narrativeList = document.querySelector(".wf-narrative-list");
    expect(narrativeList?.classList.contains("has-step-selection")).toBe(true);
  });

  it("运行中无选中时鸟瞰跟随当前步骤", () => {
    const session = sessionWithTopology();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      workflowStepFocus: null,
    });
    render(<WorkflowPanel />);
    expect(useStore.getState().workflowStepFocus).toEqual({
      sessionId: "s1",
      runId: "r1",
      stepId: "plan",
      follow: "auto",
    });
    const hit = screen.getByTestId("wf-bird-node-plan");
    expect(hit.getAttribute("class") ?? "").toContain("is-selected");
    expect(hit.getAttribute("data-selected")).toBe("true");
    const rect = hit.querySelector("rect.wf-graph-node");
    expect(rect?.getAttribute("class") ?? "").toContain("is-selected");
    expect(screen.getByTestId("wf-birdseye-svg").getAttribute("data-has-selection")).toBe("true");
    expect(screen.getByTestId("wf-bird-node-plan-select-aura").getAttribute("class") ?? "").toContain(
      "wf-graph-node-select-aura",
    );
  });

  it("出错后自愈或旁路继续时呼吸跟随靠后的 running，手动点选则停住", () => {
    let session = sessionWithTopology();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      workflowStepFocus: null,
      workflowTopologyOpen: true,
    });
    render(<WorkflowPanel />);
    expect(useStore.getState().workflowStepFocus?.stepId).toBe("plan");

    session = applyEvent(session, {
      type: "workflow.run.updated",
      runId: "r1",
      status: "running",
      steps: [
        { id: "plan", type: "llm", status: "failed", deps: [] },
        { id: "execute", type: "task", status: "running", deps: ["plan"] },
        { id: "reflect", type: "llm", status: "pending", deps: ["execute"] },
      ],
    });
    act(() => {
      useStore.setState({ sessions: { s1: session } });
    });
    expect(useStore.getState().workflowStepFocus?.stepId).toBe("execute");
    expect(useStore.getState().workflowStepFocus?.follow).toBe("auto");
    const execRect = screen.getByTestId("wf-bird-node-execute").querySelector("rect.wf-graph-node");
    expect(execRect?.getAttribute("class") ?? "").toContain("is-selected");
    expect(execRect?.getAttribute("class") ?? "").toContain("s-running");
    const planRect = screen.getByTestId("wf-bird-node-plan").querySelector("rect.wf-graph-node");
    expect(planRect?.getAttribute("class") ?? "").not.toContain("is-selected");
    expect(planRect?.getAttribute("class") ?? "").toContain("s-failed");

    fireEvent.click(screen.getByTestId("wf-bird-node-plan"));
    expect(useStore.getState().workflowStepFocus?.follow).toBe("pinned");
    session = applyEvent(session, {
      type: "workflow.run.updated",
      runId: "r1",
      status: "running",
      steps: [
        { id: "plan", type: "llm", status: "failed", deps: [] },
        { id: "execute", type: "task", status: "succeeded", deps: ["plan"] },
        { id: "reflect", type: "llm", status: "running", deps: ["execute"] },
      ],
    });
    act(() => {
      useStore.setState({ sessions: { s1: session } });
    });
    expect(useStore.getState().workflowStepFocus?.stepId).toBe("plan");
  });

  it("点击执行解释高亮对应鸟瞰节点", () => {
    let session = sessionWithTopology();
    session = applyEvent(session, {
      type: "workflow.run.updated",
      runId: "r1",
      status: "running",
      steps: [
        { id: "plan", type: "llm", status: "succeeded", deps: [] },
        { id: "execute", type: "task", status: "running", deps: ["plan"] },
        { id: "reflect", type: "llm", status: "pending", deps: ["execute"] },
      ],
    });
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      workflowStepFocus: null,
    });
    render(
      <>
        <WorkflowRunSection session={session} />
        <WorkflowPanel />
      </>,
    );
    const entries = screen.getAllByTestId("wf-narrative-step-plan");
    fireEvent.click(entries[entries.length - 1]!);
    expect(useStore.getState().workflowStepFocus?.stepId).toBe("plan");
    const planRect = screen.getByTestId("wf-bird-node-plan").querySelector("rect.wf-graph-node");
    expect(planRect?.getAttribute("class") ?? "").toContain("is-selected");
    const execEntries = screen.getAllByTestId("wf-narrative-step-execute");
    fireEvent.click(execEntries[execEntries.length - 1]!);
    expect(useStore.getState().workflowStepFocus?.stepId).toBe("execute");
    const execRect = screen.getByTestId("wf-bird-node-execute").querySelector("rect.wf-graph-node");
    expect(execRect?.getAttribute("class") ?? "").toContain("is-selected");
  });

  it("空图 Run 显示监督者生长占位", () => {
    let s = emptySession("s1");
    s = applyEvent(s, {
      type: "workflow.run.started",
      runId: "r-empty",
      workflowName: "seedless",
      topology: [],
      dynamicMode: "seedless",
    });
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      workflowTopologyOpen: true,
    });
    render(<WorkflowPanel />);
    expect(screen.getByTestId("wf-topology-dock")).toBeTruthy();
    expect(screen.getByTestId("wf-birdseye-growing")).toBeTruthy();
    const chip = screen.getByTestId("wf-birdseye-dynamic-mode");
    expect(chip.getAttribute("data-mode")).toBe("seedless");
    expect(chip.textContent).toMatch(/无种子/);
  });

  it("常规模式 Run 显示动态模式 chip", () => {
    let s = sessionWithTopology();
    s = applyEvent(s, {
      type: "workflow.run.started",
      runId: "r1",
      workflowName: "conventional-demo",
      topology: [
        { id: "plan", type: "llm", status: "pending", deps: [] },
        { id: "execute", type: "task", status: "pending", deps: ["plan"] },
        { id: "reflect", type: "llm", status: "pending", deps: ["execute"] },
      ],
      dynamicMode: "conventional",
    });
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      workflowTopologyOpen: true,
    });
    render(<WorkflowPanel />);
    const chip = screen.getByTestId("wf-birdseye-dynamic-mode");
    expect(chip.getAttribute("data-mode")).toBe("conventional");
    expect(chip.textContent).toMatch(/常规/);
  });

  it("superseded 节点带 s-superseded 状态类", () => {
    let s = sessionWithTopology();
    s = applyEvent(s, {
      type: "workflow.spec.patched",
      runId: "r1",
      rationale: "retire plan",
      steps: [
        { id: "plan", type: "llm", status: "superseded", deps: [] },
        { id: "execute", type: "task", status: "pending", deps: [] },
        { id: "reflect", type: "llm", status: "pending", deps: ["execute"] },
      ],
      diff: { add: [], remove: [], rewrite: [], supersede: ["plan"] },
    });
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    render(<WorkflowPanel />);
    const rect = screen.getByTestId("wf-bird-node-plan").querySelector("rect.wf-graph-node");
    expect(rect?.getAttribute("class") ?? "").toContain("s-superseded");
    const diffs = screen.getAllByTestId("wf-patch-diff");
    expect(diffs.some((el) => el.textContent?.includes("†plan"))).toBe(true);
  });

  it("spec.patched updates order and patchLog", () => {
    let s = sessionWithTopology();
    s = applyEvent(s, {
      type: "workflow.spec.patched",
      runId: "r1",
      rationale: "add recovery",
      steps: [
        { id: "plan", type: "llm", status: "succeeded", deps: [] },
        { id: "execute", type: "task", status: "pending", deps: ["plan"] },
        { id: "recover", type: "llm", status: "pending", deps: ["plan"] },
        { id: "reflect", type: "llm", status: "pending", deps: ["execute", "recover"] },
      ],
      diff: { add: ["recover"], remove: [], rewrite: [] },
    });
    expect(s.workflow.runs.r1.order).toContain("recover");
    expect(s.workflow.runs.r1.steps.recover.deps).toEqual(["plan"]);
    expect(s.workflow.runs.r1.patchLog?.[0]?.rationale).toBe("add recovery");
    expect(s.workflow.runs.r1.patchLog?.[0]?.diff?.add).toEqual(["recover"]);
  });

  it("spec.patched 无 diff 时从前后 order 推断增删", () => {
    let s = sessionWithTopology();
    s = applyEvent(s, {
      type: "workflow.spec.patched",
      runId: "r1",
      rationale: "drop reflect",
      steps: [
        { id: "plan", type: "llm", status: "succeeded", deps: [] },
        { id: "execute", type: "task", status: "pending", deps: ["plan"] },
      ],
    });
    expect(s.workflow.runs.r1.patchLog?.[0]?.diff?.remove).toContain("reflect");
  });


  it("监督者改图 gate 进入队列", () => {
    let s = sessionWithTopology();
    s = applyEvent(s, {
      type: "workflow.gate.requested",
      request: {
        id: "gate-supervisor-patch-1",
        runId: "r1",
        stepId: "__supervisor_patch__",
        question: "监督者建议改图",
        options: ["apply", "reject"],
      },
    });
    expect(s.workflow.gates[0]?.stepId).toBe("__supervisor_patch__");
    expect(s.workflow.gates[0]?.options).toContain("apply");
  });

  it("缩放入口：工具条放大与滚轮缩放改变 SVG 尺寸", () => {
    const session = sessionWithTopology();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    const { container } = render(<WorkflowPanel />);
    const svg = container.querySelector(".wf-birdseye-svg") as SVGSVGElement;
    const base = Number(svg.getAttribute("width"));

    fireEvent.click(screen.getByTestId("graph-zoom-in"));
    const afterIn = Number(
      (container.querySelector(".wf-birdseye-svg") as SVGSVGElement).getAttribute("width"),
    );
    expect(afterIn).toBeGreaterThan(base);

    fireEvent.click(screen.getByTestId("graph-zoom-reset"));
    expect(Number((container.querySelector(".wf-birdseye-svg") as SVGSVGElement).getAttribute("width"))).toBe(base);

    const viewport = container.querySelector(".wf-birdseye-viewport") as HTMLElement;
    fireEvent.wheel(viewport, { deltaY: -120 });
    const afterWheel = Number(
      (container.querySelector(".wf-birdseye-svg") as SVGSVGElement).getAttribute("width"),
    );
    expect(afterWheel).toBeGreaterThan(base);
  });

  it("会话尚无 Run 时挂载，Run 开始后不抛 hooks 数量错误", () => {
    const empty = emptySession("s1");
    useStore.setState({
      sessions: { s1: empty },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    const { rerender } = render(<WorkflowPanel />);
    expect(screen.queryByTestId("wf-birdseye-r1")).toBeNull();
    const session = sessionWithTopology();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    expect(() => rerender(<WorkflowPanel />)).not.toThrow();
    expect(screen.getByTestId("wf-birdseye-r1")).toBeTruthy();
  });

  it("可切换纵向/横向布局", () => {
    const session = sessionWithTopology();
    useStore.setState({
      sessions: { s1: session },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
    });
    render(<WorkflowPanel />);
    const svg = screen.getByTestId("wf-birdseye-svg");
    expect(svg.getAttribute("data-flow")).toBe("vertical");
    fireEvent.click(screen.getByTestId("wf-layout-horizontal"));
    expect(screen.getByTestId("wf-birdseye-svg").getAttribute("data-flow")).toBe("horizontal");
    fireEvent.click(screen.getByTestId("wf-layout-vertical"));
    expect(screen.getByTestId("wf-birdseye-svg").getAttribute("data-flow")).toBe("vertical");
    expect(screen.getByTestId("wf-layout-vertical").className).toContain("active");
  });
});
