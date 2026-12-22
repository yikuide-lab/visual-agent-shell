/**
 * 能力工具目录 —— 工作流设计器左侧「能力工具」页签的统一数据模型。
 *
 * 一句话：把「可拖进流程图的東西」收敛成一种条目（模型 / MCP / 技能 / 工具 /
 * 通知 / 知识 / 子工作流 / 代理），供搜索、领域与分类导航、拖放适配共用。
 *
 * 本文件只做**纯数据**：不读磁盘、不碰 IPC。主进程负责采集 sources
 * （providers / MCP / skills / 资源清单），渲染端只渲染 snapshot。
 * 这样目录口径只有一处，避免主/渲染各拼一份。
 *
 * 注意：模型条目的 `domainIds` 来自模型能力标签（`inferDomainFromCapability`），
 * 不是路由主键；路由主键仍是 domain×difficulty×role（见 workflow-settings）。
 */
import { inferDomainFromCapability } from "./workflow-settings";
import type { ResourceDescriptor } from "./resource-registry";

export const CAPABILITY_TOOL_KINDS = [
  "model",
  "mcp",
  "skill",
  "tool",
  "knowledge",
  "workflow",
  "agent",
] as const;
export type CapabilityToolKind = (typeof CAPABILITY_TOOL_KINDS)[number];

export type CapabilityToolAvailability = "ready" | "needs-config" | "disabled";

export type CapabilityToolOrigin = "builtin" | "user" | "plugin" | "remote";

export type CapabilityToolUnavailableReason =
  | "provider-disabled"
  | "model-disabled"
  | "missing-key"
  | "server-disabled"
  | "skill-disabled"
  | "not-configured"
  | "empty-group";

export interface CapabilityToolOperation {
  name: string;
  summary?: string;
  risk?: "read" | "write";
}

export interface CapabilityToolEntry {
  /** 稳定 id：model=provider/model（或 group:<id>）；resource=URI；skill=目录路径。 */
  id: string;
  kind: CapabilityToolKind;
  title: string;
  summary?: string;
  /** 领域导航；非模型条目缺省 general。 */
  domainIds: string[];
  /** 分类导航（模型 / 连接器 / 技能 / 工具 / 通知 / 知识 / 工作流 / 代理）。 */
  category: string;
  tags: string[];
  uri?: string;
  modelRoute?: string;
  availability: CapabilityToolAvailability;
  reason?: CapabilityToolUnavailableReason;
  origin?: CapabilityToolOrigin;
  operations?: CapabilityToolOperation[];
  /** 展示用附加信息（provider 名 / MCP 传输 / 技能来源等）。 */
  meta?: Record<string, string>;
}

export interface CapabilityToolFacet {
  id: string;
  title: string;
  count: number;
}

export interface CapabilityToolCatalogSnapshot {
  generatedAt: string;
  entries: CapabilityToolEntry[];
  categories: CapabilityToolFacet[];
  domains: CapabilityToolFacet[];
}

export interface CapabilityToolModelSource {
  providerId: string;
  providerName: string;
  modelId: string;
  route: string;
  /** provider.enabled */
  providerEnabled: boolean;
  /** 模型自身 enabled */
  modelEnabled: boolean;
  /** 套餐是否有可用 Key（含池） */
  hasKey: boolean;
  capabilities: string[];
  cls?: string;
}

export interface CapabilityToolRouteGroupSource {
  id: string;
  label?: string;
  candidates: string[];
  enabled: boolean;
}

export interface CapabilityToolMcpSource {
  name: string;
  enabled: boolean;
  type: "stdio" | "remote";
  origin: "builtin" | "user" | "plugin";
  summary?: string;
}

export interface CapabilityToolSkillSource {
  id: string;
  name: string;
  description?: string;
  root: string;
  source: "default" | "extra" | "project" | "plugin";
  enabled: boolean;
}

/** 静态工具（web.search / report.render / notify.* / knowledge）。 */
export interface CapabilityToolStaticSource {
  id: string;
  /** 显式 kind（缺省按 category 推断）；子工作流用 "workflow"。 */
  kind?: CapabilityToolKind;
  title: string;
  summary?: string;
  category: string;
  domainIds?: string[];
  tags?: string[];
  uri?: string;
  operations?: CapabilityToolOperation[];
  availability?: CapabilityToolAvailability;
  reason?: CapabilityToolUnavailableReason;
  origin?: CapabilityToolOrigin;
  meta?: Record<string, string>;
}

