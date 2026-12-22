/**
 * 工作流目录三件套（领域 / 难度 / 角色）+ AWF catalog export 归一化。
 * 绑定主键为 domain × difficulty × role；能力标签在模型侧，不在此目录主键内。
 */
import {
  CAPABILITY_PRESETS,
  inferDomainFromCapability,
  routeBindingKey,
  type DifficultyTier,
} from "./workflow-settings";
import {
  builtinDomainCatalog,
  isValidDomainId,
  normalizeWorkflowDomain,
  type WorkflowDomain,
} from "./domain-catalog";

export { inferDomainFromCapability, routeBindingKey };

/** 目录条目来源（合并后标注）。 */
export type CatalogEntrySource = "awf" | "local" | "builtin";

export interface CatalogDifficulty {
  id: string;
  title: string;
  /** 排序权重，越小越「简单」 */
  rank: number;
  description?: string;
  source?: CatalogEntrySource;
}

export interface CatalogRole {
  id: string;
  title: string;
  description?: string;
  /** 所属领域；空/缺省 = 跨领域 */
  domainIds?: string[];
  source?: CatalogEntrySource;
}

/** AWF GET /api/catalog/export 与本机合并后的快照。 */
export interface WorkflowCatalogSnapshot {
  fetchedAt: string;
  source: "builtin" | "fixture" | "awf" | "merged";
  version?: number;
  updatedAt?: string;
  domains: WorkflowDomain[];
  difficulties: CatalogDifficulty[];
  roles: CatalogRole[];
}

/** 本机自定义覆盖（userData/workflow/catalog-local.json）。 */
export interface WorkflowCatalogLocal {
  domains?: WorkflowDomain[];
  difficulties?: CatalogDifficulty[];
  roles?: CatalogRole[];
  updatedAt?: string;
}

export const CATALOG_ID_RE = /^[a-z][a-z0-9_.-]{1,63}$/;

export function isValidCatalogId(id: string): boolean {
  return CATALOG_ID_RE.test(id);
}

/** 内置难度三档（与历史 DifficultyTier 对齐）。 */
export function builtinDifficulties(): CatalogDifficulty[] {
  return [
    { id: "easy", title: "简单", rank: 10, description: "低延迟 / 轻量任务", source: "builtin" },
    { id: "standard", title: "标准", rank: 20, description: "默认档", source: "builtin" },
    { id: "hard", title: "困难", rank: 30, description: "深度思考 / 高成本", source: "builtin" },
  ];
}

/** 内置角色：由历史 CAPABILITY_PRESETS + software-dev 能力迁入。 */
export function builtinRoles(nowIso = new Date().toISOString()): CatalogRole[] {
  void nowIso;
  const titles: Record<(typeof CAPABILITY_PRESETS)[number], string> = {
    coding: "编码",
    review: "评审",
    analysis: "分析",
    writing: "写作",
    general: "通用",
  };
  const general: CatalogRole[] = CAPABILITY_PRESETS.map((id) => ({
    id,
    title: titles[id],
    domainIds: ["general"],
    source: "builtin" as const,
  }));
  const software: CatalogRole[] = [
    {
      id: "software-dev.coding",
      title: "编码",
      description: "编写、修改源代码。",
      domainIds: ["software-dev"],
      source: "builtin",
    },
    {
      id: "software-dev.review",
      title: "代码评审",
      description: "审查 diff / PR。",
      domainIds: ["software-dev"],
      source: "builtin",
    },
    {
      id: "software-dev.analysis",
      title: "代码分析",
      domainIds: ["software-dev"],
      source: "builtin",
    },
    {
      id: "software-dev.release-notes",
      title: "发布说明",
      domainIds: ["software-dev"],
      source: "builtin",
    },
  ];
  return [...general, ...software];
}

export function builtinCatalogSnapshot(nowIso = new Date().toISOString()): WorkflowCatalogSnapshot {
  return {
    fetchedAt: nowIso,
    source: "builtin",
    version: 1,
    updatedAt: nowIso,
    domains: builtinDomainCatalog(nowIso),
    difficulties: builtinDifficulties(),
    roles: builtinRoles(nowIso),
  };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export function normalizeCatalogDifficulty(v: unknown): CatalogDifficulty | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = typeof r.id === "string" ? r.id.trim().toLowerCase() : "";
  const title = typeof r.title === "string" ? r.title.trim() : "";
  if (!isValidCatalogId(id) || !title) return null;
  const rank =
    typeof r.rank === "number" && Number.isFinite(r.rank) ? Math.round(r.rank) : 50;
  const description =
    typeof r.description === "string" && r.description.trim()
      ? r.description.trim()
      : undefined;
  const source =
    r.source === "awf" || r.source === "local" || r.source === "builtin"
      ? r.source
      : undefined;
  return {
    id,
    title,
    rank,
    ...(description ? { description } : {}),
    ...(source ? { source } : {}),
  };
}

