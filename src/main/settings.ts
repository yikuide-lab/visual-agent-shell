import fs from "node:fs";
import path from "node:path";
import type { EffortLevel, KernelId } from "../shared/protocol";
import { KERNEL_DESCRIPTORS, isKnownKernelId } from "../shared/kernels";
import { hasUsableProvider, isRemovedKernelId } from "../shared/default-kernel";
import type {
  KnowledgeEmbeddingSettings,
  KnowledgeSettingsSlice,
  KnowledgeTeamPackSettings,
} from "../shared/knowledge";
import { isSafeNotifierUrl } from "../shared/settings";
import { sanitizePermissionAllowRules } from "../shared/permission-policy";
import type {
  AwfSettings,
  CustomKernelEntry,
  KernelSettings,
  McpServer,
  NetworkProxySettings,
  NotifierEntry,
  NotifierPayloadPreset,
  NotifierSettings,
  PluginsSettings,
  RecentProject,
  SessionBudget,
  SessionCaps,
  TokenBudget,
  Settings,
  SkillsSettings,
  VasAgentSettings,
} from "../shared/settings";
import {
  clipProviderApiKeyField,
  isProviderKind,
  migrateLegacyProviders,
  normalizeProviderApiKeys,
  type PriceTier,
  type ProviderEntry,
  type ProviderModelInfo,
  type ProviderPlan,
} from "../shared/providers";
import { isDesignCostBias, sanitizeModelTokenPricing } from "../shared/model-pricing";
import { sanitizeFreeFlowThrottlePatch } from "../shared/workflow-free-flow-throttle";
import { isMaskedSecret, maskSecret } from "../shared/secret-mask";
import {
  normalizeWorkspaceBackend,
  normalizeWorktreeCleanup,
  type WorkspaceLayerfsSettings,
} from "../shared/workspace";
import { isAllowedMcpStdioCommand } from "../shared/mcp-stdio-policy";
import { sanitizeHooks } from "./hooks";
import {
  DEFAULT_PERSONALITY_ID,
  sanitizeVasAgentPersonalities,
} from "../shared/vas-agent-personality";
import { sanitizeVasSubAgents } from "../shared/vas-agent-subagents";
import type { WorkspaceSettings } from "../shared/settings";
import { sanitizeCustomKernels, mapUiLanguage, UI_LANGUAGES } from "../shared/settings";
import { defaultIntentRouteSettings, sanitizeIntentRouteSettings } from "../shared/intent-routes";
import {
  defaultModelProfilesSettings,
  sanitizeModelProfilesSettings,
} from "../shared/model-profiles";
import { sanitizeRouteGroups } from "../shared/route-groups";
import { sanitizeInfoEndpointList, sanitizeInfoPreferenceId } from "../shared/info-endpoints";
import { sanitizeUiTune } from "../shared/ui-tune";
import { sanitizeResourceKindRules } from "../shared/resource-registry";
import {
  createElectronSafeStorageCrypto,
  getOrCreateDeviceId,
  isSecretEnvelopeString,
  sealSecret,
  unwrapStoredSecret,
  type SecretBoxCrypto,
} from "./secret-box";

export type { KernelSettings, McpServer, Settings };

const PRICE_TIERS: readonly PriceTier[] = ["free", "low", "mid", "high"];

const DEFAULTS: Settings = {
  kernels: {},
  customKernels: [],
  recentProjects: [],
  ui: { language: "zh-CN", showThoughts: true, autoExpandTools: false, injectProjectContext: true },
  mcpServers: {},
  skills: { disabled: [], extraRoots: [] },
  plugins: { enabled: {}, sources: [] },
  vasAgent: {},
  knowledge: { injectOnConsult: true, defaultScope: "project", maxContextChars: 8000 },
  awf: { baseUrl: "https://awf.seedwill.com" },
  networkProxy: {
    enabled: false,
    type: "http",
    host: "",
    port: 7890,
  },
  providers: {},
  infoEndpoints: sanitizeInfoEndpointList([]),
  routeGroups: [],
  intentRoutes: defaultIntentRouteSettings(),
  modelProfiles: defaultModelProfilesSettings(),
  hooks: [],
  permissionAllowRules: [],
  pinnedSessions: [],
  workspace: {
    maxArchives: 200,
    maxArchiveTotalMB: 500,
    maxCheckpointsPerSession: 50,
    maxCheckpointTotalMB: 200,
    autoPrune: true,
    trashRetentionDays: 30,
    remindIntervalHours: 24,
    backend: "passthrough",
    worktreeCleanup: "clean",
  },
};

function isKernelId(v: unknown, custom: CustomKernelEntry[] = []): v is KernelId {
  return isKnownKernelId(v, custom) || KERNEL_DESCRIPTORS.some((d) => d.kernel === v);
}

function sanitizeStringRecord(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof k === "string" && typeof val === "string") out[k] = val;
  }
  return out;
}

function sanitizeStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.length > 0);
}

export function sanitizeKernelSettings(v: unknown): KernelSettings | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const out: KernelSettings = {};
  if (Array.isArray(raw.args) && raw.args.every((a) => typeof a === "string")) {
    out.args = raw.args as string[];
  }
  if (typeof raw.env === "object" && raw.env !== null && !Array.isArray(raw.env)) {
    out.env = sanitizeStringRecord(raw.env);
  }
  if (typeof raw.model === "string") out.model = raw.model;
  if (typeof raw.provider === "string" && /^[A-Za-z0-9:._-]{1,80}$/.test(raw.provider)) {
    out.provider = raw.provider; // 条目 id；存在性由 buildStartArgs 使用时判定
  }
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  return out;
}

/** 内核是否在设置中启用（缺省 true）。 */
export function isKernelEnabledInSettings(
  settings: { kernels?: Record<string, KernelSettings | undefined> },
  kernel: string,
): boolean {
  return settings.kernels?.[kernel]?.enabled !== false;
}

/** 单条 ProviderEntry 裁剪：kind 白名单、baseURL 允许空（尚未配置）否则必须 http(s)、长度上限。 */
export function sanitizeProviderEntry(id: string, v: unknown): ProviderEntry | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  if (!isProviderKind(raw.kind)) return null;
  const rawOptions =
    typeof raw.options === "object" && raw.options !== null && !Array.isArray(raw.options)
      ? (raw.options as Record<string, unknown>)
      : {};
  const baseURL = typeof rawOptions.baseURL === "string" ? rawOptions.baseURL.trim() : "";
  // 空 baseURL 视为「未配置」保留条目（自定义条目先建后填）；非空则 fail-closed
  if (baseURL && !/^https?:\/\/.+/i.test(baseURL)) return null;
  const apiKeysRaw = Array.isArray(rawOptions.apiKeys) ? rawOptions.apiKeys : undefined;
  const apiKeys =
    apiKeysRaw
      ?.map((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const r = item as Record<string, unknown>;
        const kid = typeof r.id === "string" ? r.id.trim().slice(0, 80) : "";
        const key =
          typeof r.key === "string" ? clipProviderApiKeyField(r.key) : "";
        if (!kid || !key) return null;
        const label =
          typeof r.label === "string" && r.label.trim() ? r.label.trim().slice(0, 40) : undefined;
        return label ? { id: kid, key, label } : { id: kid, key };
      })
      .filter((x): x is { id: string; key: string; label?: string } => !!x) ?? undefined;
  const pricingCatalogUrlRaw =
    typeof rawOptions.pricingCatalogUrl === "string"
      ? rawOptions.pricingCatalogUrl.trim().slice(0, 500)
      : "";
  const pricingCatalogUrl =
    pricingCatalogUrlRaw && /^https?:\/\/.+/i.test(pricingCatalogUrlRaw)
      ? pricingCatalogUrlRaw
      : undefined;
  const options = normalizeProviderApiKeys({
    baseURL: baseURL.slice(0, 300),
    ...(typeof rawOptions.apiKey === "string" && rawOptions.apiKey
      ? { apiKey: clipProviderApiKeyField(rawOptions.apiKey) }
      : {}),
    ...(apiKeys?.length ? { apiKeys } : {}),
    ...(typeof rawOptions.activeApiKeyId === "string" && rawOptions.activeApiKeyId.trim()
      ? { activeApiKeyId: rawOptions.activeApiKeyId.trim().slice(0, 80) }
      : {}),
    ...(rawOptions.apiKeyRequired === true ? { apiKeyRequired: true } : {}),
    ...(pricingCatalogUrl ? { pricingCatalogUrl } : {}),
  });
  const entry: ProviderEntry = {
    id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : id,
    kind: raw.kind,
    enabled: raw.enabled !== false,
    source: raw.source === "custom" ? "custom" : "builtin",
    options,
    models: sanitizeProviderModels(raw.models),
  };
  if (typeof raw.templateId === "string") entry.templateId = raw.templateId.slice(0, 64);
  {
    const modelIds = Object.keys(entry.models);
    const enabledIds = modelIds.filter((id) => entry.models[id]?.enabled !== false);
    const rawDefault =
      typeof raw.defaultModelId === "string" && entry.models[raw.defaultModelId]
        ? raw.defaultModelId
        : undefined;
    // 默认模型优先启用项；若显式默认已禁用则回落到第一个启用模型
    const preferred =
      rawDefault && entry.models[rawDefault]?.enabled !== false
        ? rawDefault
        : (enabledIds[0] ?? rawDefault ?? modelIds[0]);
    if (preferred) entry.defaultModelId = preferred;
  }
  if (raw.builtinModified === true) entry.builtinModified = true;
  const plan = sanitizeProviderPlan(raw.plan);
  if (plan) entry.plan = plan;
  if (raw.useProxy === true) entry.useProxy = true;
  if (typeof raw.pricingAssist === "object" && raw.pricingAssist !== null && !Array.isArray(raw.pricingAssist)) {
    const pa = raw.pricingAssist as Record<string, unknown>;
    const assist: NonNullable<ProviderEntry["pricingAssist"]> = {};
    if (pa.enabled === true) assist.enabled = true;
    if (typeof pa.model === "string" && pa.model.includes("/")) {
      assist.model = pa.model.trim().slice(0, 160);
    }
    if (pa.forceLlm === true) assist.forceLlm = true;
    if (Object.keys(assist).length) entry.pricingAssist = assist;
  }
  return entry;
}

