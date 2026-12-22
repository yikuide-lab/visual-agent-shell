// @vitest-environment node
/**
 * 难度维在引擎侧的解析契约。
 * - pickRoute 的 cap@tier → cap@standard → 裸键 → __default__ 链路
 * - 引擎自带 settings 归一化不再丢弃 models[]（此前只认旧 model 字段）
 */
import { describe, expect, it } from "vitest";
import { pickRoute } from "../resources/workflow-llm-client.mjs";
import {
  defaultMachineSettings,
  findMachineBindingRoute,
  normalizeMachineSettings,
} from "../resources/workflow-machine-settings.mjs";

const route = (model: string) => ({
  kind: "openai-compatible",
  provider: "p",
  model,
  baseURL: "https://api.example/v1",
  apiKey: "k",
});

const routes = {
  "coding@easy": route("cheap"),
  "coding@standard": route("mid"),
  "coding@hard": route("deep"),
  coding: route("mid"), // 裸键 = standard
  review: route("mid"),
  // buildWorkflowLlmRoutes 会为每个已启用 provider 的模型注册直连键，step.model 命中它
  "p/deep": route("deep"),
  __default__: route("fallback"),
};

describe("pickRoute 难度档解析", () => {
  it("显式档位命中对应模型", () => {
    expect(pickRoute(routes, { capability: "coding", tier: "easy" })?.model).toBe("cheap");
    expect(pickRoute(routes, { capability: "coding", tier: "standard" })?.model).toBe("mid");
    expect(pickRoute(routes, { capability: "coding", tier: "hard" })?.model).toBe("deep");
  });

  it("缺档回落 standard（与 describePhysicalStep 同向）", () => {
    const onlyStd = { "coding@standard": route("mid"), coding: route("mid"), __default__: route("f") };
    expect(pickRoute(onlyStd, { capability: "coding", tier: "hard" })?.model).toBe("mid");
    expect(pickRoute(onlyStd, { capability: "coding", tier: "easy" })?.model).toBe("mid");
  });

  it("不传 tier 等价 standard，既有调用方行为不变", () => {
    const noTier = { coding: route("mid"), __default__: route("f") };
    expect(pickRoute(noTier, { capability: "coding" })?.model).toBe("mid");
    expect(pickRoute(noTier, {})?.model).toBe("f");
  });

  it("无档键时回落裸键，再回落 __default__", () => {
    const bare = { review: route("r"), __default__: route("f") };
    expect(pickRoute(bare, { capability: "review", tier: "hard" })?.model).toBe("r");
    expect(pickRoute(bare, { capability: "missing", tier: "hard" })?.model).toBe("f");
  });

  it("step.model 钉死优先于档位", () => {
    expect(pickRoute(routes, { model: "p/deep", capability: "coding", tier: "easy" })?.model).toBe(
      "deep",
    );
  });
});

describe("normalizeMachineSettings 绑定读取", () => {
  it("保留 models[] 与 difficulty（此前只认旧 model 字段会整体丢弃）", () => {
    const s = normalizeMachineSettings({
      capabilityBindings: [
        { capability: "coding", difficulty: "hard", models: ["p/deep", "p/spare"] },
      ],
    });
    expect(s.capabilityBindings).toEqual([
      { capability: "coding", difficulty: "hard", models: ["p/deep", "p/spare"] },
    ]);
  });

  it("旧 model 字段迁入 models[]，difficulty 缺省 standard", () => {
    const s = normalizeMachineSettings({
      capabilityBindings: [{ capability: "review", model: "p/old" }],
    });
    expect(s.capabilityBindings).toEqual([
      { capability: "review", difficulty: "standard", models: ["p/old"] },
    ]);
  });

  it("去重键为 cap@tier（同能力三档共存），非法项丢弃", () => {
    const s = normalizeMachineSettings({
      capabilityBindings: [
        { capability: "coding", difficulty: "easy", models: ["p/e"] },
        { capability: "coding", difficulty: "hard", models: ["p/h"] },
        { capability: "coding", difficulty: "hard", models: ["p/dup"] },
        { capability: "coding", difficulty: "standard", models: ["no-slash"] },
        { capability: "", models: ["p/x"] },
      ],
    });
    expect(s.capabilityBindings.map((b: { models: string[] }) => b.models[0])).toEqual(["p/e", "p/h"]);
  });

  it("空输入回落默认值", () => {
    expect(normalizeMachineSettings(undefined)).toEqual(defaultMachineSettings());
    expect(normalizeMachineSettings({ capabilityBindings: "nope" }).capabilityBindings).toEqual([]);
  });
});

describe("findMachineBindingRoute", () => {
  const settings = normalizeMachineSettings({
    capabilityBindings: [
      { capability: "coding", difficulty: "standard", models: ["p/mid"] },
      { capability: "coding", difficulty: "hard", models: ["p/deep"] },
    ],
  });

  it("按档取候选首条，缺档回落 standard", () => {
    expect(findMachineBindingRoute(settings, "coding", "hard")).toBe("p/deep");
    expect(findMachineBindingRoute(settings, "coding", "easy")).toBe("p/mid");
    expect(findMachineBindingRoute(settings, "coding", undefined)).toBe("p/mid");
  });

  it("大小写不敏感；未知能力返回 undefined", () => {
    expect(findMachineBindingRoute(settings, "CODING", "hard")).toBe("p/deep");
    expect(findMachineBindingRoute(settings, "missing", "hard")).toBeUndefined();
    expect(findMachineBindingRoute(settings, "", "hard")).toBeUndefined();
  });
});
