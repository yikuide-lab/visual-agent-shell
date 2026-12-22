import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  builtinCatalogSnapshot,
  mergeCatalog,
  normalizeCatalogExport,
  rolesForDomain,
} from "../src/shared/workflow-catalog";
import {
  migrateCapabilityBindingsToRouteBindings,
  normalizeWorkflowSettings,
  routeBindingKey,
} from "../src/shared/workflow-settings";

const fixturePath = join(__dirname, "fixtures/awf-catalog-export.json");

describe("workflow-catalog", () => {
  it("normalizeCatalogExport 解析 fixture（含 difficulties/roles）", () => {
    const raw = JSON.parse(readFileSync(fixturePath, "utf8")) as unknown;
    const snap = normalizeCatalogExport(raw, "2026-10-11T12:00:00.000Z");
    expect(snap).not.toBeNull();
    expect(snap!.domains.map((d) => d.id).sort()).toEqual(["general", "software-dev"]);
    expect(snap!.difficulties.some((d) => d.id === "critical")).toBe(true);
    expect(snap!.roles.some((r) => r.id === "architect")).toBe(true);
  });

  it("旧 domains 数组 export 可派生 roles", () => {
    const snap = normalizeCatalogExport(
      [{ id: "general", title: "通用", version: 1, updatedAt: "t", capabilities: [{ id: "coding", title: "编码", common: true }] }],
      "t",
    );
    expect(snap?.roles.some((r) => r.id === "coding")).toBe(true);
    expect(snap?.difficulties.map((d) => d.id)).toEqual(["easy", "standard", "hard"]);
  });

  it("mergeCatalog：本地同 id 覆盖公共", () => {
    const remote = builtinCatalogSnapshot("t0");
    const merged = mergeCatalog(remote, {
      roles: [{ id: "coding", title: "本地编码", domainIds: ["general"], source: "local" }],
      difficulties: [{ id: "ultra", title: "极限", rank: 99, source: "local" }],
    });
    expect(merged.roles.find((r) => r.id === "coding")?.title).toBe("本地编码");
    expect(merged.roles.find((r) => r.id === "coding")?.source).toBe("local");
    expect(merged.difficulties.some((d) => d.id === "ultra")).toBe(true);
    expect(merged.source).toBe("merged");
  });

  it("rolesForDomain 含跨领域角色", () => {
    const snap = normalizeCatalogExport(JSON.parse(readFileSync(fixturePath, "utf8")), "t")!;
    const roles = rolesForDomain(snap, "software-dev");
    expect(roles.some((r) => r.id === "software-dev.coding")).toBe(true);
    expect(roles.some((r) => r.id === "architect")).toBe(true);
  });
});

describe("routeBindings 迁移", () => {
  it("capabilityBindings → routeBindings", () => {
    const migrated = migrateCapabilityBindingsToRouteBindings([
      { capability: "coding", difficulty: "hard", models: ["p/m1"] },
      { capability: "software-dev.review", difficulty: "easy", models: ["p/m2"] },
    ]);
    expect(migrated).toEqual([
      { domain: "general", difficulty: "hard", role: "coding", models: ["p/m1"] },
      {
        domain: "software-dev",
        difficulty: "easy",
        role: "software-dev.review",
        models: ["p/m2"],
      },
    ]);
    expect(routeBindingKey("general", "hard", "coding")).toBe("general@hard@coding");
  });

  it("normalizeWorkflowSettings 自动迁移旧绑定", () => {
    const s = normalizeWorkflowSettings({
      capabilityBindings: [{ capability: "coding", model: "prov/model-a" }],
    });
    expect(s.routeBindings).toEqual([
      { domain: "general", difficulty: "standard", role: "coding", models: ["prov/model-a"] },
    ]);
    expect(s.defaultRole).toBe("coding");
    expect(s.defaultDomain).toBe("general");
  });
});