const USAGE_INTENT_NOTE_MAX = 500;
const USAGE_INTENT_TAG_MAX = 40;
const USAGE_INTENT_LIST_MAX = 20;

/** 使用优先级：整数 1–5；非法/缺省 → undefined（中性，不落盘）。 */
export function sanitizeUsagePriority(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  const n = Math.round(v);
  if (n < 1 || n > 5) return undefined;
  return n;
}

/** 裁剪套餐使用意愿；全空则省略字段。 */
export function sanitizePlanUsageIntent(v: unknown): ProviderPlan["usageIntent"] | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const cleanTags = (x: unknown): string[] => {
    if (!Array.isArray(x)) return [];
    const out: string[] = [];
    for (const item of x.slice(0, USAGE_INTENT_LIST_MAX)) {
      if (typeof item !== "string") continue;
      const t = item.trim().slice(0, USAGE_INTENT_TAG_MAX);
      if (!t || out.includes(t)) continue;
      out.push(t);
    }
    return out;
  };
  const note =
    typeof raw.note === "string" ? raw.note.trim().slice(0, USAGE_INTENT_NOTE_MAX) : "";
  const preferFor = cleanTags(raw.preferFor);
  const avoidFor = cleanTags(raw.avoidFor);
  const preferTiers: Array<"easy" | "standard" | "hard"> = [];
  if (Array.isArray(raw.preferTiers)) {
    for (const t of raw.preferTiers.slice(0, 3)) {
      if (t === "easy" || t === "standard" || t === "hard") {
        if (!preferTiers.includes(t)) preferTiers.push(t);
      }
    }
  }
  if (!note && preferFor.length === 0 && avoidFor.length === 0 && preferTiers.length === 0) {
    return undefined;
  }
  return {
    ...(note ? { note } : {}),
    ...(preferFor.length ? { preferFor } : {}),
    ...(avoidFor.length ? { avoidFor } : {}),
    ...(preferTiers.length ? { preferTiers } : {}),
  };
}

/** 套餐（时间大师）裁剪：日期为有限 ms 时间戳，额度规则 kind 白名单 + 正整数上限。 */
export function sanitizeProviderPlan(v: unknown): ProviderPlan | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const out: ProviderPlan = { quota: [] };
  const ms = (x: unknown): number | undefined =>
    typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.round(x) : undefined;
  const startedAt = ms(raw.startedAt);
  const expiresAt = ms(raw.expiresAt);
  if (startedAt !== undefined) out.startedAt = startedAt;
  if (expiresAt !== undefined) out.expiresAt = expiresAt;
  if (Array.isArray(raw.quota)) {
    for (const q of raw.quota.slice(0, 20)) {
      if (typeof q !== "object" || q === null || Array.isArray(q)) continue;
      const kind = (q as Record<string, unknown>).kind;
      const limitTokens = (q as Record<string, unknown>).limitTokens;
      if (kind !== "weekly" && kind !== "monthly" && kind !== "rolling5h" && kind !== "lifetime") continue;
      if (typeof limitTokens !== "number" || !Number.isFinite(limitTokens) || limitTokens <= 0) continue;
      out.quota.push({ kind, limitTokens: Math.round(limitTokens) });
    }
  }
  const usageIntent = sanitizePlanUsageIntent(raw.usageIntent);
  if (usageIntent) out.usageIntent = usageIntent;
  const usagePriority = sanitizeUsagePriority(raw.usagePriority);
  if (usagePriority !== undefined) out.usagePriority = usagePriority;
  return out;
}

function sanitizeProviderModels(v: unknown): Record<string, ProviderModelInfo> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const out: Record<string, ProviderModelInfo> = {};
  for (const [modelId, info] of Object.entries(v as Record<string, unknown>)) {
    if (!modelId || modelId.length > 100 || Object.keys(out).length >= 100) continue;
    if (typeof info !== "object" || info === null || Array.isArray(info)) {
      out[modelId] = {};
      continue;
    }
    const raw = info as Record<string, unknown>;
    // 透传既有结构，规范化 enabled / usagePriority / priceTier（避免脏数值落盘）
    const next: ProviderModelInfo = { ...(raw as ProviderModelInfo) };
    // 缺省 true：显式 false 才禁用；非 boolean 剔除（向后兼容省略）
    if (raw.enabled === false) next.enabled = false;
    else delete next.enabled;
    const usagePriority = sanitizeUsagePriority(raw.usagePriority);
    if (usagePriority !== undefined) next.usagePriority = usagePriority;
    else delete next.usagePriority;
    if (typeof raw.priceTier === "string" && (PRICE_TIERS as readonly string[]).includes(raw.priceTier)) {
      next.priceTier = raw.priceTier as PriceTier;
    } else {
      delete next.priceTier;
    }
    const pricing = sanitizeModelTokenPricing(raw.pricing);
    if (pricing) next.pricing = pricing;
    else delete next.pricing;
    out[modelId] = next;
  }
  return out;
}

/**
 * providers 裁剪 + 旧 preset schema 自动迁移（key 不丢）。
 * 返回新注册表与「旧 presetId → 新条目 id」映射（供 kernels 绑定改写）。
 */
export function sanitizeProviders(
  v: unknown,
): { providers: Record<string, ProviderEntry>; presetIdMap: Record<string, string> } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { providers: {}, presetIdMap: {} };
  const raw = v as Record<string, unknown>;
  const first = Object.values(raw)[0];
  // 旧 schema 识别：值带 preset 字段（初版）
  if (
    typeof first === "object" && first !== null && !Array.isArray(first) &&
    "preset" in (first as Record<string, unknown>)
  ) {
    return migrateLegacyProviders(raw);
  }
  const providers: Record<string, ProviderEntry> = {};
  for (const [id, val] of Object.entries(raw)) {
    if (!id || id.length > 80) continue;
    const entry = sanitizeProviderEntry(id, val);
    if (entry) providers[id] = entry;
  }
  return { providers, presetIdMap: {} };
}

