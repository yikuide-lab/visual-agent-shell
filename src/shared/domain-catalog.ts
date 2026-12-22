/**
 * AWF 领域/能力目录（本机消费侧）。
 * 离线种子 + 缓存 schema + AWF export 归一化；拉取经主进程 awfRequest。
 */
import { CAPABILITY_PRESETS, type DifficultyTier } from "./workflow-settings";

export type DomainLatencyHint = "realtime" | "balanced" | "deliberative";

export interface DomainCapability {
  id: string;
  title: string;
  description?: string;
  common: boolean;
  classHints?: Partial<Record<DifficultyTier, DomainLatencyHint>>;
  tags?: string[];
}

export interface WorkflowDomain {
  id: string;
  title: string;
  description?: string;
  capabilities: DomainCapability[];
  version: number;
  updatedAt: string;
}

/** 本地缓存文件形态（userData/awf/domains-cache.json）。 */
export interface DomainCatalogCache {
  fetchedAt: string;
  source: "builtin" | "fixture" | "awf";
  domains: WorkflowDomain[];
}

/** 能力 id：小写开头，允许点/下划线/连字符。 */
export const CAPABILITY_ID_RE = /^[a-z][a-z0-9_.-]{1,63}$/;

export function isValidCapabilityId(id: string): boolean {
  return CAPABILITY_ID_RE.test(id);
}

export function isValidDomainId(id: string): boolean {
  return /^[a-z][a-z0-9_-]{1,63}$/.test(id);
}

/** 内置 general 领域（五类常见能力，裸名）。 */
export function builtinGeneralDomain(nowIso = new Date().toISOString()): WorkflowDomain {
  const titles: Record<(typeof CAPABILITY_PRESETS)[number], string> = {
    coding: "编码",
    review: "评审",
    analysis: "分析",
    writing: "写作",
    general: "通用",
  };
  return {
    id: "general",
    title: "通用",
    description: "跨领域常见能力（裸名 id）。",
    version: 1,
    updatedAt: nowIso,
    capabilities: CAPABILITY_PRESETS.map((id) => ({
      id,
      title: titles[id],
      common: true,
      classHints: {
        easy: "realtime",
        standard: "balanced",
        hard: "deliberative",
      },
    })),
  };
}

/** 与 tests/fixtures/domain-software-dev.json 语义对齐的内置样例。 */
export function builtinSoftwareDevDomain(nowIso = "2026-10-11T00:00:00.000Z"): WorkflowDomain {
  return {
    id: "software-dev",
    title: "软件开发",
    description:
      "示例业务领域：编码、评审、分析与发布说明。能力 id 采用 domainSlug.capability。",
    version: 1,
    updatedAt: nowIso,
    capabilities: [
      {
        id: "software-dev.coding",
        title: "编码",
        description: "编写、修改源代码。",
        common: true,
        classHints: { easy: "realtime", standard: "balanced", hard: "deliberative" },
        tags: ["code", "edit"],
      },
      {
        id: "software-dev.review",
        title: "代码评审",
        description: "审查 diff / PR，给出问题与改进建议。",
        common: true,
        classHints: { easy: "realtime", standard: "balanced", hard: "deliberative" },
        tags: ["review"],
      },
      {
        id: "software-dev.analysis",
        title: "代码分析",
        description: "静态分析、调用链与依赖分析。",
        common: true,
        classHints: { easy: "realtime", standard: "balanced", hard: "deliberative" },
        tags: ["analysis"],
      },
      {
        id: "software-dev.release-notes",
        title: "发布说明",
        description: "根据变更集生成发布说明（领域自定义能力）。",
        common: false,
        classHints: { standard: "balanced", hard: "deliberative" },
        tags: ["docs"],
      },
    ],
  };
}

