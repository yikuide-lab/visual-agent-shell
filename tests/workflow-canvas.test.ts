import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
import {
  addBlankStepToYaml,
  allocateStepId,
  connectEdgeInYaml,
  connectSteps,
  createBlankStep,
  disconnectEdgeInYaml,
  findDisconnectedWorkflowSteps,
  findOrphanRootCandidates,
  wouldCreateCycle,
} from "../src/shared/workflow-canvas";
import { extractConceptualSteps } from "../src/shared/workflow-cdm";

const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      capability: analysis
      prompt: plan
    - id: code
      type: task
      deps: [plan]
      prompt: implement
`;

describe("workflow canvas graph ops", () => {
  it("findDisconnectedWorkflowSteps / findOrphanRootCandidates", () => {
    expect(findDisconnectedWorkflowSteps([{ id: "a" }, { id: "b" }])).toEqual(["b"]);
    expect(
      findDisconnectedWorkflowSteps([
        { id: "a" },
        { id: "b", deps: ["a"] },
        { id: "c", deps: ["b"] },
      ]),
    ).toEqual([]);
    expect(findOrphanRootCandidates([{ id: "a" }, { id: "b" }, { id: "c", deps: ["a"] }])).toEqual([
      "b",
    ]);
  });

  it("allocateStepId skips taken ids", () => {
    expect(allocateStepId([{ id: "step-1" }, { id: "step-2" }])).toBe("step-3");
  });

  it("createBlankStep fills type-required fields", () => {
    expect(createBlankStep("llm", "a").prompt).toBe("$PROBLEM");
    expect(createBlankStep("script", "a").run).toBe("echo hello");
    expect(createBlankStep("approval", "a").options).toEqual(["approved", "rejected"]);
    expect(createBlankStep("sub_workflow", "a").ref).toBe("other-workflow");
    const doc = createBlankStep("doc_edit", "a");
    expect(doc.capability).toBe("coding");
    expect(doc.inputs?.document).toBe("$DOCUMENTS");
  });

  it("createBlankStep agent alias serializes as task + kernel", () => {
    const agent = createBlankStep("agent", "coder");
    expect(agent.type).toBe("task");
    expect(agent.kernel).toBe("claude");
    expect(agent.capability).toBe("coding");
    expect(agent.prompt).toBe("$PROBLEM");
    const r = addBlankStepToYaml(yaml, "agent");
    const steps = extractConceptualSteps(YAML.parse(r.yaml));
    const added = steps.find((s) => s.id === r.id);
    expect(added?.type).toBe("task");
    expect(added?.kernel).toBe("claude");
    expect(r.yaml).toMatch(/kernel:\s*claude/);
    expect(r.yaml).not.toMatch(/type:\s*agent/);
  });

  it("rejects a cycle when connecting reverse edge", () => {
    const steps = extractConceptualSteps(YAML.parse(yaml));
    expect(wouldCreateCycle(steps, "code", "plan")).toBe(true);
    expect(connectSteps(steps, "code", "plan")).toBeNull();
    expect(wouldCreateCycle(steps, "plan", "code")).toBe(false);
  });

  it("addBlankStepToYaml is the manual add-step path", () => {
    const r = addBlankStepToYaml(yaml, "llm");
    expect(r.id).toBe("step-3");
    const steps = extractConceptualSteps(YAML.parse(r.yaml));
    const added = steps.find((s) => s.id === "step-3");
    expect(added?.type).toBe("llm");
    expect(added?.capability).toBe("general");
    expect(r.yaml).toContain("apiVersion: workflow-wise/v1");
  });

  it("connectEdgeInYaml / disconnectEdgeInYaml persist deps", () => {
    const connected = connectEdgeInYaml(yaml, "plan", "code");
    expect(connected.ok).toBe(true);
    if (!connected.ok) return;
    const extra = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: p
    - id: extra
      type: llm
      prompt: e
`;
    const linked = connectEdgeInYaml(extra, "plan", "extra");
    expect(linked.ok).toBe(true);
    if (!linked.ok) return;
    expect(extractConceptualSteps(YAML.parse(linked.yaml)).find((s) => s.id === "extra")?.deps).toEqual(["plan"]);
    const dropped = disconnectEdgeInYaml(linked.yaml, "plan", "extra");
    expect(extractConceptualSteps(YAML.parse(dropped)).find((s) => s.id === "extra")?.deps ?? []).toEqual([]);
  });
});
