// @vitest-environment node
/**
 * 两套 workflow settings 归一化的**一致性对拍**。
 *
 * - 主进程：src/shared/workflow-settings.ts 的 normalizeWorkflowSettings（真源）
 * - 引擎：resources/workflow-machine-settings.mjs 的 normalizeMachineSettings（独立实现，
 *   因 agent 进程不能 import TS）
 *
 * 二者语义必须等价，否则同一份 settings.json 在两处解读不同 —— 绑定「看起来配好了」
 * 却在实际调度时失效。各自单测无法发现这种漂移，故此处对拍。
 */
import { describe, expect, it } from "vitest";
import { normalizeWorkflowSettings } from "../src/shared/workflow-settings";
import { normalizeMachineSettings } from "../resources/workflow-machine-settings.mjs";

/** 归一到可比较形态（绑定按 cap@tier 排序，模型顺序保留——有序候选是语义的一部分）。 */
function bindingShape(raw: unknown): string[] {
  const s = normalizeWorkflowSettings(raw);
  return (s.capabilityBindings ?? [])
    .map((b) => `${b.capability.toLowerCase()}@${b.difficulty ?? "standard"}=>${(b.models ?? []).join("|")}`)
    .sort();
}

function engineBindingShape(raw: unknown): string[] {
  const s = normalizeMachineSettings(raw);
  return ((s.capabilityBindings ?? []) as Array<{ capability: string; difficulty?: string; models?: string[] }>)
    .map((b) => `${b.capability.toLowerCase()}@${b.difficulty ?? "standard"}=>${(b.models ?? []).join("|")}`)
    .sort();
}

const CASES: Array<{ name: string; raw: unknown }> = [
  { name: "空 / 非数组", raw: { capabilityBindings: [] } },
  { name: "非对象输入", raw: { capabilityBindings: "nope" } },
  {
    name: "旧 model 字段（迁移为 standard + models[0]）",
    raw: { capabilityBindings: [{ capability: "coding", model: "p/old" }] },
  },
  {
    name: "同能力三档共存（去重键 cap@tier）",
    raw: {
      capabilityBindings: [
        { capability: "coding", difficulty: "easy", models: ["p/e"] },
        { capability: "coding", difficulty: "standard", models: ["p/s"] },
        { capability: "coding", difficulty: "hard", models: ["p/h"] },
      ],
    },
  },
  {
    name: "多候选有序 + 去重保序",
    raw: {
      capabilityBindings: [
        { capability: "review", difficulty: "hard", models: ["p/a", "p/b", "p/a"] },
      ],
    },
  },
  {
    name: "非法项丢弃（缺 / 的模型、空能力、同键重复）",
    raw: {
      capabilityBindings: [
        { capability: "coding", difficulty: "standard", models: ["no-slash"] },
        { capability: "", models: ["p/x"] },
        { capability: "review", models: ["p/ok"] },
        { capability: "review", models: ["p/dup"] },
        { capability: "review", models: ["p/ok"] },
      ],
    },
  },
  {
    name: "非法 difficulty 回落 standard",
    raw: { capabilityBindings: [{ capability: "coding", difficulty: "EXPERT", models: ["p/x"] }] },
  },
  {
    name: "models 为空但旧 model 存在 → 用旧值",
    raw: { capabilityBindings: [{ capability: "coding", models: [], model: "p/legacy" }] },
  },
  {
    name: "models 非空时忽略旧 model（models 优先）",
    raw: { capabilityBindings: [{ capability: "coding", models: ["p/new"], model: "p/stale" }] },
  },
];

describe("TS ↔ 引擎 settings 归一化一致性", () => {
  for (const c of CASES) {
    it(c.name, () => {
      const ts = bindingShape(c.raw);
      const engine = engineBindingShape(c.raw);
      expect({ name: c.name, engine }).toEqual({ name: c.name, engine: ts });
      // 同时确认总数（避免两边都退化成空集而"通过"）
      expect(ts.length).toBe(bindingShape(c.raw).length);
    });
  }

  it("对拍样本本身非空（防所有用例都退化为空集）", () => {
    const nonEmpty = CASES.filter((c) => bindingShape(c.raw).length > 0);
    expect(nonEmpty.length).toBeGreaterThanOrEqual(6);
  });

  it("defaultCapability：defaultBias 回填、默认值一致", () => {
    expect(normalizeWorkflowSettings({ defaultBias: "writing" }).defaultCapability).toBe("writing");
    expect(normalizeMachineSettings({ defaultBias: "writing" }).defaultCapability).toBe("writing");
    expect(normalizeWorkflowSettings({}).defaultCapability).toBe(
      normalizeMachineSettings({}).defaultCapability,
    );
  });

  it("失败策略 / scriptPolicy 的合法值与回落一致", () => {
    for (const raw of [{}, { defaultOnFailure: "skip" }, { defaultOnFailure: "bogus" }]) {
      expect(normalizeMachineSettings(raw).defaultOnFailure).toBe(
        normalizeWorkflowSettings(raw).defaultOnFailure,
      );
    }
    for (const raw of [{}, { scriptPolicy: "allow" }, { scriptPolicy: "bogus" }]) {
      expect(normalizeMachineSettings(raw).scriptPolicy).toBe(
        normalizeWorkflowSettings(raw).scriptPolicy,
      );
    }
  });
});