export function builtinDomainCatalog(nowIso?: string): WorkflowDomain[] {
  return [builtinGeneralDomain(nowIso), builtinSoftwareDevDomain()];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function normalizeClassHints(v: unknown): DomainCapability["classHints"] | undefined {
  const r = asRecord(v);
  if (!r) return undefined;
  const out: NonNullable<DomainCapability["classHints"]> = {};
  for (const tier of ["easy", "standard", "hard"] as const) {
    const h = r[tier];
    if (h === "realtime" || h === "balanced" || h === "deliberative") out[tier] = h;
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalizeDomainCapability(v: unknown): DomainCapability | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const title = typeof r.title === "string" ? r.title.trim() : "";
  if (!isValidCapabilityId(id) || !title) return null;
  const description =
    typeof r.description === "string" && r.description.trim()
      ? r.description.trim()
      : undefined;
  const tags = Array.isArray(r.tags)
    ? r.tags
        .filter((t): t is string => typeof t === "string" && !!t.trim())
        .map((t) => t.trim())
        .slice(0, 20)
    : undefined;
  const classHints = normalizeClassHints(r.classHints);
  return {
    id,
    title,
    common: r.common === true,
    ...(description ? { description } : {}),
    ...(classHints ? { classHints } : {}),
    ...(tags?.length ? { tags } : {}),
  };
}

export function normalizeWorkflowDomain(v: unknown): WorkflowDomain | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const title = typeof r.title === "string" ? r.title.trim() : "";
  if (!isValidDomainId(id) || !title) return null;
  const capsRaw = Array.isArray(r.capabilities) ? r.capabilities : [];
  const capabilities: DomainCapability[] = [];
  const seen = new Set<string>();
  for (const c of capsRaw) {
    const cap = normalizeDomainCapability(c);
    if (!cap || seen.has(cap.id)) continue;
    seen.add(cap.id);
    capabilities.push(cap);
  }
  if (capabilities.length === 0) return null;
  const version =
    typeof r.version === "number" && Number.isFinite(r.version) && r.version > 0
      ? Math.round(r.version)
      : 1;
  const updatedAt =
    typeof r.updatedAt === "string" && r.updatedAt.trim()
      ? r.updatedAt.trim()
      : new Date(0).toISOString();
  const description =
    typeof r.description === "string" && r.description.trim()
      ? r.description.trim()
      : undefined;
  return {
    id,
    title,
    version,
    updatedAt,
    capabilities,
    ...(description ? { description } : {}),
  };
}

/** 解析单领域 JSON（如 fixture）。 */
export function parseDomainFixture(jsonText: string): WorkflowDomain | null {
  try {
    return normalizeWorkflowDomain(JSON.parse(jsonText) as unknown);
  } catch {
    return null;
  }
}

export function normalizeDomainCatalogCache(v: unknown): DomainCatalogCache | null {
  const r = asRecord(v);
  if (!r) return null;
  const fetchedAt =
    typeof r.fetchedAt === "string" && r.fetchedAt.trim() ? r.fetchedAt.trim() : "";
  const source = r.source;
  if (!fetchedAt) return null;
  if (source !== "builtin" && source !== "fixture" && source !== "awf") return null;
  const domainsRaw = Array.isArray(r.domains) ? r.domains : [];
  const domains: WorkflowDomain[] = [];
  const seen = new Set<string>();
  for (const d of domainsRaw) {
    const dom = normalizeWorkflowDomain(d);
    if (!dom || seen.has(dom.id)) continue;
    seen.add(dom.id);
    domains.push(dom);
  }
  if (domains.length === 0) return null;
  return { fetchedAt, source, domains };
}

/** 离线目录：内置种子；可选合并 fixture 领域（同 id 以 fixture 覆盖）。 */
export function buildOfflineDomainCatalog(opts?: {
  fixture?: WorkflowDomain | null;
  nowIso?: string;
}): DomainCatalogCache {
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  const map = new Map<string, WorkflowDomain>();
  for (const d of builtinDomainCatalog(nowIso)) map.set(d.id, d);
  if (opts?.fixture) map.set(opts.fixture.id, opts.fixture);
  return {
    fetchedAt: nowIso,
    source: opts?.fixture ? "fixture" : "builtin",
    domains: [...map.values()],
  };
}

export function findDomain(
  cache: DomainCatalogCache,
  domainId: string,
): WorkflowDomain | undefined {
  return cache.domains.find((d) => d.id === domainId);
}

export function listCapabilities(
  cache: DomainCatalogCache,
  domainId?: string,
): DomainCapability[] {
  const domains = domainId
    ? cache.domains.filter((d) => d.id === domainId)
    : cache.domains;
  const out: DomainCapability[] = [];
  const seen = new Set<string>();
  for (const d of domains) {
    for (const c of d.capabilities) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}

/** AWF GET /api/domains/export | /api/capability-catalog 响应归一化。 */
export function normalizeAwfDomainExport(v: unknown): WorkflowDomain[] | null {
  if (Array.isArray(v)) {
    const domains: WorkflowDomain[] = [];
    const seen = new Set<string>();
    for (const item of v) {
      const dom = normalizeWorkflowDomain(item);
      if (!dom || seen.has(dom.id)) continue;
      seen.add(dom.id);
      domains.push(dom);
    }
    return domains.length ? domains : null;
  }
  const r = asRecord(v);
  if (!r) return null;
  const raw = Array.isArray(r.domains) ? r.domains : null;
  if (!raw) return null;
  return normalizeAwfDomainExport(raw);
}

export function domainCatalogFromAwfExport(
  v: unknown,
  nowIso = new Date().toISOString(),
): DomainCatalogCache | null {
  const domains = normalizeAwfDomainExport(v);
  if (!domains) return null;
  return { fetchedAt: nowIso, source: "awf", domains };
}

/** UI 下拉：领域内能力；无目录时回落 CAPABILITY_PRESETS。 */
export function capabilitySelectOptions(
  cache: DomainCatalogCache | null | undefined,
  domainId?: string,
): Array<{ id: string; title: string; domainId?: string }> {
  if (cache) {
    const caps = listCapabilities(cache, domainId || undefined);
    if (caps.length > 0) {
      const domainOf = new Map<string, string>();
      for (const d of cache.domains) {
        for (const c of d.capabilities) {
          if (!domainOf.has(c.id)) domainOf.set(c.id, d.id);
        }
      }
      return caps.map((c) => ({
        id: c.id,
        title: c.title,
        domainId: domainOf.get(c.id),
      }));
    }
  }
  return CAPABILITY_PRESETS.map((id) => ({ id, title: id, domainId: "general" }));
}
