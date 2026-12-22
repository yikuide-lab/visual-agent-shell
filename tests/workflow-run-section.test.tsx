// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import {
  applyEvent,
  emptySession,
  emptyWorkflow,
  useStore,
  STEP_OUTPUT_MAX_CHARS,
  type SessionState,
} from "../src/renderer/store";
import { WorkflowRunSection } from "../src/renderer/components/WorkflowRunSection";
import type { AgentEvent } from "../src/shared/protocol";
import type { DesktopBridge } from "../src/shared/bridge";

function sessionWithRun(sessionId = "s1"): SessionState {
  let s = emptySession(sessionId);
  const seq: AgentEvent[] = [
    { type: "workflow.run.started", runId: "r1", workflowName: "parallel-review", maxConcurrency: 2 },
    { type: "workflow.step.dispatched", runId: "r1", stepId: "router", dispatchId: "d1", stepType: "llm" },
    {
      type: "workflow.step.settled",
      runId: "r1",
      stepId: "router",
      dispatchId: "d1",
      status: "succeeded",
      output: "路由结论：并行评审",
    },
    { type: "workflow.step.dispatched", runId: "r1", stepId: "review", dispatchId: "d2", stepType: "llm" },
    {
      type: "workflow.step.settled",
      runId: "r1",
      stepId: "review",
      dispatchId: "d2",
      status: "failed",
      error: "模型超时",
    },
    {
      type: "workflow.shared.updated",
      runId: "r1",
      shared: {
        vision_append: "目标：评审",
        router_plan: { plan: "x" },
        review: "评审通过：无阻断问题",
        review_kernel: "pi",
        review_model: "p1/gpt-4.1",
      },
    },
  ];
  for (const e of seq) s = applyEvent(s, e);
  return s;
}

const DIAG_ROUTE = {
  value: "p-a/m1",
  label: "Plan A / m1",
  providerId: "p-a",
  providerName: "Plan A",
  modelId: "m1",
  kind: "openai-compatible" as const,
};

function seed(session: SessionState, bridge?: Partial<DesktopBridge>): void {
  useStore.setState({
    bridge: {
      workflowModelRoutes: async () => ({ routes: [DIAG_ROUTE] }),
      ...(bridge ?? {}),
    } as DesktopBridge,
    sessions: { [session.meta.sessionId]: session },
    sessionOrder: [session.meta.sessionId],
    activeSessionId: session.meta.sessionId,
    appNotices: [],
    kernels: [{ kernel: "workflow", label: "WF", protocol: "workflow-acp", available: true, defaultCommand: "wf" }],
    creating: false,
  });
}

const VALID_REPAIR_YAML = `apiVersion: workflow-wise/v1
metadata:
  name: other
spec:
  steps:
    - id: router
      type: llm
      prompt: route
    - id: review
      type: llm
      prompt: review
      deps: [router]
`;

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
});

describe("applyEvent · step output 归约", () => {
  it("settled 事件保留 output 文本", () => {
    const s = sessionWithRun();
    expect(s.workflow.runs.r1.steps.router.output).toBe("路由结论：并行评审");
  });

  it("非字符串 output JSON 化；超长截断到上限", () => {
    let s = emptySession("s2");
    s = applyEvent(s, {
      type: "workflow.step.settled",
      runId: "r1",
      stepId: "a",
      dispatchId: "d1",
      status: "succeeded",
      output: { code: 0, note: "ok" },
    });
    expect(s.workflow.runs.r1.steps.a.output).toContain('"code": 0');
    s = applyEvent(s, {
      type: "workflow.step.settled",
      runId: "r1",
      stepId: "b",
      dispatchId: "d2",
      status: "succeeded",
      output: "x".repeat(STEP_OUTPUT_MAX_CHARS + 500),
    });
    expect(s.workflow.runs.r1.steps.b.output).toHaveLength(STEP_OUTPUT_MAX_CHARS);
  });
});