export interface CapabilityToolDomainSource {
  id: string;
  title: string;
}

export interface CapabilityToolCatalogInput {
  now?: string;
  models?: readonly CapabilityToolModelSource[];
  routeGroups?: readonly CapabilityToolRouteGroupSource[];
  mcpServers?: readonly CapabilityToolMcpSource[];
  skills?: readonly CapabilityToolSkillSource[];
  tools?: readonly CapabilityToolStaticSource[];
  /** 已发现的远端/本地资源（resource-registry 口径）。 */
  resources?: readonly ResourceDescriptor[];
  domains?: readonly CapabilityToolDomainSource[];
}

export const CAPABILITY_TOOL_CATEGORIES = [
  "模型",
  "连接器",
  "技能",
  "工具",
  "通知",
  "知识",
  "工作流",
  "代理",
] as const;

const CATEGORY_RANK = new Map<string, number>(
  CAPABILITY_TOOL_CATEGORIES.map((c, i) => [c, i * 10]),
);

const KIND_CATEGORY: Record<CapabilityToolKind, string> = {
  model: "模型",
  mcp: "连接器",
  skill: "技能",
  tool: "工具",
  knowledge: "知识",
  workflow: "工作流",
  agent: "代理",
};

const KIND_LABEL: Record<CapabilityToolKind, string> = {
  model: "模型",
  mcp: "MCP",
  skill: "技能",
  tool: "工具",
  knowledge: "知识",
  workflow: "工作流",
  agent: "代理",
};

const KIND_PREFIX: Record<string, CapabilityToolKind> = {
  tool: "tool",
  mcp: "mcp",
  workflow: "workflow",
  agent: "agent",
  skill: "skill",
};

