/**
 * 免费模型搜索（壳内纯函数）：从 settings.providers 扫描免费候选、
 * 写回 priceTier=free、派生已标记列表。不另建平行注册表。
 *
 * 真相源：models[id].priceTier === "free"；优先级复用 usagePriority 1–5。
 */

import {
  findProviderTemplate,
  resolveModelClass,
  type ProviderEntry,
  type ProviderModelInfo,
  type ProviderPlan,
  type QuotaRule,
} from "./providers";

/** 扫描命中原因（可多选）。 */
export type FreeModelSeekReason = "marked" | "id-heuristic" | "plan-note";

export interface FreeModelCandidate {
  providerId: string;
  providerName: string;
  modelId: string;
  reasons: FreeModelSeekReason[];
  /** 由 plan.quota 格式化的短文本；无额度时为空串 */
  quotaSummary: string;
  /** plan.usageIntent.note，截断 ≤200 */
  quotaNote: string;
  /** 内置模板的 apiKeyManagementUrl；自定义可空 */
  docUrl?: string;
  /** 当前模型 usagePriority（1–5）；缺省中性 */
  usagePriority?: number;
  /** 是否已显式标记 priceTier=free */
  alreadyMarked: boolean;
}

export interface FreeModelListItem {
  providerId: string;
  providerName: string;
  modelId: string;
  quotaSummary: string;
  quotaNote: string;
  docUrl?: string;
  usagePriority?: number;
}

const FREE_ID_TOKENS = new Set(["free", "gratis", "trial"]);
const PLAN_NOTE_RE = /免费|free tier|free plan|0\s*元/i;
const QUOTA_NOTE_MAX = 200;