export function sanitizeMcpServer(v: unknown): McpServer | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  if (raw.type !== "stdio" && raw.type !== "remote") return null;
  const out: McpServer = {
    type: raw.type,
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
  };
  if (raw.type === "stdio") {
    if (typeof raw.command !== "string" || !raw.command || raw.command.includes("\0")) return null;
    // 白名单 basename（npx/node/uvx…）；拒绝任意路径与 shell 元字符（见 mcp-stdio-policy）
    if (!isAllowedMcpStdioCommand(raw.command)) return null;
    out.command = raw.command.trim();
    if (Array.isArray(raw.args) && raw.args.every((a) => typeof a === "string")) {
      out.args = raw.args as string[];
    }
    if (raw.env !== undefined) out.env = sanitizeStringRecord(raw.env);
  } else {
    if (typeof raw.url !== "string") return null;
    try {
      const u = new URL(raw.url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    } catch {
      return null;
    }
    out.url = raw.url;
    if (raw.transport === "v2" || raw.transport === "compat") out.transport = raw.transport;
    if (raw.headers !== undefined) out.headers = sanitizeStringRecord(raw.headers);
  }
  if (typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0) {
    out.timeoutMs = Math.floor(raw.timeoutMs);
  }
  if (typeof raw.source === "string" && raw.source.length <= 200) out.source = raw.source;
  return out;
}

function sanitizeMcpServers(v: unknown): Record<string, McpServer> {
  const out: Record<string, McpServer> = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  for (const [name, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) continue;
    const s = sanitizeMcpServer(raw);
    if (s) out[name] = s;
  }
  return out;
}

function sanitizeSkills(v: unknown): SkillsSettings {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ...DEFAULTS.skills };
  const raw = v as Record<string, unknown>;
  return {
    disabled: sanitizeStringArray(raw.disabled),
    extraRoots: sanitizeStringArray(raw.extraRoots),
  };
}

function sanitizeNotifierUrl(raw: unknown): string | undefined {
  if (!isSafeNotifierUrl(raw)) return undefined;
  try {
    return new URL(String(raw).trim()).toString();
  } catch {
    return undefined;
  }
}

const NOTIFIER_PRESETS: readonly NotifierPayloadPreset[] = [
  "generic",
  "slack",
  "feishu",
  "dingtalk",
];

function sanitizeNotifierHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 20) break;
    const k = key.trim();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(k)) continue;
    if (/^(host|content-length|connection)$/i.test(k)) continue;
    if (typeof value !== "string") continue;
    const v = value.replace(/[\r\n]+/g, " ").trim().slice(0, 512);
    if (!v) continue;
    out[k] = v;
    count += 1;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeNotifiers(raw: unknown): NotifierSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { entries: [] };
  const list = (raw as { entries?: unknown }).entries;
  if (!Array.isArray(list)) return { entries: [] };
  const out: NotifierEntry[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, 32)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim().toLowerCase() : "";
    if (!/^[a-z][a-z0-9._-]{0,63}$/.test(id) || seen.has(id)) continue;
    const kind: NotifierEntry["kind"] | undefined =
      r.kind === "email" || r.kind === "im" ? r.kind : undefined;
    if (!kind) continue;
    const enabled = r.enabled !== false;
    const urlRaw = typeof r.url === "string" ? r.url.trim() : "";
    const url = sanitizeNotifierUrl(r.url);
    // 禁用条目允许留空占位；启用条目必须有合法 URL；禁用但填了非法 URL 仍丢弃。
    if (!url && (enabled || urlRaw)) continue;
    const finalUrl = url ?? "";
    const label =
      typeof r.label === "string" && r.label.trim()
        ? r.label.trim().slice(0, 64)
        : id;
    const provider =
      typeof r.provider === "string" && (NOTIFIER_PRESETS as readonly string[]).includes(r.provider)
        ? (r.provider as NotifierPayloadPreset)
        : undefined;
    const timeoutRaw = typeof r.timeoutMs === "number" ? r.timeoutMs : undefined;
    const timeoutMs =
      timeoutRaw !== undefined && Number.isFinite(timeoutRaw)
        ? Math.max(1000, Math.min(60_000, Math.floor(timeoutRaw)))
        : undefined;
    const to = typeof r.to === "string" ? r.to.trim().slice(0, 512) : undefined;
    const headers = sanitizeNotifierHeaders(r.headers);
    seen.add(id);
    out.push({
      id,
      kind,
      label,
      enabled,
      url: finalUrl,
      ...(headers ? { headers } : {}),
      ...(to ? { to } : {}),
      ...(provider ? { provider } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
    });
  }
  return { entries: out };
}

function sanitizeSessionCaps(v: unknown): Record<string, SessionCaps> {  const out: Record<string, SessionCaps> = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  for (const [sessionId, raw] of Object.entries(v as Record<string, unknown>)) {
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 128) continue;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const caps = raw as Record<string, unknown>;
    const entry: SessionCaps = {};
    // 白名单语义：空数组是合法值（「本会话全禁」），不能被 sanitizeStringArray 吞掉
    const clean = (raw2: unknown): string[] =>
      [
        ...new Set(
          (Array.isArray(raw2) ? raw2 : []).filter(
            (x): x is string => typeof x === "string" && x.length > 0 && x.length <= 1024,
          ),
        ),
      ].slice(0, 500);
    if (Array.isArray(caps.mcp)) entry.mcp = clean(caps.mcp);
    if (Array.isArray(caps.skills)) entry.skills = clean(caps.skills);
    // 资源授权层：转调 shared 的唯一 sanitize 实现（渲染端也用同一份，不平行校验）。
    const resRules = sanitizeResourceKindRules(caps.resources);
    if (resRules) entry.resources = resRules;
    if (entry.mcp === undefined && entry.skills === undefined && entry.resources === undefined) continue;
    out[sessionId] = entry;
    if (Object.keys(out).length >= 500) break;
  }
  return out;
}

/** 会话级预算/治理 sanitize（镜像 sanitizeSessionCaps）。 */
function sanitizeSessionBudget(v: unknown): Record<string, SessionBudget> {
  const out: Record<string, SessionBudget> = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  const EFFORTS: EffortLevel[] = ["minimal", "low", "medium", "high", "max"];
  for (const [sessionId, raw] of Object.entries(v as Record<string, unknown>)) {
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 128) continue;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const b = raw as Record<string, unknown>;
    const entry: SessionBudget = {};
    if (typeof b.turnBudgetMs === "number" && b.turnBudgetMs > 0) {
      entry.turnBudgetMs = Math.floor(b.turnBudgetMs);
    }
    if (typeof b.sessionTokenLimit === "number" && b.sessionTokenLimit > 0) {
      entry.sessionTokenLimit = Math.floor(b.sessionTokenLimit);
    }
    if (typeof b.effort === "string" && (EFFORTS as string[]).includes(b.effort)) {
      entry.effort = b.effort as EffortLevel;
    }
    if (
      entry.turnBudgetMs === undefined &&
      entry.sessionTokenLimit === undefined &&
      entry.effort === undefined
    ) {
      continue;
    }
    out[sessionId] = entry;
    if (Object.keys(out).length >= 500) break;
  }
  return out;
}

function sanitizePlugins(v: unknown): PluginsSettings {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ...DEFAULTS.plugins };
  const raw = v as Record<string, unknown>;
  const enabled: Record<string, boolean> = {};
  if (typeof raw.enabled === "object" && raw.enabled !== null && !Array.isArray(raw.enabled)) {
    for (const [k, val] of Object.entries(raw.enabled as Record<string, unknown>)) {
      if (typeof k === "string" && /^[A-Za-z0-9._@-]{1,120}$/.test(k) && typeof val === "boolean") {
        enabled[k] = val;
      }
    }
  }
  const out: PluginsSettings = { enabled, sources: sanitizeStringArray(raw.sources) };
  if (typeof raw.catalogUrl === "string" && raw.catalogUrl.trim()) {
    try {
      const u = new URL(raw.catalogUrl.trim());
      if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "file:") {
        out.catalogUrl = u.toString();
      }
    } catch {
      /* ignore illegal */
    }
  }
  const trustRoots = sanitizeTrustRoots(raw.trustRoots);
  if (trustRoots) out.trustRoots = trustRoots;
  if (raw.requireSignedCatalog === true) out.requireSignedCatalog = true;
  return out;
}

