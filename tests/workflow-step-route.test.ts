// @vitest-environment node
/**
 * 调度期路由解析（resources/workflow-step-route.mjs）单测。
 *
 * 该函数此前内联在 workflow-agent.mjs（有 stdin 副作用不可 import），
 * 于是「真引擎按运行档取模型」只有间接覆盖。抽出后在此逐路径验证。
 */
import { describe, expect, it } from "vitest";
import { resolveStepRoute } from "../resources/workflow-step-route.mjs";
import { normalizeMachineSettings } from "../resources/workflow-machine-settings.mjs";
import { parseWorkflow } from "../resources/workflow-engine/engine/models.js";

/** 造一个 host 路由表条目（含凭证，模拟主进程注入形态）。 */
function hostRoute(key: string, route: string) {
  const slash = route.indexOf("/");
  return [
    key,
    {
      key,
      kind: "openai-compatible",
      baseURL: "https://host.example/v1",
      apiKey: "host-key",
      model: route.slice(slash + 1),
      route,
    },
  ] as const;
}

const hostRoutes = Object.fromEntries([
  hostRoute("coding@easy", "p/cheap"),
  hostRoute("coding@standard", "p/mid"),
  hostRoute("coding@hard", "p/deep"),
  hostRoute("coding", "p/mid"),
  hostRoute("review", "p/mid"),
  hostRoute("p/deep", "p/deep"),
  hostRoute("__default__", "p/fallback"),
]);

describe("resolveStepRoute：Host 注入路由（含真凭证）优先", () => {
  it("按运行难度档命中 cap@tier", () => {
    const step = { capability: "coding" };
    expect(resolveStepRoute(step, { hostRoutes, tier: "easy" })?.model).toBe("cheap");
    expect(resolveStepRoute(step, { hostRoutes, tier: "standard" })?.model).toBe("mid");
    expect(resolveStepRoute(step, { hostRoutes, tier: "hard" })?.model).toBe("deep");
  });

  it("命中时带回 hostRoute（调用方据此直接 fetch，不再本地拼凭据）", () => {
    const hit = resolveStepRoute({ capability: "coding" }, { hostRoutes, tier: "hard" });
    expect(hit?.hostRoute).toBeDefined();
    expect(hit?.provider).toBe("p");
  });

  it("缺该档回落 standard；不传 tier 等价 standard", () => {
    const onlyStd = { coding: "p/mid", "coding@standard": "p/mid", __default__: "p/f" };
    const partial = {
      "coding@standard": hostRoutes["coding@standard"],
      coding: hostRoutes["coding"],
      __default__: hostRoutes["__default__"],
    };
    expect(resolveStepRoute({ capability: "coding" }, { hostRoutes: partial, tier: "hard" })?.model).toBe("mid");
    expect(resolveStepRoute({ capability: "coding" }, { hostRoutes, tier: undefined })?.model).toBe("mid");
    void onlyStd;
  });
});

