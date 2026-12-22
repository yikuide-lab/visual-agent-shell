import { describe, expect, it } from "vitest";
import {
  buildAdviceHints,
  buildDiagnosisPrompt,
  buildRunDiagnosticMarkdown,
  interestingSteps,
  parseTranscriptEvents,
  withWorkflowIdentity,
} from "../src/shared/workflow-run-diagnostic";

const run = {
  runId: "r1",
  workflowName: "parallel-review",
  status: "failed" as const,
  startedAt: Date.now() - 12_000,
  params: { prompt: "评审这段代码" },
  order: ["router", "review"],
  shared: { vision_append: "目标：评审" },
  steps: {
    router: { stepId: "router", stepType: "llm", status: "succeeded" as const, output: "ok" },
    review: {
      stepId: "review",
      stepType: "llm",
      status: "failed" as const,
      error: "模型超时 timeout",
    },
  },
};

describe("workflow-run-diagnostic", () => {
  it("interestingSteps 只保留失败/带错误的步骤", () => {
    const focus = interestingSteps(Object.values(run.steps));
    expect(focus.map((s) => s.stepId)).toEqual(["review"]);
  });

  it("buildAdviceHints 给出首个失败与超时", () => {
    const hints = buildAdviceHints(Object.values(run.steps));
    expect(hints.some((h) => h.includes("review"))).toBe(true);
    expect(hints.some((h) => h.includes("超时") || h.includes("timeout"))).toBe(true);
  });

  it("buildRunDiagnosticMarkdown 含概览、步骤表、失败与建议", () => {
    const md = buildRunDiagnosticMarkdown({
      run,
      transcript: parseTranscriptEvents([
        { raw: "", parsed: { type: "workflow.step.settled", stepId: "review", ts: 1 } },
      ]),
      options: { generatedAt: "2026-01-01T00:00:00.000Z" },
    });
    expect(md).toContain("运行诊断报告 — parallel-review · r1");
    expect(md).toContain("2026-01-01T00:00:00.000Z");
    expect(md).toContain("prompt=评审这段代码");
    expect(md).toContain("| review |");
    expect(md).toContain("### review");
    expect(md).toContain("workflow.step.settled");
    expect(md).toContain("请输出修复/优化后的完整工作流 YAML");
  });

  it("parseTranscriptEvents 透传归因字段，旧记录缺省不炸（4.2）", () => {
    const parsed = parseTranscriptEvents([
      {
        raw: "",
        parsed: {
          type: "dispatch.submit",
          stepId: "review",
          dispatchId: "dispatch-1",
          model: "m-a",
          provider: "p",
          ts: 1,
        },
      },
      { raw: "", parsed: { type: "run.complete", ts: 2 } },
      { raw: "not-json" },
    ]);
    expect(parsed[0]?.dispatchId).toBe("dispatch-1");
    expect(parsed[0]?.model).toBe("m-a");
    expect(parsed[0]?.provider).toBe("p");
    expect(parsed[1]?.dispatchId).toBeUndefined();
    expect(parsed[1]?.model).toBeUndefined();
    expect(parsed[2]?.type).toBe("raw");
  });

  it("buildDiagnosisPrompt 把报告包进修复指令", () => {
    const prompt = buildDiagnosisPrompt({
      workflowName: "parallel-review",
      runId: "r1",
      diagnosticMarkdown: "# 报告",
    });
    expect(prompt).toContain("parallel-review");
    expect(prompt).toContain("# 报告");
    expect(prompt).toContain("完整工作流 YAML");
  });

  it("withWorkflowIdentity 钉死 name/uid", () => {
    const yaml = ["metadata:", "  uid: old", "  name: other", "spec:", "  steps: []"].join("\n");
    const pinned = withWorkflowIdentity(yaml, { uid: "wf-1", name: "parallel-review" });
    expect(pinned).toContain('uid: "wf-1"');
    expect(pinned).toContain('name: "parallel-review"');
  });
});
