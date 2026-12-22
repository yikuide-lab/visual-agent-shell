/**
 * VAS Agent 子代理：专业化角色（文案/开发/调研等），与人设个性正交。
 * 经对话（chat / agents）提案 JSON 写回 settings.vasAgent.subAgents。
 *
 * 历史线程：主进程可用 `sub:<id>` 键隔离讨论记录（见 main/vas-agent.ts）。
 */

import { isValidDomainId } from "./domain-catalog";

export type VasAgentSubAgent = {
  id: string;
  name: string;
  /** 角色职责 / 系统提示（注入讨论上下文） */
  rolePrompt: string;
  description?: string;
  /** 短角色标签，如「文案」「开发」 */
  role?: string;
  icon?: string;
  /** 首选模型路由 providerId/modelId */
  preferredModel?: string;
  /** 兼容提案字段；sanitize 后与 preferredModel 同步 */
  preferredModels?: string[];
  /** 能力/领域标签 */
  tags?: string[];
  /**
   * AWF 公共领域 id（slug，如 general / software-dev）。
   * 可选；缺省表示未分类。兼容提案字段 domainId。
   */
  domain?: string;
};

/** settings / 面板同义 */
export type VasSubAgent = VasAgentSubAgent;

export type VasSubAgentProposal = {
  subAgents: VasAgentSubAgent[];
  mode?: "merge" | "replace";
  /** 原始 JSON 项；apply 时可用已有子代理补全局部 patch */
  rawItems?: unknown[];
};

export type VasHistoryThread = {
  threadKey: string;
  mode: string;
  subAgentId?: string;
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
};

export type VasHistorySearchHit = {
  threadKey: string;
  mode: VasHistoryThread["mode"];
  subAgentId?: string;
  messageIndex: number;
  role: "user" | "assistant";
  snippet: string;
  content: string;
};

const NAME_MAX = 80;
const PROMPT_MAX = 8_000;
const DESC_MAX = 400;
const TAG_MAX = 40;
const TAGS_CAP = 12;
const SUBAGENTS_CAP = 32;
const ID_MAX = 80;
const ICON_MAX = 8;

