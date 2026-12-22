import { describe, expect, it } from "vitest";
import {
  rawReason,
  renderReasonParts,
  REASON_SEPARATOR,
  routeCandidates,
  suggestRoute,
  suggestRoutes,
} from "../src/shared/route-suggest";
import { LANGUAGES, translate, translationKeys } from "../src/renderer/i18n";
import { proposeDomainBindings } from "../src/shared/domain-bind-suggest";

const HAN = /[一-鿿]/;
import type { ProviderEntry, ProviderModelInfo } from "../src/shared/providers";
import type { UsageLedgerEntry } from "../src/shared/ipc";

/** 路由建议只建议不自动，且必须可解释。 */

function entry(id: string, models: string[], over: Partial<ProviderEntry> = {}): ProviderEntry {
  const m: Record<string, ProviderModelInfo> = {};
  for (const x of models) m[x] = {};
  return {
    id,
    name: id,
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: { baseURL: "https://example.test/v1" },
    models: m,
    defaultModelId: models[0],
    ...over,
  };
}

const providers: Record<string, ProviderEntry> = {
  fast: entry("fast", ["glm-5.3-flash"]),
  mid: entry("mid", ["glm-5.3"]),
  deep: entry("deep", ["deepseek-reasoner"]),
};
const now = new Date("2026-01-01T00:00:00Z");
const noLedger: UsageLedgerEntry[] = [];

describe("routeCandidates", () => {
  it("枚举 enabled 且有模型的条目，每模型带类别", () => {
    const c = routeCandidates(providers, noLedger, now);
    expect(c.length).toBe(3);
    expect(c.find((x) => x.modelId === "glm-5.3-flash")?.cls).toBe("realtime");
    expect(c.find((x) => x.modelId === "deepseek-reasoner")?.cls).toBe("deliberative");
  });

  it("禁用的条目与无模型的条目不进候选（绑了也跑不了）", () => {
    const p = {
      off: entry("off", ["glm-5.3"], { enabled: false }),
      empty: entry("empty", []),
    };
    expect(routeCandidates(p, noLedger, now)).toEqual([]);
  });

  it("套餐内禁用的模型不进候选", () => {
    const p = {
      mid: entry("mid", ["glm-5.3", "glm-4.7"], {
        models: {
          "glm-5.3": {},
          "glm-4.7": { enabled: false },
        },
      }),
    };
    const c = routeCandidates(p, noLedger, now);
    expect(c.map((x) => x.modelId)).toEqual(["glm-5.3"]);
  });
});

describe("suggestRoute：按期望类别推荐，并如实说明回落", () => {
  it("指定深度思考档 → 推荐深度档模型", () => {
    const s = suggestRoute({ providers, ledger: noLedger, now, capability: "review", preferredClass: "deliberative" });
    expect(s?.model).toBe("deep/deepseek-reasoner");
    expect(s?.cls).toBe("deliberative");
    expect(s?.reason).toContain("匹配深度思考档");
  });

  it("指定实时档 → 推荐实时档模型", () => {
    const s = suggestRoute({ providers, ledger: noLedger, now, capability: "coding", preferredClass: "realtime" });
    expect(s?.model).toBe("fast/glm-5.3-flash");
    expect(s?.cls).toBe("realtime");
  });

  it("该类别本机没有 → 回落并**如实说明**回落到什么档", () => {
    const onlyMid = { mid: entry("mid", ["glm-5.3"]) };
    const s = suggestRoute({ providers: onlyMid, ledger: noLedger, now, capability: "review", preferredClass: "deliberative" });
    expect(s?.cls).toBe("balanced");
    expect(s?.reason).toContain("没有可用的深度思考档模型");
  });

  it("不指定类别 → 默认均衡档", () => {
    const s = suggestRoute({ providers, ledger: noLedger, now, capability: "writing" });
    expect(s?.cls).toBe("balanced");
    expect(s?.reason).toContain("未指定类别");
  });

  it("costBias=cheap 在同类中偏好低价档", () => {
    const cheap = entry("cheap", ["glm-5.3"], {
      models: { "glm-5.3": { priceTier: "low", cls: "balanced", clsPinned: true } },
    });
    const pricey = entry("pricey", ["opus"], {
      models: { opus: { priceTier: "high", cls: "balanced", clsPinned: true } },
    });
    const both = { cheap, pricey };
    const sCheap = suggestRoute({
      providers: both,
      ledger: noLedger,
      now,
      capability: "writing",
      preferredClass: "balanced",
      costBias: "cheap",
    });
    expect(sCheap?.model).toBe("cheap/glm-5.3");
    expect(sCheap?.reason).toContain("优先便宜档");

    const batch = suggestRoutes({
      providers: both,
      ledger: noLedger,
      now,
      bindings: [{ capability: "writing" }],
      classHints: { writing: "balanced" },
      costBias: "cheap",
    });
    expect(batch.writing?.model).toBe("cheap/glm-5.3");
  });

  it("无可用模型 → null（不硬凑一个建议）", () => {
    expect(suggestRoute({ providers: {}, ledger: noLedger, now, capability: "coding" })).toBeNull();
    expect(
      suggestRoute({ providers: { off: entry("off", ["glm-5.3"], { enabled: false }) }, ledger: noLedger, now, capability: "coding" }),
    ).toBeNull();
  });
});