/** 信任根：最多 32 条，每条 ≤4096；保留 PEM 或单行 base64/hex。 */
function sanitizeTrustRoots(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 32)) {
    if (typeof item !== "string") continue;
    const s = item.trim();
    if (!s || s.length > 4096 || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out.length ? out : undefined;
}

/** 裁剪知识库设置；空对象合法（inject 缺省 true）。 */
export function sanitizeKnowledge(v: unknown): KnowledgeSettingsSlice {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const raw = v as Record<string, unknown>;
  const out: KnowledgeSettingsSlice = {};
  if (typeof raw.injectOnConsult === "boolean") out.injectOnConsult = raw.injectOnConsult;
  if (
    raw.defaultScope === "all" ||
    raw.defaultScope === "project" ||
    raw.defaultScope === "global" ||
    raw.defaultScope === "team" ||
    raw.defaultScope === "remote"
  ) {
    out.defaultScope = raw.defaultScope;
  }
  if (typeof raw.maxContextChars === "number" && Number.isFinite(raw.maxContextChars)) {
    out.maxContextChars = Math.max(512, Math.min(32_000, Math.round(raw.maxContextChars)));
  }
  if (
    raw.graphBackend === "json-adjacency" ||
    raw.graphBackend === "sqlite-adjacency" ||
    raw.graphBackend === "falkor"
  ) {
    // MVP 仅落地 json-adjacency；其它值保留以便未来切换，运行时仍用 JSON 后端
    out.graphBackend = raw.graphBackend;
  }
  const teamPack = sanitizeKnowledgeTeamPack(raw.teamPack);
  if (teamPack) out.teamPack = teamPack;
  const embedding = sanitizeKnowledgeEmbedding(raw.embedding);
  if (embedding) out.embedding = embedding;
  return out;
}

/** 去掉控制字符（不依赖 control-char 正则，避免 eslint no-control-regex）。 */
function stripControlChars(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code !== 127) out += ch;
  }
  return out;
}

/** 可选 embedding：provider/URL/模型/Key/本地路径白名单裁剪；不懂的字段一律丢弃。 */
export function sanitizeKnowledgeEmbedding(
  v: unknown,
): KnowledgeEmbeddingSettings | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const out: KnowledgeEmbeddingSettings = {};
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  if (raw.provider === "remote" || raw.provider === "local") {
    out.provider = raw.provider;
  }
  if (typeof raw.endpoint === "string") {
    const endpoint = raw.endpoint.trim().slice(0, 2048);
    if (/^https?:\/\/\S+$/i.test(endpoint)) out.endpoint = endpoint;
  }
  if (typeof raw.model === "string") {
    const model = stripControlChars(raw.model).trim().slice(0, 200);
    if (model) out.model = model;
  }
  if (typeof raw.apiKey === "string") {
    const apiKey = stripControlChars(raw.apiKey).trim().slice(0, 4096);
    if (apiKey) out.apiKey = apiKey;
  }
  if (typeof raw.localModelPath === "string") {
    const localModelPath = stripControlChars(raw.localModelPath).trim().slice(0, 2048);
    if (localModelPath && path.isAbsolute(localModelPath)) {
      out.localModelPath = localModelPath;
    }
  }
  if (typeof raw.catalogId === "string") {
    const catalogId = stripControlChars(raw.catalogId).trim().slice(0, 80);
    if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(catalogId)) {
      out.catalogId = catalogId;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** team 只读缓存来源：id/url/localPath/token 白名单裁剪；无有效字段 → undefined。 */
function sanitizeKnowledgeTeamPack(v: unknown): KnowledgeTeamPackSettings | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const out: KnowledgeTeamPackSettings = {};
  if (typeof raw.teamId === "string") {
    const id = raw.teamId.trim();
    if (/^[A-Za-z0-9._-]{1,64}$/.test(id)) out.teamId = id;
  }
  if (typeof raw.url === "string") {
    const url = raw.url.trim().slice(0, 2048);
    if (/^https?:\/\/\S+$/i.test(url)) out.url = url;
  }
  if (typeof raw.localPath === "string") {
    const localPath = raw.localPath.trim().slice(0, 2048);
    if (localPath && path.isAbsolute(localPath)) out.localPath = localPath;
  }
  if (typeof raw.token === "string") {
    const token = raw.token.trim().slice(0, 4096);
    if (token) out.token = token;
  }
  return Object.keys(out).length ? out : undefined;
}

/** 裁剪壳层 VAS Agent 设置；空对象合法。 */
export function sanitizeVasAgent(v: unknown): VasAgentSettings {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const raw = v as Record<string, unknown>;
  const out: VasAgentSettings = {};
  if (typeof raw.defaultModel === "string") {
    const m = raw.defaultModel.trim().slice(0, 200);
    if (m && m.includes("/")) out.defaultModel = m;
  }
  if (raw.personalities !== undefined) {
    out.personalities = sanitizeVasAgentPersonalities(raw.personalities);
  }
  if (typeof raw.activePersonalityId === "string") {
    const id = raw.activePersonalityId.trim().slice(0, 80);
    if (id) out.activePersonalityId = id;
  } else if (raw.activePersonalityId === null) {
    // 显式清空 → 回落默认
    out.activePersonalityId = DEFAULT_PERSONALITY_ID;
  }
  if (raw.subAgents !== undefined) {
    out.subAgents = sanitizeVasSubAgents(raw.subAgents);
  }
  if (typeof raw.activeSubAgentId === "string") {
    const id = raw.activeSubAgentId.trim().slice(0, 80);
    if (id) out.activeSubAgentId = id;
  } else if (raw.activeSubAgentId === null || raw.activeSubAgentId === "") {
    // 显式清空 → 主讨论（字段省略）
    delete out.activeSubAgentId;
  }
  // 列表已提供时：active 指向缺失 id 则删除（回落主讨论）
  if (out.activeSubAgentId && out.subAgents) {
    if (!out.subAgents.some((a) => a.id === out.activeSubAgentId)) {
      delete out.activeSubAgentId;
    }
  }
  return out;
}

function sanitizeAwf(v: unknown): AwfSettings {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ...DEFAULTS.awf };
  const raw = v as Record<string, unknown>;
  const out: AwfSettings = { ...DEFAULTS.awf };
  if (typeof raw.baseUrl === "string" && raw.baseUrl) {
    try {
      const u = new URL(raw.baseUrl);
      if (u.protocol === "http:" || u.protocol === "https:") out.baseUrl = raw.baseUrl.replace(/\/+$/, "");
    } catch {
      // 非法 URL 保持默认
    }
  }
  // 允许明文或信封 JSON（密文可较长）
  if (typeof raw.token === "string" && raw.token.length <= 24_000 && raw.token) out.token = raw.token;
  if (raw.useProxy === true) out.useProxy = true;
  // authInvalidReason 不从磁盘信任写入
  return out;
}

const DEFAULT_PROXY_PORT = 7890;

/** 共享网络代理定义：缺省关闭；host/port/type/可选认证；不暗示全站走代理。 */
export function sanitizeNetworkProxy(v: unknown): NetworkProxySettings {
  const fallback: NetworkProxySettings = {
    enabled: false,
    type: "http",
    host: "",
    port: DEFAULT_PROXY_PORT,
  };
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ...fallback };
  const raw = v as Record<string, unknown>;
  const type: NetworkProxySettings["type"] = raw.type === "socks5" ? "socks5" : "http";
  const host =
    typeof raw.host === "string" ? raw.host.trim().slice(0, 253).replace(/[\0\r\n]/g, "") : "";
  let port = DEFAULT_PROXY_PORT;
  if (typeof raw.port === "number" && Number.isFinite(raw.port)) {
    port = Math.max(1, Math.min(65535, Math.round(raw.port)));
  } else if (typeof raw.port === "string" && /^\d{1,5}$/.test(raw.port.trim())) {
    port = Math.max(1, Math.min(65535, Number(raw.port.trim())));
  }
  const out: NetworkProxySettings = {
    enabled: raw.enabled === true,
    type,
    host,
    port,
  };
  if (typeof raw.username === "string" && raw.username.trim()) {
    out.username = raw.username.trim().slice(0, 200);
  }
  if (typeof raw.password === "string" && raw.password.length > 0 && raw.password.length <= 500) {
    out.password = raw.password;
  }
  return out;
}

