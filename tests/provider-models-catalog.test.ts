import { describe, expect, it } from "vitest";
import {
  filterCatalogModels,
  listCatalogModels,
  patchCatalogModelEntry,
} from "../src/shared/provider-models-catalog";
import type { ProviderEntry } from "../src/shared/providers";

function entry(
  id: string,
  models: ProviderEntry["models"],
  extra: Partial<ProviderEntry> = {},
): ProviderEntry {
  return {
    id,
    name: id,
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: { baseURL: "https://example.test" },
    models,
    ...extra,
  };
}

describe("provider-models-catalog", () => {
  it("listCatalogModels 扁平化并排序（启用优先、优先级降序）", () => {
    const rows = listCatalogModels({
      off: entry("off", { m1: {} }, { enabled: false }),
      on: entry(
        "on",
        {
          low: { usagePriority: 1 },
          high: { usagePriority: 5 },
          disabled: { enabled: false },
        },
        { defaultModelId: "high" },
      ),
    });
    expect(rows.map((r) => r.route)).toEqual([
      "on/high",
      "on/low",
      "on/disabled",
      "off/m1",
    ]);
    expect(rows[0]?.isDefault).toBe(true);
  });

  it("filterCatalogModels 支持搜索与仅可用", () => {
    const rows = listCatalogModels({
      a: entry("a", { "gpt-x": {}, "other": { enabled: false } }),
      b: entry("b", { "claude": {} }, { enabled: false, name: "Beta" }),
    });
    expect(filterCatalogModels(rows, { availableOnly: true }).map((r) => r.route)).toEqual([
      "a/gpt-x",
    ]);
    expect(filterCatalogModels(rows, { query: "beta" }).map((r) => r.route)).toEqual(["b/claude"]);
    expect(filterCatalogModels(rows, { providerId: "a", query: "gpt" })).toHaveLength(1);
  });

  it("patchCatalogModelEntry 禁用默认时回落", () => {
    const e = entry(
      "p",
      { a: {}, b: {} },
      { defaultModelId: "a" },
    );
    const next = patchCatalogModelEntry(e, "a", (info) => ({ ...info, enabled: false }));
    expect(next.models.a?.enabled).toBe(false);
    expect(next.defaultModelId).toBe("b");
  });
});