describe("suggestRoute：可解释 + 变更可见", () => {
  it("changed 反映与当前绑定的差异，并带出当前值", () => {
    const changed = suggestRoute({
      providers, ledger: noLedger, now, capability: "coding",
      preferredClass: "realtime", currentModel: "mid/glm-5.3",
    });
    expect(changed?.changed).toBe(true);
    expect(changed?.current).toBe("mid/glm-5.3");

    const same = suggestRoute({
      providers, ledger: noLedger, now, capability: "coding",
      preferredClass: "realtime", currentModel: "fast/glm-5.3-flash",
    });
    expect(same?.changed).toBe(false);
  });

  it("每条建议都带候选数与理由（不可解释的建议等于没有建议）", () => {
    const s = suggestRoute({ providers, ledger: noLedger, now, capability: "coding", preferredClass: "realtime" });
    expect(s?.candidates).toBe(3);
    expect((s?.reason.length ?? 0)).toBeGreaterThan(0);
  });

  it("价格档偏高时明确提示（深度任务成本敏感）", () => {
    const costly = { deep: entry("deep", ["claude-opus-4-7"]) };
    const s = suggestRoute({ providers: costly, ledger: noLedger, now, capability: "review", preferredClass: "deliberative" });
    expect(s?.reason).toContain("价格档偏高");
  });

  it("套餐含深度档时提示成本主要在思考时长", () => {
    const mixed = entry("mixed", ["glm-5.3-flash", "deepseek-reasoner"]);
    const s = suggestRoute({ providers: { mixed }, ledger: noLedger, now, capability: "coding", preferredClass: "realtime" });
    expect(s?.reason).toContain("成本主要在思考时长");
  });
});

describe("suggestRoutes：批量建议", () => {
  it("逐能力出建议；未命中的能力不进结果", () => {
    const out = suggestRoutes({
      providers, ledger: noLedger, now,
      bindings: [
        { capability: "coding" },
        { capability: "review", model: "mid/glm-5.3" },
        { capability: "  " },
      ],
      classHints: { review: "deliberative" },
    });
    expect(Object.keys(out).sort()).toEqual(["coding", "review"]);
    expect(out.review.model).toBe("deep/deepseek-reasoner");
    expect(out.review.current).toBe("mid/glm-5.3");
  });

  it("能力名大小写归一（避免大小写造成两套绑定）", () => {
    const out = suggestRoutes({ providers, ledger: noLedger, now, bindings: [{ capability: "Coding" }] });
    expect(Object.keys(out)).toEqual(["coding"]);
  });

  it("理由串含健康度（可解释判定）", () => {
    const out = suggestRoutes({
      providers, ledger: noLedger, now,
      bindings: [{ capability: "coding" }],
    });
    expect(out.coding.reason).toMatch(/健康度|套餐意愿/);
  });
});

