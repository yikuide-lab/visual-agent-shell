// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildOfflineDomainCatalog,
  builtinGeneralDomain,
  capabilitySelectOptions,
  domainCatalogFromAwfExport,
  isValidCapabilityId,
  listCapabilities,
  normalizeAwfDomainExport,
  normalizeDomainCatalogCache,
  parseDomainFixture,
} from "../src/shared/domain-catalog";
import {
  ensureDomainCatalogCache,
  loadDomainCatalogCache,
  saveDomainCatalogCache,
} from "../src/main/domain-catalog-cache";
import { fetchDomainCatalog, type AwfProxyResult } from "../src/main/awf";
import type { AwfSettings } from "../src/shared/settings";

const FIXTURE_PATH = path.join(
  process.cwd(),
  "tests/fixtures/domain-software-dev.json",
);

describe("domain-catalog（离线 mock）", () => {
  it("能力 id 校验允许 domainSlug.capability", () => {
    expect(isValidCapabilityId("coding")).toBe(true);
    expect(isValidCapabilityId("software-dev.coding")).toBe(true);
    expect(isValidCapabilityId("Software")).toBe(false);
    expect(isValidCapabilityId("a")).toBe(false);
  });

  it("解析 fixture 并保留 version", () => {
    const text = fs.readFileSync(FIXTURE_PATH, "utf8");
    const dom = parseDomainFixture(text);
    expect(dom?.id).toBe("software-dev");
    expect(dom?.version).toBe(1);
    expect(dom?.capabilities.some((c) => c.id === "software-dev.release-notes")).toBe(
      true,
    );
  });

  it("离线目录含 general + software-dev", () => {
    const cache = buildOfflineDomainCatalog({ nowIso: "2026-10-11T01:00:00.000Z" });
    expect(cache.source).toBe("builtin");
    expect(cache.domains.map((d) => d.id).sort()).toEqual(["general", "software-dev"]);
    expect(builtinGeneralDomain().capabilities).toHaveLength(5);
    expect(listCapabilities(cache, "general").map((c) => c.id)).toContain("coding");
  });

  it("缓存读写往返保留 fetchedAt 与 version", () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vas-domains-"));
    try {
      const built = buildOfflineDomainCatalog({ nowIso: "2026-10-11T02:00:00.000Z" });
      expect(saveDomainCatalogCache(userData, built)).toEqual({ ok: true });
      const loaded = loadDomainCatalogCache(userData);
      expect(loaded?.fetchedAt).toBe("2026-10-11T02:00:00.000Z");
      expect(loaded?.domains.find((d) => d.id === "software-dev")?.version).toBe(1);
      expect(normalizeDomainCatalogCache(loaded)).not.toBeNull();
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  it("ensure：无缓存时写入内置种子；有缓存不覆盖", () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vas-domains-"));
    try {
      const first = ensureDomainCatalogCache(userData, {
        nowIso: "2026-10-11T03:00:00.000Z",
      });
      expect(first.domains.length).toBeGreaterThanOrEqual(2);
      const second = ensureDomainCatalogCache(userData, {
        nowIso: "2026-10-11T04:00:00.000Z",
      });
      expect(second.fetchedAt).toBe("2026-10-11T03:00:00.000Z");
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});

describe("domain-catalog（AWF 归一化 / fetch mock）", () => {
  const CFG: AwfSettings = { baseUrl: "http://127.0.0.1:9" };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizeAwfDomainExport 解析 {domains} 快照", () => {
    const domains = normalizeAwfDomainExport({
      domains: [
        {
          id: "software-dev",
          title: "软件开发",
          version: 2,
          updatedAt: "2026-10-11T05:00:00.000Z",
          capabilities: [
            { id: "software-dev.coding", title: "编码", common: true },
          ],
        },
      ],
    });
    expect(domains).toHaveLength(1);
    expect(domains?.[0]?.version).toBe(2);
    const cache = domainCatalogFromAwfExport(
      { domains },
      "2026-10-11T05:01:00.000Z",
    );
    expect(cache?.source).toBe("awf");
    expect(cache?.fetchedAt).toBe("2026-10-11T05:01:00.000Z");
  });

  it("fetchDomainCatalog：mock 成功写入 source=awf 缓存", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vas-domains-fetch-"));
    try {
      const request = vi.fn(async (): Promise<AwfProxyResult> => ({
        ok: true,
        status: 200,
        json: {
          domains: [
            {
              id: "general",
              title: "通用",
              version: 3,
              updatedAt: "2026-10-11T06:00:00.000Z",
              capabilities: [
                { id: "coding", title: "编码", common: true },
                { id: "review", title: "评审", common: true },
              ],
            },
          ],
        },
      }));
      const result = await fetchDomainCatalog(CFG, userData, {
        request,
        nowIso: "2026-10-11T06:01:00.000Z",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.source).toBe("awf");
      expect(result.cache.domains[0]?.version).toBe(3);
      expect(request).toHaveBeenCalledWith(CFG, "/api/domains/export", { method: "GET" });
      const loaded = loadDomainCatalogCache(userData);
      expect(loaded?.source).toBe("awf");
      expect(loaded?.fetchedAt).toBe("2026-10-11T06:01:00.000Z");
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  it("fetchDomainCatalog：失败回落既有缓存", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vas-domains-fail-"));
    try {
      const prior = buildOfflineDomainCatalog({ nowIso: "2026-10-11T07:00:00.000Z" });
      expect(saveDomainCatalogCache(userData, prior)).toEqual({ ok: true });
      const request = vi.fn(async (): Promise<AwfProxyResult> => ({
        ok: false,
        status: 503,
        error: "平台不可达",
      }));
      const result = await fetchDomainCatalog(CFG, userData, { request });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.source).toBe("cache");
      expect(result.error).toContain("不可达");
      expect(result.cache.fetchedAt).toBe("2026-10-11T07:00:00.000Z");
      // 两个路径都试过
      expect(request.mock.calls.map((c) => c[1])).toEqual([
        "/api/domains/export",
        "/api/capability-catalog",
      ]);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  it("fetchDomainCatalog：失败且无缓存时写内置种子", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vas-domains-builtin-"));
    try {
      const request = vi.fn(async (): Promise<AwfProxyResult> => ({
        ok: false,
        error: "ECONNREFUSED",
      }));
      const result = await fetchDomainCatalog(CFG, userData, {
        request,
        nowIso: "2026-10-11T08:00:00.000Z",
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.source).toBe("builtin");
      expect(result.cache.domains.map((d) => d.id)).toContain("general");
      expect(capabilitySelectOptions(result.cache, "general").some((c) => c.id === "coding")).toBe(
        true,
      );
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});
