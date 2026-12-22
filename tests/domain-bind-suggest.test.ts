import { describe, expect, it } from "vitest";
import { renderReasonParts } from "../src/shared/route-suggest";
import { translate } from "../src/renderer/i18n";
import {
  applyDomainBindProposal,
  applyDomainBindProposalMerged,
  domainBindProposalDelta,
  occupiedKeysInProposal,
  proposeDomainBindings,
  proposeDomainBindingsWithOptionalL1,
  tiersToSuggest,
  type DomainBindProposal,
} from "../src/shared/domain-bind-suggest";
import { routeBindingKey } from "../src/shared/workflow-settings";
import { buildOfflineDomainCatalog, findDomain } from "../src/shared/domain-catalog";
import type { ProviderEntry, ProviderModelInfo } from "../src/shared/providers";
import type { UsageLedgerEntry } from "../src/shared/ipc";
import { capabilityBindingKey } from "../src/shared/workflow-settings";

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

function softwareDevDomain() {
  const cache = buildOfflineDomainCatalog({ nowIso: "2026-10-11T00:00:00.000Z" });
  const domain = findDomain(cache, "software-dev");
  if (!domain) throw new Error("missing software-dev");
  return domain;
}

describe("tiersToSuggest", () => {
  it("common 至少含 standard，并按 classHints 填满 easy/hard", () => {
    expect(
      tiersToSuggest({
        common: true,
        classHints: { easy: "realtime", standard: "balanced", hard: "deliberative" },
      }),
    ).toEqual(["easy", "standard", "hard"]);
  });

  it("无 classHints 的 common 仅 standard", () => {
    expect(tiersToSuggest({ common: true })).toEqual(["standard"]);
  });

  it("非 common 仅按 classHints（release-notes 无 easy）", () => {
    expect(
      tiersToSuggest({
        common: false,
        classHints: { standard: "balanced", hard: "deliberative" },
      }),
    ).toEqual(["standard", "hard"]);
  });
});