describe("suggestRoutes：difficulty→classHints 与难度回落", () => {
  const hints = {
    coding: {
      easy: "realtime" as const,
      standard: "balanced" as const,
      hard: "deliberative" as const,
    },
    "release-notes": {
      standard: "balanced" as const,
      hard: "deliberative" as const,
    },
  };

  it("hard → deliberative；easy → realtime", () => {
    const hard = suggestRoutes({
      providers, ledger: noLedger, now,
      bindings: [{ capability: "coding", difficulty: "hard" }],
      capabilityClassHints: hints,
    });
    expect(hard.coding.cls).toBe("deliberative");
    expect(hard.coding.model).toBe("deep/deepseek-reasoner");
    expect(hard.coding.reason).toContain("难度 hard");

    const easy = suggestRoutes({
      providers, ledger: noLedger, now,
      bindings: [{ capability: "coding", difficulty: "easy" }],
      capabilityClassHints: hints,
    });
    expect(easy.coding.cls).toBe("realtime");
    expect(easy.coding.model).toBe("fast/glm-5.3-flash");
  });

  it("难度缺档时回落（easy 无提示 → standard）并如实说明", () => {
    const out = suggestRoutes({
      providers, ledger: noLedger, now,
      bindings: [{ capability: "release-notes", difficulty: "easy" }],
      capabilityClassHints: hints,
    });
    expect(out["release-notes"].cls).toBe("balanced");
    expect(out["release-notes"].reason).toContain("难度 easy 无类别提示");
    expect(out["release-notes"].reason).toContain("回落到 standard");
    expect(out["release-notes"].reason).toMatch(/健康度|套餐意愿/);
  });
});

describe("suggestRoutes：usageIntent 加权", () => {
  /** 两个同为 balanced 的套餐，健康分相同，靠意愿拉开 */
  function twinBalanced(intentA: ProviderEntry["plan"], intentB: ProviderEntry["plan"]) {
    return {
      a: entry("a", ["glm-5.3"], { plan: intentA }),
      b: entry("b", ["glm-4.7"], { plan: intentB }),
    };
  }

  it("preferFor 命中能力 → 优先该套餐，理由含套餐意愿", () => {
    const p = twinBalanced(
      { quota: [], usageIntent: { preferFor: ["coding"] } },
      { quota: [] },
    );
    const out = suggestRoutes({
      providers: p, ledger: noLedger, now,
      bindings: [{ capability: "coding" }],
      difficulty: "standard",
    });
    expect(out.coding.model).toBe("a/glm-5.3");
    expect(out.coding.reason).toContain("套餐意愿");
    expect(out.coding.reason).toContain("优先匹配");
  });

  it("avoidFor 命中 → 避开该套餐", () => {
    const p = twinBalanced(
      { quota: [], usageIntent: { avoidFor: ["review"] } },
      { quota: [] },
    );
    const out = suggestRoutes({
      providers: p, ledger: noLedger, now,
      bindings: [{ capability: "review" }],
    });
    expect(out.review.model).toBe("b/glm-4.7");
    expect(out.review.reason).toMatch(/套餐意愿|健康度/);
  });

  it("preferFor 可按领域 slug 命中（software-dev → software-dev.coding）", () => {
    const p = twinBalanced(
      { quota: [], usageIntent: { preferFor: ["software-dev"] } },
      { quota: [] },
    );
    const out = suggestRoutes({
      providers: p, ledger: noLedger, now,
      bindings: [{ capability: "software-dev.coding" }],
      domainId: "software-dev",
    });
    expect(out["software-dev.coding"].model).toBe("a/glm-5.3");
    expect(out["software-dev.coding"].reason).toContain("套餐意愿");
  });

  it("preferTiers 命中难度 → 加权并写入理由", () => {
    const p = twinBalanced(
      { quota: [], usageIntent: { preferTiers: ["hard"] } },
      { quota: [], usageIntent: { preferTiers: ["easy"] } },
    );
    const out = suggestRoutes({
      providers: p, ledger: noLedger, now,
      bindings: [{ capability: "coding", difficulty: "hard" }],
      capabilityClassHints: {
        coding: { easy: "realtime", standard: "balanced", hard: "balanced" },
      },
    });
    expect(out.coding.model).toBe("a/glm-5.3");
    expect(out.coding.reason).toContain("套餐意愿");
    expect(out.coding.reason).toContain("倾向 hard");
  });
});