export function newSubAgentId(): string {
  return `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeModelRoute(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const m = v.trim().slice(0, 200);
  return m.includes("/") ? m : undefined;
}

export function sanitizeVasAgentSubAgent(v: unknown): VasAgentSubAgent | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, ID_MAX)
      : newSubAgentId();
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, NAME_MAX) : "";
  const rolePrompt =
    typeof raw.rolePrompt === "string"
      ? raw.rolePrompt.trim().slice(0, PROMPT_MAX)
      : typeof raw.systemPrompt === "string"
        ? raw.systemPrompt.trim().slice(0, PROMPT_MAX)
        : "";
  if (!name || !rolePrompt) return null;
  const out: VasAgentSubAgent = { id, name, rolePrompt };
  if (typeof raw.description === "string" && raw.description.trim()) {
    out.description = raw.description.trim().slice(0, DESC_MAX);
  }
  if (typeof raw.role === "string" && raw.role.trim()) {
    out.role = raw.role.trim().slice(0, TAG_MAX);
  }
  if (typeof raw.icon === "string" && raw.icon.trim()) {
    out.icon = raw.icon.trim().slice(0, ICON_MAX);
  }
  const models: string[] = [];
  const seenM = new Set<string>();
  const pushModel = (m: string | undefined) => {
    if (!m || seenM.has(m)) return;
    seenM.add(m);
    models.push(m);
  };
  pushModel(sanitizeModelRoute(raw.preferredModel));
  if (Array.isArray(raw.preferredModels)) {
    for (const item of raw.preferredModels) {
      pushModel(sanitizeModelRoute(item));
      if (models.length >= 5) break;
    }
  }
  if (models.length) {
    out.preferredModel = models[0];
    out.preferredModels = models;
  }
  if (Array.isArray(raw.tags)) {
    const tags: string[] = [];
    const seen = new Set<string>();
    for (const t of raw.tags) {
      if (typeof t !== "string") continue;
      const s = t.trim().slice(0, TAG_MAX);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      tags.push(s);
      if (tags.length >= TAGS_CAP) break;
    }
    if (tags.length) out.tags = tags;
  }
  const domainRaw =
    typeof raw.domain === "string"
      ? raw.domain
      : typeof raw.domainId === "string"
        ? raw.domainId
        : "";
  const domain = domainRaw.trim().toLowerCase().slice(0, 64);
  if (domain && isValidDomainId(domain)) out.domain = domain;
  return out;
}

/** 未分类分组键（无 domain 或空）。 */
export const SUBAGENT_DOMAIN_UNGROUPED = "";

export type SubAgentDomainGroup = {
  domainId: string;
  agents: VasAgentSubAgent[];
};

/**
 * 按 domain 分组；catalogOrder 决定已知领域顺序，未知 id 紧随其后，未分类殿后。
 */
export function groupSubAgentsByDomain(
  agents: readonly VasAgentSubAgent[],
  catalogOrder?: readonly string[],
): SubAgentDomainGroup[] {
  const buckets = new Map<string, VasAgentSubAgent[]>();
  for (const a of agents) {
    const key = a.domain?.trim() || SUBAGENT_DOMAIN_UNGROUPED;
    const list = buckets.get(key);
    if (list) list.push(a);
    else buckets.set(key, [a]);
  }
  const out: SubAgentDomainGroup[] = [];
  const seen = new Set<string>();
  for (const id of catalogOrder ?? []) {
    const list = buckets.get(id);
    if (!list?.length) continue;
    out.push({ domainId: id, agents: list });
    seen.add(id);
  }
  const extras = [...buckets.keys()]
    .filter((k) => k !== SUBAGENT_DOMAIN_UNGROUPED && !seen.has(k))
    .sort();
  for (const id of extras) {
    out.push({ domainId: id, agents: buckets.get(id)! });
  }
  const ungrouped = buckets.get(SUBAGENT_DOMAIN_UNGROUPED);
  if (ungrouped?.length) {
    out.push({ domainId: SUBAGENT_DOMAIN_UNGROUPED, agents: ungrouped });
  }
  return out;
}

export function sanitizeVasAgentSubAgents(v: unknown): VasAgentSubAgent[] {
  if (!Array.isArray(v)) return [];
  const out: VasAgentSubAgent[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    const row = sanitizeVasAgentSubAgent(item);
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
    if (out.length >= SUBAGENTS_CAP) break;
  }
  return out;
}

export const sanitizeVasSubAgents = sanitizeVasAgentSubAgents;
export const sanitizeVasSubAgent = sanitizeVasAgentSubAgent;

/** 将原始提案项（含仅 id + 局部字段的 patch）补全并 sanitize。 */
export function coerceSubAgentProposalItems(
  existing: readonly VasAgentSubAgent[],
  rawItems: readonly unknown[],
): VasAgentSubAgent[] {
  const byId = new Map<string, VasAgentSubAgent>();
  for (const e of existing) byId.set(e.id, e);
  const out: VasAgentSubAgent[] = [];
  const seen = new Set<string>();
  for (const item of rawItems) {
    let row = sanitizeVasAgentSubAgent(item);
    if (!row && item && typeof item === "object" && !Array.isArray(item)) {
      const raw = item as Record<string, unknown>;
      const id = typeof raw.id === "string" ? raw.id.trim().slice(0, ID_MAX) : "";
      const base = id ? byId.get(id) : undefined;
      if (base) {
        row = sanitizeVasAgentSubAgent({ ...base, ...raw, id: base.id });
      }
    }
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
    if (out.length >= SUBAGENTS_CAP) break;
  }
  return out;
}

/** 从助手回复提取子代理提案。 */
export function extractSubAgentsProposalJson(reply: string): VasSubAgentProposal | null {
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced?.[1]?.trim() ?? "";
  const candidate = raw || reply;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const row = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const obj = row as Record<string, unknown>;
    if (!Array.isArray(obj.subAgents) || obj.subAgents.length === 0) return null;
    const list = sanitizeVasAgentSubAgents(obj.subAgents);
    const mode = obj.mode === "replace" ? "replace" : "merge";
    // 允许「仅 id + 局部字段」的更新提案：list 可能为空，由 apply 时用 existing 补全
    if (!list.length) {
      if (mode === "replace") return null;
      const hasPatchId = obj.subAgents.some(
        (it) =>
          !!it &&
          typeof it === "object" &&
          !Array.isArray(it) &&
          typeof (it as Record<string, unknown>).id === "string" &&
          String((it as Record<string, unknown>).id).trim().length > 0,
      );
      if (!hasPatchId) return null;
    }
    return { subAgents: list, mode, rawItems: obj.subAgents };
  } catch {
    return null;
  }
}

export const extractSubAgentProposalJson = extractSubAgentsProposalJson;

/** 用已有列表补全提案展示（局部 patch 也能在卡片里看到名称等）。 */
export function enrichSubAgentProposal(
  existing: readonly VasAgentSubAgent[],
  proposal: VasSubAgentProposal,
): VasSubAgentProposal {
  if (!proposal.rawItems?.length) return proposal;
  const filled = coerceSubAgentProposalItems(existing, proposal.rawItems);
  if (!filled.length) return proposal;
  return { ...proposal, subAgents: filled };
}

export type MergeSubAgentsMode = "merge" | "replace";

export function mergeSubAgentsProposal(
  existing: readonly VasAgentSubAgent[],
  proposal: readonly VasAgentSubAgent[],
  mode: MergeSubAgentsMode = "merge",
): VasAgentSubAgent[] {
  const clean = sanitizeVasAgentSubAgents([...proposal]);
  if (mode === "replace") return clean;
  const byId = new Map<string, VasAgentSubAgent>();
  const byName = new Map<string, string>();
  for (const e of existing) {
    byId.set(e.id, e);
    byName.set(e.name.toLowerCase(), e.id);
  }
  for (const p of clean) {
    const nameHit = byName.get(p.name.toLowerCase());
    if (byId.has(p.id)) {
      byId.set(p.id, { ...byId.get(p.id)!, ...p, id: p.id });
    } else if (nameHit) {
      byId.set(nameHit, { ...byId.get(nameHit)!, ...p, id: nameHit });
    } else {
      const id = /^sub-/.test(p.id) ? p.id : newSubAgentId();
      const entry = { ...p, id };
      byId.set(id, entry);
      byName.set(entry.name.toLowerCase(), id);
    }
  }
  return [...byId.values()].slice(0, SUBAGENTS_CAP);
}

/** 面板：确认写回提案（支持同 id 更新与局部 patch）。 */
export function applySubAgentProposal(
  existing: readonly VasAgentSubAgent[],
  proposal: VasSubAgentProposal,
): VasAgentSubAgent[] {
  const mode = proposal.mode ?? "merge";
  const items =
    proposal.rawItems?.length
      ? coerceSubAgentProposalItems(existing, proposal.rawItems)
      : proposal.subAgents;
  return mergeSubAgentsProposal(existing, items, mode);
}

/**
 * 面板编辑器：新增或按 id 整项覆盖单个子代理。
 * 用 sanitize 结果整行替换（不清空字段的 spread 合并），以便编辑器清空
 * tags/icon/preferredModel 等可选字段时从持久化对象中删除。
 */
export function upsertVasSubAgent(
  existing: readonly VasAgentSubAgent[],
  agent: unknown,
): VasAgentSubAgent[] {
  const clean = sanitizeVasAgentSubAgent(agent);
  if (!clean) return sanitizeVasAgentSubAgents([...existing]);
  const idx = existing.findIndex((a) => a.id === clean.id);
  if (idx >= 0) {
    const next = [...existing];
    next[idx] = clean;
    return sanitizeVasAgentSubAgents(next);
  }
  return sanitizeVasAgentSubAgents([...existing, clean]);
}

/** 按 id 删除；不存在则原样返回。 */
export function removeVasSubAgent(
  existing: readonly VasAgentSubAgent[],
  id: string,
): VasAgentSubAgent[] {
  const sid = typeof id === "string" ? id.trim() : "";
  if (!sid) return sanitizeVasAgentSubAgents([...existing]);
  return existing.filter((a) => a.id !== sid);
}

type ProviderModelInfo = {
  enabled?: boolean;
  priceTier?: string;
  capabilities?: string[];
  tags?: string[];
};

/**
 * settings.providers.*.models 真相是 Record<modelId, info>。
 * 禁止 `(models ?? []).filter`——Record 没有 filter，运行时会炸。
 * 顺带兼容误写成数组的旧/脏数据。
 */
export function listProviderModelEntries(
  models: unknown,
): Array<[string, ProviderModelInfo]> {
  if (models == null) return [];
  if (Array.isArray(models)) {
    const out: Array<[string, ProviderModelInfo]> = [];
    for (const item of models) {
      if (typeof item === "string" && item.trim()) {
        out.push([item.trim(), {}]);
        continue;
      }
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const id =
        typeof row.id === "string"
          ? row.id.trim()
          : typeof row.modelId === "string"
            ? row.modelId.trim()
            : "";
      if (!id) continue;
      out.push([id, row as ProviderModelInfo]);
    }
    return out;
  }
  if (typeof models !== "object") return [];
  return Object.entries(models as Record<string, ProviderModelInfo>).filter(
    (pair): pair is [string, ProviderModelInfo] =>
      typeof pair[0] === "string" && pair[0].length > 0,
  );
}

export function formatSubAgentsContext(input: {
  providers?: Record<
    string,
    {
      id?: string;
      enabled?: boolean;
      plan?: {
        usagePriority?: number;
        usageIntent?: {
          preferFor?: string[];
          avoidFor?: string[];
          note?: string;
          preferTiers?: string[];
        };
      };
      /** settings 真相：modelId → info（非数组） */
      models?: Record<string, ProviderModelInfo>;
    }
  >;
  modelRoutes?: Array<{ value: string; label?: string }>;
  subAgents?: readonly VasAgentSubAgent[];
  bindingsSummary?: string;
}): string {
  const lines = ["【本机子代理与模型偏置上下文】"];
  const existing = input.subAgents ?? [];
  lines.push(`已保存子代理=${existing.length}`);
  for (const a of existing.slice(0, 24)) {
    lines.push(
      `- ${a.id}「${a.name}」domain=${a.domain ?? "-"} model=${a.preferredModel ?? a.preferredModels?.[0] ?? "-"} tags=${(a.tags ?? []).join(",") || "-"} role=${a.role ?? "-"}`,
    );
  }
  if (input.bindingsSummary?.trim()) {
    lines.push(input.bindingsSummary.trim());
  }
  const providers = input.providers ?? {};
  for (const e of Object.values(providers)) {
    if (!e?.enabled) continue;
    const id = e.id ?? "?";
    const pri = e.plan?.usagePriority;
    const ui = e.plan?.usageIntent;
    lines.push(
      `套餐 ${id}: priority=${pri ?? "中性"} prefer=${(ui?.preferFor ?? []).join(",") || "-"} avoid=${(ui?.avoidFor ?? []).join(",") || "-"} tiers=${(ui?.preferTiers ?? []).join(",") || "-"} note=${ui?.note ?? "-"}`,
    );
    const modelEntries = listProviderModelEntries(e.models).filter(
      ([, info]) => info?.enabled !== false,
    );
    for (const [mid, info] of modelEntries.slice(0, 20)) {
      if (!mid) continue;
      const tags = info?.capabilities ?? info?.tags ?? [];
      lines.push(
        `  模型 ${id}/${mid}: priceTier=${info?.priceTier ?? "-"} tags=${tags.join(",") || "-"}`,
      );
    }
  }
  const routes = input.modelRoutes ?? [];
  if (routes.length) {
    lines.push("可用模型路由（截断）：");
    for (const r of routes.slice(0, 40)) {
      lines.push(`- ${r.value}${r.label && r.label !== r.value ? ` (${r.label})` : ""}`);
    }
  }
  lines.push(
    '可写回 JSON 形状: {"subAgents":[{"id":"sub-copy","name":"文案子代理","rolePrompt":"...","domain":"general","preferredModel":"provider/model","tags":["writing"]}],"mode":"merge"}',
  );
  lines.push(
    "更新已有子代理：复用相同 id，mode=merge；可只改部分字段（name/rolePrompt/domain/preferredModel/tags/icon/description/role）。",
  );
  return lines.join("\n");
}

/** 面板兼容：providers + routes（+ 可选已有子代理） */
export function formatSubAgentModelContext(
  providers: unknown,
  modelRoutes?: Array<{ value: string; label?: string }>,
  subAgents?: readonly VasAgentSubAgent[],
): string {
  return formatSubAgentsContext({
    providers: (providers ?? undefined) as Parameters<typeof formatSubAgentsContext>[0]["providers"],
    modelRoutes,
    subAgents,
  });
}

export function appendSubAgentToSystem(
  modeSystem: string,
  subAgent: VasAgentSubAgent | null | undefined,
): string {
  const prompt = subAgent?.rolePrompt?.trim();
  if (!prompt) return modeSystem;
  const name = subAgent?.name?.trim() || "子代理";
  return `${modeSystem}\n\n【子代理：${name}】\n${prompt}`;
}

export function resolveActiveSubAgent(
  list: readonly VasAgentSubAgent[] | undefined,
  activeId: string | undefined | null,
): VasAgentSubAgent | null {
  const id = typeof activeId === "string" ? activeId.trim() : "";
  if (!id || !list?.length) return null;
  return list.find((a) => a.id === id) ?? null;
}

export function searchVasHistoryThreads(
  threads: readonly VasHistoryThread[],
  query: string,
  limit = 40,
): VasHistorySearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: VasHistorySearchHit[] = [];
  for (const th of threads) {
    for (let i = 0; i < th.messages.length; i++) {
      const m = th.messages[i]!;
      if (m.role !== "user" && m.role !== "assistant") continue;
      const lower = m.content.toLowerCase();
      const at = lower.indexOf(q);
      if (at < 0) continue;
      const start = Math.max(0, at - 40);
      const end = Math.min(m.content.length, at + q.length + 80);
      const snippet =
        (start > 0 ? "…" : "") +
        m.content.slice(start, end) +
        (end < m.content.length ? "…" : "");
      hits.push({
        threadKey: th.threadKey,
        mode: th.mode,
        subAgentId: th.subAgentId,
        messageIndex: i,
        role: m.role,
        snippet,
        content: m.content,
      });
      if (hits.length >= limit) return hits;
    }
  }
  return hits;
}

/** 面板兼容别名 */
export function searchVasAgentHistory(
  threads: readonly VasHistoryThread[],
  query: string,
  limit = 40,
): VasHistorySearchHit[] {
  return searchVasHistoryThreads(threads, query, limit);
}

/** 搜索结果片段高亮（转义 HTML）。 */
export function highlightSearchMatch(snippet: string, query: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const safe = esc(snippet);
  const q = query.trim();
  if (!q) return safe;
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig");
  return safe.replace(re, (m) => `<mark>${m}</mark>`);
}
