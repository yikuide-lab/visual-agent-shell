// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatView } from "../src/renderer/components/ChatView";
import { Composer } from "../src/renderer/components/Composer";
import { WorkflowRunSection } from "../src/renderer/components/WorkflowRunSection";
import {
  applyEvent,
  emptySession,
  findWorkflowReaskSource,
  stripWorkflowPromptParams,
  useStore,
} from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { AgentEvent } from "../src/shared/protocol";

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: DEFAULT_SETTINGS_FOR_TEST,
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    creating: false,
    appNotices: [],
    settingsOpen: false,
    marketOpen: false,
    composerPrefill: { text: "", seq: 0 },
    composerWorkflowArm: { workflowName: "", paramsJson: "{}", seq: 0 },
    workflowPickerRequest: 0,
    kernels: [
      { kernel: "workflow", label: "WF", protocol: "workflow-acp", available: true, defaultCommand: "wf" },
    ],
  });
}

function workflowSessionWithRun() {
  let s = emptySession("s-wf");
  s.meta = {
    ...s.meta,
    kernel: "workflow",
    cwd: "/tmp/proj",
    title: "工作流 · proj",
  };
  const seq: AgentEvent[] = [
    { type: "workflow.run.started", runId: "r1", workflowName: "parallel-review", maxConcurrency: 2 },
    { type: "workflow.run.completed", runId: "r1", status: "completed" },
  ];
  for (const e of seq) s = applyEvent(s, e);
  s.workflow.runs.r1 = {
    ...s.workflow.runs.r1,
    params: { prompt: "补齐单元测试", problem: "补齐单元测试", extra: 1 },
  };
  s.items = [{ kind: "user", text: "补齐单元测试", ts: 1 }];
  return s;
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("stripWorkflowPromptParams / findWorkflowReaskSource", () => {
  it("去掉 prompt 别名，保留其余参数", () => {
    expect(
      stripWorkflowPromptParams({
        prompt: "a",
        problem: "a",
        QUESTION: "a",
        extra: true,
      }),
    ).toEqual({ extra: true });
  });

  it("按文案匹配最近 Run，否则回落到带 workflowName 的最新 Run", () => {
    const s = workflowSessionWithRun();
    expect(findWorkflowReaskSource(s, "补齐单元测试")?.runId).toBe("r1");
    expect(findWorkflowReaskSource(s, "其他问题", "r1")?.workflowName).toBe("parallel-review");
    expect(findWorkflowReaskSource(s, "无关")?.workflowName).toBe("parallel-review");
  });
});

describe("prepareWorkflowReask（store）", () => {
  it("活跃会话：回填 + 武装原工作流（不启动）", async () => {
    seed();
    const s = workflowSessionWithRun();
    useStore.setState({
      sessions: { "s-wf": s },
      sessionOrder: ["s-wf"],
      activeSessionId: "s-wf",
    });
    const r = await useStore.getState().prepareWorkflowReask({
      sessionId: "s-wf",
      prompt: "补齐单元测试",
      runId: "r1",
    });
    expect(r.ok).toBe(true);
    const pre = useStore.getState().composerPrefill;
    expect(pre.text).toBe("补齐单元测试");
    expect(pre.seq).toBeGreaterThan(0);
    const arm = useStore.getState().composerWorkflowArm;
    expect(arm.workflowName).toBe("parallel-review");
    expect(arm.paramsJson).toContain('"extra": 1');
    expect(arm.paramsJson).not.toContain("prompt");
  });

  it("归档会话：先 restartSession，再回填武装", async () => {
    const create = vi.fn(async () => ({
      sessionId: "s-live",
      kernelSessionId: "k1",
    }));
    seed({
      sessionCreate: create,
      sessionArchive: vi.fn(async () => undefined),
      sessionArchiveDelete: vi.fn(async () => undefined),
      sessionClose: vi.fn(async () => undefined),
      shellKill: vi.fn(async () => undefined),
    });
    const s = workflowSessionWithRun();
    s.meta = { ...s.meta, archived: true, running: false };
    s.closed = true;
    useStore.setState({
      sessions: { "s-wf": s },
      sessionOrder: ["s-wf"],
      activeSessionId: "s-wf",
    });
    const r = await useStore.getState().prepareWorkflowReask({
      sessionId: "s-wf",
      prompt: "补齐单元测试",
      runId: "r1",
    });
    expect(r.ok).toBe(true);
    expect(create).toHaveBeenCalled();
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("s-live"));
    expect(useStore.getState().composerPrefill.text).toBe("补齐单元测试");
    expect(useStore.getState().composerWorkflowArm.workflowName).toBe("parallel-review");
    // 旧 run 随历史迁移，未被改写状态
    const live = useStore.getState().sessions["s-live"]!;
    expect(live.workflow.runs.r1.status).toBe("completed");
    expect(live.meta.archived).toBeFalsy();
  });
});

describe("UI：再次提问入口", () => {
  it("工作流归档会话显示再次提问，不显示编辑重发", () => {
    seed();
    const s = workflowSessionWithRun();
    s.meta = { ...s.meta, archived: true };
    s.closed = true;
    useStore.setState({
      sessions: { "s-wf": s },
      sessionOrder: ["s-wf"],
      activeSessionId: "s-wf",
    });
    render(<ChatView session={useStore.getState().sessions["s-wf"]!} />);
    expect(screen.getByTestId("wf-reask-user")).toBeTruthy();
    expect(screen.queryByTitle(/编辑重发/)).toBeNull();
  });

  it("Run 卡片提供再次提问，归档也不隐藏", () => {
    seed();
    const s = workflowSessionWithRun();
    s.meta = { ...s.meta, archived: true };
    s.closed = true;
    useStore.setState({
      sessions: { "s-wf": s },
      sessionOrder: ["s-wf"],
      activeSessionId: "s-wf",
    });
    render(<WorkflowRunSection session={s} />);
    expect(screen.getByTestId("wf-reask-run-r1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "中止" })).toBeNull();
  });

  it("Composer 工作流归档横幅用恢复会话文案", () => {
    seed();
    const s = workflowSessionWithRun();
    s.meta = { ...s.meta, archived: true };
    s.closed = true;
    useStore.setState({
      sessions: { "s-wf": s },
      sessionOrder: ["s-wf"],
      activeSessionId: "s-wf",
    });
    render(<Composer session={s} />);
    expect(screen.getByText(/历史工作流（只读记录，引擎未连接）/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /恢复会话/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^恢复上下文$/ })).toBeNull();
  });

  it("点击再次提问后 Composer 武装并回填", async () => {
    seed();
    const s = workflowSessionWithRun();
    useStore.setState({
      sessions: { "s-wf": s },
      sessionOrder: ["s-wf"],
      activeSessionId: "s-wf",
    });
    render(
      <>
        <ChatView session={useStore.getState().sessions["s-wf"]!} />
        <Composer session={useStore.getState().sessions["s-wf"]!} />
      </>,
    );
    fireEvent.click(screen.getByTestId("wf-reask-user"));
    await waitFor(() => {
      const ta = document.querySelector("textarea") as HTMLTextAreaElement;
      expect(ta.value).toBe("补齐单元测试");
    });
    expect(screen.getByText(/工作流: parallel-review/)).toBeTruthy();
  });
});
