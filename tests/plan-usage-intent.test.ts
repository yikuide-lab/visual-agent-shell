// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  sanitizePlanUsageIntent,
  sanitizeProviderPlan,
  sanitizeProviders,
  sanitizeUsagePriority,
} from "../src/main/settings";

describe("usagePriority（套餐/模型）", () => {
  it("sanitizeUsagePriority：仅 1–5 整数；非法 → undefined", () => {
    expect(sanitizeUsagePriority(3)).toBe(3);
    expect(sanitizeUsagePriority(3.6)).toBe(4);
    expect(sanitizeUsagePriority(0)).toBeUndefined();
    expect(sanitizeUsagePriority(6)).toBeUndefined();
    expect(sanitizeUsagePriority("3")).toBeUndefined();
    expect(sanitizeUsagePriority(NaN)).toBeUndefined();
  });

  it("ProviderPlan 往返含 usagePriority；非法值省略", () => {
    const ok = sanitizeProviderPlan({
      quota: [],
      usagePriority: 5,
      usageIntent: { note: "ok" },
    });
    expect(ok?.usagePriority).toBe(5);
    expect(ok?.usageIntent?.note).toBe("ok");

    const bad = sanitizeProviderPlan({ quota: [], usagePriority: 99 });
    expect(bad?.usagePriority).toBeUndefined();
  });

  it("额度 kind 支持 lifetime；未知 kind 丢弃", () => {
    const ok = sanitizeProviderPlan({
      quota: [
        { kind: "lifetime", limitTokens: 2_000_000 },
        { kind: "weekly", limitTokens: 1000 },
        { kind: "yearly", limitTokens: 9 },
      ],
    });
    expect(ok?.quota).toEqual([
      { kind: "lifetime", limitTokens: 2_000_000 },
      { kind: "weekly", limitTokens: 1000 },
    ]);
  });

  it("模型 usagePriority 经 sanitizeProviders 往返；脏值剔除", () => {
    const { providers } = sanitizeProviders({
      p1: {
        name: "P1",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "https://example.test/v1" },
        models: {
          mHigh: { usagePriority: 5 },
          mBad: { usagePriority: 0 },
          mPlain: {},
        },
        plan: { quota: [], usagePriority: 4 },
      },
    });
    expect(providers.p1?.plan?.usagePriority).toBe(4);
    expect(providers.p1?.models.mHigh?.usagePriority).toBe(5);
    expect(providers.p1?.models.mBad?.usagePriority).toBeUndefined();
    expect(providers.p1?.models.mPlain?.usagePriority).toBeUndefined();
  });

  it("模型 enabled：显式 false 保留；缺省/非 boolean 省略（默认启用）", () => {
    const { providers } = sanitizeProviders({
      p1: {
        name: "P1",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "https://example.test/v1" },
        models: {
          on: { enabled: true },
          off: { enabled: false },
          plain: {},
          dirty: { enabled: "no" },
        },
        defaultModelId: "off",
      },
    });
    expect(providers.p1?.models.on?.enabled).toBeUndefined();
    expect(providers.p1?.models.off?.enabled).toBe(false);
    expect(providers.p1?.models.plain?.enabled).toBeUndefined();
    expect(providers.p1?.models.dirty?.enabled).toBeUndefined();
    // 默认模型若已禁用 → 回落到第一个启用项
    expect(providers.p1?.defaultModelId).toBe("on");
  });
});

describe("PlanUsageIntent", () => {
  it("sanitize 保留 note / prefer / avoid / tiers", () => {
    const ui = sanitizePlanUsageIntent({
      note: "  优先 coding  ",
      preferFor: ["coding", " coding ", "software-dev"],
      avoidFor: ["review"],
      preferTiers: ["hard", "hard", "easy", "ultra"],
    });
    expect(ui).toEqual({
      note: "优先 coding",
      preferFor: ["coding", "software-dev"],
      avoidFor: ["review"],
      preferTiers: ["hard", "easy"],
    });
  });

  it("全空 → undefined；note 截断 500", () => {
    expect(sanitizePlanUsageIntent({})).toBeUndefined();
    expect(sanitizePlanUsageIntent({ note: "   " })).toBeUndefined();
    const long = "x".repeat(600);
    expect(sanitizePlanUsageIntent({ note: long })?.note?.length).toBe(500);
  });

  it("ProviderPlan 往返含 usageIntent；无意愿时不出现字段", () => {
    const withIntent = sanitizeProviderPlan({
      quota: [{ kind: "weekly", limitTokens: 1000 }],
      usageIntent: { note: "ok", preferFor: ["coding"] },
    });
    expect(withIntent?.usageIntent).toEqual({ note: "ok", preferFor: ["coding"] });

    const bare = sanitizeProviderPlan({
      quota: [{ kind: "weekly", limitTokens: 1000 }],
      usageIntent: { note: "" },
    });
    expect(bare?.usageIntent).toBeUndefined();
  });
});