export function normalizeCatalogRole(v: unknown): CatalogRole | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = typeof r.id === "string" ? r.id.trim().toLowerCase() : "";
  const title = typeof r.title === "string" ? r.title.trim() : "";
  if (!isValidCatalogId(id) || !title) return null;
  const description =
    typeof r.description === "string" && r.description.trim()
      ? r.description.trim()
      : undefined;
  const domainIds = Array.isArray(r.domainIds)
    ? r.domainIds
        .filter((d): d is string => typeof d === "string" && isValidDomainId(d.trim()))
        .map((d) => d.trim().toLowerCase())
    : undefined;
  const source =
    r.source === "awf" || r.source === "local" || r.source === "builtin"
      ? r.source
      : undefined;
  return {
    id,
    title,
    ...(description ? { description } : {}),
    ...(domainIds?.length ? { domainIds } : {}),
    ...(source ? { source } : {}),
  };
}

/** 解析 AWF /api/catalog/export（或兼容仅含 domains 的旧 export）。 */
export function normalizeCatalogExport(
  v: unknown,
  nowIso = new Date().toISOString(),
): WorkflowCatalogSnapshot | null {
  const r = asRecord(v);
  const domainsRaw = Array.isArray(v)
    ? v
    : r && Array.isArray(r.domains)
      ? r.domains
      : null;
  if (!domainsRaw) return null;

  const domains: WorkflowDomain[] = [];
  const seenD = new Set<string>();
  for (const item of domainsRaw) {
    const dom = normalizeWorkflowDomain(item);
    if (!dom || seenD.has(dom.id)) continue;
    seenD.add(dom.id);
    domains.push(dom);
  }
  if (domains.length === 0) return null;

  const difficulties: CatalogDifficulty[] = [];
  const seenDiff = new Set<string>();
  const diffRaw = r && Array.isArray(r.difficulties) ? r.difficulties : [];
  for (const item of diffRaw) {
    const d = normalizeCatalogDifficulty(item);
    if (!d || seenDiff.has(d.id)) continue;
    seenDiff.add(d.id);
    difficulties.push({ ...d, source: d.source ?? "awf" });
  }
  if (difficulties.length === 0) {
    for (const d of builtinDifficulties()) {
      difficulties.push({ ...d, source: "builtin" });
    }
  }

  const roles: CatalogRole[] = [];
  const seenR = new Set<string>();
  const roleRaw = r && Array.isArray(r.roles) ? r.roles : [];
  for (const item of roleRaw) {
    const role = normalizeCatalogRole(item);
    if (!role || seenR.has(role.id)) continue;
    seenR.add(role.id);
    roles.push({ ...role, source: role.source ?? "awf" });
  }
  // 旧 export 无 roles：从领域 capabilities 派生角色
  if (roles.length === 0) {
    for (const dom of domains) {
      for (const cap of dom.capabilities) {
        if (seenR.has(cap.id)) continue;
        seenR.add(cap.id);
        roles.push({
          id: cap.id,
          title: cap.title,
          description: cap.description,
          domainIds: [dom.id],
          source: "awf",
        });
      }
    }
  }

  const version =
    r && typeof r.version === "number" && Number.isFinite(r.version)
      ? Math.round(r.version)
      : 1;
  const updatedAt =
    r && typeof r.updatedAt === "string" && r.updatedAt.trim()
      ? r.updatedAt.trim()
      : nowIso;

  return {
    fetchedAt: nowIso,
    source: r && Array.isArray(r.roles) ? "awf" : "awf",
    version,
    updatedAt,
    domains,
    difficulties: difficulties.sort((a, b) => a.rank - b.rank),
    roles,
  };
}