/** 把不可信的 IPC 设置补丁裁剪为合法的 Partial<Settings>（逐字段类型校验）。 */
export function sanitizeSettingsPatch(patch: unknown): Partial<Settings> {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return {};
  const p = patch as Record<string, unknown>;
  const out: Partial<Settings> = {};
  // customKernels 先解析，供 defaultKernel / kernels 键校验
  const customKernels =
    p.customKernels !== undefined ? sanitizeCustomKernels(p.customKernels) : undefined;
  if (customKernels !== undefined) out.customKernels = customKernels;

  const customForCheck = customKernels ?? [];
  // 已移除的演示核不作为用户默认（旧配置里的 mock 在完整加载时卸下）
  if (
    isKernelId(p.defaultKernel, customForCheck) &&
    !isRemovedKernelId(p.defaultKernel)
  ) {
    out.defaultKernel = p.defaultKernel;
  }
  // providers 先解析：旧 preset schema 在此迁移，presetIdMap 供下方 kernels 绑定改写
  const providerResult = p.providers !== undefined ? sanitizeProviders(p.providers) : undefined;
  if (providerResult) out.providers = providerResult.providers;
  if (typeof p.kernels === "object" && p.kernels !== null && !Array.isArray(p.kernels)) {
    const kernels: Record<string, KernelSettings> = {};
    for (const [k, v] of Object.entries(p.kernels as Record<string, unknown>)) {
      if (!isKernelId(k, customForCheck) && !isKnownKernelId(k, customForCheck)) {
        // 允许对尚未在本补丁启用的自定义 id 写入 args（完整加载时再校验）
        if (!/^custom:[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(k) && !KERNEL_DESCRIPTORS.some((d) => d.kernel === k)) {
          continue;
        }
      }
      const ks = sanitizeKernelSettings(v);
      if (ks) {
        // 旧 preset id 绑定 → 新条目 id（与 providers 迁移同步）
        if (ks.provider && providerResult?.presetIdMap[ks.provider]) {
          ks.provider = providerResult.presetIdMap[ks.provider];
        }
        kernels[k] = ks;
      }
    }
    out.kernels = kernels;
  }
  if (p.recentProjects !== undefined) out.recentProjects = sanitizeRecentProjects(p.recentProjects);
  if (typeof p.activeProjectPath === "string") {
    // 空串 = 显式清除指针（目录被移动/删除后渲染端自愈时用到）
    out.activeProjectPath = p.activeProjectPath.trim().slice(0, 500);
  }
  if (typeof p.ui === "object" && p.ui !== null && !Array.isArray(p.ui)) {
    const ui = p.ui as Record<string, unknown>;
    // patch 语义：只取出现的字段，不补默认值（update 合并时保留用户既有偏好；
    // 全量默认补齐发生在 sanitizeSettings 的完整加载路径）
    const uiOut: Partial<NonNullable<Settings["ui"]>> = {};
    if ((UI_LANGUAGES as readonly string[]).includes(String(ui.language))) {
      uiOut.language = ui.language as NonNullable<Settings["ui"]["language"]>;
    }
    if (typeof ui.showThoughts === "boolean") uiOut.showThoughts = ui.showThoughts;
    if (typeof ui.autoExpandTools === "boolean") uiOut.autoExpandTools = ui.autoExpandTools;
    if (typeof ui.injectProjectContext === "boolean") uiOut.injectProjectContext = ui.injectProjectContext;
    if (typeof ui.theme === "string" && ui.theme) uiOut.theme = ui.theme.slice(0, 40);
    if (typeof ui.iconStyle === "string" && ui.iconStyle) uiOut.iconStyle = ui.iconStyle.slice(0, 20);
    if (typeof ui.chatMaxWidthPct === "number" && Number.isFinite(ui.chatMaxWidthPct)) {
      uiOut.chatMaxWidthPct = Math.max(50, Math.min(100, Math.round(ui.chatMaxWidthPct)));
    }
    if (typeof ui.quotaRouting === "boolean") uiOut.quotaRouting = ui.quotaRouting;
    if (typeof ui.timeMaster === "boolean") uiOut.timeMaster = ui.timeMaster;
    if (typeof ui.timeMasterAutoPlan === "boolean") uiOut.timeMasterAutoPlan = ui.timeMasterAutoPlan;
    if (typeof ui.timeMasterAutoRun === "boolean") uiOut.timeMasterAutoRun = ui.timeMasterAutoRun;
    if (typeof ui.timeMasterLastAutoPlanAt === "number" && Number.isFinite(ui.timeMasterLastAutoPlanAt)) {
      uiOut.timeMasterLastAutoPlanAt = Math.max(0, Math.round(ui.timeMasterLastAutoPlanAt));
    }
    if (typeof ui.freeModelSeeker === "boolean") uiOut.freeModelSeeker = ui.freeModelSeeker;
    if (typeof ui.dogfoodMetrics === "boolean") uiOut.dogfoodMetrics = ui.dogfoodMetrics;
    if (typeof ui.stewardScan === "boolean") uiOut.stewardScan = ui.stewardScan;
    if (typeof ui.studyModule === "boolean") uiOut.studyModule = ui.studyModule;
    if (typeof ui.knowledgeModule === "boolean") uiOut.knowledgeModule = ui.knowledgeModule;
    if (typeof ui.pricingAutoSync === "boolean") uiOut.pricingAutoSync = ui.pricingAutoSync;
    if (isDesignCostBias(ui.modelCostBias)) uiOut.modelCostBias = ui.modelCostBias;
    if (Object.prototype.hasOwnProperty.call(ui, "freeFlowThrottle")) {
      const fft = sanitizeFreeFlowThrottlePatch(ui.freeFlowThrottle);
      if (fft) uiOut.freeFlowThrottle = fft;
      else if (ui.freeFlowThrottle === null) {
        (uiOut as { freeFlowThrottle?: undefined }).freeFlowThrottle = undefined;
      }
    }
    // 驾驶舱卷起面板 id 列表（缺省 undefined = 不改动；空数组合法 = 全部展开）
    if (ui.cockpitCollapsed !== undefined) {
      uiOut.cockpitCollapsed = sanitizeStringArray(ui.cockpitCollapsed).slice(0, 40);
    }
    // 显式出现 tune 键：合法对象写入；null / {} / 非法 = 清除（由 update 删除字段）
    // 渲染端可用 null 表示清除（IPC 可能剥掉 undefined）
    if (Object.prototype.hasOwnProperty.call(ui, "tune") || ui.tune === null) {
      const tune = ui.tune === null ? undefined : sanitizeUiTune(ui.tune);
      if (tune) uiOut.tune = tune;
      else (uiOut as { tune?: undefined }).tune = undefined;
    }
    if (Object.keys(uiOut).length > 0) {
      out.ui = uiOut as NonNullable<Settings["ui"]>;
    }
  }
  if (p.mcpServers !== undefined) out.mcpServers = sanitizeMcpServers(p.mcpServers);
  if (p.skills !== undefined) out.skills = sanitizeSkills(p.skills);
  if (p.plugins !== undefined) out.plugins = sanitizePlugins(p.plugins);
  if (p.vasAgent !== undefined) out.vasAgent = sanitizeVasAgent(p.vasAgent);
  if (p.knowledge !== undefined) out.knowledge = sanitizeKnowledge(p.knowledge);
  if (p.awf !== undefined) out.awf = sanitizeAwf(p.awf);
  if (p.networkProxy !== undefined) out.networkProxy = sanitizeNetworkProxy(p.networkProxy);
  if (p.infoEndpoints !== undefined) out.infoEndpoints = sanitizeInfoEndpointList(p.infoEndpoints);
  if (p.notifiers !== undefined) out.notifiers = sanitizeNotifiers(p.notifiers);
  if (p.preferredInfoSearch !== undefined) {
    const id = sanitizeInfoPreferenceId(p.preferredInfoSearch);
    if (id !== undefined) out.preferredInfoSearch = id;
  }
  if (p.preferredInfoFetch !== undefined) {
    const id = sanitizeInfoPreferenceId(p.preferredInfoFetch);
    if (id !== undefined) out.preferredInfoFetch = id;
  }
  if (p.routeGroups !== undefined) out.routeGroups = sanitizeRouteGroups(p.routeGroups);
  if (p.intentRoutes !== undefined) out.intentRoutes = sanitizeIntentRouteSettings(p.intentRoutes);
  if (p.modelProfiles !== undefined) out.modelProfiles = sanitizeModelProfilesSettings(p.modelProfiles);
  if (p.hooks !== undefined) out.hooks = sanitizeHooks(p.hooks);
  if (p.permissionAllowRules !== undefined) {
    out.permissionAllowRules = sanitizePermissionAllowRules(p.permissionAllowRules);
  }
  if (p.workspace !== undefined) out.workspace = sanitizeWorkspace(p.workspace);
  if (p.pinnedSessions !== undefined) {
    // 会话 id 列表：字符串、去重、上限 200
    out.pinnedSessions = [
      ...new Set(
        (Array.isArray(p.pinnedSessions) ? p.pinnedSessions : []).filter(
          (id): id is string => typeof id === "string" && id.length > 0 && id.length <= 128,
        ),
      ),
    ].slice(0, 200);
  }
  if (p.sessionCaps !== undefined) out.sessionCaps = sanitizeSessionCaps(p.sessionCaps);
  if (p.sessionBudget !== undefined) out.sessionBudget = sanitizeSessionBudget(p.sessionBudget);
  if (p.tokenBudget !== undefined) {
    const tb = sanitizeTokenBudget(p.tokenBudget);
    if (tb) out.tokenBudget = tb;
    else if (p.tokenBudget === null) out.tokenBudget = undefined;
  }
  return out;
}

function sanitizeTokenBudget(v: unknown): TokenBudget | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const out: TokenBudget = {};
  if (typeof r.dailyTokenLimit === "number" && r.dailyTokenLimit > 0) {
    out.dailyTokenLimit = Math.floor(r.dailyTokenLimit);
  }
  if (r.onLimit === "notify" || r.onLimit === "cancel") out.onLimit = r.onLimit;
  if (out.dailyTokenLimit === undefined && out.onLimit === undefined) return undefined;
  return out;
}

