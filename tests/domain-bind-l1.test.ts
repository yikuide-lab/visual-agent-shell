/**
 * 领域绑定 L1（AWF ai-assist kind=domain_capability_bind）的上下文构造与结果解析。
 * 重点：不外发凭证；平台返回必须落在本机白名单内；失败一律回落 L0。
 */
import { describe, expect, it } from "vitest";
import {
  L1_FORBIDDEN_KEYS,
  availableModelRoutes,
  buildDomainBindL1Context,
  parseDomainBindL1Payload,
} from "../src/shared/domain-bind-l1";
import { proposeDomainBindings, proposeDomainBindingsWithOptionalL1 } from "../src/shared/domain-bind-suggest";
import type { WorkflowDomain } from "../src/shared/domain-catalog";
import type { ProviderEntry, ProviderModelInfo } from "../src/shared/providers";

const SECRET = "*****";
const BASE_URL = "https://private.example.internal/v1";

/** 递归收集对象里出现的全部 key（小写），用于按字段名断言凭证不外发。 */
function collectKeys(value: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return void v.forEach(walk);
    if (!v || typeof v !== "object") return;
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out.push(k.toLowerCase());
      walk(val);
    }
  };
  walk(value);
  return out;
}

function entry(id: string, models: string[], over: Partial<ProviderEntry> = {}): ProviderEntry {
  const m: Record<string, ProviderModelInfo> = {};
  for (const x of models) m[x] = {};
  return {
    id,
    name: id,
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: { baseURL: BASE_URL, apiKey: SECRET },
    models: m,
    defaultModelId: models[0],
    latencyClass: "balanced",
    ...over,
  };
}

const domain: WorkflowDomain = {
  id: "general",
  title: "通用",
  version: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  capabilities: [
    { id: "coding", title: "编码", common: true, classHints: { hard: "deliberative" }, tags: ["code"] },
    { id: "review", title: "评审", common: true },
  ],
};

const providers: Record<string, ProviderEntry> = {
  a: entry("a", ["m1", "m2"], {
    plan: { quota: [], usageIntent: { note: "优先 coding", preferFor: ["coding"], avoidFor: ["review"], preferTiers: ["hard"] } },
  }),
  off: entry("off", ["dead"], { enabled: false }),
};

const now = new Date("2026-01-01T00:00:00Z");

function l0() {
  return proposeDomainBindings({ domain, providers, ledger: [], now, commonOnly: true });
}