export function normalizeCatalogLocal(v: unknown): WorkflowCatalogLocal | null {
  const r = asRecord(v);
  if (!r) return null;
  const domains: WorkflowDomain[] = [];
  if (Array.isArray(r.domains)) {
    for (const d of r.domains) {
      const dom = normalizeWorkflowDomain(d);
      if (dom) domains.push(dom);
    }
  }
  const difficulties: CatalogDifficulty[] = [];
  if (Array.isArray(r.difficulties)) {
    for (const d of r.difficulties) {
      const diff = normalizeCatalogDifficulty(d);
      if (diff) difficulties.push({ ...diff, source: "local" });
    }
  }
  const roles: CatalogRole[] = [];
  if (Array.isArray(r.roles)) {
    for (const item of r.roles) {
      const role = normalizeCatalogRole(item);
      if (role) roles.push({ ...role, source: "local" });
    }
  }
  if (domains.length === 0 && difficulties.length === 0 && roles.length === 0) {
    return { domains: [], difficulties: [], roles: [] };
  }
  const updatedAt =
    typeof r.updatedAt === "string" && r.updatedAt.trim()
      ? r.updatedAt.trim()
      : undefined;
  return {
    domains,
    difficulties,
    roles,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

/**
 * 合并：builtin 底 → AWF/缓存 → 本地覆盖（同 id 本地胜）。
 */
export function mergeCatalog(
  remote: WorkflowCatalogSnapshot | null | undefined,
  local: WorkflowCatalogLocal | null | undefined,
  nowIso = new Date().toISOString(),
): WorkflowCatalogSnapshot {
  const base = remote ?? builtinCatalogSnapshot(nowIso);
  const domMap = new Map<string, WorkflowDomain>();
  for (const d of base.domains) domMap.set(d.id, d);
  for (const d of local?.domains ?? []) domMap.set(d.id, d);

  const diffMap = new Map<string, CatalogDifficulty>();
  for (const d of base.difficulties) diffMap.set(d.id, d);
  for (const d of local?.difficulties ?? []) {
    diffMap.set(d.id, { ...d, source: "local" });
  }

  const roleMap = new Map<string, CatalogRole>();
  for (const r of base.roles) roleMap.set(r.id, r);
  for (const r of local?.roles ?? []) {
    roleMap.set(r.id, { ...r, source: "local" });
  }

  const hasLocal =
    (local?.domains?.length ?? 0) +
      (local?.difficulties?.length ?? 0) +
      (local?.roles?.length ?? 0) >
    0;

  return {
    fetchedAt: base.fetchedAt || nowIso,
    source: hasLocal ? "merged" : base.source,
    version: base.version,
    updatedAt: local?.updatedAt ?? base.updatedAt ?? nowIso,
    domains: [...domMap.values()],
    difficulties: [...diffMap.values()].sort((a, b) => a.rank - b.rank),
    roles: [...roleMap.values()],
  };
}

export function defaultDifficultyId(
  difficulties: readonly CatalogDifficulty[],
): string {
  const std = difficulties.find((d) => d.id === "standard");
  if (std) return std.id;
  return difficulties[0]?.id ?? "standard";
}

/** 历史 DifficultyTier 守卫（引擎过渡仍可能收到三档）。 */
export function asDifficultyTier(id: string | undefined): DifficultyTier {
  return id === "easy" || id === "hard" ? id : "standard";
}

export function rolesForDomain(
  catalog: WorkflowCatalogSnapshot,
  domainId: string,
): CatalogRole[] {
  const want = domainId.trim().toLowerCase();
  return catalog.roles.filter(
    (r) => !r.domainIds?.length || r.domainIds.includes(want),
  );
}

/**
 * 按工作流级 domain（+ 可选步骤 domain）过滤可选角色。
 * - 缺省 / mixed → 全部角色；若步骤另有 domain，再按步骤过滤
 * - 单领域 → rolesForDomain(工作流域)；步骤 domain 忽略（继承工作流）
 */
export function rolesForWorkflow(
  catalog: WorkflowCatalogSnapshot,
  workflowDomain: string | undefined,
  stepDomain?: string,
): CatalogRole[] {
  const wf = workflowDomain?.trim().toLowerCase();
  if (wf && wf !== "mixed" && isValidDomainId(wf)) {
    return rolesForDomain(catalog, wf);
  }
  const step = stepDomain?.trim().toLowerCase();
  if (step && isValidDomainId(step)) {
    return rolesForDomain(catalog, step);
  }
  return [...catalog.roles];
}
