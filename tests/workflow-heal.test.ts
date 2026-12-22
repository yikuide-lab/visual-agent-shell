import { describe, expect, it } from "vitest";
import { parseWorkflow } from "../resources/workflow-engine/engine/models.js";
import { buildHealPrompt, healLiveWorkflow, stripYamlFence } from "../resources/workflow-heal.mjs";

const FAILING = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: heal-demo
spec:
  steps:
    - id: boom
      type: script
      run: "exit 1"
      retries: 0
      on_failure: heal
    - id: ok
      type: script
      run: "echo ok"
      deps: [boom]
`;

const HEALED = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: heal-demo
spec:
  steps:
    - id: boom
      type: script
      run: "echo healed"
      retries: 0
      on_failure: heal
    - id: ok
      type: script
      run: "echo ok"
      deps: [boom]
`;

describe("workflow heal host hook", () => {
  it("stripYamlFence 去掉 markdown 围栏", () => {
    expect(stripYamlFence("```yaml\nfoo: 1\n```")).toBe("foo: 1");
  });

  it("buildHealPrompt 只针对失败步骤", () => {
    const p = buildHealPrompt({ stepId: "boom", error: "exit 1" });
    expect(p).toContain('step "boom"');
    expect(p).toContain("exit 1");
    expect(p).toContain("complete Workflow YAML");
  });

  it("designYaml 修补后 applyStepHeal 只改失败步骤", async () => {
    const live = await parseWorkflow(FAILING);
    const outcome = await healLiveWorkflow({
      workflow: live,
      stepId: "boom",
      error: "exit 1",
      designYaml: async () => HEALED,
    });
    expect(outcome.error).toBeUndefined();
    const boom = outcome.workflow.spec.steps.find((s: { id: string }) => s.id === "boom");
    expect(boom.run).toBe("echo healed");
    const ok = outcome.workflow.spec.steps.find((s: { id: string }) => s.id === "ok");
    expect(ok.run).toBe("echo ok");
  });

  it("缺少 designYaml 返回明确错误", async () => {
    const live = await parseWorkflow(FAILING);
    const outcome = await healLiveWorkflow({ workflow: live, stepId: "boom", error: "x" });
    expect(outcome.error).toMatch(/unavailable/i);
  });
});
