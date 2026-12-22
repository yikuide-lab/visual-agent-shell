import { describe, expect, it } from "vitest";
import {
  buildBreakpointResumePlan,
  coerceResumeOutput,
  listWorkflowYamlStepIds,
  sanitizeWorkflowResumeSeed,
} from "../src/shared/workflow-breakpoint-resume";

describe("workflow-breakpoint-resume", () => {
  it("listWorkflowYamlStepIds 抽出步骤 id", () => {
    const yaml = `metadata:\n  name: demo\nspec:\n  steps:\n    - id: router\n      type: llm\n    - id: "review"\n      type: task\n`;
    expect(listWorkflowYamlStepIds(yaml)).toEqual(["router", "review"]);
  });

  it("失败步骤仍在新图中则可续跑，成功步骤进入 seed", () => {
    const plan = buildBreakpointResumePlan({
      fromRunId: "r1",
      order: ["router", "review"],
      steps: {
        router: { status: "succeeded", output: '{"ok":true}' },
        review: { status: "failed", output: "timeout" },
      },
      shared: { vision_append: "目标" },
      newStepIds: ["router", "review", "extra"],
    });
    expect(plan.canResume).toBe(true);
    expect(plan.retryStepId).toBe("review");
    expect(plan.seed?.completed).toEqual([{ stepId: "router", output: { ok: true } }]);
    expect(plan.seed?.shared).toEqual({ vision_append: "目标" });
  });

  it("失败步骤从新 YAML 消失则不能续跑", () => {
    const plan = buildBreakpointResumePlan({
      fromRunId: "r1",
      order: ["a", "b"],
      steps: { a: { status: "succeeded" }, b: { status: "failed" } },
      newStepIds: ["a", "c"],
    });
    expect(plan.canResume).toBe(false);
    expect(plan.reason).toBe("missing-retry-step");
  });

  it("sanitize 丢弃非法 resume", () => {
    expect(sanitizeWorkflowResumeSeed(null)).toBeUndefined();
    expect(sanitizeWorkflowResumeSeed({ retryStepId: "x" })).toBeUndefined();
    const ok = sanitizeWorkflowResumeSeed({
      fromRunId: "r1",
      retryStepId: "review",
      completed: [{ stepId: "router", output: { text: "ok" } }, { nope: 1 }],
    });
    expect(ok?.completed).toHaveLength(1);
    expect(ok?.retryStepId).toBe("review");
  });

  it("coerceResumeOutput 解析 JSON 或包成 text", () => {
    expect(coerceResumeOutput('{"a":1}')).toEqual({ a: 1 });
    expect(coerceResumeOutput("hello")).toEqual({ text: "hello" });
  });
});
