import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
import {
  collectNeededCapabilities,
  describePhysicalStep,
  extractConceptualSteps,
  mergeCapabilityBindings,
  physicalRouteForStep,
  isValidStepId,
  removeConceptualStep,
  renameConceptualStep,
  stepHasPhysicalModelPin,
  stripPhysicalModelsFromYaml,
  unboundCapabilities,
  upsertConceptualStep,
} from "../src/shared/workflow-cdm";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";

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
    - id: pin
      type: llm
      model: acme/gpt
      prompt: pinned
    - id: gate
      type: approval
      question: ok?
`;

describe("workflow CWF", () => {
  it("collects conceptual capabilities（含曾钉死 model 的步骤；跳过 approval）", () => {
    const steps = extractConceptualSteps(YAML.parse(yaml));
    const needed = collectNeededCapabilities(steps, { defaultCapability: "coding", defaultBias: "coding" });
    // pin 步骤无 capability → 计入 defaultCapability coding；approval 不计
    expect(needed).toEqual(["analysis", "coding"]);
  });

  it("unboundCapabilities diffs machine PWF", () => {
    expect(unboundCapabilities(["analysis", "coding"], [{ capability: "coding", model: "p/m" }])).toEqual([
      "analysis",
    ]);
  });

  it("physicalRouteForStep：绑定优先，无绑定时回落 YAML pin", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      defaultCapability: "coding",
      capabilityBindings: [
        {
          capability: "analysis",
          difficulty: "standard",
          models: ["prov/ana"],
        },
        {
          capability: "coding",
          difficulty: "standard",
          models: ["prov/code"],
        },
      ],
    };
    const steps = extractConceptualSteps(YAML.parse(yaml));
    const plan = steps.find((s) => s.id === "plan")!;
    const code = steps.find((s) => s.id === "code")!;
    const pin = steps.find((s) => s.id === "pin")!;
    expect(physicalRouteForStep(plan, settings)).toBe("prov/ana");
    expect(physicalRouteForStep(code, settings)).toBe("prov/code");
    // 与运行时 pickRoute 同序：步骤固定模型优先于角色/能力绑定。
    expect(physicalRouteForStep(pin, settings)).toBe("acme/gpt");

    const noBind = {
      ...defaultWorkflowSettings(),
      defaultCapability: "orphan",
      capabilityBindings: [],
    };
    expect(physicalRouteForStep(pin, noBind)).toBe("acme/gpt");
  });

  it("upsertConceptualStep writes capability and strips model", () => {
    const next = upsertConceptualStep(yaml, {
      id: "plan",
      capability: "review",
    });
    expect(next).toContain("capability: review");
    const plan = extractConceptualSteps(YAML.parse(next)).find((s) => s.id === "plan");
    expect(plan?.model).toBeUndefined();
  });

  it("extract/upsert round-trip preserves task.kernel", () => {
    const withKernel = upsertConceptualStep(yaml, {
      id: "code",
      kernel: "agy",
    });
    expect(withKernel).toMatch(/kernel:\s*agy/);
    const code = extractConceptualSteps(YAML.parse(withKernel)).find((s) => s.id === "code");
    expect(code?.kernel).toBe("agy");
    const cleared = upsertConceptualStep(withKernel, { id: "code", kernel: null });
    expect(cleared).not.toMatch(/kernel:\s*agy/);
    expect(extractConceptualSteps(YAML.parse(cleared)).find((s) => s.id === "code")?.kernel).toBeUndefined();
  });

  it("removeConceptualStep drops deps references", () => {
    const next = removeConceptualStep(yaml, "plan");
    const steps = extractConceptualSteps(YAML.parse(next));
    expect(steps.some((s) => s.id === "plan")).toBe(false);
    expect(steps.find((s) => s.id === "code")?.deps ?? []).not.toContain("plan");
  });

  it("isValidStepId accepts engine-compatible ids", () => {
    expect(isValidStepId("plan")).toBe(true);
    expect(isValidStepId("plan-1")).toBe(true);
    expect(isValidStepId("Plan")).toBe(false);
    expect(isValidStepId("plan_1")).toBe(false);
    expect(isValidStepId("")).toBe(false);
  });

  it("renameConceptualStep updates id and deps refs", () => {
    const r = renameConceptualStep(yaml, "plan", "outline");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.id).toBe("outline");
    const steps = extractConceptualSteps(YAML.parse(r.yaml));
    expect(steps.some((s) => s.id === "plan")).toBe(false);
    expect(steps.some((s) => s.id === "outline")).toBe(true);
    expect(steps.find((s) => s.id === "code")?.deps).toEqual(["outline"]);
  });

  it("renameConceptualStep rejects empty invalid and duplicate", () => {
    expect(renameConceptualStep(yaml, "plan", "  ").reason).toBe("empty");
    expect(renameConceptualStep(yaml, "plan", "Bad_Id").reason).toBe("invalid");
    expect(renameConceptualStep(yaml, "plan", "code").reason).toBe("duplicate");
    expect(renameConceptualStep(yaml, "missing", "x").reason).toBe("missing");
    expect(renameConceptualStep(yaml, "plan", "plan").reason).toBe("unchanged");
  });

  it("mergeCapabilityBindings overwrites same key", () => {
    const merged = mergeCapabilityBindings(
      [{ capability: "coding", difficulty: "standard", models: ["old/a"] }],
      [
        { capability: "coding", difficulty: "standard", models: ["new/b"] },
        { capability: "review", difficulty: "standard", models: ["new/c"] },
      ],
    );
    expect(merged).toEqual([
      { capability: "coding", difficulty: "standard", models: ["new/b"] },
      { capability: "review", difficulty: "standard", models: ["new/c"] },
    ]);
  });

  it("describePhysicalStep reports route source and policy inheritance", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      defaultCapability: "coding",
      defaultRetries: 2,
      defaultOnFailure: "heal" as const,
      capabilityBindings: [
        { capability: "analysis", difficulty: "standard", models: ["prov/ana"] },
      ],
    };
    const steps = extractConceptualSteps(YAML.parse(yaml));
    const plan = describePhysicalStep(steps.find((s) => s.id === "plan")!, settings);
    expect(plan.route).toBe("prov/ana");
    expect(plan.source).toBe("capability-binding");
    expect(plan.capabilityInherited).toBe(false);
    expect(plan.retriesOverridden).toBe(false);
    expect(plan.effectiveRetries).toBe(2);

    const withOverride = upsertConceptualStep(yaml, { id: "plan", retries: 0, onFailure: "fail" });
    const overridden = extractConceptualSteps(YAML.parse(withOverride)).find((s) => s.id === "plan")!;
    expect(overridden.retries).toBe(0);
    expect(overridden.onFailure).toBe("fail");
    const meta = describePhysicalStep(overridden, settings);
    expect(meta.retriesOverridden).toBe(true);
    expect(meta.onFailureOverridden).toBe(true);
    expect(meta.effectiveRetries).toBe(0);

    const restored = upsertConceptualStep(withOverride, { id: "plan", retries: null, onFailure: null });
    const clean = extractConceptualSteps(YAML.parse(restored)).find((s) => s.id === "plan")!;
    expect(clean.retries).toBeUndefined();
    expect(clean.onFailure).toBeUndefined();
  });

  it("describePhysicalStep：role 绑定优先于默认能力", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      defaultCapability: "coding",
      routeBindings: [
        { domain: "general", role: "reviewer", difficulty: "standard", models: ["prov/rev"] },
      ],
      capabilityBindings: [
        { capability: "coding", difficulty: "standard", models: ["prov/code"] },
      ],
    };
    const step = extractConceptualSteps({
      spec: { steps: [{ id: "r", type: "llm", role: "reviewer", prompt: "x" }] },
    })[0]!;
    const res = describePhysicalStep(step, settings);
    expect(res.source).toBe("role-binding");
    expect(res.route).toBe("prov/rev");
    expect(res.roleUnbound).toBe(false);
  });

  it("describePhysicalStep：步骤固定模型优先于能力绑定（与运行时一致）", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      defaultCapability: "coding",
      capabilityBindings: [
        { capability: "coding", difficulty: "standard", models: ["bound/new-model"] },
      ],
    };
    const step = extractConceptualSteps({
      spec: {
        steps: [{ id: "x", type: "llm", capability: "coding", model: "old/pinned", prompt: "x" }],
      },
    })[0]!;
    const res = describePhysicalStep(step, settings);
    expect(res.source).toBe("pinned-model");
    expect(res.route).toBe("old/pinned");
  });

  it("describePhysicalStep：传入可用路由时跳过已下线绑定/钉死", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      defaultDomain: "general",
      routeBindings: [
        {
          domain: "general",
          difficulty: "standard",
          role: "aquaculture-reviewer",
          models: ["builtin:moonshot-kimi/k3-256k", "p/alive"],
        },
      ],
    };
    const step = extractConceptualSteps({
      spec: {
        steps: [
          {
            id: "review",
            type: "llm",
            role: "aquaculture-reviewer",
            model: "builtin:moonshot-kimi/k3-256k",
            prompt: "x",
          },
        ],
      },
    })[0]!;
    // 无白名单：仍展示 YAML 钉死
    expect(describePhysicalStep(step, settings).route).toBe("builtin:moonshot-kimi/k3-256k");
    // 有白名单：钉死失效 → 回落绑定中的可用候选
    const res = describePhysicalStep(step, settings, "standard", ["p/alive"]);
    expect(res.source).toBe("role-binding");
    expect(res.route).toBe("p/alive");
    // 绑定也全失效 → 未绑定
    const gone = describePhysicalStep(step, settings, "standard", ["other/model"]);
    expect(gone.source).toBe("unbound");
    expect(gone.route).toBeUndefined();
  });

  it("保留 with 的未知扩展字段（属性面板编辑不丢宿主自定义）", () => {
    const src = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: call
      type: use
      resource: tool://local/custom
      action: invoke
      with:
        operation: search
        headers:
          X-Trace: abc
`;
    const step = extractConceptualSteps(YAML.parse(src))[0]!;
    expect(step.with?.headers).toEqual({ "X-Trace": "abc" });
    const out = upsertConceptualStep(src, {
      id: "call",
      with: { ...(step.with ?? {}), operation: "fetch" },
    });
    const doc = YAML.parse(out) as { spec: { steps: Array<{ with: Record<string, unknown> }> } };
    expect(doc.spec.steps[0]?.with.operation).toBe("fetch");
    expect(doc.spec.steps[0]?.with.headers).toEqual({ "X-Trace": "abc" });
  });

  it("stripPhysicalModelsFromYaml 去掉步骤 model", () => {
    const src = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: a
      type: llm
      model: zai/glm
      prompt: x
`;
    const { yaml: out, strippedIds } = stripPhysicalModelsFromYaml(src);
    expect(strippedIds).toEqual(["a"]);
    const steps = extractConceptualSteps(YAML.parse(out));
    expect(steps[0]?.model).toBeUndefined();
    expect(stepHasPhysicalModelPin(steps[0]!)).toBe(false);
  });
});
