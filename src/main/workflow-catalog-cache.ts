/**
 * 工作流目录缓存（domains + difficulties + roles）。
 * 远程：userData/awf/catalog-cache.json
 * 本地覆盖：userData/workflow/catalog-local.json
 */
import fs from "node:fs";
import path from "node:path";
import {
  builtinCatalogSnapshot,
  mergeCatalog,
  normalizeCatalogExport,
  normalizeCatalogLocal,
  type WorkflowCatalogLocal,
  type WorkflowCatalogSnapshot,
} from "../shared/workflow-catalog";
import {
  ensureDomainCatalogCache,
  loadDomainCatalogCache,
  saveDomainCatalogCache,
} from "./domain-catalog-cache";

export function catalogCachePath(userData: string): string {
  return path.join(userData, "awf", "catalog-cache.json");
}

export function catalogLocalPath(userData: string): string {
  return path.join(userData, "workflow", "catalog-local.json");
}

export function loadCatalogCache(userData: string): WorkflowCatalogSnapshot | null {
  const file = catalogCachePath(userData);
  try {
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return normalizeCatalogExport(raw, new Date().toISOString());
  } catch {
    return null;
  }
}

export function saveCatalogCache(
  userData: string,
  cache: WorkflowCatalogSnapshot,
): { ok: true } | { ok: false; error: string } {
  const file = catalogCachePath(userData);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${JSON.stringify(cache, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    // 同步旧 domains-cache，供尚未迁移的 UI 读
    saveDomainCatalogCache(userData, {
      fetchedAt: cache.fetchedAt,
      source: cache.source === "awf" || cache.source === "fixture" ? cache.source : "builtin",
      domains: cache.domains,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function loadCatalogLocal(userData: string): WorkflowCatalogLocal {
  const file = catalogLocalPath(userData);
  try {
    if (!fs.existsSync(file)) return { domains: [], difficulties: [], roles: [] };
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return normalizeCatalogLocal(raw) ?? { domains: [], difficulties: [], roles: [] };
  } catch {
    return { domains: [], difficulties: [], roles: [] };
  }
}

export function saveCatalogLocal(
  userData: string,
  local: WorkflowCatalogLocal,
): { ok: true } | { ok: false; error: string } {
  const normalized = normalizeCatalogLocal(local) ?? {
    domains: [],
    difficulties: [],
    roles: [],
  };
  const file = catalogLocalPath(userData);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      file,
      `${JSON.stringify({ ...normalized, updatedAt: new Date().toISOString() }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 合并远程缓存 + 本地覆盖；无缓存时从旧 domains-cache / 内置种子起步。 */
export function ensureMergedCatalog(userData: string): WorkflowCatalogSnapshot {
  let remote = loadCatalogCache(userData);
  if (!remote) {
    const domains = ensureDomainCatalogCache(userData);
    remote = {
      fetchedAt: domains.fetchedAt,
      source: domains.source,
      domains: domains.domains,
      difficulties: builtinCatalogSnapshot().difficulties,
      roles: builtinCatalogSnapshot().roles,
    };
    // 若旧 domains 缓存有内容，用其派生角色
    if (domains.domains.length) {
      const fromCaps = normalizeCatalogExport(
        { domains: domains.domains },
        domains.fetchedAt,
      );
      if (fromCaps) remote = fromCaps;
    }
  }
  const local = loadCatalogLocal(userData);
  return mergeCatalog(remote, local);
}

export function catalogFromLegacyDomains(userData: string): WorkflowCatalogSnapshot | null {
  const legacy = loadDomainCatalogCache(userData);
  if (!legacy) return null;
  return normalizeCatalogExport(
    { domains: legacy.domains },
    legacy.fetchedAt,
  );
}