describe("buildDomainBindL1Context", () => {
  it("availableModels 只含已启用且可用的路由", () => {
    const ctx = buildDomainBindL1Context({ domain, providers, ledger: [], now, l0: l0() });
    expect(ctx.availableModels.sort()).toEqual(["a/m1", "a/m2"]);
    // 禁用 provider 不得出现
    expect(ctx.availableModels.some((m) => m.startsWith("off/"))).toBe(false);
  });

  it("绝不外发凭证 / 端点（逐字段构造，不 spread ProviderEntry）", () => {
    const ctx = buildDomainBindL1Context({ domain, providers, ledger: [], now, l0: l0() });
    const serialized = JSON.stringify(ctx).toLowerCase();
    // ① 真实凭证值 / 端点值不得出现在任何位置
    expect(serialized).not.toContain(SECRET.toLowerCase());
    expect(serialized).not.toContain(BASE_URL.toLowerCase());

    // ② 字段名不得出现凭证/carrier 名。按 key 判断而非子串——否则用户 usageIntent.note
    //    里合法出现 "token" 一词就会误报。
    expect(collectKeys(ctx).filter((k) => L1_FORBIDDEN_KEYS.includes(k as never))).toEqual([]);
  });

  it("防测试空转：若整条 ProviderEntry 被塞进去，同一检测必须报警", () => {
    const leaky = { plans: [{ providerId: "a", options: { apiKey: SECRET, baseURL: BASE_URL } }] };
    expect(JSON.stringify(leaky).toLowerCase()).toContain(SECRET.toLowerCase());
    expect(collectKeys(leaky).some((k) => L1_FORBIDDEN_KEYS.includes(k as never))).toBe(true);
  });

  it("携带领域能力、意愿文本与 L0 候选（供平台重排而非从零生成）", () => {
    const proposal = l0();
    const ctx = buildDomainBindL1Context({ domain, providers, ledger: [], now, l0: proposal });
    expect(ctx.domain.id).toBe("general");
    expect(ctx.domain.capabilities.map((c) => c.id)).toEqual(["coding", "review"]);
    expect(ctx.domain.capabilities[0]?.classHints).toEqual({ hard: "deliberative" });
    expect(ctx.plans[0]?.usageIntent?.note).toBe("优先 coding");
    expect(ctx.plans[0]?.usageIntent?.preferFor).toEqual(["coding"]);
    const keys = Object.keys(proposal.rationale);
    expect(ctx.l0.map((x) => `${x.capability}@${x.difficulty}`).sort()).toEqual(keys.sort());
    expect(ctx.l0[0]?.reason).toBeTruthy();
  });

  it("携带套餐/模型 usagePriority，且仍无凭证", () => {
    const withPri: Record<string, ProviderEntry> = {
      a: entry("a", ["m1", "m2"], {
        plan: {
          quota: [],
          usagePriority: 4,
          usageIntent: { note: "优先 coding", preferFor: ["coding"] },
        },
        models: {
          m1: { usagePriority: 5 },
          m2: { usagePriority: 2 },
        },
      }),
    };
    const ctx = buildDomainBindL1Context({
      domain,
      providers: withPri,
      ledger: [],
      now,
      l0: proposeDomainBindings({ domain, providers: withPri, ledger: [], now, commonOnly: true }),
    });
    expect(ctx.plans[0]?.usagePriority).toBe(4);
    expect(ctx.plans[0]?.models).toEqual([
      { modelId: "m1", usagePriority: 5 },
      { modelId: "m2", usagePriority: 2 },
    ]);
    const serialized = JSON.stringify(ctx).toLowerCase();
    expect(serialized).not.toContain(SECRET.toLowerCase());
    expect(collectKeys(ctx).filter((k) => L1_FORBIDDEN_KEYS.includes(k as never))).toEqual([]);
  });

  it("capabilityIds 收敛上下文；commonOnly 写入 options", () => {
    const ctx = buildDomainBindL1Context({
      domain,
      providers,
      ledger: [],
      now,
      l0: l0(),
      commonOnly: true,
      capabilityIds: ["coding"],
    });
    expect(ctx.domain.capabilities.map((c) => c.id)).toEqual(["coding"]);
    expect(ctx.options).toEqual({ commonOnly: true });
  });

  it("plans 列出全部已启用套餐（含健康度不佳者），healthy 反映真实评估", () => {
    // 已启用但套餐已过期 → assessProvider 判 unusable
    const withExpired: Record<string, ProviderEntry> = {
      ...providers,
      exp: entry("exp", ["m9"], {
        plan: { quota: [], expiresAt: Date.parse("2025-01-01T00:00:00Z") },
      }),
    };
    const ctx = buildDomainBindL1Context({
      domain,
      providers: withExpired,
      ledger: [],
      now,
      l0: proposeDomainBindings({ domain, providers: withExpired, ledger: [], now, commonOnly: true }),
    });
    const byId = Object.fromEntries(ctx.plans.map((p) => [p.providerId, p]));
    // 过期套餐仍要上报（平台据此避开），但 healthy=false
    expect(byId.exp).toBeDefined();
    expect(byId.exp!.healthy).toBe(false);
    expect(byId.a!.healthy).toBe(true);
    // 禁用套餐不上报
    expect(byId.off).toBeUndefined();
    // 健康度不佳者绝不进白名单
    expect(ctx.availableModels).not.toContain("exp/m9");
    expect(ctx.availableModels.sort()).toEqual(["a/m1", "a/m2"]);
  });
});