function sanitizeRecentProjects(v: unknown): RecentProject[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (r): r is RecentProject =>
      typeof r === "object" &&
      r !== null &&
      typeof (r as RecentProject).path === "string" &&
      (r as RecentProject).path.length > 0 &&
      typeof (r as RecentProject).lastOpenedAt === "number",
  ).map((r) => ({
    path: r.path.slice(0, 500),
    lastOpenedAt: r.lastOpenedAt,
    ...(r.pinned === true ? { pinned: true } : {}),
    ...(typeof r.displayName === "string" && r.displayName ? { displayName: r.displayName.slice(0, 80) } : {}),
    ...(typeof r.icon === "string" && r.icon ? { icon: r.icon.slice(0, 4) } : {}),
    ...(r.unread === true ? { unread: true } : {}),
  }));
}

/**
 * 完整加载时的默认内核：
 * 合法且未移除的已存值保留；旧的 mock / 空值在有可用套餐时改为 llm，否则不预选。
 * 外部 CLI 与工作流列表不在主进程，由渲染端 picker 回落。
 */
function migrateStoredDefaultKernel(
  raw: KernelId | undefined,
  providers: Settings["providers"] | undefined,
): KernelId | undefined {
  if (raw && !isRemovedKernelId(raw)) return raw;
  if (hasUsableProvider(providers)) return "llm";
  return undefined;
}

/** 把不可信的完整设置对象裁剪为合法 Settings（加载损坏文件时用）。 */
function sanitizeSettings(raw: Record<string, unknown>): Settings {
  const patch = sanitizeSettingsPatch(raw);
  const defaultKernel = migrateStoredDefaultKernel(patch.defaultKernel, patch.providers);
  return {
    ...(defaultKernel ? { defaultKernel } : {}),
    kernels: patch.kernels ?? {},
    customKernels: patch.customKernels ?? [],
    recentProjects: patch.recentProjects ?? [],
    ui: { ...DEFAULTS.ui, ...(patch.ui ?? {}) },
    mcpServers: patch.mcpServers ?? {},
    skills: patch.skills ?? { ...DEFAULTS.skills },
    plugins: patch.plugins ?? { ...DEFAULTS.plugins },
    vasAgent: patch.vasAgent ?? { ...DEFAULTS.vasAgent },
    knowledge: patch.knowledge ?? { ...DEFAULTS.knowledge },
    awf: patch.awf ?? { ...DEFAULTS.awf },
    networkProxy: patch.networkProxy ?? { ...DEFAULTS.networkProxy! },
    providers: patch.providers ?? {},
    infoEndpoints: patch.infoEndpoints ?? sanitizeInfoEndpointList([]),
    ...(patch.notifiers ? { notifiers: patch.notifiers } : {}),
    ...(patch.preferredInfoSearch ? { preferredInfoSearch: patch.preferredInfoSearch } : {}),
    ...(patch.preferredInfoFetch ? { preferredInfoFetch: patch.preferredInfoFetch } : {}),
    routeGroups: patch.routeGroups ?? [],
    intentRoutes: patch.intentRoutes ?? defaultIntentRouteSettings(),
    modelProfiles: patch.modelProfiles ?? defaultModelProfilesSettings(),
    hooks: patch.hooks ?? [],
    permissionAllowRules: patch.permissionAllowRules ?? [],
    pinnedSessions: patch.pinnedSessions ?? [],
    sessionCaps: patch.sessionCaps ?? {},
    sessionBudget: patch.sessionBudget ?? {},
    ...(patch.tokenBudget ? { tokenBudget: patch.tokenBudget } : {}),
    ...(patch.activeProjectPath ? { activeProjectPath: patch.activeProjectPath } : {}),
    workspace: patch.workspace ?? DEFAULTS.workspace,
  };
}

function expandHomePath(p: string): string {
  if (p === "~") return process.env.HOME ?? p;
  if (p.startsWith("~/")) return path.join(process.env.HOME ?? "", p.slice(2));
  return p;
}

