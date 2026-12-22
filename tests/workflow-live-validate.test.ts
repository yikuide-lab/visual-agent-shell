import { describe, expect, it } from "vitest";
import {
  annotateIssue,
  issuesFromAwfValidateJson,
  mergeLiveValidation,
  validateWorkflowYamlLive,
} from "../src/renderer/workflow-live-validate";

const valid = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: do it
`;

describe("live workflow validation wiring", () => {
  it("maps engine errors onto step ids without waiting for save", () => {
    const yaml = valid.replace("prompt: do it", "");
    const live = validateWorkflowYamlLive(yaml);
    expect(live.ok).toBe(false);
    expect(live.stepErrorIds).toContain("plan");
    expect(live.issues.some((i) => i.path.includes("plan") && /prompt/i.test(i.message))).toBe(true);
  });

  it("maps missing deps onto edges", () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: act
      type: llm
      prompt: x
      deps: [ghost]
`;
    const live = validateWorkflowYamlLive(yaml);
    expect(live.ok).toBe(false);
    expect(live.edgeErrorKeys).toContain("ghost->act");
  });

  it("annotateIssue + AWF payload merge into local result", () => {
    const local = validateWorkflowYamlLive(valid);
    expect(local.ok).toBe(true);
    const awf = issuesFromAwfValidateJson({
      errors: [{ path: "metadata.title", msg: "title too long", severity: "error" }],
    });
    const merged = mergeLiveValidation(local, awf);
    expect(merged.ok).toBe(false);
    expect(merged.issues.some((i) => i.path === "metadata.title")).toBe(true);
    expect(annotateIssue({ path: "spec.steps.plan.prompt", message: "LLM step requires \"prompt\"" }).stepId).toBe(
      "plan",
    );
  });

  it("YAML parse errors surface immediately", () => {
    const live = validateWorkflowYamlLive(":\n  -");
    expect(live.ok).toBe(false);
    expect(live.parseError).toBeTruthy();
  });
});