describe("proposeDomainBindings（L0 建议态）", () => {
  it("为 software-dev common 能力生成 cap@tier 绑定与 rationale", () => {
    const domain = softwareDevDomain();
    const proposal = proposeDomainBindings({
      domain,
      providers,
      ledger: noLedger,
      now,
      commonOnly: true,
    });
    expect(proposal.suggestionMode).toBe(true);
    expect(proposal.layer).toBe("L0");
    expect(proposal.domainId).toBe("software-dev");
    expect(proposal.bindings.length).toBeGreaterThan(0);

    const codingStd = proposal.bindings.find(
      (b) => b.capability === "software-dev.coding" && (b.difficulty ?? "standard") === "standard",
    );
    expect(codingStd?.models?.[0]).toMatch(/\//);
    const key = capabilityBindingKey("software-dev.coding", "standard");
    expect(proposal.rationale[key]).toMatch(/套餐意愿|健康度/);

    // common 能力至少有 standard；含 classHints 的 easy/hard 也尽量出现
    const keys = new Set(
      proposal.bindings.map((b) => capabilityBindingKey(b.capability, b.difficulty)),
    );
    expect(keys.has("software-dev.coding@standard")).toBe(true);
    expect(keys.has("software-dev.coding@easy")).toBe(true);
    expect(keys.has("software-dev.coding@hard")).toBe(true);
    // commonOnly 不含自定义 release-notes
    expect([...keys].some((k) => k.startsWith("software-dev.release-notes"))).toBe(false);
  });

  it("commonOnly=false 时包含自定义能力", () => {
    const proposal = proposeDomainBindings({
      domain: softwareDevDomain(),
      providers,
      ledger: noLedger,
      now,
      commonOnly: false,
    });
    const keys = proposal.bindings.map((b) =>
      capabilityBindingKey(b.capability, b.difficulty),
    );
    expect(keys).toContain("software-dev.release-notes@standard");
    expect(keys).toContain("software-dev.release-notes@hard");
  });

  it("无可用模型时 bindings 为空", () => {
    const proposal = proposeDomainBindings({
      domain: softwareDevDomain(),
      providers: {},
      ledger: noLedger,
      now,
    });
    expect(proposal.bindings).toEqual([]);
    expect(proposal.rationale).toEqual({});
  });
});

describe("applyDomainBindProposal", () => {
  const proposal: DomainBindProposal = {
    domainId: "software-dev",
    suggestionMode: true,
    layer: "L0",
    bindings: [
      { capability: "software-dev.coding", difficulty: "standard", models: ["mid/glm-5.3"] },
      { capability: "software-dev.coding", difficulty: "hard", models: ["deep/deepseek-reasoner"] },
      { capability: "software-dev.review", difficulty: "standard", models: ["mid/glm-5.3"] },
    ],
    rationale: {
      "software-dev.coding@standard": "ok",
      "software-dev.coding@hard": "ok",
      "software-dev.review@standard": "ok",
    },
  };

  it("fillEmpty 仅填空槽，不覆盖已有", () => {
    const existing = [
      { capability: "software-dev.coding", difficulty: "standard" as const, models: ["fast/glm-5.3-flash"] },
    ];
    const next = applyDomainBindProposal(existing, proposal, { mode: "fillEmpty" });
    const codingStd = next.find(
      (b) => b.capability === "software-dev.coding" && b.difficulty === "standard",
    );
    expect(codingStd?.models?.[0]).toBe("fast/glm-5.3-flash");
    expect(
      next.find((b) => b.capability === "software-dev.coding" && b.difficulty === "hard")?.models?.[0],
    ).toBe("deep/deepseek-reasoner");
    expect(
      next.find((b) => b.capability === "software-dev.review" && b.difficulty === "standard")
        ?.models?.[0],
    ).toBe("mid/glm-5.3");
  });

  it("overwrite 覆盖选中键", () => {
    const existing = [
      { capability: "software-dev.coding", difficulty: "standard" as const, models: ["fast/glm-5.3-flash"] },
    ];
    const next = applyDomainBindProposal(existing, proposal, {
      mode: "overwrite",
      selectedKeys: ["software-dev.coding@standard"],
    });
    expect(
      next.find((b) => b.capability === "software-dev.coding" && b.difficulty === "standard")
        ?.models?.[0],
    ).toBe("mid/glm-5.3");
    // 未选中的提案键不写入
    expect(next.find((b) => b.capability === "software-dev.review")).toBeUndefined();
  });

  it("occupiedKeysInProposal 列出将覆盖的键", () => {
    const existing = [
      { capability: "software-dev.coding", difficulty: "standard" as const, models: ["fast/x"] },
    ];
    expect(occupiedKeysInProposal(existing, proposal)).toEqual(["software-dev.coding@standard"]);
    expect(
      occupiedKeysInProposal(existing, proposal, ["software-dev.review@standard"]),
    ).toEqual([]);
  });
});

describe("proposeDomainBindingsWithOptionalL1", () => {
  it("L1 失败回落 L0 并提示", async () => {
    const out = await proposeDomainBindingsWithOptionalL1({
      domain: softwareDevDomain(),
      providers,
      ledger: noLedger,
      now,
      l1Assist: async () => {
        throw new Error("network down");
      },
    });
    expect(out.layer).toBe("L0");
    expect(out.bindings.length).toBeGreaterThan(0);
    expect(out.notice).toMatch(/L1 失败/);
    expect(out.notice).toMatch(/回落 L0/);
  });

  it("L1 返回 null 时回落 L0", async () => {
    const out = await proposeDomainBindingsWithOptionalL1({
      domain: softwareDevDomain(),
      providers,
      ledger: noLedger,
      now,
      l1Assist: async () => null,
    });
    expect(out.layer).toBe("L0");
    expect(out.notice).toMatch(/不可用/);
  });
});

/** L1 回落提示必须可本地化（此前 notice 为硬编码中文原样渲染）。 */
describe("noticeParts 可本地化", () => {
  const domain: WorkflowDomain = {
    id: "general",
    title: "通用",
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    capabilities: [{ id: "coding", title: "编码", common: true }],
  };
  const providers: Record<string, ProviderEntry> = {
    a: {
      id: "a",
      name: "a",
      kind: "openai-compatible",
      enabled: true,
      source: "custom",
      options: { baseURL: "https://x/v1", apiKey: "k" },
      models: { "m1": {} },
      defaultModelId: "m1",
      latencyClass: "balanced",
    },
  };
  const base = { domain, providers, ledger: [], now: new Date("2026-01-01T00:00:00Z") };

  it("L1 抛错：回落 L0 且 notice/noticeParts 同源", async () => {
    const p = await proposeDomainBindingsWithOptionalL1({
      ...base,
      l1Assist: async () => {
        throw new Error("boom-503");
      },
    });
    expect(p.layer).toBe("L0");
    expect(p.notice).toContain("boom-503");
    expect(p.noticeParts?.length).toBe(1);
    // 源语言恒等渲染 === notice
    expect(renderReasonParts(p.noticeParts!, (x) => x)).toBe(p.notice);
  });

  it("applyDomainBindProposalMerged：仅 merge 增量，保留手写 routeBindings", () => {
    const proposal: DomainBindProposal = {
      domainId: "frontend",
      bindings: [
        { capability: "coding.ui", difficulty: "standard", models: ["p/a"] },
      ],
      rationale: {},
      suggestionMode: true,
      layer: "L0",
    };
    const existingRoutes = [
      {
        domain: "backend",
        difficulty: "hard",
        role: "review",
        models: ["p/hand"],
      },
    ];
    const merged = applyDomainBindProposalMerged(
      { capabilityBindings: [], routeBindings: existingRoutes },
      proposal,
      { mode: "fillEmpty" },
    );
    expect(merged.routeBindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          domain: "backend",
          role: "review",
          models: ["p/hand"],
        }),
        expect.objectContaining({
          domain: "frontend",
          role: "coding.ui",
          models: ["p/a"],
        }),
      ]),
    );
    expect(
      merged.routeBindings.map((b) =>
        routeBindingKey(b.domain, b.difficulty, b.role),
      ),
    ).toHaveLength(2);
    expect(domainBindProposalDelta([], proposal, { mode: "fillEmpty" })).toHaveLength(1);
  });

  it("译文语言渲染后不含中文，且保留错误文本", async () => {
    const p = await proposeDomainBindingsWithOptionalL1({
      ...base,
      l1Assist: async () => {
        throw new Error("boom-503");
      },
    });
    for (const lang of ["fr", "de", "es", "ko"] as const) {
      const text = renderReasonParts(p.noticeParts!, (x) => translate(lang, x));
      expect({ lang, han: /[一-鿿]/.test(text) }).toEqual({ lang, han: false });
      expect(text).toContain("boom-503");
    }
  });

  it("L1 返回无有效绑定 / 返回 null：均带可本地化提示", async () => {
    // bindings 非空但无一有效（缺 "/"）→ 命中「无有效绑定」分支
    const empty = await proposeDomainBindingsWithOptionalL1({
      ...base,
      l1Assist: async () => ({
        domainId: "general",
        bindings: [{ capability: "coding", difficulty: "standard", models: ["no-slash"] }],
        rationale: { "coding@standard": "x" },
        suggestionMode: true,
        layer: "L1",
      }),
    });
    expect(empty.noticeParts?.length).toBe(1);
    expect(empty.notice).toContain("无有效绑定");
    const nul = await proposeDomainBindingsWithOptionalL1({ ...base, l1Assist: async () => null });
    expect(nul.noticeParts?.length).toBe(1);
    // 两种提示文案不同（不把「无有效绑定」与「协助不可用」混为一谈）
    expect(nul.notice).not.toBe(empty.notice);
  });
});
