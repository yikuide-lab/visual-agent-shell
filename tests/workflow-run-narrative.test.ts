import { describe, expect, it } from "vitest";
import {
  buildNarrative,
  formatNarrativeAsDiagnostic,
  formatNarrativeEntryText,
  formatNarrativePlainText,
  lastEntryIndexForStep,
  scrollTopToReveal,
} from "../src/shared/workflow-run-narrative";

const run = {
  runId: "r1",
  workflowName: "parallel-review",
  status: "failed" as const,
  startedAt: 1_000,
  order: ["router", "review"],
  shared: { vision_append: "目标：评审" },
  steps: {
    router: { stepId: "router", stepType: "llm", status: "succeeded" as const, output: "ok" },
    review: { stepId: "review", stepType: "llm", status: "failed" as const, error: "模型超时" },
  },
};

describe("workflow-run-narrative", () => {
  it("无 transcript 时从 Run 视图生成解释", () => {
    const entries = buildNarrative({ run, gates: [] });
    expect(entries[0]?.title).toContain("parallel-review");
    expect(entries.some((e) => e.title.includes("router") && e.kind === "step-done")).toBe(true);
    expect(entries.some((e) => e.title.includes("模型超时"))).toBe(true);
    expect(entries.some((e) => e.kind === "run-fail")).toBe(true);
  });

  it("有 transcript 时按事件生成，不再用视图合成", () => {
    const entries = buildNarrative({
      run,
      transcript: [
        { type: "workflow.run.started", ts: 1 },
        { type: "workflow.step.dispatched", ts: 2, stepId: "router" },
        { type: "workflow.step.settled", ts: 3, stepId: "router", status: "succeeded" },
      ],
    });
    expect(entries).toHaveLength(3);
    expect(entries[1]?.kind).toBe("step-start");
    expect(entries[2]?.kind).toBe("step-done");
  });

  it("run-start 标题带动态模式标签（Run 快照 / transcript）", () => {
    const fromView = buildNarrative({
      run: { ...run, status: "running", dynamicMode: "seedless" },
      gates: [],
    });
    expect(fromView[0]?.kind).toBe("run-start");
    expect(fromView[0]?.title).toMatch(/无种子动态图/);

    const fromEvent = buildNarrative({
      run: { ...run, status: "running", dynamicMode: "conventional" },
      transcript: [{ type: "workflow.run.started", ts: 1, dynamicMode: "seedless" }],
    });
    expect(fromEvent[0]?.title).toMatch(/无种子动态图/);

    const fromData = buildNarrative({
      run: { ...run, status: "running" },
      transcript: [{ type: "run.start", ts: 1, data: { dynamicMode: "conventional" } }],
    });
    expect(fromData[0]?.title).toMatch(/常规模式/);
  });

  it("识别 supervisor.patch，并与 patchLog 去重合并", () => {
    const entries = buildNarrative({
      run: {
        ...run,
        status: "running",
        patchLog: [
          {
            at: 5_000,
            rationale: "生长入口",
            stepIds: ["a"],
            diff: { add: ["a"], remove: [], rewrite: [], supersede: ["old"] },
          },
        ],
      },
      transcript: [
        { type: "workflow.run.started", ts: 1_000 },
        {
          type: "supervisor.patch",
          ts: 5_000,
          data: { rationale: "生长入口", diff: { add: ["a"], supersede: ["old"] } },
        },
      ],
    });
    const patches = entries.filter((e) => e.kind === "patch");
    expect(patches).toHaveLength(1);
    expect(patches[0]?.title).toContain("生长入口");
    expect(patches[0]?.title).toMatch(/\+a/);
    expect(patches[0]?.title).toMatch(/†old/);
  });

  it("仅 patchLog 时仍展示 supersede；superseded 步骤有退役文案", () => {
    const entries = buildNarrative({
      run: {
        ...run,
        status: "running",
        order: ["old", "new"],
        steps: {
          old: { stepId: "old", status: "superseded" as const },
          new: { stepId: "new", status: "pending" as const },
        },
        patchLog: [
          {
            at: 2_000,
            rationale: "退役旧节点",
            stepIds: ["old", "new"],
            diff: { add: ["new"], remove: [], rewrite: [], supersede: ["old"] },
          },
        ],
      },
      gates: [],
    });
    expect(entries.some((e) => e.title.includes("已退役"))).toBe(true);
    expect(entries.some((e) => e.kind === "patch" && e.title.includes("†old"))).toBe(true);
  });

  it("supervisor.route transcript 出现在执行解释", () => {
    const entries = buildNarrative({
      run,
      transcript: [
        { type: "workflow.run.started", ts: 1 },
        {
          type: "supervisor.route",
          ts: 2,
          data: { tier: "hard", via: "tier:hard", capability: "reasoning", model: "gpt-x" },
        },
      ],
    });
    expect(entries.some((e) => e.title.includes("监督路由") && e.title.includes("hard"))).toBe(true);
  });

  it("transcript 缺 patch 时仍并入 patchLog", () => {
    const entries = buildNarrative({
      run: {
        ...run,
        patchLog: [
          {
            at: 9_000,
            rationale: "补枝",
            stepIds: ["x"],
            diff: { add: ["x"], remove: [], rewrite: [] },
          },
        ],
      },
      transcript: [{ type: "workflow.run.started", ts: 1 }],
    });
    expect(entries.some((e) => e.kind === "patch" && e.title.includes("补枝"))).toBe(true);
  });

  it("transcript 归因字段透传到条目：顶层优先，data 兜底（4.2）", () => {
    const entries = buildNarrative({
      run,
      transcript: [
        {
          type: "dispatch.submit",
          ts: 1,
          stepId: "router",
          dispatchId: "dispatch-1",
          model: "m-a",
          provider: "p",
        },
        {
          type: "supervisor.route",
          ts: 2,
          data: { tier: "hard", model: "m-sup", provider: "p-sup" },
        },
        { type: "run.complete", ts: 3 },
      ],
    });
    const submit = entries.find((e) => e.stepId === "router");
    expect(submit?.dispatchId).toBe("dispatch-1");
    expect(submit?.model).toBe("m-a");
    expect(submit?.provider).toBe("p");
    const route = entries.find((e) => e.title.includes("监督路由"));
    expect(route?.model).toBe("m-sup");
    expect(route?.provider).toBe("p-sup");
    const done = entries.find((e) => e.kind === "run-done");
    expect(done?.model).toBeUndefined();
    expect(done?.dispatchId).toBeUndefined();
  });

  it("budget.exceeded / budget.resolved 渲染为门禁类条目（4.3）", () => {
    const entries = buildNarrative({
      run,
      transcript: [
        { type: "workflow.run.started", ts: 1 },
        {
          type: "budget.exceeded",
          ts: 2,
          stepId: "router",
          dispatchId: "dispatch-1",
          model: "m-a",
          provider: "p",
          data: { used: { tokens: 12, cost: 0 }, limits: { maxTokens: 10 }, over: [{ kind: "tokens", used: 12, limit: 10 }] },
        },
        { type: "budget.resolved", ts: 3, data: { decision: "continue", waived: true } },
        { type: "budget.resolved", ts: 4, data: { decision: "abort", waived: false } },
      ],
    });
    const exceeded = entries.find((e) => e.title.includes("预算超限"));
    expect(exceeded?.kind).toBe("gate");
    expect(exceeded?.stepId).toBe("router");
    expect(exceeded?.model).toBe("m-a");
    expect(entries.some((e) => e.title.includes("已放行"))).toBe(true);
    expect(entries.some((e) => e.title.includes("已中止"))).toBe(true);
  });

  it("lastEntryIndexForStep 指向该步骤最后一条", () => {
    const entries = buildNarrative({ run, gates: [] });
    const idx = lastEntryIndexForStep(entries, "router");
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(entries[idx]?.stepId).toBe("router");
    expect(lastEntryIndexForStep(entries, "missing")).toBe(-1);
  });

  it("scrollTopToReveal 可见则不变，否则居中并钳制", () => {
    expect(
      scrollTopToReveal({
        targetTopInView: 10,
        targetHeight: 20,
        viewportHeight: 100,
        currentScrollTop: 40,
        scrollHeight: 400,
      }),
    ).toBe(40);
    const moved = scrollTopToReveal({
      targetTopInView: 200,
      targetHeight: 20,
      viewportHeight: 100,
      currentScrollTop: 0,
      scrollHeight: 400,
    });
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThanOrEqual(300);
  });

  it("formatNarrativeAsDiagnostic 把勾选条目写成诊断 Markdown", () => {
    const entries = buildNarrative({ run, gates: [] });
    const failed = entries.filter((e) => e.kind === "step-fail" || e.kind === "run-fail");
    const md = formatNarrativeAsDiagnostic({ run, entries: failed });
    expect(md).toContain("选用的执行记录");
    expect(md).toContain("review");
    expect(md).toContain("模型超时");
  });

  it("单条与整段可格式化为可复制纯文本", () => {
    const entries = buildNarrative({ run, gates: [] });
    const fail = entries.find((e) => e.kind === "step-fail");
    expect(fail).toBeTruthy();
    const one = formatNarrativeEntryText(fail!, run);
    expect(one).toContain("review");
    expect(one).toContain("模型超时");
    const all = formatNarrativePlainText({ run, entries });
    expect(all).toContain("工作流运行：parallel-review");
    expect(all).toContain("router");
    expect(all).toContain("review");
  });
});