function sanitizeWorkspaceLayerfs(v: unknown): WorkspaceLayerfsSettings | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const str = (x: unknown): string | undefined => {
    if (typeof x !== "string") return undefined;
    const s = x.trim().slice(0, 1024);
    return s || undefined;
  };
  const absPath = (x: unknown): string | undefined => {
    const s = str(x);
    if (!s) return undefined;
    const expanded = expandHomePath(s);
    return path.isAbsolute(expanded) ? expanded : undefined;
  };
  const out: WorkspaceLayerfsSettings = {};
  const bin = str(r.bin);
  if (bin) out.bin = bin;
  const storePath = absPath(r.storePath);
  if (storePath) out.storePath = storePath;
  const mountRoot = absPath(r.mountRoot);
  if (mountRoot) out.mountRoot = mountRoot;
  const layerstack = str(r.layerstack);
  if (layerstack) out.layerstack = layerstack;
  const baseLayer = str(r.baseLayer);
  if (baseLayer) out.baseLayer = baseLayer;
  if (r.projection === "fuse" || r.projection === "materialize") out.projection = r.projection;
  const container = str(r.container);
  // 容器名：字母数字与 ._-，≤63（对齐常见 Docker 名约束）
  if (container && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(container)) {
    out.container = container;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeWorkspace(v: unknown): WorkspaceSettings {
  if (typeof v !== "object" || v === null) return { ...DEFAULTS.workspace! };
  const r = v as Record<string, unknown>;
  const clamp = (val: unknown, min: number, max: number, dflt: number): number => {
    const n = typeof val === "number" && Number.isFinite(val) ? Math.round(val) : dflt;
    return Math.max(min, Math.min(max, n));
  };
  const worktreeRootRaw =
    typeof r.worktreeRoot === "string" ? expandHomePath(r.worktreeRoot.trim().slice(0, 1024)) : "";
  const layerfs = sanitizeWorkspaceLayerfs(r.layerfs);
  return {
    maxArchives: clamp(r.maxArchives, 10, 1000, 200),
    maxArchiveTotalMB: clamp(r.maxArchiveTotalMB, 50, 5000, 500),
    maxCheckpointsPerSession: clamp(r.maxCheckpointsPerSession, 5, 200, 50),
    maxCheckpointTotalMB: clamp(r.maxCheckpointTotalMB, 10, 2000, 200),
    autoPrune: r.autoPrune !== false,
    trashRetentionDays: clamp(r.trashRetentionDays, 7, 365, 30),
    remindIntervalHours: clamp(r.remindIntervalHours, 0, 168, 24),
    backend: normalizeWorkspaceBackend(r.backend),
    worktreeCleanup: normalizeWorktreeCleanup(r.worktreeCleanup),
    ...(worktreeRootRaw && path.isAbsolute(worktreeRootRaw) ? { worktreeRoot: worktreeRootRaw } : {}),
    ...(layerfs ? { layerfs } : {}),
  };
}

/** 磁盘/渲染端：套餐 Key 信封化与脱敏（与 AWF token 同款 secret-box）。 */
function sealProviderApiKeyField(
  plain: string | undefined,
  deviceId: string,
  crypto: SecretBoxCrypto,
): string | undefined {
  if (!plain?.trim()) return undefined;
  if (isSecretEnvelopeString(plain)) return plain; // 已是信封（异常路径）
  const sealed = sealSecret(plain, deviceId, crypto);
  return sealed ?? undefined;
}

function unwrapProviderApiKeyField(
  stored: string | undefined,
  deviceId: string,
  crypto: SecretBoxCrypto,
): { plain?: string; needsMigrate?: boolean; invalid?: boolean } {
  if (!stored?.trim()) return {};
  const unwrapped = unwrapStoredSecret(stored, deviceId, crypto);
  if (unwrapped.invalidReason) return { invalid: true };
  if (unwrapped.needsMigrate) return { plain: unwrapped.plain, needsMigrate: true };
  return { plain: unwrapped.plain };
}

export function sealProvidersForDisk(
  providers: Record<string, ProviderEntry> | undefined,
  deviceId: string,
  crypto: SecretBoxCrypto,
): Record<string, ProviderEntry> | undefined {
  if (!providers) return providers;
  const out: Record<string, ProviderEntry> = {};
  for (const [id, entry] of Object.entries(providers)) {
    const opts = { ...entry.options };
    const sealedPrimary = sealProviderApiKeyField(opts.apiKey, deviceId, crypto);
    if (sealedPrimary) opts.apiKey = sealedPrimary;
    else delete opts.apiKey;
    if (opts.apiKeys?.length) {
      const nextSlots = opts.apiKeys
        .map((slot) => {
          const sealed = sealProviderApiKeyField(slot.key, deviceId, crypto);
          if (!sealed) return null;
          return { ...slot, key: sealed };
        })
        .filter((s): s is NonNullable<typeof s> => !!s);
      if (nextSlots.length) opts.apiKeys = nextSlots;
      else delete opts.apiKeys;
    }
    // 加密不可用时不落明文 Key（与 AWF 一致）
    if (!crypto.isAvailable()) {
      delete opts.apiKey;
      delete opts.apiKeys;
      delete opts.activeApiKeyId;
    }
    out[id] = { ...entry, options: normalizeProviderApiKeys(opts) };
  }
  return out;
}

export function unwrapProvidersInPlace(
  providers: Record<string, ProviderEntry> | undefined,
  deviceId: string,
  crypto: SecretBoxCrypto,
): { providers: Record<string, ProviderEntry>; needsMigrate: boolean } {
  if (!providers) return { providers: {}, needsMigrate: false };
  let needsMigrate = false;
  const out: Record<string, ProviderEntry> = {};
  for (const [id, entry] of Object.entries(providers)) {
    const opts = { ...entry.options };
    if (opts.apiKey) {
      const u = unwrapProviderApiKeyField(opts.apiKey, deviceId, crypto);
      if (u.invalid) delete opts.apiKey;
      else if (u.plain) {
        opts.apiKey = u.plain;
        if (u.needsMigrate) needsMigrate = true;
      } else delete opts.apiKey;
    }
    if (opts.apiKeys?.length) {
      const slots = [];
      for (const slot of opts.apiKeys) {
        const u = unwrapProviderApiKeyField(slot.key, deviceId, crypto);
        if (u.invalid || !u.plain) continue;
        slots.push({ ...slot, key: u.plain });
        if (u.needsMigrate) needsMigrate = true;
      }
      if (slots.length) opts.apiKeys = slots;
      else delete opts.apiKeys;
    }
    out[id] = { ...entry, options: normalizeProviderApiKeys(opts) };
  }
  return { providers: out, needsMigrate };
}

/** 渲染端 settings:get：Key 改为掩码，避免 XSS 直接抄走。 */
const SENSITIVE_HEADER_RE = /(authorization|auth|token|key|secret|cookie|credential|signature)/i;

function redactNotifierHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [
      k,
      SENSITIVE_HEADER_RE.test(k) ? maskSecret(v) : v,
    ]),
  );
}

export function restoreMaskedNotifierSecrets(
  incoming: NotifierSettings | undefined,
  existing: NotifierSettings | undefined,
): NotifierSettings | undefined {
  if (!incoming) return incoming;
  const oldById = new Map((existing?.entries ?? []).map((e) => [e.id, e]));
  return {
    entries: incoming.entries.map((entry) => {
      if (!entry.headers) return entry;
      const old = oldById.get(entry.id)?.headers;
      if (!old) return entry;
      return {
        ...entry,
        headers: Object.fromEntries(
          Object.entries(entry.headers).map(([k, v]) => [
            k,
            isMaskedSecret(v) ? (old[k] ?? v) : v,
          ]),
        ),
      };
    }),
  };
}

export function redactSettingsForRenderer(settings: Settings): Settings {
  const providers = settings.providers ?? {};
  const next: Record<string, ProviderEntry> = {};
  for (const [id, entry] of Object.entries(providers)) {
    const opts = { ...entry.options };
    if (opts.apiKey) opts.apiKey = maskSecret(opts.apiKey);
    if (opts.apiKeys?.length) {
      opts.apiKeys = opts.apiKeys.map((s) => ({
        ...s,
        key: maskSecret(s.key),
      }));
    }
    next[id] = { ...entry, options: opts };
  }
  const awf = settings.awf
    ? {
        ...settings.awf,
        ...(settings.awf.token ? { token: maskSecret(settings.awf.token) } : {}),
      }
    : settings.awf;
  const notifiers = settings.notifiers
    ? {
        entries: settings.notifiers.entries.map((entry) =>
          entry.headers
            ? { ...entry, headers: redactNotifierHeaders(entry.headers) }
            : entry,
        ),
      }
    : undefined;
  return { ...settings, providers: next, awf, ...(notifiers ? { notifiers } : {}) };
}

/**
 * 渲染端回写掩码时还原为内存明文（按 provider id / key slot id）。
 */
export function restoreMaskedProviderSecrets(
  incoming: Record<string, ProviderEntry>,
  existing: Record<string, ProviderEntry> | undefined,
): Record<string, ProviderEntry> {
  const prev = existing ?? {};
  const out: Record<string, ProviderEntry> = {};
  for (const [id, entry] of Object.entries(incoming)) {
    const old = prev[id];
    const opts = { ...entry.options };
    if (isMaskedSecret(opts.apiKey) && old?.options.apiKey) {
      opts.apiKey = old.options.apiKey;
    }
    if (opts.apiKeys?.length) {
      const oldSlots = old?.options.apiKeys ?? [];
      opts.apiKeys = opts.apiKeys.map((slot) => {
        if (!isMaskedSecret(slot.key)) return slot;
        const hit = oldSlots.find((s) => s.id === slot.id);
        return hit ? { ...slot, key: hit.key } : slot;
      });
    }
    out[id] = { ...entry, options: normalizeProviderApiKeys(opts) };
  }
  return out;
}

/**
 * JSON 设置存储，位于 Electron userData 目录。
 * 独立于内核自身的配置——桌面壳自己的偏好。
 */
export class SettingsStore {
  private data: Settings = { ...DEFAULTS };
  private saving = false;
  private readonly crypto: SecretBoxCrypto;
  private readonly userDataDir: string;
  /** 明文 token 需加密回写 */
  private awfTokenNeedsMigrate = false;
  /** 套餐 Key 明文需加密回写 */
  private providerKeysNeedMigrate = false;

  constructor(
    private readonly filePath: string,
    systemLocale?: string,
    crypto?: SecretBoxCrypto,
  ) {
    this.userDataDir = path.dirname(filePath);
    this.crypto = crypto ?? createElectronSafeStorageCrypto();
    this.data = this.load(systemLocale);
    if (
      (this.awfTokenNeedsMigrate && this.data.awf?.token) ||
      this.providerKeysNeedMigrate
    ) {
      // 明文 → 加密迁移
      this.save();
    } else if (this.data.awf?.authInvalidReason) {
      // 解密失败：立刻从磁盘抹掉密文，避免反复读入失败态
      this.save();
    }
  }

