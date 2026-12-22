import { describe, expect, it } from "vitest";
import {
  applyFreeMarks,
  clearFreeMark,
  formatQuotaSummary,
  listFreeModels,
  scanFreeModels,
  setModelUsagePriority,
} from "../src/shared/free-model-seeker";
import type { ProviderEntry, ProviderModelInfo } from "../src/shared/providers";

function entry(
  id: string,
  models: Record<string, ProviderModelInfo>,
  over: Partial<ProviderEntry> = {},
): ProviderEntry {
  return {
    id,
    name: id,
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: { baseURL: "https://example.test/v1" },
    models,
    defaultModelId: Object.keys(models)[0],
    ...over,
  };
}

describe("formatQuotaSummary", () => {
  it("格式化 weekly/monthly/rolling5h/lifetime", () => {
    expect(
      formatQuotaSummary([
        { kind: "weekly", limitTokens: 1_000_000 },
        { kind: "monthly", limitTokens: 5_000_000 },
        { kind: "rolling5h", limitTokens: 100_000 },
        { kind: "lifetime", limitTokens: 10_000_000 },
      ]),
    ).toBe("周度 1M · 月度 5M · 滚动5h 100K · 长期/充值 10M");
  });

  it("空额度 → 空串", () => {
    expect(formatQuotaSummary(undefined)).toBe("");
    expect(formatQuotaSummary([])).toBe("");
  });
});

describe("scanFreeModels", () => {
  it("已标记 priceTier=free 进候选（reason: marked）", () => {
    const providers = {
      p: entry("p", { "glm-5.3": { priceTier: "free", usagePriority: 3 } }),
    };
    const c = scanFreeModels(providers);
    expect(c).toHaveLength(1);
    expect(c[0].reasons).toContain("marked");
    expect(c[0].alreadyMarked).toBe(true);
    expect(c[0].usagePriority).toBe(3);
  });

  it("跳过套餐内 enabled:false 的模型", () => {
    const providers = {
      p: entry("p", {
        freeOn: { priceTier: "free" },
        freeOff: { priceTier: "free", enabled: false },
        "gpt-free": { enabled: false },
      }),
    };
    expect(scanFreeModels(providers).map((x) => x.modelId)).toEqual(["freeOn"]);
    expect(listFreeModels(providers).map((x) => x.modelId)).toEqual(["freeOn"]);
  });

  it("ID 启发式：词元 free/gratis/trial；minimax 不被 mini 误伤", () => {
    const providers = {
      p: entry("p", {
        "gpt-free": {},
        "model-gratis-v1": {},
        "trial-flash": {},
        "minimax-m1": {},
        "glm-5.3": {},
      }),
    };
    const ids = scanFreeModels(providers).map((x) => x.modelId).sort();
    expect(ids).toEqual(["gpt-free", "model-gratis-v1", "trial-flash"]);
    for (const c of scanFreeModels(providers)) {
      expect(c.reasons).toContain("id-heuristic");
    }
  });

  it("中文 id 含免费/试用", () => {
    const providers = {
      p: entry("p", { "某免费模型": {}, "试用版-v1": {}, "普通模型": {} }),
    };
    const ids = scanFreeModels(providers).map((x) => x.modelId).sort();
    expect(ids).toEqual(["某免费模型", "试用版-v1"]);
  });

  it("plan-note 使套餐下全部模型入选", () => {
    const providers = {
      p: entry(
        "p",
        { a: {}, b: {}, c: {} },
        {
          plan: {
            quota: [{ kind: "weekly", limitTokens: 2_000_000 }],
            usageIntent: { note: "本套餐为 free tier，适合练手" },
          },
        },
      ),
    };
    const c = scanFreeModels(providers);
    expect(c).toHaveLength(3);
    expect(c.every((x) => x.reasons.includes("plan-note"))).toBe(true);
    expect(c[0].quotaSummary).toBe("周度 2M");
    expect(c[0].quotaNote).toContain("free tier");
  });

  it("禁用条目与无模型条目不扫描", () => {
    const providers = {
      off: entry("off", { "gpt-free": {} }, { enabled: false }),
      empty: entry("empty", {}),
    };
    expect(scanFreeModels(providers)).toEqual([]);
  });

  it("原因可合并：已标记 + id 启发式", () => {
    const providers = {
      p: entry("p", { "gpt-free": { priceTier: "free" } }),
    };
    const c = scanFreeModels(providers);
    expect(c[0].reasons.sort()).toEqual(["id-heuristic", "marked"]);
  });

  it("quotaNote 截断 ≤200", () => {
    const note = "免费".repeat(120);
    const providers = {
      p: entry(
        "p",
        { m: {} },
        { plan: { quota: [], usageIntent: { note } } },
      ),
    };
    const c = scanFreeModels(providers);
    expect(c[0].quotaNote.length).toBeLessThanOrEqual(201);
    expect(c[0].quotaNote.endsWith("…")).toBe(true);
  });

  it("内置模板带 docUrl", () => {
    const providers = {
      p: entry(
        "p",
        { "gpt-free": {} },
        { templateId: "bigmodel-coding-plan", source: "builtin" },
      ),
    };
    const c = scanFreeModels(providers);
    expect(c[0].docUrl).toContain("bigmodel.cn");
  });
});

