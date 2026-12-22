import { describe, expect, it } from "vitest";
import type { ProviderEntry } from "../src/shared/providers";
import type { UsageLedgerEntry } from "../src/shared/ipc";
import {
  assessProvider,
  pickBestModelRoute,
  pickBestProvider,
  rankProviders,
  suggestLaunchRoute,
} from "../src/shared/time-master-route";

function provider(over: Partial<ProviderEntry> & { id: string }): ProviderEntry {
  return {
    name: over.id,
    kind: "anthropic",
    enabled: true,
    source: "custom",
    options: { baseURL: "https://example.com", apiKey: "k" },
    models: { "m-1": {} },
    defaultModelId: "m-1",
    plan: {
      startedAt: Date.parse("2026-01-01"),
      expiresAt: Date.now() + 30 * 86_400_000,
      quota: [{ kind: "weekly", limitTokens: 100_000 }],
    },
    ...over,
  };
}

function ledger(providerId: string, usedTokens: number): UsageLedgerEntry {
  return {
    sessionId: `s-${providerId}`,
    providerId,
    kernel: "claude",
    usedTokens,
    updatedAt: Date.now(),
  };
}

describe("assessProvider / rankProviders", () => {
  const now = new Date();

  it("额度耗尽 → unusable + exhausted", () => {
    const p = provider({ id: "a" });
    const r = assessProvider(p, [ledger("a", 100_000)], now);
    expect(r.usable).toBe(false);
    expect(r.health).toBe("exhausted");
  });

  it("临期且有余量优先于健康远期套餐", () => {
    const soon = provider({
      id: "soon",
      plan: {
        expiresAt: Date.now() + 2 * 86_400_000,
        quota: [{ kind: "weekly", limitTokens: 100_000 }],
      },
    });
    const far = provider({
      id: "far",
      plan: {
        expiresAt: Date.now() + 40 * 86_400_000,
        quota: [{ kind: "weekly", limitTokens: 100_000 }],
      },
    });
    const ranked = rankProviders(
      { soon, far },
      [ledger("soon", 10_000), ledger("far", 10_000)],
      now,
    );
    expect(ranked[0]?.providerId).toBe("soon");
    expect(ranked[0]?.health).toBe("expiring");
  });

  it("过期套餐不可用；无 plan 可用但优先级低", () => {
    const expired = provider({
      id: "exp",
      plan: { expiresAt: Date.now() - 1000, quota: [] },
    });
    const bare = provider({ id: "bare", plan: undefined });
    expect(assessProvider(expired, [], now).usable).toBe(false);
    expect(assessProvider(bare, [], now).usable).toBe(true);
    expect(assessProvider(bare, [], now).health).toBe("no_plan");
  });
});

describe("suggestLaunchRoute", () => {
  const now = new Date();

  it("当前套餐健康 → 不换路", () => {
    const providers = { a: provider({ id: "a", name: "A" }) };
    const r = suggestLaunchRoute({
      kernel: "claude",
      providers,
      kernels: { claude: { provider: "a" } },
      ledger: [ledger("a", 10_000)],
      now,
    });
    expect(r).toMatchObject({ kernel: "claude", swapped: false, blocked: false });
  });

  it("当前耗尽且有同 kind 备选 → 换内核", () => {
    const providers = {
      dead: provider({ id: "dead", name: "Dead" }),
      live: provider({ id: "live", name: "Live" }),
    };
    const r = suggestLaunchRoute({
      kernel: "claude",
      providers,
      kernels: {
        claude: { provider: "dead" },
        cursor: { provider: "live" },
      },
      ledger: [ledger("dead", 100_000), ledger("live", 5_000)],
      now,
    });
    expect(r.swapped).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.kernel).toBe("cursor");
    expect(r.providerId).toBe("live");
    expect(r.notice).toContain("Live");
  });

  it("全部耗尽 + hardGate → blocked", () => {
    const providers = {
      a: provider({ id: "a", name: "A" }),
      b: provider({ id: "b", name: "B" }),
    };
    const r = suggestLaunchRoute({
      kernel: "claude",
      providers,
      kernels: { claude: { provider: "a" } },
      ledger: [ledger("a", 100_000), ledger("b", 100_000)],
      now,
      hardGate: true,
    });
    expect(r.blocked).toBe(true);
    expect(r.swapped).toBe(false);
  });

  it("llm 直连模型：耗尽时换 providerId/modelId", () => {
    const providers = {
      dead: provider({ id: "dead", name: "Dead", defaultModelId: "m-dead", models: { "m-dead": {} } }),
      live: provider({ id: "live", name: "Live", defaultModelId: "m-live", models: { "m-live": {} } }),
    };
    const r = suggestLaunchRoute({
      kernel: "llm",
      model: "dead/m-dead",
      providers,
      kernels: {},
      ledger: [ledger("dead", 100_000), ledger("live", 1_000)],
      now,
    });
    expect(r.swapped).toBe(true);
    expect(r.model).toBe("live/m-live");
    expect(r.blocked).toBe(false);
  });
});

describe("pickBestModelRoute", () => {
  it("返回最优可用套餐的 providerId/modelId", () => {
    const providers = {
      a: provider({ id: "a", defaultModelId: "ma", models: { ma: {} } }),
      b: provider({
        id: "b",
        defaultModelId: "mb",
        models: { mb: {} },
        plan: {
          expiresAt: Date.now() + 2 * 86_400_000,
          quota: [{ kind: "weekly", limitTokens: 100_000 }],
        },
      }),
    };
    const route = pickBestModelRoute(
      providers,
      [ledger("a", 10_000), ledger("b", 10_000)],
      new Date(),
    );
    expect(route).toBe("b/mb");
    expect(pickBestProvider(providers, [ledger("a", 10_000), ledger("b", 10_000)], new Date())?.providerId).toBe(
      "b",
    );
  });
});
