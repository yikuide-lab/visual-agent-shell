import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
import { scrubOutputTraces } from "../resources/workflow-output-voice.mjs";
import { extractConceptualSteps, upsertConceptualStep } from "../src/shared/workflow-cdm";
import {
  buildWorkflowDelivery,
  formatWorkflowDeliveryMarkdown,
} from "../src/shared/workflow-run-delivery";

const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: deliver
      type: llm
      prompt: 汇总
`;

describe("unify output voice", () => {
  it("drops model, step, and kernel signatures from the body", () => {
    const text = scrubOutputTraces(
      [
        "专家 kimi 认为应在夜间增氧。",
        "GLM 的结论是：底层低于 2.0 mg/L 时暂停投喂。",
        "根据 expert-kimi 步骤，再补一段。",
        "modelRoute: builtin:opencode/glm-5.3",
        "[local:deliver route=openai/gpt-4.1] 忽略这行包装",
        "### expert-kimi",
        "结论：维持现有投喂。",
      ].join("\n"),
    );
    expect(text).toContain("应在夜间增氧");
    expect(text).toContain("底层低于 2.0 mg/L 时暂停投喂");
    expect(text).toContain("结论：维持现有投喂。");
    expect(text.toLowerCase()).not.toContain("kimi");
    expect(text).not.toContain("GLM");
    expect(text).not.toContain("expert-kimi");
    expect(text).not.toContain("modelRoute");
    expect(text).not.toContain("gpt-4.1");
    expect(text).not.toContain("builtin:");
  });

  it("round-trips unify_output on the step", () => {
    const next = upsertConceptualStep(yaml, { id: "deliver", unifyOutput: true });
    expect(extractConceptualSteps(YAML.parse(next))[0]?.unifyOutput).toBe(true);
    const cleared = upsertConceptualStep(next, { id: "deliver", unifyOutput: false });
    expect(extractConceptualSteps(YAML.parse(cleared))[0]?.unifyOutput).toBeUndefined();
    expect(cleared).not.toContain("unify_output");
  });

  it("omits the model line from the report when the delivery step opts in", () => {
    const body = "这是一份足够长的最终正文，用来通过交付长度门槛，并且不再附带路由。";
    const delivery = buildWorkflowDelivery({
      order: ["deliver"],
      steps: {
        deliver: {
          status: "succeeded",
          title: "deliver",
          unifyOutput: true,
          output: JSON.stringify({ text: body, modelRoute: "openai/gpt-4.1" }),
        },
      },
    });
    expect(delivery?.unifyOutput).toBe(true);
    expect(delivery?.modelRoute).toBeUndefined();
    const md = formatWorkflowDeliveryMarkdown({
      workflowName: "demo",
      runId: "run-1",
      delivery: delivery!,
      status: "completed",
    });
    expect(md).toContain(body);
    expect(md).not.toContain("gpt-4.1");
    expect(md).not.toContain("模型:");
  });
});