function normalizeModelId(modelId: string): string {
  return modelId.trim().toLowerCase().replace(/^.*\//, "");
}

/** 词元切分（与 providers.modelTokens 同思路，避免 minimax 被 mini 误伤）。 */
function modelTokens(modelId: string): string[] {
  return normalizeModelId(modelId).split(/[^a-z0-9]+/).filter(Boolean);
}

function idLooksFree(modelId: string): boolean {
  const tokens = modelTokens(modelId);
  if (tokens.some((t) => FREE_ID_TOKENS.has(t))) return true;
  // 中文 id 少见：整串包含（normalize 不剥汉字）
  const raw = normalizeModelId(modelId);
  return raw.includes("免费") || raw.includes("试用");
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`;
  return String(n);
}

const QUOTA_KIND_LABEL: Record<QuotaRule["kind"], string> = {
  weekly: "周度",
  monthly: "月度",
  rolling5h: "滚动5h",
  lifetime: "长期/充值",
};

/** 额度规则 → 短摘要（如「周度 1M · 月度 5M」）。 */
export function formatQuotaSummary(quota: QuotaRule[] | undefined): string {
  if (!quota?.length) return "";
  return quota
    .map((q) => `${QUOTA_KIND_LABEL[q.kind] ?? q.kind} ${fmtTokens(q.limitTokens)}`)
    .join(" · ");
}

function truncateNote(note: string | undefined): string {
  if (!note) return "";
  const s = note.trim();
  if (s.length <= QUOTA_NOTE_MAX) return s;
  return `${s.slice(0, QUOTA_NOTE_MAX)}…`;
}

function planNoteLooksFree(plan: ProviderPlan | undefined): boolean {
  const note = plan?.usageIntent?.note;
  if (!note) return false;
  return PLAN_NOTE_RE.test(note);
}

function docUrlFor(entry: ProviderEntry): string | undefined {
  const tid = entry.templateId;
  if (!tid) return undefined;
  return findProviderTemplate(tid)?.apiKeyManagementUrl;
}

function candidateExtras(entry: ProviderEntry, info: ProviderModelInfo | undefined) {
  return {
    quotaSummary: formatQuotaSummary(entry.plan?.quota),
    quotaNote: truncateNote(entry.plan?.usageIntent?.note),
    docUrl: docUrlFor(entry),
    usagePriority: info?.usagePriority,
    alreadyMarked: info?.priceTier === "free",
  };
}

/**
 * 扫描已启用 providers 的免费候选（并集去重）。
 * 不写盘；标记须用户点「应用」。
 */
export function scanFreeModels(
  providers: Record<string, ProviderEntry>,
): FreeModelCandidate[] {
  const map = new Map<string, FreeModelCandidate>();

  const upsert = (
    entry: ProviderEntry,
    modelId: string,
    reason: FreeModelSeekReason,
  ): void => {
    const key = `${entry.id}\0${modelId}`;
    const info = entry.models?.[modelId];
    const existing = map.get(key);
    if (existing) {
      if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
      return;
    }
    map.set(key, {
      providerId: entry.id,
      providerName: entry.name,
      modelId,
      reasons: [reason],
      ...candidateExtras(entry, info),
    });
  };

  for (const entry of Object.values(providers)) {
    if (!entry?.enabled) continue;
    const models = entry.models ?? {};
    const modelIds = Object.keys(models);
    if (modelIds.length === 0) continue;

    const planFree = planNoteLooksFree(entry.plan);

    for (const modelId of modelIds) {
      const info = models[modelId];
      if (info?.enabled === false) continue;
      const resolved = resolveModelClass(modelId, info);
      if (info?.priceTier === "free" || resolved.priceTier === "free") {
        upsert(entry, modelId, "marked");
      }
      if (idLooksFree(modelId)) {
        upsert(entry, modelId, "id-heuristic");
      }
      if (planFree) {
        upsert(entry, modelId, "plan-note");
      }
    }
  }

  return [...map.values()].sort((a, b) =>
    a.providerName.localeCompare(b.providerName) || a.modelId.localeCompare(b.modelId),
  );
}

/**
 * 将确认项写回 priceTier=free（保留 usagePriority / cls 等）。
 * 幂等；未知 provider/model 跳过。
 */
export function applyFreeMarks(
  providers: Record<string, ProviderEntry>,
  marks: ReadonlyArray<{ providerId: string; modelId: string }>,
): Record<string, ProviderEntry> {
  if (marks.length === 0) return providers;
  let next = providers;
  let mutated = false;

  for (const { providerId, modelId } of marks) {
    const entry = next[providerId];
    if (!entry) continue;
    const info = entry.models?.[modelId];
    if (info === undefined) continue;
    if (info.priceTier === "free") continue;
    if (!mutated) {
      next = { ...providers };
      mutated = true;
    }
    const cur = next[providerId]!;
    const models = { ...cur.models };
    models[modelId] = { ...models[modelId], priceTier: "free" };
    next[providerId] = {
      ...cur,
      models,
      ...(cur.source === "builtin" ? { builtinModified: true } : {}),
    };
  }
  return next;
}

/**
 * 取消免费标记：删除 priceTier 字段（回落前缀表 / 默认）。
 */
export function clearFreeMark(
  providers: Record<string, ProviderEntry>,
  providerId: string,
  modelId: string,
): Record<string, ProviderEntry> {
  const entry = providers[providerId];
  if (!entry?.models?.[modelId]) return providers;
  const info = entry.models[modelId];
  if (info.priceTier === undefined) return providers;
  const nextInfo: ProviderModelInfo = { ...info };
  delete nextInfo.priceTier;
  return {
    ...providers,
    [providerId]: {
      ...entry,
      models: { ...entry.models, [modelId]: nextInfo },
      ...(entry.source === "builtin" ? { builtinModified: true } : {}),
    },
  };
}

/**
 * 派生已标记免费列表：仅 enabled provider + 显式 priceTier === "free"。
 */
export function listFreeModels(
  providers: Record<string, ProviderEntry>,
): FreeModelListItem[] {
  const out: FreeModelListItem[] = [];
  for (const entry of Object.values(providers)) {
    if (!entry?.enabled) continue;
    for (const [modelId, info] of Object.entries(entry.models ?? {})) {
      if (info?.enabled === false) continue;
      if (info?.priceTier !== "free") continue;
      out.push({
        providerId: entry.id,
        providerName: entry.name,
        modelId,
        quotaSummary: formatQuotaSummary(entry.plan?.quota),
        quotaNote: truncateNote(entry.plan?.usageIntent?.note),
        docUrl: docUrlFor(entry),
        usagePriority: info.usagePriority,
      });
    }
  }
  return out.sort((a, b) =>
    a.providerName.localeCompare(b.providerName) || a.modelId.localeCompare(b.modelId),
  );
}

/**
 * 更新某模型 usagePriority（1–5；undefined/非法 = 清除为中性）。
 */
export function setModelUsagePriority(
  providers: Record<string, ProviderEntry>,
  providerId: string,
  modelId: string,
  priority: number | undefined,
): Record<string, ProviderEntry> {
  const entry = providers[providerId];
  if (!entry?.models?.[modelId]) return providers;
  const nextInfo: ProviderModelInfo = { ...entry.models[modelId] };
  if (typeof priority === "number" && priority >= 1 && priority <= 5) {
    nextInfo.usagePriority = Math.round(priority);
  } else {
    delete nextInfo.usagePriority;
  }
  return {
    ...providers,
    [providerId]: {
      ...entry,
      models: { ...entry.models, [modelId]: nextInfo },
      ...(entry.source === "builtin" ? { builtinModified: true } : {}),
    },
  };
}
