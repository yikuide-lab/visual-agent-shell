import { describe, expect, it } from "vitest";
import {
  hasDeliberativeModel,
  knownModelContextWindow,
  maxLatencyClass,
  resolveModelClass,
  type ProviderModelInfo,
} from "../src/shared/providers";
import { aggregateByClass, aggregateTurns, percentile, type TurnUsageRecord } from "../src/shared/usage-turns";
import { PROVIDER_TEMPLATES } from "../src/shared/providers";

describe("模型类别：深度思考 / 实时响应", () => {
  it("深度思考档：reasoner / opus / o 系列", () => {
    for (const id of ["deepseek-reasoner", "claude-opus-4-7", "o3", "qwen3.8-max"]) {
      expect(resolveModelClass(id).cls, id).toBe("deliberative");
    }
  });

  it("实时响应档：flash / turbo / haiku（档位词在型号中段也要认）", () => {
    for (const id of ["glm-5.3-flash", "gemini-2.5-flash", "kimi-k2-turbo-preview", "claude-haiku-4-5-20251001", "gpt-5-mini"]) {
      expect(resolveModelClass(id).cls, id).toBe("realtime");
    }
  });

  it("均衡档：默认模型族", () => {
    for (const id of ["glm-5.3", "claude-sonnet-4-6", "deepseek-chat", "kimi-k2.7-code"]) {
      expect(resolveModelClass(id).cls, id).toBe("balanced");
    }
  });

  it("minimax 不被 mini 标记词误伤", () => {
    expect(resolveModelClass("minimax-m2.7").cls).toBe("balanced");
    expect(resolveModelClass("minimax-m1").cls).toBe("balanced");
  });

  it("深度标记优先于实时标记（误判成实时会低估成本，方向更危险）", () => {
    expect(resolveModelClass("some-flash-reasoner").cls).toBe("deliberative");
  });

  it("未知型号诚实标 default，不伪装成事实", () => {
    const r = resolveModelClass("some-unlisted-model-9");
    expect(r).toEqual({ cls: "balanced", priceTier: "mid", source: "default" });
  });
});

describe("优先级：用户钉死 > 探活回填 > 前缀表", () => {
  it("clsPinned 最高优先，source=user", () => {
    const info: ProviderModelInfo = { cls: "realtime", clsPinned: true, priceTier: "low" };
    expect(resolveModelClass("deepseek-reasoner", info)).toEqual({
      cls: "realtime",
      priceTier: "low",
      source: "user",
    });
  });

  it("探活回填的 cls 覆盖前缀表，source=api", () => {
    const info: ProviderModelInfo = { cls: "deliberative" };
    expect(resolveModelClass("glm-5.3-flash", info)).toMatchObject({ cls: "deliberative", source: "api" });
  });
});

describe("上下文窗口：合并前缀表后无回归", () => {
  it("已知窗口保持不变", () => {
    expect(knownModelContextWindow("glm-5.3")).toBe(204_800);
    expect(knownModelContextWindow("gpt-4.1")).toBe(1_047_576);
    expect(knownModelContextWindow("kimi-k2-0711")).toBe(131_072);
    expect(knownModelContextWindow("kimi-k2")).toBe(262_144);
    expect(knownModelContextWindow("minimax-m1")).toBe(1_000_000);
  });

  it("新增细分档不改变上下文（flash/turbo 沿用原族窗口）", () => {
    expect(knownModelContextWindow("glm-5.3-flash")).toBe(204_800);
    expect(knownModelContextWindow("kimi-k2-turbo-preview")).toBe(262_144);
    expect(knownModelContextWindow("claude-haiku-4-5")).toBe(200_000);
  });

  it("vendor/ 前缀被剥掉后再匹配", () => {
    expect(knownModelContextWindow("z-ai/glm-5.3")).toBe(204_800);
    expect(resolveModelClass("moonshotai/Kimi-K2.7-Code").cls).toBe("balanced");
  });

  it("未知型号返回 undefined（UI 显示 ? 而非假数字）", () => {
    expect(knownModelContextWindow("totally-unknown")).toBeUndefined();
  });
});