function uniq(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const v = raw.trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function domainIdsForCapabilities(capabilities: readonly string[]): string[] {
  const tags = capabilities.length > 0 ? capabilities : ["general"];
  return uniq(tags.map((cap) => inferDomainFromCapability(cap)));
}

function modelAvailability(src: CapabilityToolModelSource): {
  availability: CapabilityToolAvailability;
  reason?: CapabilityToolUnavailableReason;
} {
  if (!src.providerEnabled) return { availability: "disabled", reason: "provider-disabled" };
  if (!src.modelEnabled) return { availability: "disabled", reason: "model-disabled" };
  if (!src.hasKey) return { availability: "needs-config", reason: "missing-key" };
  return { availability: "ready" };
}

function modelEntry(src: CapabilityToolModelSource): CapabilityToolEntry {
  const state = modelAvailability(src);
  return {
    id: src.route,
    kind: "model",
    title: `${src.providerName} / ${src.modelId}`,
    summary: src.cls ? `${src.modelId} · ${src.cls}` : src.modelId,
    domainIds: domainIdsForCapabilities(src.capabilities),
    category: "模型",
    tags: [...src.capabilities],
    modelRoute: src.route,
    availability: state.availability,
    ...(state.reason ? { reason: state.reason } : {}),
    origin: "user",
    meta: { provider: src.providerName, model: src.modelId },
  };
}

function routeGroupEntry(src: CapabilityToolRouteGroupSource): CapabilityToolEntry {
  const route = `group:${src.id}`;
  return {
    id: route,
    kind: "model",
    title: src.label?.trim() || `候选池 ${src.id}`,
    summary: src.candidates.length > 0 ? src.candidates.join(" · ") : "空候选池",
    domainIds: ["general"],
    category: "模型",
    tags: ["failover"],
    modelRoute: route,
    availability: !src.enabled ? "disabled" : src.candidates.length > 0 ? "ready" : "needs-config",
    ...(!src.enabled
      ? { reason: "provider-disabled" as const }
      : src.candidates.length === 0
        ? { reason: "empty-group" as const }
        : {}),
    origin: "user",
    meta: { group: src.id },
  };
}

function mcpEntry(src: CapabilityToolMcpSource): CapabilityToolEntry {
  return {
    id: `mcp://local/${src.name}`,
    kind: "mcp",
    title: src.name,
    summary: src.summary || (src.type === "remote" ? "远端 MCP" : "本机 MCP"),
    domainIds: ["general"],
    category: "连接器",
    tags: [src.type, src.origin],
    uri: `mcp://local/${src.name}`,
    availability: src.enabled ? "ready" : "disabled",
    ...(src.enabled ? {} : { reason: "server-disabled" as const }),
    origin: src.origin,
    meta: { type: src.type },
  };
}

function skillEntry(src: CapabilityToolSkillSource): CapabilityToolEntry {
  const sourceLabel: Record<CapabilityToolSkillSource["source"], string> = {
    default: "用户目录",
    extra: "额外根",
    project: "项目",
    plugin: "插件",
  };
  return {
    id: src.id,
    kind: "skill",
    title: src.name,
    summary: src.description || src.id,
    domainIds: ["general"],
    category: "技能",
    tags: [src.source],
    availability: src.enabled ? "ready" : "disabled",
    ...(src.enabled ? {} : { reason: "skill-disabled" as const }),
    origin: src.source === "plugin" ? "plugin" : src.source === "project" ? "user" : "user",
    meta: { source: sourceLabel[src.source], path: src.id },
  };
}

function descriptorKind(kind: ResourceDescriptor["kind"]): CapabilityToolKind {
  return KIND_PREFIX[kind] ?? "tool";
}

function descriptorEntry(d: ResourceDescriptor): CapabilityToolEntry {
  const kind = descriptorKind(d.kind);
  return {
    id: d.uri,
    kind,
    title: d.title?.trim() || d.path,
    summary: d.summary || d.uri,
    domainIds: ["general"],
    category: KIND_CATEGORY[kind],
    tags: [d.distance, kind],
    uri: d.uri,
    availability: "ready",
    origin: d.distance === "remote" ? "remote" : "builtin",
    ...(d.operations?.length
      ? { operations: d.operations.map((o) => ({ name: o.name, summary: o.summary, risk: o.risk })) }
      : {}),
    meta: { authority: d.authority },
  };
}

function staticEntry(src: CapabilityToolStaticSource): CapabilityToolEntry {
  return {
    id: src.id,
    kind:
      src.kind ??
      (src.category === "通知" ? "tool" : src.category === "知识" ? "knowledge" : "tool"),
    title: src.title,
    summary: src.summary,
    domainIds: src.domainIds?.length ? uniq(src.domainIds) : ["general"],
    category: src.category,
    tags: src.tags ? [...src.tags] : [],
    ...(src.uri ? { uri: src.uri } : {}),
    availability: src.availability ?? "ready",
    ...(src.reason ? { reason: src.reason } : {}),
    origin: src.origin ?? "builtin",
    ...(src.operations?.length ? { operations: src.operations.map((o) => ({ ...o })) } : {}),
    ...(src.meta ? { meta: { ...src.meta } } : {}),
  };
}

function compareEntries(a: CapabilityToolEntry, b: CapabilityToolEntry): number {
  const rank = (e: CapabilityToolEntry): number =>
    (CATEGORY_RANK.get(e.category) ?? 999) +
    (e.availability === "ready" ? 0 : e.availability === "needs-config" ? 1 : 2);
  const diff = rank(a) - rank(b);
  if (diff !== 0) return diff;
  return a.title.localeCompare(b.title, "zh-Hans-CN");
}

/** 合并 sources → 去重、排序、统计 facets。同 id 先到先得（模型 → 候选池 → MCP → 技能 → 工具 → 资源）。 */
export function buildCapabilityToolCatalog(
  input: CapabilityToolCatalogInput = {},
): CapabilityToolCatalogSnapshot {
  const byId = new Map<string, CapabilityToolEntry>();
  const put = (entry: CapabilityToolEntry): void => {
    if (!entry.id.trim()) return;
    if (byId.has(entry.id)) return;
    byId.set(entry.id, entry);
  };

  for (const m of input.models ?? []) put(modelEntry(m));
  for (const g of input.routeGroups ?? []) put(routeGroupEntry(g));
  for (const m of input.mcpServers ?? []) put(mcpEntry(m));
  for (const s of input.skills ?? []) put(skillEntry(s));
  for (const t of input.tools ?? []) put(staticEntry(t));
  for (const r of input.resources ?? []) put(descriptorEntry(r));

  const entries = [...byId.values()].sort(compareEntries);

  const categoryCount = new Map<string, number>();
  const domainCount = new Map<string, number>();
  for (const e of entries) {
    categoryCount.set(e.category, (categoryCount.get(e.category) ?? 0) + 1);
    for (const d of e.domainIds) domainCount.set(d, (domainCount.get(d) ?? 0) + 1);
  }

  const categoryOrder = (id: string): number => CATEGORY_RANK.get(id) ?? 999;
  const categories = [...categoryCount.entries()]
    .map(([id, count]) => ({ id, title: id, count }))
    .sort((a, b) => categoryOrder(a.id) - categoryOrder(b.id));

  const knownDomains = input.domains ?? [];
  const domainTitle = new Map(knownDomains.map((d) => [d.id, d.title]));
  if (!domainTitle.has("general")) domainTitle.set("general", "通用");
  const domains = [...domainCount.entries()]
    .map(([id, count]) => ({ id, title: domainTitle.get(id) ?? id, count }))
    .sort((a, b) => {
      if (a.id === "general") return -1;
      if (b.id === "general") return 1;
      return a.title.localeCompare(b.title, "zh-Hans-CN");
    });

  return {
    generatedAt: input.now ?? new Date().toISOString(),
    entries,
    categories,
    domains,
  };
}

export interface CapabilityToolFilter {
  /** 对 title / summary / tags / id / uri 做不区分大小写子串匹配。 */
  text?: string;
  /** 领域 id；general 条目在非 general 领域下也可见（工具多为跨领域）。 */
  domainId?: string;
  /** "available" = 只显示 ready（含需配置但可用？这里仅 ready）。 */
  availability?: "all" | "ready" | "usable";
  kinds?: readonly CapabilityToolKind[];
}

function matchesText(entry: CapabilityToolEntry, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    entry.title,
    entry.summary ?? "",
    entry.id,
    entry.uri ?? "",
    entry.modelRoute ?? "",
    ...entry.tags,
    ...(entry.operations?.map((o) => `${o.name} ${o.summary ?? ""}`) ?? []),
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

export function filterCapabilityTools(
  entries: readonly CapabilityToolEntry[],
  filter: CapabilityToolFilter = {},
): CapabilityToolEntry[] {
  return entries.filter((e) => {
    if (filter.kinds?.length && !filter.kinds.includes(e.kind)) return false;
    if (filter.domainId) {
      const domain = filter.domainId.trim();
      if (domain && domain !== "all") {
        if (!e.domainIds.includes(domain) && !e.domainIds.includes("general")) return false;
      }
    }
    if (filter.availability === "ready" && e.availability !== "ready") return false;
    if (filter.availability === "usable" && e.availability === "disabled") return false;
    return matchesText(e, filter.text ?? "");
  });
}

export interface CapabilityToolGroup {
  category: string;
  entries: CapabilityToolEntry[];
}

/** 按分类稳定分组；空组不返回。 */
export function groupCapabilityTools(
  entries: readonly CapabilityToolEntry[],
): CapabilityToolGroup[] {
  const map = new Map<string, CapabilityToolEntry[]>();
  for (const e of entries) {
    const list = map.get(e.category) ?? [];
    list.push(e);
    map.set(e.category, list);
  }
  return [...map.entries()]
    .sort(
      (a, b) => (CATEGORY_RANK.get(a[0]) ?? 999) - (CATEGORY_RANK.get(b[0]) ?? 999),
    )
    .map(([category, list]) => ({
      category,
      entries: list.sort(compareEntries),
    }));
}

export function capabilityToolKindLabel(kind: CapabilityToolKind): string {
  return KIND_LABEL[kind];
}

/**
 * 拖放载荷（dataTransfer 用）。
 * 必须是**完整条目**：落点判定要 availability / tags / domainIds / operations，
 * 只传 id+kind 会让适配判定拿到空字段，产生错误的「可放」结论。
 */
export type CapabilityToolDragPayload = CapabilityToolEntry;

export function toDragPayload(entry: CapabilityToolEntry): CapabilityToolDragPayload {
  return {
    ...entry,
    domainIds: [...entry.domainIds],
    tags: [...entry.tags],
    ...(entry.operations
      ? { operations: entry.operations.map((o) => ({ ...o })) }
      : {}),
    ...(entry.meta ? { meta: { ...entry.meta } } : {}),
  };
}

export const CAPABILITY_TOOL_DND_TYPE = "application/vas-capability-tool";
