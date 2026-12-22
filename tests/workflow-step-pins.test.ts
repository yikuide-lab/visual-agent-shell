import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
import {
  applyStepModelPinsToYaml,
  normalizeStepPinsFile,
  pruneStepPinsForYaml,
  stepPinsKey,
  stepPinsKeyFromYaml,
} from "../src/shared/workflow-step-pins";
import {
  deleteStepPinsForInput,
  loadWorkflowStepPins,
  readWorkflowStepPins,
  resolveWorkflowStepPinsKey,
  setStepPinsForInput,
  stepPinsForInput,
  writeWorkflowStepPins,
} from "../src/main/workflow-step-pins";
import { describePhysicalStep } from "../src/shared/workflow-cdm";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";

const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
  uid: 0123456789abcdef
spec:
  steps:
    - id: plan
      type: llm
      role: analysis
      prompt: plan
    - id: act
      type: task
      prompt: act
    - id: gate
      type: approval
      question: ok?
      options: [yes, no]
`;

describe("workflow step pins（shared）", () => {
  it("keys prefer uid, else scope:name", () => {
    expect(stepPinsKey({ uid: "0123456789abcdef", name: "demo" })).toBe("uid:0123456789abcdef");
    expect(stepPinsKey({ name: "demo", scope: "global" })).toBe("global:demo");
    expect(stepPinsKey({ name: "demo" })).toBe("project:demo");
    expect(stepPinsKeyFromYaml(yaml, { name: "demo" })).toBe("uid:0123456789abcdef");
  });

  it("injects pins only into llm/task steps", () => {
    const r = applyStepModelPinsToYaml(yaml, {
      plan: "p1/coder",
      act: "p1/writer",
      gate: "p1/coder",
    });
    expect(r.applied.sort()).toEqual(["act", "plan"]);
    const doc = YAML.parse(r.yaml) as { spec: { steps: Array<{ id: string; model?: string }> } };
    expect(doc.spec.steps.find((s) => s.id === "plan")?.model).toBe("p1/coder");
    expect(doc.spec.steps.find((s) => s.id === "act")?.model).toBe("p1/writer");
    expect(doc.spec.steps.find((s) => s.id === "gate")?.model).toBeUndefined();
  });

  it("prunes pins for removed or type-changed steps", () => {
    expect(
      pruneStepPinsForYaml(yaml, { plan: "p1/coder", gone: "p1/x", gate: "p1/y" }),
    ).toEqual({ plan: "p1/coder" });
  });

  it("sanitizes a pins file", () => {
    const f = normalizeStepPinsFile({
      version: 1,
      workflows: {
        "uid:0123456789abcdef": {
          plan: { model: " p1/coder ", updatedAt: "2026-01-01T00:00:00.000Z" },
          empty: { model: "" },
        },
        "": { x: { model: "p/m" } },
      },
    });
    expect(f.workflows["uid:0123456789abcdef"]?.plan?.model).toBe("p1/coder");
    expect(f.workflows["uid:0123456789abcdef"]?.empty).toBeUndefined();
    expect(f.workflows[""]).toBeUndefined();
  });

  it("PWF 解析把 step-pin 放在 role-binding 之前", () => {
    const settings = defaultWorkflowSettings();
    settings.routeBindings = [
      { domain: "general", difficulty: "standard", role: "analysis", models: ["p/role"] },
    ];
    const pinned = describePhysicalStep(
      { id: "plan", type: "llm", deps: [], role: "analysis", modelPin: "p/pinned" },
      settings,
    );
    expect(pinned.source).toBe("step-pin");
    expect(pinned.route).toBe("p/pinned");
    expect(pinned.roleUnbound).toBe(false);
  });
});

describe("workflow step pins（main storage）", () => {
  it("writes/reads uid keys and falls back to name keys", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-pins-"));
    try {
      writeWorkflowStepPins(dir, "uid:0123456789abcdef", { plan: "p1/coder" });
      expect(readWorkflowStepPins(dir, { uid: "0123456789abcdef" }).pins).toEqual({ plan: "p1/coder" });
      // 未命中 uid 时按 name 回落
      expect(readWorkflowStepPins(dir, { uid: "missing", name: "demo" }).pins).toEqual({});
      expect(loadWorkflowStepPins(dir).workflows["uid:0123456789abcdef"]?.plan?.model).toBe("p1/coder");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves first matching key and echoes a key for new workflows", () => {
    const file = normalizeStepPinsFile({
      workflows: { "project:demo": { plan: { model: "p/name" } } },
    });
    expect(resolveWorkflowStepPinsKey(file, { name: "demo" })).toEqual({
      key: "project:demo",
      pins: { plan: "p/name" },
    });
    expect(stepPinsForInput("/tmp/none", { uid: "235e19b6a0a88cf3" })).toEqual({
      ok: true,
      key: "uid:235e19b6a0a88cf3",
      pins: {},
    });
  });

  it("explicit project scope never falls back to global pins", () => {
    const file = normalizeStepPinsFile({
      workflows: {
        "project:demo": { plan: { model: "p/project" } },
        "global:demo": { plan: { model: "p/global" } },
      },
    });
    expect(resolveWorkflowStepPinsKey(file, { name: "demo", scope: "project" }).pins).toEqual({
      plan: "p/project",
    });
    expect(resolveWorkflowStepPinsKey(file, { name: "demo", scope: "global" }).pins).toEqual({
      plan: "p/global",
    });
    // 旧调用方未传 scope：保留 project → global 兼容序
    expect(resolveWorkflowStepPinsKey(file, { name: "demo" }).pins).toEqual({
      plan: "p/project",
    });
  });

  it("deleteStepPinsForInput clears both uid and name keys", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-pins-"));
    try {
      writeWorkflowStepPins(dir, "uid:0123456789abcdef", { plan: "p/uid" });
      writeWorkflowStepPins(dir, "project:demo", { act: "p/name" });
      deleteStepPinsForInput(dir, {
        uid: "0123456789abcdef",
        name: "demo",
        scope: "project",
      });
      const file = loadWorkflowStepPins(dir);
      expect(file.workflows["uid:0123456789abcdef"]).toBeUndefined();
      expect(file.workflows["project:demo"]).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("setStepPinsForInput writes and rejects missing keys", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-pins-"));
    try {
      const out = setStepPinsForInput(dir, { name: "demo" }, { plan: "p1/coder" });
      expect(out.ok).toBe(true);
      expect(out.key).toBe("project:demo");
      expect(loadWorkflowStepPins(dir).workflows["project:demo"]?.plan?.model).toBe("p1/coder");
      const bad = setStepPinsForInput(dir, {}, { plan: "p1/coder" });
      expect(bad.ok).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