describe("suggestRoutes：usagePriority 排序", () => {
  it("同意愿/健康度时高套餐优先级胜出，理由含套餐优先级", () => {
    const p = {
      a: entry("a", ["glm-5.3"], { plan: { quota: [], usagePriority: 5 } }),
      b: entry("b", ["glm-4.7"], { plan: { quota: [], usagePriority: 2 } }),
    };
    const out = suggestRoutes({
      providers: p,
      ledger: noLedger,
      now,
      bindings: [{ capability: "coding" }],
    });
    expect(out.coding.model).toBe("a/glm-5.3");
    expect(out.coding.reason).toContain("套餐优先级");
    expect(out.coding.reason).toContain("5");
  });

  it("同套餐内高模型优先级胜出，理由含模型优先级", () => {
    const p = {
      a: entry("a", ["glm-5.3", "glm-4.7"], {
        plan: { quota: [] },
        models: {
          "glm-5.3": { usagePriority: 2 },
          "glm-4.7": { usagePriority: 5 },
        },
      }),
    };
    // 两模型若类别不同会分档；强制均为 balanced 信息以便比优先级
    const midLike: Record<string, ProviderEntry> = {
      a: {
        ...p.a,
        models: {
          "glm-mid-a": { usagePriority: 2, cls: "balanced", priceTier: "mid" },
          "glm-mid-b": { usagePriority: 5, cls: "balanced", priceTier: "mid" },
        },
        defaultModelId: "glm-mid-a",
      },
    };
    const out = suggestRoutes({
      providers: midLike,
      ledger: noLedger,
      now,
      bindings: [{ capability: "coding" }],
    });
    expect(out.coding.model).toBe("a/glm-mid-b");
    expect(out.coding.reason).toContain("模型优先级");
    expect(out.coding.reason).toContain("5");
  });
});
/**
 * 理由必须可本地化。
 * `reason` 是未翻译的中文原文（兼容字段）；`reasonParts` 是可本地化片段。
 */
describe("理由片段：可本地化", () => {
  const providers: Record<string, ProviderEntry> = {
    a: entry("a", ["glm-5.3"], { latencyClass: "balanced" }),
  };
  const now = new Date("2026-01-01T00:00:00Z");

  function suggest(): ReturnType<typeof suggestRoute> {
    return suggestRoute({
      providers,
      ledger: [],
      now,
      capability: "coding",
      difficulty: "hard",
      difficultyClassHints: { hard: "deliberative" },
    });
  }

  it("reasonParts 与 reason 同源：源语言恒等渲染 === reason", () => {
    const s = suggest()!;
    expect(s.reasonParts.length).toBeGreaterThan(0);
    // 不传翻译（恒等）时，片段渲染必须逐字等于兼容字段 reason
    expect(renderReasonParts(s.reasonParts, (x) => x)).toBe(s.reason);
    expect(rawReason(s.reasonParts)).toBe(s.reason);
    // translate("zh-CN", key) 回落到键本身，故源语言渲染也应等于 reason
    expect(renderReasonParts(s.reasonParts, (x) => translate("zh-CN", x))).toBe(s.reason);
  });

  it("模板与标签都进词典：译文语言无缺失（动态 t() 键）", () => {
    const s = suggest()!;
    const keys = new Set<string>([REASON_SEPARATOR]);
    for (const part of s.reasonParts) {
      keys.add(part.template);
      for (const p of part.params ?? []) if (typeof p !== "string") keys.add(p.label);
    }
    // zh-CN 是源语言（无词条、按设计回落到键本身），故只要求译文语言有词条 ——
    // 缺词条会让非中文界面漏出中文。
    for (const lang of LANGUAGES.map((l) => l.id).filter((id) => id !== "zh-CN")) {
      const present = translationKeys(lang);
      const missing = [...keys].filter((k) => !present.includes(k));
      expect({ lang, missing }).toEqual({ lang, missing: [] });
    }
  });

  it("fr/de/es/ko 渲染后不含中文、且保留动态值", () => {
    const s = suggest()!;
    for (const lang of ["fr", "de", "es", "ko"] as const) {
      const text = renderReasonParts(s.reasonParts, (x) => translate(lang, x));
      expect({ lang, han: HAN.test(text) }).toEqual({ lang, han: false });
      // hard 档是字符串参数，原样保留
      expect(text).toContain("hard");
      // 「套餐意愿」/「健康度」的可解释性在任意语言下仍由片段承载（不要求中文，只要求非空）
      expect(text.length).toBeGreaterThan(0);
    }
  });

  it("domain-bind-suggest 透传 rationaleParts（键与 rationale 对齐）", () => {
    const proposal = proposeDomainBindings({
      domain: {
        id: "general",
        title: "通用",
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        capabilities: [
          { id: "coding", title: "编码", common: true },
          { id: "review", title: "评审", common: true },
        ],
      },
      providers,
      ledger: [],
      now,
      commonOnly: true,
    });
    expect(Object.keys(proposal.rationaleParts ?? {}).sort()).toEqual(
      Object.keys(proposal.rationale).sort(),
    );
    for (const key of Object.keys(proposal.rationaleParts ?? {})) {
      const parts = proposal.rationaleParts![key];
      expect(parts.length).toBeGreaterThan(0);
      expect(renderReasonParts(parts, (x) => x)).toBe(proposal.rationale[key]);
    }
  });
});
