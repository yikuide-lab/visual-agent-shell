/**
 * 领域目录本地缓存读写。
 * 路径：userData/awf/domains-cache.json
 */
import fs from "node:fs";
import path from "node:path";
import {
  buildOfflineDomainCatalog,
  normalizeDomainCatalogCache,
  parseDomainFixture,
  type DomainCatalogCache,
} from "../shared/domain-catalog";

export function domainCatalogCachePath(userData: string): string {
  return path.join(userData, "awf", "domains-cache.json");
}

export function loadDomainCatalogCache(userData: string): DomainCatalogCache | null {
  const file = domainCatalogCachePath(userData);
  try {
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return normalizeDomainCatalogCache(raw);
  } catch {
    return null;
  }
}

export function saveDomainCatalogCache(
  userData: string,
  cache: DomainCatalogCache,
): { ok: true } | { ok: false; error: string } {
  const normalized = normalizeDomainCatalogCache(cache);
  if (!normalized) return { ok: false, error: "无效的领域目录缓存" };
  const file = domainCatalogCachePath(userData);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${JSON.stringify(normalized, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 确保有可用目录：优先读缓存；否则写内置离线种子（可选合并 fixture 文本）。
 */
export function ensureDomainCatalogCache(
  userData: string,
  opts?: { fixtureJsonText?: string; nowIso?: string },
): DomainCatalogCache {
  const existing = loadDomainCatalogCache(userData);
  if (existing) return existing;
  const fixture = opts?.fixtureJsonText
    ? parseDomainFixture(opts.fixtureJsonText)
    : null;
  const built = buildOfflineDomainCatalog({
    fixture,
    nowIso: opts?.nowIso,
  });
  saveDomainCatalogCache(userData, built);
  return built;
}
