/**
 * 跨仓契约：AWF /api/catalog/export 形状对拍（CI 不依赖活 AWF）。
 * 抓取：curl -s http://127.0.0.1:8791/api/catalog/export > tests/fixtures/awf-catalog-export.json
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeCatalogExport } from "../src/shared/workflow-catalog";

const fixture = join(__dirname, "fixtures/awf-catalog-export.json");

describe("awf catalog export contract", () => {
  it("fixture 含 domains/difficulties/roles 且可归一化", () => {
    const raw = JSON.parse(readFileSync(fixture, "utf8")) as Record<string, unknown>;
    expect(Array.isArray(raw.domains)).toBe(true);
    expect(Array.isArray(raw.difficulties)).toBe(true);
    expect(Array.isArray(raw.roles)).toBe(true);
    const snap = normalizeCatalogExport(raw, "2026-10-11T12:00:00.000Z");
    expect(snap).not.toBeNull();
    expect(snap!.difficulties.every((d) => d.id && d.title && typeof d.rank === "number")).toBe(
      true,
    );
    expect(snap!.roles.every((r) => r.id && r.title)).toBe(true);
    expect(snap!.domains.length).toBeGreaterThanOrEqual(1);
  });
});