describe("模板清单：每个内置模型都能判定出类别", () => {
  it("未登记型号诚实落 default（不编造上下文窗口或类别）", () => {
    const missing: string[] = [];
    for (const t of PROVIDER_TEMPLATES) {
      for (const m of t.builtinModelIds) {
        if (resolveModelClass(m).source === "default") missing.push(`${t.templateId}:${m}`);
      }
    }
    // 这两个型号我们没有可信的窗口/类别数据，故不编造：UI 需显示「默认均衡」而非假装已知。
    expect(missing).toEqual(["opencode-go-chat:kimi-k3", "opencode-go-chat:hy4-preview"]);
  });

  it("hasDeliberativeModel / maxLatencyClass 按条目聚合", () => {
    expect(hasDeliberativeModel({ models: { "glm-5.3-flash": {} } })).toBe(false);
    expect(hasDeliberativeModel({ models: { "glm-5.3-flash": {}, "deepseek-reasoner": {} } })).toBe(true);
    expect(maxLatencyClass({ models: {} })).toBe("balanced");
    // 只含实时档时返回实时档；含深度档时保守取深度档
    expect(maxLatencyClass({ models: { "glm-5.3-flash": {} } })).toBe("realtime");
    expect(maxLatencyClass({ models: { "deepseek-reasoner": {} } })).toBe("deliberative");
  });
});

describe("回合级聚合：缺失不计为 0", () => {
  const rec = (over: Partial<TurnUsageRecord>): TurnUsageRecord => ({
    sessionId: "s1",
    turnNo: 1,
    providerId: "p",
    kernel: "kimi",
    recordedAt: 1000,
    ...over,
  });

  it("未上报的 token 分项不进合计（不谎报零成本）", () => {
    const agg = aggregateTurns([rec({ timing: { ttftMs: 100, totalMs: 200 } })]);
    expect(agg.tokens).toEqual({});
    expect(agg.turns).toBe(1);
  });

  it("有上报时分项才累加", () => {
    const agg = aggregateTurns([
      rec({ tokens: { reasoning: 500 }, timing: { ttftMs: 10, totalMs: 20 } }),
      rec({ tokens: { reasoning: 300, input: 100 }, timing: { ttftMs: 20, totalMs: 30 } }),
    ]);
    expect(agg.tokens).toEqual({ reasoning: 800, input: 100 });
  });

  it("无 timing 的回合计入 incomplete，不进分位数", () => {
    const agg = aggregateTurns([rec({}), rec({ timing: { ttftMs: 50, totalMs: 60 } })]);
    expect(agg.incomplete).toBe(1);
    expect(agg.timing.ttftSamples).toBe(1);
    expect(agg.timing.ttftP50).toBe(50);
  });

  it("thinkingMs 只在 phaseAware 内核上计入分位数", () => {
    const agg = aggregateTurns([
      rec({ timing: { thinkingMs: 900 }, phaseAware: true }),
      rec({ timing: { thinkingMs: 10 }, phaseAware: false }),
    ]);
    expect(agg.timing.thinkingP50).toBe(900);
  });

  it("按类别分组（自动路由与权限分叉的输入）", () => {
    const byClass = aggregateByClass([
      rec({ latencyClass: "deliberative", timing: { totalMs: 5000 } }),
      rec({ latencyClass: "realtime", timing: { totalMs: 300 } }),
      rec({ latencyClass: "realtime", timing: { totalMs: 700 } }),
      rec({}),
    ]);
    expect(Object.keys(byClass).sort()).toEqual(["deliberative", "realtime", "unknown"]);
    expect(byClass.realtime.turns).toBe(2);
    expect(byClass.realtime.timing.totalP50).toBe(500);
    expect(byClass.unknown.incomplete).toBe(1);
  });
});
describe("percentile（回合级账本分位数）", () => {
  it("空样本返回 undefined 而非 0", () => {
    expect(percentile([], 0.5)).toBeUndefined();
  });
  it("单样本即 p50", () => {
    expect(percentile([42], 0.9)).toBe(42);
  });
  it("线性插值", () => {
    expect(percentile([0, 10], 0.5)).toBe(5);
    expect(percentile([0, 10, 20, 30], 0.9)).toBe(27);
  });
});
