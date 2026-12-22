import { describe, expect, it } from "vitest";
import {
  cloneWorkflowYaml,
  ensureWorkflowUid,
  readWorkflowEnabled,
  readWorkflowUid,
  renameWorkflowYaml,
  setWorkflowEnabled,
} from "../src/shared/workflow-identity";

const YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: x
`;

describe("workflow identity uid", () => {
  it("ensureWorkflowUid 写入一次后保持不变", () => {
    expect(readWorkflowUid(YAML)).toBeUndefined();
    const first = ensureWorkflowUid(YAML);
    expect(first.added).toBe(true);
    expect(readWorkflowUid(first.yaml)).toBe(first.uid);
    const second = ensureWorkflowUid(first.yaml);
    expect(second.added).toBe(false);
    expect(second.uid).toBe(first.uid);
  });

  it("cloneWorkflowYaml 换 name 与 uid", () => {
    const seeded = ensureWorkflowUid(YAML).yaml;
    const cloned = cloneWorkflowYaml(seeded, "demo-copy");
    expect(cloned).toMatch(/name:\s*demo-copy/);
    expect(readWorkflowUid(cloned)).toBeTruthy();
    expect(readWorkflowUid(cloned)).not.toBe(readWorkflowUid(seeded));
  });

  it("renameWorkflowYaml 只换 name 并保留 uid", () => {
    const seeded = ensureWorkflowUid(YAML).yaml;
    const uid = readWorkflowUid(seeded);
    const renamed = renameWorkflowYaml(seeded, "demo-renamed");
    expect(renamed).toMatch(/name:\s*demo-renamed/);
    expect(readWorkflowUid(renamed)).toBe(uid);
    expect(renameWorkflowYaml(renamed, "demo-renamed")).toBe(renamed);
  });
});

describe("workflow metadata.enabled", () => {
  it("缺省为 true；显式 false 可读写；true 时删字段", () => {
    expect(readWorkflowEnabled(YAML)).toBe(true);
    const off = setWorkflowEnabled(YAML, false);
    expect(readWorkflowEnabled(off)).toBe(false);
    expect(off).toMatch(/enabled:\s*false/);
    const on = setWorkflowEnabled(off, true);
    expect(readWorkflowEnabled(on)).toBe(true);
    expect(on).not.toMatch(/enabled:/);
  });
});