  /**
   * 首次启动（无设置文件 / 文件里没有显式 language）时跟随系统语言；
   * 用户改过语言后始终以保存值为准。
   */
  private load(systemLocale?: string): Settings {
    const detected = mapUiLanguage(systemLocale) ?? DEFAULTS.ui.language;
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      const obj = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
      const uiRaw = typeof obj.ui === "object" && obj.ui !== null && !Array.isArray(obj.ui) ? (obj.ui as Record<string, unknown>) : null;
      const stored = uiRaw && typeof uiRaw.language === "string" && (UI_LANGUAGES as readonly string[]).includes(uiRaw.language)
        ? (uiRaw.language as NonNullable<Settings["ui"]["language"]>)
        : detected;
      const settings = sanitizeSettings({ ...obj });
      const withLang = { ...settings, ui: { ...settings.ui, language: stored } };
      return this.unwrapSecretsInPlace(withLang);
    } catch {
      return {
        ...DEFAULTS,
        ui: { ...DEFAULTS.ui, language: detected },
        kernels: {},
        customKernels: [],
        recentProjects: [],
        mcpServers: {},
        skills: { ...DEFAULTS.skills },
        plugins: { ...DEFAULTS.plugins },
        awf: { ...DEFAULTS.awf },
      };
    }
  }

  /** 磁盘 token / 套餐 Key → 内存明文；失败则清空。 */
  private unwrapSecretsInPlace(settings: Settings): Settings {
    const deviceId = getOrCreateDeviceId(this.userDataDir);
    let next = settings;
    const stored = next.awf?.token;
    if (stored) {
      const unwrapped = unwrapStoredSecret(stored, deviceId, this.crypto);
      if (unwrapped.invalidReason) {
        console.warn("[settings] AWF token 解密失败:", unwrapped.invalidReason);
        next = {
          ...next,
          awf: {
            ...next.awf,
            token: undefined,
            authInvalidReason: unwrapped.invalidReason,
          },
        };
      } else {
        if (unwrapped.needsMigrate) this.awfTokenNeedsMigrate = true;
        next = {
          ...next,
          awf: {
            ...next.awf,
            token: unwrapped.plain,
            authInvalidReason: undefined,
          },
        };
      }
    }
    if (next.providers) {
      const { providers, needsMigrate } = unwrapProvidersInPlace(
        next.providers,
        deviceId,
        this.crypto,
      );
      if (needsMigrate) this.providerKeysNeedMigrate = true;
      next = { ...next, providers };
    }
    return next;
  }

  get(): Settings {
    return this.data;
  }

  /** 供渲染端 IPC：Key/token 已脱敏。主进程内部请用 get()。 */
  getForRenderer(): Settings {
    return redactSettingsForRenderer(this.data);
  }

  update(patch: Partial<Settings>): Settings {
    const clean = sanitizeSettingsPatch(patch);
    if (clean.providers) {
      clean.providers = restoreMaskedProviderSecrets(clean.providers, this.data.providers);
    }
    if (clean.awf?.token && isMaskedSecret(clean.awf.token) && this.data.awf?.token) {
      clean.awf = { ...clean.awf, token: this.data.awf.token };
    }
    if (clean.notifiers) {
      clean.notifiers = restoreMaskedNotifierSecrets(clean.notifiers, this.data.notifiers);
    }
    this.data = {
      ...this.data,
      ...clean,
      ui: (() => {
        const merged = { ...this.data.ui, ...(clean.ui ?? {}) };
        // sanitize 用 tune: undefined 表示清除微调
        if (clean.ui && Object.prototype.hasOwnProperty.call(clean.ui, "tune") && clean.ui.tune === undefined) {
          delete merged.tune;
        }
        return merged;
      })(),
      kernels: { ...this.data.kernels, ...(clean.kernels ?? {}) },
      customKernels: clean.customKernels ?? this.data.customKernels ?? [],
      mcpServers: clean.mcpServers ?? this.data.mcpServers,
      skills: clean.skills ?? this.data.skills,
      plugins: clean.plugins ?? this.data.plugins,
      // 整对象替换（允许 {} 清空 defaultModel）
      vasAgent: clean.vasAgent !== undefined ? clean.vasAgent : this.data.vasAgent,
      knowledge: clean.knowledge !== undefined ? clean.knowledge : this.data.knowledge,
      awf: clean.awf
        ? {
            ...clean.awf,
            // 新写入视为有效明文；清掉失效原因
            authInvalidReason: clean.awf.token ? undefined : clean.awf.authInvalidReason,
          }
        : this.data.awf,
      networkProxy:
        clean.networkProxy !== undefined ? clean.networkProxy : this.data.networkProxy,
      sessionCaps: clean.sessionCaps ?? this.data.sessionCaps,
      permissionAllowRules: clean.permissionAllowRules ?? this.data.permissionAllowRules,
      sessionBudget: clean.sessionBudget ?? this.data.sessionBudget,
      tokenBudget:
        clean.tokenBudget !== undefined
          ? { ...this.data.tokenBudget, ...clean.tokenBudget }
          : this.data.tokenBudget,
    };
    if (clean.activeProjectPath === "") delete this.data.activeProjectPath;
    if (this.data.preferredInfoSearch === "") delete this.data.preferredInfoSearch;
    if (this.data.preferredInfoFetch === "") delete this.data.preferredInfoFetch;
    if (clean.awf?.token && !isMaskedSecret(clean.awf.token)) {
      this.awfTokenNeedsMigrate = false;
    }
    if (clean.providers) this.providerKeysNeedMigrate = false;
    this.save();
    return this.data;
  }

  touchProject(dir: string): void {
    if (typeof dir !== "string" || !dir) return;
    const current = Array.isArray(this.data.recentProjects) ? this.data.recentProjects : [];
    const list = current.filter((p) => p && typeof p.path === "string" && p.path !== dir);
    list.unshift({ path: dir, lastOpenedAt: Date.now() });
    this.data = { ...this.data, recentProjects: list.slice(0, 20), activeProjectPath: dir };
    this.save();
  }

  /** 立即写盘（退出前调用，防止防抖窗口内丢失）。 */
  flush(): void {
    this.persist();
  }

  /** 防抖写盘，失败静默（设置丢失可接受，不影响会话）。 */
  private save(): void {
    if (this.saving) return;
    this.saving = true;
    setTimeout(() => {
      this.saving = false;
      this.persist();
    }, 150);
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const disk = this.sealSecretsForDisk(this.data);
      fs.writeFileSync(this.filePath, JSON.stringify(disk, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        /* 非 Unix 或只读 FS：忽略 */
      }
      this.awfTokenNeedsMigrate = false;
      this.providerKeysNeedMigrate = false;
    } catch (err) {
      // 写盘失败不阻断会话，但必须留痕（评审：禁止完全静默）
      console.error("[settings] 持久化失败:", err);
    }
  }

  /** 落盘用副本：AWF token + 套餐 Key 加密；authInvalidReason 不写盘。加密失败则不落明文。 */
  private sealSecretsForDisk(settings: Settings): Settings {
    const { authInvalidReason: _drop, token, ...awfRest } = settings.awf ?? { ...DEFAULTS.awf };
    void _drop;
    const deviceId = getOrCreateDeviceId(this.userDataDir);
    let diskToken: string | undefined;
    if (token) {
      const sealed = sealSecret(token, deviceId, this.crypto);
      if (sealed) diskToken = sealed;
      else {
        console.error("[settings] AWF token 无法加密（safeStorage 不可用），拒绝明文落盘");
      }
    }
    const sealedProviders = sealProvidersForDisk(settings.providers, deviceId, this.crypto);
    if (settings.providers && Object.keys(settings.providers).length > 0 && !this.crypto.isAvailable()) {
      console.error("[settings] 套餐 API Key 无法加密（safeStorage 不可用），拒绝明文落盘");
    }
    return {
      ...settings,
      ...(sealedProviders ? { providers: sealedProviders } : {}),
      awf: {
        ...awfRest,
        ...(diskToken ? { token: diskToken } : {}),
      },
    };
  }
}
