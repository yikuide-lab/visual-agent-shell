// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  capabilityBindingKey,
  defaultWorkflowSettings,
  groupBindingsByDifficulty,
  normalizeCapabilityBindings,
  type WorkflowCapabilityBinding,
  type WorkflowSettings,
} from "../src/shared/workflow-settings";
import {
  describePhysicalStep,
  physicalRouteForStep,
  type ConceptualStep,
} from "../src/shared/workflow-cdm";

/**
 * 绑定 schema（difficulty + models[] + 兼容）与运行时解析。
 * 覆盖：旧 settings.json 读入；同能力三难度三模型；多候选有序；
 * 运行时按 (capability, difficulty) 查 models[0]（standard 回落）。
 */

function settingsWith(bindings: WorkflowCapabilityBinding[]): WorkflowSettings {
  return { ...defaultWorkflowSettings(), capabilityBindings: bindings };
}

function llmStep(capability?: string, role?: string): ConceptualStep {
  return {
    id: "s1",
    type: "llm",
    deps: [],
    ...(capability ? { capability } : {}),
    ...(role ? { role } : {}),
  };
}

describe("capabilityBindingKey", () => {
  it("使用可见分隔符 capability@difficulty（禁止 NUL/拼接歧义）", () => {
    expect(capabilityBindingKey("Coding", "hard")).toBe("coding@hard");
    expect(capabilityBindingKey("coding", undefined)).toBe("coding@standard");
    expect(capabilityBindingKey("coding", "standard")).toBe("coding@standard");
    expect(capabilityBindingKey("coding@extra", "easy")).toBe("coding@extra@easy");
  });
});

describe("groupBindingsByDifficulty", () => {
  it("按 easy → standard → hard 分组并保留原下标；缺省 difficulty 归 standard", () => {
    const bindings: WorkflowCapabilityBinding[] = [
      { capability: "coding", difficulty: "hard", models: ["p/h"] },
      { capability: "review", models: ["p/r"] },
      { capability: "coding", difficulty: "easy", models: ["p/e"] },
      { capability: "analysis", difficulty: "standard", models: ["p/a1", "p/a2"] },
    ];
    const groups = groupBindingsByDifficulty(bindings);
    expect(groups.map((g) => g.difficulty)).toEqual(["easy", "standard", "hard"]);
    expect(groups[0].items.map((i) => i.index)).toEqual([2]);
    expect(groups[1].items.map((i) => i.binding.capability)).toEqual(["review", "analysis"]);
    expect(groups[1].items.map((i) => i.index)).toEqual([1, 3]);
    expect(groups[2].items).toHaveLength(1);
    expect(groups[2].items[0].binding.models).toEqual(["p/h"]);
  });
});

describe("normalizeCapabilityBindings", () => {
  it("旧 settings.json 读入：{capability, model} → {difficulty:standard, models:[model]}", () => {
    const out = normalizeCapabilityBindings([
      { capability: "coding", model: "anthropic/claude" },
    ]);
    expect(out).toEqual([
      {
        capability: "coding",
        difficulty: "standard",
        models: ["anthropic/claude"],
      },
    ]);
  });

  it("同能力三难度三模型 → 三条记录（按 (capability,difficulty) 去重）", () => {
    const out = normalizeCapabilityBindings([
      { capability: "coding", difficulty: "easy", models: ["p/easy"] },
      { capability: "coding", difficulty: "standard", models: ["p/std"] },
      { capability: "coding", difficulty: "hard", models: ["p/hard"] },
    ]);
    expect(out).toHaveLength(3);
    const byTier = new Map(out.map((b) => [b.difficulty, b.models?.[0]]));
    expect(byTier.get("easy")).toBe("p/easy");
    expect(byTier.get("standard")).toBe("p/std");
    expect(byTier.get("hard")).toBe("p/hard");
  });

  it("多候选有序：models 保序，首条默认", () => {
    const out = normalizeCapabilityBindings([
      {
        capability: "review",
        difficulty: "standard",
        models: ["p/a", "p/b", "p/c"],
      },
    ]);
    expect(out[0].models).toEqual(["p/a", "p/b", "p/c"]);
    expect(out[0].models?.[0]).toBe("p/a");
  });

  it("同 (capability,difficulty) 重复 → 去重（保留首条）", () => {
    const out = normalizeCapabilityBindings([
      { capability: "coding", difficulty: "standard", models: ["p/first"] },
      { capability: "CODING", difficulty: "standard", models: ["p/dup"] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].models).toEqual(["p/first"]);
  });

  it("非法 difficulty 回落 standard；无有效模型丢弃", () => {
    const out = normalizeCapabilityBindings([
      { capability: "coding", difficulty: "ultra", models: ["p/x"] },
      { capability: "review", difficulty: "easy" },
      { capability: "analysis", model: "no-slash" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].difficulty).toBe("standard");
  });
});

describe("运行时解析（capability + difficulty → models[0]）", () => {
  it("按 (capability, difficulty) 精确匹配 models[0]", () => {
    const s = settingsWith([
      { capability: "coding", difficulty: "easy", models: ["p/easy"] },
      { capability: "coding", difficulty: "hard", models: ["p/hard"] },
    ]);
    const step = llmStep("coding");
    expect(physicalRouteForStep(step, s, "easy")).toBe("p/easy");
    expect(physicalRouteForStep(step, s, "hard")).toBe("p/hard");
  });

  it("未按难度绑定时回落 standard 档", () => {
    const s = settingsWith([
      { capability: "coding", difficulty: "standard", models: ["p/std"] },
    ]);
    const step = llmStep("coding");
    expect(physicalRouteForStep(step, s, "hard")).toBe("p/std");
  });

  it("缺省 difficulty = standard（兼容现有调用）", () => {
    const s = settingsWith([
      { capability: "coding", difficulty: "standard", models: ["p/std"] },
    ]);
    const step = llmStep("coding");
    expect(physicalRouteForStep(step, s)).toBe("p/std");
    expect(describePhysicalStep(step, s).effectiveDifficulty).toBe("standard");
  });

  it("未绑定 → unbound（无 route）", () => {
    const s = settingsWith([]);
    const res = describePhysicalStep(llmStep("coding"), s, "easy");
    expect(res.source).toBe("unbound");
    expect(res.route).toBeUndefined();
  });

  it("role 绑定也按难度匹配", () => {
    const s = {
      ...settingsWith([]),
      routeBindings: [
        { domain: "general", role: "review", difficulty: "hard", models: ["p/role-hard"] },
      ],
    };
    const step = llmStep("coding", "review");
    expect(physicalRouteForStep(step, s, "hard")).toBe("p/role-hard");
    const res = describePhysicalStep(step, s, "hard");
    expect(res.source).toBe("role-binding");
  });
});
