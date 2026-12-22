// @vitest-environment node
/**
 * 与**真 AWF 实例**的契约对拍。
 *
 * fixture `tests/fixtures/awf-domains-export.json` 的来源（可复现）：
 *   cd apps/api-go（AWF 仓）&& APP_ENV=dev PORT=8791 DATABASE_URL= go run ./cmd/api
 *   curl -s http://127.0.0.1:8791/api/domains/export > tests/fixtures/awf-domains-export.json
 * 即 **未经手改**的真实 HTTP 响应（内存 SQLite 种子形态）。
 *
 * 目的：VAS 侧此前只有手写 mock，无法保证「真 AWF 出参形状」被消费方接受——本测试把
 * 真实响应喂给 VAS 的导出解析器与 UI 选项构造器，锁住跨仓契约。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  capabilitySelectOptions,
  domainCatalogFromAwfExport,
  findDomain,
  normalizeAwfDomainExport,
} from "../src/shared/domain-catalog";
import type { DifficultyTier, LatencyClass } from "../src/shared/providers";

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "awf-domains-export.json",
);
const NOW = "2026-10-11T12:00:00.000Z";
const raw: unknown = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

/** 跨仓契约枚举——真 AWF 的 classHints 必须落在这两个集合内。 */
const TIERS: DifficultyTier[] = ["easy", "standard", "hard"];
const CLASSES: LatencyClass[] = ["realtime", "balanced", "deliberative"];

describe("真 AWF 导出被 VAS 消费方接受", () => {
  it("导出体形状为 {domains:[…]} 且解析出 2 个领域", () => {
    expect(Object.keys(raw as Record<string, unknown>)).toEqual(["domains"]);
    const domains = normalizeAwfDomainExport(raw);
    expect(domains?.map((d) => d.id).sort()).toEqual(["general", "software-dev"]);
  });

  it("domainCatalogFromAwfExport 产出可用的 awf 来源缓存", () => {
    const cache = domainCatalogFromAwfExport(raw, NOW);
    expect(cache).toBeTruthy();
    expect(cache!.source).toBe("awf");
    expect(cache!.fetchedAt).toBe(NOW);
    expect(cache!.domains).toHaveLength(2);
    // version 是单调递增字段，缓存失效逻辑依赖它
    for (const d of cache!.domains) expect(typeof d.version).toBe("number");
    for (const d of cache!.domains) expect(d.title.trim().length).toBeGreaterThan(0);
  });

  it("general 领域：5 个裸名 common 能力（与契约一致）", () => {
    const cache = domainCatalogFromAwfExport(raw, NOW)!;
    const general = findDomain(cache, "general")!;
    const ids = general.capabilities.map((c) => c.id).sort();
    expect(ids).toEqual(["analysis", "coding", "general", "review", "writing"]);
    for (const c of general.capabilities) {
      expect(c.common).toBe(true);
      // 裸名契约：跨领域通用能力不带 domainSlug 前缀
      expect(c.id).not.toContain(".");
    }
  });

  it("software-dev 领域：带前缀 id，含领域自定义能力 release-notes", () => {
    const cache = domainCatalogFromAwfExport(raw, NOW)!;
    const sd = findDomain(cache, "software-dev")!;
    const ids = sd.capabilities.map((c) => c.id);
    expect(ids).toContain("software-dev.coding");
    expect(ids).toContain("software-dev.release-notes");
    expect(ids.every((id) => id.startsWith("software-dev."))).toBe(true);
    const custom = sd.capabilities.find((c) => c.id === "software-dev.release-notes")!;
    expect(custom.common).toBe(false);
    expect(custom.classHints?.hard).toBe("deliberative");
  });

  it("所有 classHints 的键值都落在跨仓枚举内（§2.1 两端对齐）", () => {
    const cache = domainCatalogFromAwfExport(raw, NOW)!;
    let seen = 0;
    for (const d of cache.domains) {
      for (const c of d.capabilities) {
        for (const [tier, cls] of Object.entries(c.classHints ?? {})) {
          seen += 1;
          expect({ cap: c.id, tier, ok: TIERS.includes(tier as DifficultyTier) }).toEqual({
            cap: c.id,
            tier,
            ok: true,
          });
          expect({ cap: c.id, cls, ok: CLASSES.includes(cls as LatencyClass) }).toEqual({
            cap: c.id,
            cls,
            ok: true,
          });
        }
      }
    }
    // 种子确实带 classHints（否则上面的循环是空转）
    expect(seen).toBeGreaterThanOrEqual(9);
  });

  it("UI 能力下拉可直接消费；按领域过滤生效", () => {
    const cache = domainCatalogFromAwfExport(raw, NOW)!;
    const all = capabilitySelectOptions(cache);
    expect(all.length).toBeGreaterThanOrEqual(9);
    const sdOnly = capabilitySelectOptions(cache, "software-dev");
    expect(sdOnly.every((o) => o.id.startsWith("software-dev."))).toBe(true);
    expect(sdOnly.map((o) => o.id)).toContain("software-dev.release-notes");
    // 标题来自 AWF（中文源文案，渲染处再过 t()）
    expect(all.every((o) => typeof o.title === "string" && o.title.length > 0)).toBe(true);
  });

  it("按领域生成绑定时能真的产出建议（真 classHints 驱动难度→类别）", async () => {
    const { proposeDomainBindings } = await import("../src/shared/domain-bind-suggest");
    const cache = domainCatalogFromAwfExport(raw, NOW)!;
    const domain = findDomain(cache, "software-dev")!;
    const providers = {
      p: {
        id: "p",
        name: "p",
        kind: "openai-compatible" as const,
        enabled: true,
        source: "custom" as const,
        options: { baseURL: "https://x/v1", apiKey: "k" },
        models: { "m-balanced": {}, "m-deep": {} },
        defaultModelId: "m-balanced",
      },
    };
    const proposal = proposeDomainBindings({
      domain,
      providers,
      ledger: [],
      now: new Date(NOW),
      commonOnly: true,
    });
    // common=true 的 3 个 software-dev 能力都应拿到 standard 档建议
    expect(proposal.bindings.length).toBeGreaterThanOrEqual(3);
    expect(proposal.bindings.every((b) => b.models?.[0]?.includes("/"))).toBe(true);
    expect(Object.keys(proposal.rationaleParts ?? {}).length).toBe(proposal.bindings.length);
  });
});