describe("WorkflowRunSection（常规输出区 Run 卡片）", () => {
  it("无 Run 时不渲染", () => {
    const session = { ...emptySession("s3"), workflow: emptyWorkflow() };
    seed(session);
    const { container } = render(<WorkflowRunSection session={session} />);
    expect(container.innerHTML).toBe("");
  });

  it("渲染 Run 头、执行解释与 Shared Vision", () => {
    const session = sessionWithRun();
    seed(session);
    render(<WorkflowRunSection session={session} />);
    expect(screen.getByText("parallel-review")).toBeTruthy();
    expect(screen.getAllByText("运行中").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("wf-narrative-r1")).toBeTruthy();
    expect(screen.getAllByText("router").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/review 失败：模型超时/)).toBeTruthy();
    expect(screen.getByText("目标：评审")).toBeTruthy();
    expect(screen.getByText("router_plan")).toBeTruthy();
    const reviewChip = screen.getByTestId("wf-review-chip-r1");
    expect(reviewChip.textContent).toContain("评审结果");
    expect(reviewChip.textContent).toContain("pi · p1/gpt-4.1");
    expect(reviewChip.textContent).toContain("评审通过：无阻断问题");
    // 评审字段由 chip 承载，不再重复出现在 shared grid
    expect(screen.queryByText("review_kernel")).toBeNull();
    expect(screen.queryByText("review_model")).toBeNull();
  });

  it("按 runOrder 首见序排列（最新在最下）", () => {
    let session = sessionWithRun();
    session = applyEvent(session, { type: "workflow.run.started", runId: "r2", workflowName: "second-run" });
    seed(session);
    render(<WorkflowRunSection session={session} />);
    const cards = screen.getAllByTestId(/^wf-main-run-/);
    expect(cards.map((c) => c.getAttribute("data-testid"))).toEqual(["wf-main-run-r1", "wf-main-run-r2"]);
  });

  it("运行中可中止：调用 bridge.sessionWorkflowAbort", async () => {
    const abort = vi.fn(async () => ({ ok: true as const }));
    const session = sessionWithRun();
    seed(session, { sessionWorkflowAbort: abort });
    render(<WorkflowRunSection session={session} />);
    fireEvent.click(screen.getByRole("button", { name: "中止" }));
    await waitFor(() =>
      expect(abort).toHaveBeenCalledWith({ sessionId: "s1", runId: "r1" }),
    );
  });

  it("已结束的 Run 不显示中止按钮", () => {
    let session = sessionWithRun();
    session = applyEvent(session, { type: "workflow.run.completed", runId: "r1", status: "completed" });
    seed(session);
    render(<WorkflowRunSection session={session} />);
    expect(screen.queryByRole("button", { name: "中止" })).toBeNull();
    expect(screen.getByText("已完成")).toBeTruthy();
  });

  it("归档只读会话不显示中止按钮（即使状态为 running）", () => {
    const session = sessionWithRun();
    session.meta.archived = true;
    session.closed = true;
    seed(session);
    render(<WorkflowRunSection session={session} />);
    expect(screen.queryByRole("button", { name: "中止" })).toBeNull();
  });

  it("诊断报告按钮打开 Markdown 对话框", async () => {
    const session = sessionWithRun();
    seed(session, {
      workflowTranscriptGet: vi.fn(async () => ({ ok: false as const, error: "transcript 不存在" })),
    });
    render(<WorkflowRunSection session={session} />);
    fireEvent.click(screen.getByTestId("wf-run-diagnostic-r1"));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "诊断报告" })).toBeTruthy());
    expect(screen.getByText(/运行诊断报告 — parallel-review/)).toBeTruthy();
    expect(screen.getByText(/首个失败步骤：review/)).toBeTruthy();
  });

  it("AI 诊断调用 workflowDesign(modify) 并应用 YAML", async () => {
    const design = vi.fn(async () => ({
      ok: true as const,
      yaml: VALID_REPAIR_YAML,
    }));
    const read = vi.fn(async () => ({
      ok: true as const,
      content: "apiVersion: workflow-wise/v1\nmetadata:\n  uid: wf-1\n  name: parallel-review\nspec:\n  steps:\n    - id: router\n      type: llm\n      prompt: x\n",
    }));
    const save = vi.fn(async () => ({ ok: true as const, path: "/tmp/parallel-review.yaml" }));
    const session = sessionWithRun();
    session.meta.cwd = "/proj";
    seed(session, {
      workflowTranscriptGet: vi.fn(async () => ({ ok: true as const, lines: [], path: "x" })),
      workflowDesign: design,
      workflowFileRead: read,
      workflowFileSave: save,
    });
    render(<WorkflowRunSection session={session} />);
    fireEvent.click(screen.getByTestId("wf-run-ai-diagnose-r1"));
    // 一点击不立即执行：先弹确认，状态为未开始
    expect(design).not.toHaveBeenCalled();
    expect(screen.getByTestId("wf-diagnose-phase-r1").getAttribute("data-phase")).toBe("idle");
    expect(screen.queryByRole("button", { name: "应用修复 YAML" })).toBeNull();
    await waitFor(() => {
      const btn = screen.getByTestId("wf-diagnose-confirm-r1") as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("wf-diagnose-confirm-r1"));
    await waitFor(() => expect(design).toHaveBeenCalled());
    expect(design.mock.calls[0]?.[0]).toMatchObject({ mode: "modify", model: "p-a/m1" });
    expect(screen.getByTestId("wf-diagnose-model-r1")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("wf-diagnose-phase-r1").getAttribute("data-phase")).toBe("done");
      const apply = screen.getByTestId("wf-diagnose-apply-r1") as HTMLButtonElement;
      expect(apply.disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("wf-diagnose-apply-r1"));
    await waitFor(() => expect(save).toHaveBeenCalled());
    const saved = save.mock.calls[0]?.[0] as { content: string; name: string };
    expect(saved.name).toBe("parallel-review");
    expect(saved.content).toContain('name: "parallel-review"');
    expect(saved.content).toContain('uid: "wf-1"');
    expect(screen.getByText("已应用修复 YAML。请选择断点续跑或重新跑。")).toBeTruthy();
    expect(screen.getByTestId("wf-diagnose-resume-r1")).toBeTruthy();
    expect(screen.getByTestId("wf-diagnose-rerun-r1")).toBeTruthy();
  });

  it("断点续跑把 resume seed 交给 sessionWorkflowStart", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "r2" }));
    const design = vi.fn(async () => ({ ok: true as const, yaml: VALID_REPAIR_YAML }));
    const read = vi.fn(async () => ({
      ok: true as const,
      content:
        "apiVersion: workflow-wise/v1\nmetadata:\n  name: parallel-review\nspec:\n  steps:\n    - id: router\n      type: llm\n      prompt: x\n    - id: review\n      type: llm\n      prompt: y\n",
    }));
    const save = vi.fn(async () => ({ ok: true as const, path: "/tmp/x.yaml" }));
    const session = sessionWithRun();
    session.meta.cwd = "/proj";
    session.meta.kernel = "workflow";
    seed(session, {
      workflowTranscriptGet: vi.fn(async () => ({ ok: true as const, lines: [], path: "x" })),
      workflowDesign: design,
      workflowFileRead: read,
      workflowFileSave: save,
      sessionWorkflowStart: start,
    });
    render(<WorkflowRunSection session={session} />);
    fireEvent.click(screen.getByTestId("wf-run-ai-diagnose-r1"));
    await waitFor(() => {
      expect((screen.getByTestId("wf-diagnose-confirm-r1") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("wf-diagnose-confirm-r1"));
    await waitFor(() => expect((screen.getByTestId("wf-diagnose-apply-r1") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("wf-diagnose-apply-r1"));
    await waitFor(() => expect(screen.getByTestId("wf-diagnose-resume-r1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-diagnose-resume-r1"));
    await waitFor(() => expect(start).toHaveBeenCalled());
    const args = start.mock.calls[0]?.[0] as {
      yaml?: string;
      workflowName?: string;
      resume: { fromRunId: string; retryStepId: string; completed: { stepId: string }[] };
    };
    expect(args.yaml).toContain("parallel-review");
    expect(args.workflowName).toBeUndefined();
    expect(args.resume).toMatchObject({ fromRunId: "r1", retryStepId: "review" });
    expect(args.resume.completed.map((c) => c.stepId)).toContain("router");
  });

  it("步骤 JSON 产出提供文件预览与网址打开", () => {
    const openUrl = vi.fn(async () => ({ ok: true as const }));
    let session = sessionWithRun();
    session = applyEvent(session, {
      type: "workflow.step.dispatched",
      runId: "r1",
      stepId: "write",
      dispatchId: "d3",
      stepType: "write",
    });
    session = applyEvent(session, {
      type: "workflow.step.settled",
      runId: "r1",
      stepId: "write",
      dispatchId: "d3",
      status: "succeeded",
      output: {
        files: ["docs/report.md"],
        url: "https://example.com/report",
        summary: "已生成报告",
        text: "正文片段",
        modelRoute: "builtin:demo/model",
      },
    });
    seed(session, { shellOpenUrl: openUrl });
    render(<WorkflowRunSection session={session} />);
    expect(screen.getByTestId("wf-artifacts-r1")).toBeTruthy();
    expect(screen.getByText("docs/report.md")).toBeTruthy();
    expect(screen.getAllByText("https://example.com/report").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("wf-artifact-json-write")).toBeTruthy();
    expect(screen.getByText("已生成报告")).toBeTruthy();
    // Compact structured rows: icon hint, no dedicated left key column
    const jsonBlock = screen.getByTestId("wf-artifact-json-write");
    expect(jsonBlock.querySelector("dt")).toBeNull();
    expect(jsonBlock.querySelector('[data-field="summary"] .wf-artifact-json-icon')?.getAttribute("title")).toBe("摘要");
    expect(jsonBlock.querySelector('[data-field="text"] .wf-artifact-json-icon')?.getAttribute("title")).toBe("文本");
    expect(jsonBlock.querySelector('[data-field="modelRoute"] .wf-artifact-json-icon')?.getAttribute("title")).toBe("模型路由");
    expect(screen.getByText("正文片段")).toBeTruthy();
    expect(screen.getByText("builtin:demo/model")).toBeTruthy();
    fireEvent.click(screen.getByTitle("预览"));
    expect(useStore.getState().filePanelOpen).toBe(true);
    expect(useStore.getState().fileTarget?.path).toBe("docs/report.md");
    fireEvent.click(screen.getByTitle("在浏览器打开"));
    expect(openUrl).toHaveBeenCalledWith({ url: "https://example.com/report" });
  });

  it("文本字段按内容类型渲染 Markdown，并可切换 Raw", () => {
    let session = sessionWithRun();
    session = applyEvent(session, {
      type: "workflow.step.dispatched",
      runId: "r1",
      stepId: "write",
      dispatchId: "d3",
      stepType: "write",
    });
    const md = "# 评审结论\n\n- 通过\n- 待跟进";
    session = applyEvent(session, {
      type: "workflow.step.settled",
      runId: "r1",
      stepId: "write",
      dispatchId: "d3",
      status: "succeeded",
      output: { text: md, payload: '{"n":1}' },
    });
    seed(session);
    render(<WorkflowRunSection session={session} />);
    const jsonBlock = screen.getByTestId("wf-artifact-json-write");
    const textRow = jsonBlock.querySelector('[data-field="text"] .wf-artifact-json-value');
    expect(textRow?.getAttribute("data-content-type")).toBe("markdown");
    expect(screen.getByTestId("wf-artifact-md-text").querySelector("h1")?.textContent).toMatch(/评审结论/);
    const toggle = screen.getByTestId("wf-artifact-view-toggle-text");
    expect(toggle.getAttribute("title")).toBe("Raw");
    fireEvent.click(toggle);
    expect(textRow?.getAttribute("data-raw")).toBe("1");
    expect(screen.queryByTestId("wf-artifact-md-text")).toBeNull();
    expect(textRow?.textContent).toContain("# 评审结论");
    expect(textRow?.textContent).toContain("- 通过");
    const payloadRow = jsonBlock.querySelector('[data-field="payload"] .wf-artifact-json-value');
    expect(payloadRow?.getAttribute("data-content-type")).toBe("json");
    expect(payloadRow?.querySelector("pre")?.textContent).toContain('"n": 1');
  });

  it("勾选执行记录可复制为诊断信息", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const session = sessionWithRun();
    seed(session);
    render(<WorkflowRunSection session={session} />);
    fireEvent.click(screen.getByRole("button", { name: "全选失败记录" }));
    expect(screen.getByTestId("wf-narrative-picked-r1").textContent).toMatch(/已选/);
    fireEvent.click(screen.getByTestId("wf-narrative-copy-diag-r1"));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(String(writeText.mock.calls[0]?.[0])).toContain("选用的执行记录");
    expect(String(writeText.mock.calls[0]?.[0])).toContain("review");
  });

  it("单条与整段执行记录可直接复制", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const session = sessionWithRun();
    seed(session);
    render(<WorkflowRunSection session={session} />);
    fireEvent.click(screen.getByTestId("wf-narrative-copy-all-r1"));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(String(writeText.mock.calls[0]?.[0])).toContain("工作流运行：parallel-review");
    writeText.mockClear();
    fireEvent.click(screen.getByTestId("wf-narrative-copy-entry-0"));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(String(writeText.mock.calls[0]?.[0]).length).toBeGreaterThan(0);
  });

  it("用所选执行记录作为 AI 诊断上下文", async () => {
    const design = vi.fn(async () => ({ ok: true as const, yaml: VALID_REPAIR_YAML }));
    const session = sessionWithRun();
    session.meta.cwd = "/proj";
    seed(session, {
      workflowTranscriptGet: vi.fn(async () => ({ ok: true as const, lines: [], path: "x" })),
      workflowDesign: design,
      workflowFileRead: vi.fn(async () => ({ ok: true as const, content: "name: parallel-review\n" })),
    });
    render(<WorkflowRunSection session={session} />);
    fireEvent.click(screen.getByRole("button", { name: "全选失败记录" }));
    fireEvent.click(screen.getByTestId("wf-narrative-use-diag-r1"));
    // 仍先确认：不立即调设计模型
    expect(design).not.toHaveBeenCalled();
    expect(screen.getByTestId("wf-diagnose-picked-src-r1")).toBeTruthy();
    expect(screen.getByTestId("wf-diagnose-phase-r1").getAttribute("data-phase")).toBe("idle");
    await waitFor(() => {
      expect((screen.getByTestId("wf-diagnose-confirm-r1") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("wf-diagnose-confirm-r1"));
    await waitFor(() => expect(design).toHaveBeenCalled());
    expect(design.mock.calls[0]?.[0]).toMatchObject({ model: "p-a/m1" });
    expect(String(design.mock.calls[0]?.[0]?.prompt)).toContain("选用的执行记录");
    await waitFor(() =>
      expect(screen.getByTestId("wf-diagnose-phase-r1").getAttribute("data-phase")).toBe("done"),
    );
  });

  it("交付结果按内容类型渲染 Markdown，并可切换 Raw", () => {
    let session = sessionWithRun();
    session = applyEvent(session, {
      type: "workflow.step.dispatched",
      runId: "r1",
      stepId: "conclude-report",
      dispatchId: "d9",
      stepType: "llm",
    });
    const mdBody =
      "## 交付摘要\n\n- 结论 A：通过评审\n- 结论 B：需跟进风险项，并补充足够正文以满足交付长度门槛。";
    session = applyEvent(session, {
      type: "workflow.step.settled",
      runId: "r1",
      stepId: "conclude-report",
      dispatchId: "d9",
      status: "succeeded",
      output: `{"score":0.92,"tags":["review"]}\n\n${mdBody}`,
    });
    session = applyEvent(session, { type: "workflow.run.completed", runId: "r1", status: "completed" });
    seed(session);
    render(<WorkflowRunSection session={session} />);

    expect(screen.getByTestId("wf-delivery-r1")).toBeTruthy();
    const jsonBlock = screen.getByTestId("wf-delivery-json-r1");
    const jsonView = jsonBlock.querySelector(".wf-artifact-json-value");
    expect(jsonView?.getAttribute("data-content-type")).toBe("json");
    expect(jsonView?.querySelector("pre")?.textContent).toContain('"score": 0.92');

    const textBlock = screen.getByTestId("wf-delivery-text-r1");
    const textView = textBlock.querySelector(".wf-artifact-json-value");
    expect(textView?.getAttribute("data-content-type")).toBe("markdown");
    expect(screen.getByTestId("wf-artifact-md-delivery-text-r1").querySelector("h2")?.textContent).toMatch(
      /交付摘要/,
    );
    const toggle = screen.getByTestId("wf-artifact-view-toggle-delivery-text-r1");
    expect(toggle.getAttribute("title")).toBe("Raw");
    fireEvent.click(toggle);
    expect(textView?.getAttribute("data-raw")).toBe("1");
    expect(screen.queryByTestId("wf-artifact-md-delivery-text-r1")).toBeNull();
    expect(textView?.textContent).toContain("## 交付摘要");
    expect(textView?.textContent).toContain("- 结论 A");
  });

  it("点击跟进建议：按 capability 启动单步 adhoc 工作流", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "follow-1" }));
    let session = sessionWithRun();
    session.meta.cwd = "/proj";
    session.meta.kernel = "workflow";
    session = applyEvent(session, {
      type: "workflow.step.dispatched",
      runId: "r1",
      stepId: "conclude-report",
      dispatchId: "d9",
      stepType: "llm",
    });
    session = applyEvent(session, {
      type: "workflow.step.settled",
      runId: "r1",
      stepId: "conclude-report",
      dispatchId: "d9",
      status: "succeeded",
      output:
        '{"conclusions":["估值偏高"],"open_questions":["窗口是否稳健？"]}\n\n## 摘要\n核心结论已定，正文用于满足交付长度门槛并生成跟进建议。',
    });
    session = applyEvent(session, { type: "workflow.run.completed", runId: "r1", status: "completed" });
    session.workflow.runs.r1 = {
      ...session.workflow.runs.r1,
      workflowName: "financial-question-analysis",
      params: { QUESTION: "茅台估值" },
      steps: {
        ...session.workflow.runs.r1.steps,
        "conclude-report": {
          ...session.workflow.runs.r1.steps["conclude-report"]!,
          capability: "analysis",
        },
      },
    };
    seed(session, {
      sessionWorkflowStart: start,
      workflowSettingsGet: vi.fn(async () => ({
        providers: [],
        defaultBias: "coding",
        defaultCapability: "coding",
        capabilityBindings: [{ capability: "analysis", model: "prov/ana-model" }],
        defaultRetries: 1,
        defaultOnFailure: "fail" as const,
      })),
    });
    render(<WorkflowRunSection session={session} />);
    const chips = screen.getAllByTestId("wf-followup-r1");
    expect(chips.length).toBeGreaterThan(0);
    fireEvent.click(chips[0]!);
    await waitFor(() => expect(start).toHaveBeenCalled());
    const args = start.mock.calls[0]?.[0] as {
      yaml?: string;
      params?: Record<string, unknown>;
      sessionId: string;
    };
    expect(args.sessionId).toBe("s1");
    expect(args.yaml).toContain("capability: analysis");
    expect(args.yaml).not.toMatch(/^\s*model:/m);
    expect(String(args.params?.QUESTION)).toContain("不要声称缺少文档");
    expect(String(args.params?.QUESTION)).toContain("估值偏高");
  });
});