describe("parseDomainBindL1Payload", () => {
  const allowed = ["a/m1", "a/m2"];

  it("接受 AWF 信封 {result, raw}", () => {
    const parsed = parseDomainBindL1Payload(
      {
        result: {
          bindings: [{ capability: "coding", difficulty: "hard", models: ["a/m2"] }],
          rationale: { "coding@hard": "深档更稳" },
        },
        raw: "…",
      },
      allowed,
    );
    expect(parsed?.bindings).toEqual([{ capability: "coding", difficulty: "hard", models: ["a/m2"] }]);
    expect(parsed?.rationale).toEqual({ "coding@hard": "深档更稳" });
  });

  it("也接受裸 {bindings, rationale}", () => {
    const parsed = parseDomainBindL1Payload(
      { bindings: [{ capability: "review", models: ["a/m1"] }], rationale: {} },
      allowed,
    );
    expect(parsed?.bindings).toEqual([{ capability: "review", difficulty: "standard", models: ["a/m1"] }]);
  });

  it("白名单外的模型被丢弃（平台不得让本机用未启用的 route）", () => {
    const parsed = parseDomainBindL1Payload(
      {
        bindings: [
          { capability: "coding", difficulty: "hard", models: ["evil/expensive", "a/m2"] },
          { capability: "review", difficulty: "hard", models: ["evil/only"] },
        ],
        rationale: {},
      },
      allowed,
    );
    // coding 保留白名单内的 a/m2；review 全被过滤 → 整条丢弃
    expect(parsed?.bindings).toEqual([
      { capability: "coding", difficulty: "hard", models: ["a/m2"] },
    ]);
  });

  it("非法输入返回 null（交由调用方回落 L0）", () => {
    expect(parseDomainBindL1Payload(null, allowed)).toBeNull();
    expect(parseDomainBindL1Payload({}, allowed)).toBeNull();
    expect(parseDomainBindL1Payload({ bindings: "nope" }, allowed)).toBeNull();
    expect(parseDomainBindL1Payload({ bindings: [{ models: ["a/m1"] }] }, allowed)).toBeNull();
    expect(parseDomainBindL1Payload({ bindings: [{ capability: "x", models: ["a/m1"] }], rationale: {} }, [])).toBeNull();
  });

  it("rationale 非字符串值被忽略", () => {
    const parsed = parseDomainBindL1Payload(
      {
        bindings: [{ capability: "coding", models: ["a/m1"] }],
        rationale: { "coding@standard": "ok", bad: 42, blank: "   " },
      },
      allowed,
    );
    expect(parsed?.rationale).toEqual({ "coding@standard": "ok" });
  });

  it("difficulty 大小写不敏感（LLM 输出不可控，不得静默降级为 standard）", () => {
    const parsed = parseDomainBindL1Payload(
      {
        bindings: [
          { capability: "coding", difficulty: "HARD", models: ["a/m2"] },
          { capability: "review", difficulty: " Easy ", models: ["a/m1"] },
        ],
        rationale: {},
      },
      allowed,
    );
    expect(parsed?.bindings).toEqual([
      { capability: "coding", difficulty: "hard", models: ["a/m2"] },
      { capability: "review", difficulty: "easy", models: ["a/m1"] },
    ]);
  });
});

describe("L1 失败必须回落 L0（§7.4）", () => {
  const base = { domain, providers, ledger: [], now, commonOnly: true, existing: undefined };

  it("无 l1Assist：不调用，直接 L0", async () => {
    const p = await proposeDomainBindingsWithOptionalL1(base);
    expect(p.layer).toBe("L0");
    expect(p.rationaleParts?.["coding@standard"]?.length).toBeGreaterThan(0);
  });

  it("L1 抛错：回落 L0 且保留 L0 的 rationaleParts", async () => {
    const p = await proposeDomainBindingsWithOptionalL1({
      ...base,
      l1Assist: async () => {
        throw new Error("HTTP 401");
      },
    });
    expect(p.layer).toBe("L0");
    expect(p.notice).toContain("HTTP 401");
    expect(p.rationaleParts?.["coding@standard"]?.length).toBeGreaterThan(0);
  });

  it("L1 成功：用平台结果，layer=L1，且不再有 L0 片段", async () => {
    const p = await proposeDomainBindingsWithOptionalL1({
      ...base,
      l1Assist: async () => ({
        domainId: "general",
        bindings: [{ capability: "coding", difficulty: "hard", models: ["a/m2"] }],
        rationale: { "coding@hard": "平台理由" },
        suggestionMode: true,
        layer: "L1",
      }),
    });
    expect(p.layer).toBe("L1");
    expect(p.bindings).toEqual([{ capability: "coding", difficulty: "hard", models: ["a/m2"] }]);
    expect(p.rationale).toEqual({ "coding@hard": "平台理由" });
  });

  it("L1 返回别的领域：视为不可用，回落 L0", async () => {
    const p = await proposeDomainBindingsWithOptionalL1({
      ...base,
      l1Assist: async () => ({
        domainId: "software-dev",
        bindings: [{ capability: "coding", difficulty: "hard", models: ["a/m2"] }],
        rationale: { "coding@hard": "x" },
        suggestionMode: true,
        layer: "L1",
      }),
    });
    expect(p.layer).toBe("L0");
    expect(p.notice).toContain("不可用");
  });
});

describe("availableModelRoutes", () => {
  it("与上下文 availableModels 口径一致", () => {
    expect(availableModelRoutes(providers, [], now).sort()).toEqual(
      buildDomainBindL1Context({ domain, providers, ledger: [], now, l0: l0() }).availableModels.sort(),
    );
  });
});