describe("resolveStepRoute：无 host 路由时的回落链", () => {
  const settings = normalizeMachineSettings({
    defaultCapability: "coding",
    capabilityBindings: [
      { capability: "coding", difficulty: "standard", models: ["m/mid"] },
      { capability: "coding", difficulty: "hard", models: ["m/deep"] },
    ],
  });

  it("step.model 钉死优先于本地绑定", () => {
    expect(
      resolveStepRoute({ model: "pin/only", capability: "coding" }, { hostRoutes: {}, machineSettings: settings })?.model,
    ).toBe("only");
  });

  it("按档取本地绑定（cap@tier → cap@standard）", () => {
    expect(
      resolveStepRoute({ capability: "coding" }, { hostRoutes: {}, machineSettings: settings, tier: "hard" })?.model,
    ).toBe("deep");
    expect(
      resolveStepRoute({ capability: "coding" }, { hostRoutes: {}, machineSettings: settings, tier: "easy" })?.model,
    ).toBe("mid");
  });

  it("兼容仅含旧 model 字段的绑定", () => {
    const legacy = normalizeMachineSettings({
      capabilityBindings: [{ capability: "review", model: "old/legacy" }],
    });
    expect(
      resolveStepRoute({ capability: "review" }, { hostRoutes: {}, machineSettings: legacy })?.model,
    ).toBe("legacy");
  });

  it("未声明 capability 时用默认能力绑定；声明了但没绑定则留空交 preflight 处理", () => {
    const onlyDefault = normalizeMachineSettings({
      defaultCapability: "coding",
      capabilityBindings: [{ capability: "coding", models: ["m/mid"] }],
    });
    // 步骤未声明 capability → 用 defaultCapability 的绑定
    expect(resolveStepRoute({}, { hostRoutes: {}, machineSettings: onlyDefault })?.model).toBe("mid");
    // 声明了 writing 但无绑定 → 刻意**不**回落默认能力，否则 preflight 就发现不了未绑定
    expect(
      resolveStepRoute({ capability: "writing" }, { hostRoutes: {}, machineSettings: onlyDefault }),
    ).toBeUndefined();
  });

  it("再回落 providers bias；全无则 undefined", () => {
    const withBias = normalizeMachineSettings({
      providers: [{ id: "b", model: "b/bias-model", bias: ["coding"] }],
    });
    expect(
      resolveStepRoute({ capability: "coding" }, { hostRoutes: {}, machineSettings: withBias })?.model,
    ).toBe("bias-model");
    expect(resolveStepRoute({ capability: "coding" }, { hostRoutes: {}, machineSettings: {} })).toBeUndefined();
  });

  it("空 step 也不抛（防御 undefined/畸形入参）", () => {
    expect(resolveStepRoute(undefined, { hostRoutes: {}, machineSettings: {} })).toBeUndefined();
    expect(resolveStepRoute({}, { hostRoutes: {}, machineSettings: {} })).toBeUndefined();
    expect(resolveStepRoute(null, {})).toBeUndefined();
  });
});

describe("resolveStepRoute：与 pickRoute 的档位口径一致", () => {
  it("注入自定义 pickRoute 时按其结果走（便于引擎侧替换实现）", () => {
    const seen: Array<Record<string, unknown>> = [];
    const fake = (_routes: Record<string, unknown>, opts: Record<string, unknown>) => {
      seen.push(opts);
      return opts.tier === "hard" ? hostRoutes["coding@hard"] : undefined;
    };
    const hit = resolveStepRoute(
      { capability: "Coding", model: undefined },
      { hostRoutes, tier: "hard", machineSettings: {}, pickRoute: fake as never },
    );
    expect(hit?.model).toBe("deep");
    // 能力名原样传给 pickRoute（由 pickRoute 负责小写归一）
    expect(seen[0]).toMatchObject({ capability: "Coding", tier: "hard" });
  });
});

describe("nr0f：domain×difficulty×role 进入路由解析", () => {
  it("YAML 解析保留三元组并透传给 pickRoute", async () => {
    const parsed = await parseWorkflow(`apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: triple-route
spec:
  steps:
    - id: s1
      type: llm
      domain: Coding
      difficulty: Hard
      role: Review
      prompt: hi
`);
    const step = parsed.spec.steps[0];
    expect(step).toMatchObject({ domain: "Coding", difficulty: "Hard", role: "Review" });

    const seen: Array<Record<string, unknown>> = [];
    const fake = (_routes: Record<string, unknown>, opts: Record<string, unknown>) => {
      seen.push(opts);
      return undefined;
    };
    resolveStepRoute(step, { hostRoutes: {}, machineSettings: {}, pickRoute: fake as never });
    expect(seen[0]).toMatchObject({ domain: "Coding", difficulty: "Hard", role: "Review" });
  });

  it("domain@difficulty@role 命中优先于 capability@tier", () => {
    const routes = {
      ...hostRoutes,
      "coding@hard@review": hostRoute("coding@hard@review", "p/k3")[1],
    };
    const step = { domain: "coding", difficulty: "hard", role: "review", capability: "coding" };
    // tier=easy 不应把三元组带偏（difficulty 优先于 tier）
    expect(resolveStepRoute(step, { hostRoutes: routes, tier: "easy" })?.model).toBe("k3");
  });

  it("三元组未命中时按 difficulty 回落 role@tier", () => {
    const routes = {
      "review@hard": hostRoute("review@hard", "p/hard-review")[1],
      "coding@easy": hostRoute("coding@easy", "p/cheap")[1],
    };
    const step = { domain: "coding", difficulty: "hard", role: "review", capability: "coding" };
    expect(resolveStepRoute(step, { hostRoutes: routes, tier: "easy" })?.model).toBe("hard-review");
  });
});
