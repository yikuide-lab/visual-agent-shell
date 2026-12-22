import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
import {
  applyLaunchStepPins,
  collectSubWorkflowRefs,
  injectGlobalSubWorkflowSources,
} from "../src/main/workflow-launch";
import { writeWorkflowStepPins } from "../src/main/workflow-step-pins";

const withUid = (uid: string) => `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
  uid: ${uid}
spec:
  steps:
    - id: plan
      type: llm
      role: analysis
      prompt: plan
`;

describe("applyLaunchStepPins", () => {
  it("injects uid-keyed pins for an inline YAML", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-launch-"));
    try {
      writeWorkflowStepPins(dir, "uid:0123456789abcdef", { plan: "p1/coder" });
      const r = applyLaunchStepPins({
        userData: dir,
        yaml: withUid("0123456789abcdef"),
        workflowName: "demo",
      });
      expect(r.applied).toEqual(["plan"]);
      const doc = YAML.parse(r.yaml!) as { spec: { steps: Array<{ model?: string }> } };
      expect(doc.spec.steps[0]?.model).toBe("p1/coder");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("project name without uid does not inherit global pins", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-launch-"));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vas-launch-cwd-"));
    try {
      fs.mkdirSync(path.join(cwd, ".vca", "workflows"), { recursive: true });
      fs.writeFileSync(path.join(cwd, ".vca", "workflows", "demo.yaml"), withUid("fedcba9876543210"));
      writeWorkflowStepPins(dir, "global:demo", { plan: "p1/global" });
      const r = applyLaunchStepPins({
        userData: dir,
        workflowName: "demo",
        cwd,
        scope: "project",
      });
      expect(r.applied).toEqual([]);
      expect(r.yaml).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("global scope reads the global library and applies global pins", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-launch-"));
    try {
      fs.mkdirSync(path.join(dir, "workflow-global"), { recursive: true });
      fs.writeFileSync(path.join(dir, "workflow-global", "demo.yaml"), withUid("fedcba9876543210"));
      writeWorkflowStepPins(dir, "uid:fedcba9876543210", { plan: "p1/global" });
      const r = applyLaunchStepPins({
        userData: dir,
        workflowName: "demo",
        scope: "global",
      });
      expect(r.applied).toEqual(["plan"]);
      expect(r.yaml).toContain("p1/global");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});


describe("injectGlobalSubWorkflowSources", () => {
  const parent = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: parent
spec:
  steps:
    - id: child
      type: sub_workflow
      ref: summarize
`;

  it("collects sub_workflow refs", () => {
    expect(collectSubWorkflowRefs(parent)).toEqual(["summarize"]);
    expect(collectSubWorkflowRefs("not: [valid")).toEqual([]);
  });

  it("injects a global sub-workflow when the project has no same-name file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-sub-"));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vas-sub-cwd-"));
    try {
      fs.mkdirSync(path.join(dir, "workflow-global"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "workflow-global", "summarize.yaml"),
        withUid("fedcba9876543210"),
      );
      const params = injectGlobalSubWorkflowSources({
        userData: dir,
        cwd,
        yaml: parent,
      });
      expect(params?.workflows).toMatchObject({
        summarize: expect.stringContaining("name: demo"),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("recursively injects nested global sub-workflows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-sub-"));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vas-sub-cwd-"));
    try {
      fs.mkdirSync(path.join(dir, "workflow-global"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "workflow-global", "summarize.yaml"),
        `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: summarize
spec:
  steps:
    - id: details
      type: sub_workflow
      ref: details
`,
      );
      fs.writeFileSync(
        path.join(dir, "workflow-global", "details.yaml"),
        withUid("fedcba9876543210"),
      );
      const params = injectGlobalSubWorkflowSources({ userData: dir, cwd, yaml: parent });
      expect(Object.keys((params?.workflows ?? {}) as object).sort()).toEqual([
        "details",
        "summarize",
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("does not override a project sub-workflow with the global copy", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-sub-"));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vas-sub-cwd-"));
    try {
      fs.mkdirSync(path.join(dir, "workflow-global"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "workflow-global", "summarize.yaml"),
        withUid("fedcba9876543210"),
      );
      fs.mkdirSync(path.join(cwd, ".vca", "workflows"), { recursive: true });
      fs.writeFileSync(
        path.join(cwd, ".vca", "workflows", "summarize.yaml"),
        withUid("0123456789abcdef"),
      );
      const params = injectGlobalSubWorkflowSources({ userData: dir, cwd, yaml: parent });
      expect(params).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