describe("applyFreeMarks", () => {
  it("写回 priceTier=free，保留 usagePriority；幂等", () => {
    const providers = {
      p: entry("p", { m: { usagePriority: 4, cls: "realtime" } }),
    };
    const once = applyFreeMarks(providers, [{ providerId: "p", modelId: "m" }]);
    expect(once.p.models.m).toEqual({
      usagePriority: 4,
      cls: "realtime",
      priceTier: "free",
    });
    const twice = applyFreeMarks(once, [{ providerId: "p", modelId: "m" }]);
    expect(twice).toBe(once); // 已标记则引用不变
  });

  it("空 marks / 未知条目不改动", () => {
    const providers = { p: entry("p", { m: {} }) };
    expect(applyFreeMarks(providers, [])).toBe(providers);
    expect(applyFreeMarks(providers, [{ providerId: "x", modelId: "m" }])).toBe(providers);
  });

  it("builtin 条目写回时标 builtinModified", () => {
    const providers = {
      p: entry("p", { m: {} }, { source: "builtin", templateId: "bigmodel-coding-plan" }),
    };
    const next = applyFreeMarks(providers, [{ providerId: "p", modelId: "m" }]);
    expect(next.p.builtinModified).toBe(true);
    expect(next.p.models.m.priceTier).toBe("free");
  });
});

describe("clearFreeMark", () => {
  it("删除 priceTier，保留其它字段", () => {
    const providers = {
      p: entry("p", { m: { priceTier: "free", usagePriority: 2 } }),
    };
    const next = clearFreeMark(providers, "p", "m");
    expect(next.p.models.m).toEqual({ usagePriority: 2 });
    expect(next.p.models.m.priceTier).toBeUndefined();
  });

  it("无 priceTier 时引用不变", () => {
    const providers = { p: entry("p", { m: { usagePriority: 1 } }) };
    expect(clearFreeMark(providers, "p", "m")).toBe(providers);
  });
});

describe("listFreeModels", () => {
  it("只含 enabled + 显式 priceTier===free", () => {
    const providers = {
      on: entry("on", {
        free: { priceTier: "free", usagePriority: 5 },
        paid: { priceTier: "mid" },
        bare: {},
      }),
      off: entry("off", { free: { priceTier: "free" } }, { enabled: false }),
    };
    const list = listFreeModels(providers);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      providerId: "on",
      modelId: "free",
      usagePriority: 5,
    });
  });
});

describe("setModelUsagePriority", () => {
  it("设置 / 清除 1–5", () => {
    const providers = { p: entry("p", { m: { priceTier: "free" } }) };
    const set = setModelUsagePriority(providers, "p", "m", 3);
    expect(set.p.models.m.usagePriority).toBe(3);
    const cleared = setModelUsagePriority(set, "p", "m", undefined);
    expect(cleared.p.models.m.usagePriority).toBeUndefined();
    expect(cleared.p.models.m.priceTier).toBe("free");
  });
});
