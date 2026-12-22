import { describe, expect, it } from "vitest";
import {
  listProvidersNeedingPricingAutoSync,
  shouldAutoSyncProviderPricing,
} from "../src/shared/pricing-auto-sync";
import { entryFromTemplate, findProviderTemplate } from "../src/shared/providers";

describe("pricing-auto-sync", () => {
  it("无 syncedAt 的启用套餐需要同步；关闭开关则跳过", () => {
    const entry = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    expect(shouldAutoSyncProviderPricing(entry)).toBe(true);
    expect(shouldAutoSyncProviderPricing(entry, { autoSyncEnabled: false })).toBe(false);
  });

  it("近期已同步则节流", () => {
    const entry = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    const mid = Object.keys(entry.models)[0]!;
    entry.models[mid] = {
      ...entry.models[mid],
      pricing: { inputPer1M: 0.1, outputPer1M: 0.4, syncedAt: Date.now() - 60_000, source: "sync" },
    };
    expect(shouldAutoSyncProviderPricing(entry, { now: Date.now() })).toBe(false);
    expect(
      shouldAutoSyncProviderPricing(entry, {
        now: Date.now(),
        minIntervalMs: 1_000,
      }),
    ).toBe(true);
  });

  it("list 只返回需要同步的启用条目", () => {
    const a = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    const b = entryFromTemplate(findProviderTemplate("magpie-openai")!);
    const need = listProvidersNeedingPricingAutoSync({ [a.id]: a, [b.id]: b });
    expect(need.map((e) => e.id)).toEqual([a.id]);
  });
});
