/**
 * 模型套餐管理。
 *
 * 两层结构：
 * - **模板**（ProviderTemplate）：内置预设，只是「添加条目的起点」（含 apiKeyManagementUrl 与 builtinModelIds）；
 * - **条目**（ProviderEntry）：provider 注册表里的实体，内置（`builtin:<templateId>`）与自定义（uuid）同表共存，
 *   内置条目被编辑后打 `builtinModified`，不换 id。
 *
 * kind 语义：一条一端点——`anthropic`（→ claude 内核
 * ANTHROPIC_BASE_URL/AUTH_TOKEN）或 `openai-compatible`（→ codex/qwen/gemini
 * OPENAI_BASE_URL/API_KEY）；同一服务商的两种协议 = 两条模板/条目。
 *
 * Key 内存明文；落盘为 safeStorage 信封；IPC settings:get 脱敏（见 docs/security.md）。
 */

import {
  MAGPIE_DOCS_URL,
  MAGPIE_VAS_API_KEY,
  magpieEndpoints,
} from "./magpie-gateway";
import type { ModelTokenPricing } from "./model-pricing";

export type ProviderKind = "anthropic" | "openai-compatible";
export type { ModelTokenPricing };

const MAGPIE_EP = magpieEndpoints();

/** 内置模板（添加起点；不含 key，除非 defaultApiKey）。 */
export interface ProviderTemplate {
  templateId: string;
  name: string;
  kind: ProviderKind;
  baseURL: string;
  builtinModelIds: string[];
  /** key 获取/管理入口 */
  apiKeyManagementUrl?: string;
  keyHint?: string;
  /**
   * 添加条目时预填的 API Key（如 Magpie 本机网关任意 Bearer；
   * 推荐 magpie-<app> 以便 Usage 统计）。
   */
  defaultApiKey?: string;
  /**
   * 公开模型价表 URL（Markdown 可抓取页）；用于「同步价格」。
   * 无此字段则设置页不显示同步按钮。
   */
  pricingCatalogUrl?: string;
  /** 套餐订阅费用备注（展示用，不作计费） */
  planFeeNote?: string;
}

/** 同一供应商套餐池中的一条 API Key。 */
export interface ProviderApiKeySlot {
  id: string;
  /** 可选备注（如「主号」「备用」） */
  label?: string;
  /** Key：内存明文；IPC 可能为掩码；落盘为信封 */
  key: string;
}

/** 注册表条目。 */
export interface ProviderEntry {
  /** `builtin:<templateId>`（内置）或自定义 id */
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  source: "builtin" | "custom";
  /** 来源模板（builtin 条目） */
  templateId?: string;
  options: {
    baseURL: string;
    /**
     * 当前启用的 API Key（注入/路由读取此字段）。
     * 与 apiKeys 池同步：activeApiKeyId 指向的条目之 key。
     */
    apiKey?: string;
    /** 套餐池：同一供应商可多 Key；缺省时由 apiKey 派生单条 */
    apiKeys?: ProviderApiKeySlot[];
    /** 池中当前启用的 Key id；缺省取第一条 */
    activeApiKeyId?: string;
    apiKeyRequired?: boolean;
    /**
     * 用户覆盖的公开价表 URL（优先于模板 pricingCatalogUrl）。
     * 私有/需登录页可能拉不到有效价表，需配合 AI 辅助解析或浏览器登录后的公开镜像。
     */
    pricingCatalogUrl?: string;
  };
  /** modelId → 能力信息 */
  models: Record<string, ProviderModelInfo>;
  defaultModelId?: string;
  /** 内置条目被用户编辑过，不换 id */
  builtinModified?: boolean;
  /** 套餐有效期与额度规则（时间大师；未配置则不参与额度面板） */
  plan?: ProviderPlan;
  /**
   * 该套餐的 HTTP 客户端是否经 settings.networkProxy 出站（缺省 false = 直连）。
   * 仅影响壳层 Host LLM / 模型探活等主进程 fetch；不注入 CLI 内核全局代理。
   */
  useProxy?: boolean;
  /** 价表同步：AI 辅助解析偏好（本机落盘） */
  pricingAssist?: {
    enabled?: boolean;
    /** providerId/modelId；空=默认 analysis 路由 */
    model?: string;
    /** 同步时强制 AI 重抽（忽略规则结果优先） */
    forceLlm?: boolean;
  };
}

export function newProviderApiKeyId(): string {
  return `key-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 明文 Key 上限 300；safeStorage 信封可更长（磁盘迁移读入时）。 */
const PROVIDER_API_KEY_PLAIN_MAX = 300;
const PROVIDER_API_KEY_SEALED_MAX = 24_000;

export function clipProviderApiKeyField(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  // 与 secret-box 信封标记对齐（shared 不依赖 main）
  if (t.startsWith("{") && t.includes('"alg":"safeStorage"')) {
    return t.slice(0, PROVIDER_API_KEY_SEALED_MAX);
  }
  return t.slice(0, PROVIDER_API_KEY_PLAIN_MAX);
}

/** 规范化 Key 池：合并旧单字段 apiKey；保证 active 与 options.apiKey 一致。 */
export function normalizeProviderApiKeys(
  options: ProviderEntry["options"],
): ProviderEntry["options"] {
  const slots: ProviderApiKeySlot[] = [];
  const seen = new Set<string>();
  for (const raw of options.apiKeys ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 80) : "";
    const key = typeof raw.key === "string" ? clipProviderApiKeyField(raw.key) : "";
    if (!id || !key || seen.has(id)) continue;
    seen.add(id);
    const label =
      typeof raw.label === "string" && raw.label.trim()
        ? raw.label.trim().slice(0, 40)
        : undefined;
    slots.push(label ? { id, key, label } : { id, key });
  }
  const legacy =
    typeof options.apiKey === "string" ? clipProviderApiKeyField(options.apiKey) : "";
  if (legacy && !slots.some((s) => s.key === legacy)) {
    // 稳定 id；若 apiKeys 已占用 key-legacy（常见于改写该槽明文），改用 key-migrated，避免同 id 双槽且 active 指回旧 Key
    const id = seen.has("key-legacy") ? "key-migrated" : "key-legacy";
    if (!seen.has(id)) {
      seen.add(id);
      slots.unshift({ id, key: legacy, label: "默认" });
    }
  }
  if (slots.length === 0) {
    const next = { ...options };
    delete next.apiKeys;
    delete next.activeApiKeyId;
    if (!legacy) delete next.apiKey;
    else next.apiKey = legacy;
    return next;
  }
  const activeId =
    typeof options.activeApiKeyId === "string" && slots.some((s) => s.id === options.activeApiKeyId)
      ? options.activeApiKeyId
      : slots[0]!.id;
  const active = slots.find((s) => s.id === activeId) ?? slots[0]!;
  return {
    ...options,
    apiKeys: slots,
    activeApiKeyId: active.id,
    apiKey: active.key,
  };
}

/** 当前注入用的 Key（池 active 或遗留 apiKey）。 */
export function resolveProviderApiKey(entry: Pick<ProviderEntry, "options">): string | undefined {
  const normalized = normalizeProviderApiKeys(entry.options);
  const key = normalized.apiKey?.trim();
  return key || undefined;
}

/** 替换池并同步 active / apiKey。 */
export function withProviderApiKeys(
  entry: ProviderEntry,
  apiKeys: ProviderApiKeySlot[],
  activeApiKeyId?: string,
): ProviderEntry {
  // 池为唯一真源：勿再展开旧 options.apiKey，否则改写 key-legacy 明文时会把旧 Key 以同 id 重新 unshift，active 仍指向旧值。
  const options = normalizeProviderApiKeys({
    baseURL: entry.options.baseURL,
    ...(entry.options.apiKeyRequired === true ? { apiKeyRequired: true } : {}),
    ...(typeof entry.options.pricingCatalogUrl === "string" &&
    entry.options.pricingCatalogUrl.trim()
      ? { pricingCatalogUrl: entry.options.pricingCatalogUrl.trim().slice(0, 500) }
      : {}),
    apiKeys,
    activeApiKeyId,
  });
  return { ...entry, options };
}

/**
 * 模型延迟类别：模型分化为「深度思考型 / 实时响应型」后，
 * 壳层需要知道每条模型属于哪一类，才能做权限分叉、路由建议与成本记账。
 *
 * - realtime：低延迟档（flash / mini / haiku / turbo…），价值在 TTFT 与吞吐；
 * - balanced：默认档（sonnet / chat / 默认模型），不刻意优化任一端；
 * - deliberative：深度思考档（reasoner / reasoning / opus / o 系列…），
 *   成本在 reasoning token 与 wall-clock，不在上下文占用。
 */
export type LatencyClass = "realtime" | "balanced" | "deliberative";

/** 价格档（仅用于成本侧粗排序，不作计费依据）。 */
export type PriceTier = "free" | "low" | "mid" | "high";

/** class 的判定来源（UI 必须展示，避免把默认值当成事实）。 */
export type ModelClassSource = "api" | "table" | "user" | "default";

export interface ProviderModelInfo {
  /**
   * 套餐内模型细粒度启用；缺省 true（省略=启用，向后兼容）。
   * 禁用后不参与路由建议、工作流/直连路由、CLI 模型表与注入默认。
   */
  enabled?: boolean;
  reasoning?: { enabled?: boolean; variants?: string[]; defaultVariant?: string };
  limit?: { context?: number; output?: number };
  /** 模型延迟类别；缺省按前缀表推导，可被探活 API 回填 */
  cls?: LatencyClass;
  /** 价格档；缺省按前缀表推导 */
  priceTier?: PriceTier;
  /**
   * 公开标价缓存（USD / 1M tokens）；同步或种子写入。
   * 不作计费依据；辅助设计与 UI 展示用。
   */
  pricing?: ModelTokenPricing;
  /** 用户手工指定 cls：优先级最高，不被前缀表/探活覆盖 */
  clsPinned?: boolean;
  /**
   * 模型能力标签（多选；不进路由主键）。
   * 供绑定过滤 / AI 建议加权；可人工或 AI 打标。
   */
  capabilities?: string[];
  /** 能力标签来源 */
  capabilitiesSource?: "user" | "ai" | "default";
  /**
   * 模型使用优先级（1–5，越大越优先；省略=中性）。
   * 供 L0/L1「能力+难度→模型」建议排序；仅本机 settings。
   */
  usagePriority?: number;
}

/** 模型启用：缺省 true（向后兼容）。 */
export function isProviderModelEnabled(info?: ProviderModelInfo | null): boolean {
  return info?.enabled !== false;
}

/**
 * 条目内首选可用模型：优先 defaultModelId（若启用），否则第一个启用模型；
 * 全部禁用时回落任意第一个 id（便于设置页仍能指向列表项）。
 */
export function firstEnabledModelId(
  entry: Pick<ProviderEntry, "models" | "defaultModelId">,
): string | undefined {
  const models = entry.models ?? {};
  const ids = Object.keys(models);
  const def = entry.defaultModelId;
  if (def && models[def] !== undefined && isProviderModelEnabled(models[def])) return def;
  const enabled = ids.find((id) => isProviderModelEnabled(models[id]));
  return enabled ?? ids[0];
}

export interface ResolvedModelClass {
  cls: LatencyClass;
  priceTier: PriceTier;
  source: ModelClassSource;
}

/**
 * 额度限制规则（时间大师）：
 * - weekly=自然周 · monthly=自然月 · rolling5h=滚动 5 小时窗
 * - lifetime=长期/充值：自订阅开始（或账本起点）累计，不按周期重置
 */
export interface QuotaRule {
  kind: "weekly" | "monthly" | "rolling5h" | "lifetime";
  /** 窗口内（或累计）token 上限（本地账本估算口径） */
  limitTokens: number;
}

/**
 * 套餐使用意愿：供 AI/规则协助「能力+难度→模型」绑定时加权。
 * 仅本机 settings，不上传 AWF。
 */
export interface PlanUsageIntent {
  /** 自由文本备注，≤500 字 */
  note?: string;
  /** 优先用于这些能力 id 或领域 slug */
  preferFor?: string[];
  /** 尽量避免用于这些能力 id 或领域 slug */
  avoidFor?: string[];
  /** 更倾向承接的难度档 */
  preferTiers?: Array<"easy" | "standard" | "hard">;
}

/** 套餐有效期与额度规则（时间大师）。 */
export interface ProviderPlan {
  /** 订阅开始（ms 时间戳） */
  startedAt?: number;
  /** 订阅结束/到期（ms 时间戳） */
  expiresAt?: number;
  quota: QuotaRule[];
  /** 使用意愿备注（可选） */
  usageIntent?: PlanUsageIntent;
  /**
   * 套餐使用优先级（1–5，越大越优先；省略=中性）。
   * 供 L0/L1 绑定建议在意愿加权之后排序；仅本机 settings。
   */
  usagePriority?: number;
}

export const PROVIDER_TEMPLATES: readonly ProviderTemplate[] = [
  {
    templateId: "bigmodel-coding-plan",
    name: "GLM Coding Plan（智谱 z.cn 套餐）",
    kind: "anthropic",
    baseURL: "https://open.bigmodel.cn/api/anthropic",
    builtinModelIds: ["glm-5.3", "glm-5.3-flash", "glm-4.7"],
    apiKeyManagementUrl: "https://bigmodel.cn/coding-plan/personal/overview",
    keyHint: "bigmodel.cn 的 API Key",
  },
  {
    templateId: "bigmodel-standard-api",
    name: "BigModel API（智谱按量付费）",
    kind: "openai-compatible",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    builtinModelIds: ["glm-5.3", "glm-5.3-flash", "glm-4.7"],
    apiKeyManagementUrl: "https://open.bigmodel.cn",
  },
  {
    templateId: "zai-coding-plan",
    name: "Z.ai Coding Plan（智谱海外）",
    kind: "anthropic",
    baseURL: "https://api.z.ai/api/anthropic",
    builtinModelIds: ["glm-5.3", "glm-5.3-flash"],
    apiKeyManagementUrl: "https://z.ai/subscribe",
  },
  {
    templateId: "moonshot-kimi",
    name: "Kimi for Coding（月之暗面套餐）",
    kind: "anthropic",
    baseURL: "https://api.moonshot.cn/anthropic",
    builtinModelIds: ["kimi-k2-0905-preview", "kimi-k2-turbo-preview"],
    apiKeyManagementUrl: "https://platform.moonshot.cn",
  },
  {
    templateId: "deepseek-api",
    name: "DeepSeek API（Anthropic 端点）",
    kind: "anthropic",
    baseURL: "https://api.deepseek.com/anthropic",
    builtinModelIds: ["deepseek-chat", "deepseek-reasoner"],
    apiKeyManagementUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    templateId: "deepseek-openai-api",
    name: "DeepSeek API（OpenAI 端点）",
    kind: "openai-compatible",
    baseURL: "https://api.deepseek.com/v1",
    builtinModelIds: ["deepseek-chat", "deepseek-reasoner"],
    apiKeyManagementUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    templateId: "xiaomi-mimo",
    name: "MiMo Token Plan（小米，Anthropic 端点）",
    kind: "anthropic",
    baseURL: "https://token-plan-cn.xiaomimimo.com/anthropic",
    builtinModelIds: ["mimo-v2.5-pro"],
    apiKeyManagementUrl: "https://mimo.mi.com/docs/zh-CN/tokenplan/Token%20Plan/subscription",
    keyHint: "tp- 开头的 Token Plan Key",
  },
  {
    templateId: "xiaomi-mimo-openai",
    name: "MiMo Token Plan（小米，OpenAI 端点）",
    kind: "openai-compatible",
    baseURL: "https://token-plan-cn.xiaomimimo.com/v1",
    builtinModelIds: ["mimo-v2.5-pro"],
    apiKeyManagementUrl: "https://mimo.mi.com/docs/zh-CN/tokenplan/Token%20Plan/subscription",
    keyHint: "tp- 开头的 Token Plan Key",
  },
  {
    templateId: "opencode-go-messages",
    name: "OpenCode Go（Anthropic 端点）",
    kind: "anthropic",
    baseURL: "https://opencode.ai/zen/go",
    // 仅 /v1/messages 协议模型（见 https://opencode.ai/docs/go/ Endpoints）
    builtinModelIds: ["minimax-m2.7", "minimax-m3", "qwen3.8-flash", "qwen3.8-max", "qwen3.7-plus"],
    apiKeyManagementUrl: "https://opencode.ai/docs/go",
    keyHint: "OPENCODE_API_KEY（Go/Zen 共用）",
    pricingCatalogUrl: "https://opencode.ai/console/models",
    planFeeNote: "Go 约 $10/mo 起（公开标价，不作计费依据）",
  },
  {
    templateId: "opencode-go-chat",
    name: "OpenCode Go（OpenAI 端点）",
    kind: "openai-compatible",
    baseURL: "https://opencode.ai/zen/go/v1",
    // 仅 /v1/chat/completions 协议模型（GLM/Kimi/Hy/DeepSeek/MiMo 等）
    builtinModelIds: [
      "glm-5.3-flash",
      "glm-5.3",
      "kimi-k3",
      "kimi-k2.7-code",
      "hy4-preview",
      "deepseek-v4-flash",
      "mimo-v2.5-pro",
    ],
    apiKeyManagementUrl: "https://opencode.ai/docs/go",
    keyHint: "OPENCODE_API_KEY（Go/Zen 共用）",
    pricingCatalogUrl: "https://opencode.ai/console/models",
    planFeeNote: "Go 约 $10/mo 起（公开标价，不作计费依据）",
  },
  {
    // Anthropic SDK / Claude Code：base 不含 /v1，客户端会拼 /v1/messages
    // 见 https://commandcode.ai/docs/provider
    // Host LLM / CLI 注入会按 model 纠偏（Claude→messages；Gemini/OSS→chat），见 gateway-route-coerce
    templateId: "commandcode-messages",
    name: "Command Code（Anthropic 端点）",
    kind: "anthropic",
    baseURL: "https://api.commandcode.ai/provider",
    builtinModelIds: [
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001",
      "claude-opus-4-7",
      "claude-sonnet-5",
    ],
    apiKeyManagementUrl: "https://commandcode.ai/docs/provider",
    keyHint: "CMD_API_KEY（Command Code Provider API）",
    pricingCatalogUrl: "https://commandcode.ai/docs/plans/goat",
    planFeeNote: "GOAT $10/mo · 最高约 10x 积分（公开标价，不作计费依据）",
  },
  {
    // OpenAI 兼容：base 含 /v1，请求走 /chat/completions
    // 勿把 Claude 绑到本模板做 Host LLM 以外的用途；纠偏会改打 /messages
    templateId: "commandcode-chat",
    name: "Command Code（OpenAI 端点）",
    kind: "openai-compatible",
    baseURL: "https://api.commandcode.ai/provider/v1",
    builtinModelIds: [
      "gpt-5.4",
      "gpt-5.3-codex",
      "google/gemini-3.8-flash",
      "deepseek/deepseek-v4-flash",
      "z-ai/glm-5.3-flash",
      "moonshotai/Kimi-K2.7-Code",
      "MiniMaxAI/MiniMax-M2.7",
    ],
    apiKeyManagementUrl: "https://commandcode.ai/docs/provider",
    keyHint: "CMD_API_KEY（Command Code Provider API）",
    pricingCatalogUrl: "https://commandcode.ai/docs/plans/goat",
    planFeeNote: "GOAT $10/mo · 最高约 10x 积分（公开标价，不作计费依据）",
  },
  {
    // Magpie 本机统一网关：所有已启用 vendor/subscription/group 模型经一端点暴露。
    // 见 https://usemagpie.ai/docs/integrate ；模型列表请「拉取远程模型」自 /v1/models。
    templateId: "magpie-anthropic",
    name: "Magpie（Anthropic 端点）",
    kind: "anthropic",
    baseURL: MAGPIE_EP.anthropicBaseURL,
    builtinModelIds: [],
    apiKeyManagementUrl: MAGPIE_DOCS_URL,
    keyHint: "本机任意 Bearer；推荐 magpie-vas（Usage 记为 vas）",
    defaultApiKey: MAGPIE_VAS_API_KEY,
  },
  {
    templateId: "magpie-openai",
    name: "Magpie（OpenAI 端点）",
    kind: "openai-compatible",
    baseURL: MAGPIE_EP.openaiBaseURL,
    builtinModelIds: [],
    apiKeyManagementUrl: MAGPIE_DOCS_URL,
    keyHint: "本机任意 Bearer；推荐 magpie-vas（Usage 记为 vas）",
    defaultApiKey: MAGPIE_VAS_API_KEY,
  },
] as const;

export function findProviderTemplate(templateId: string): ProviderTemplate | undefined {
  return PROVIDER_TEMPLATES.find((t) => t.templateId === templateId);
}

/**
 * 常见模型族表：一次性给出上下文窗口 + 延迟类别 + 价格档，避免两处前缀表漂移。
 *
 * 仅当探活 API 未返回、且用户未手填时生效；用户可随时在「模型与套餐」展开条目中
 * 逐模型覆盖（`clsPinned` / `limit.context`）。
 * 匹配：小写、去 `vendor/` 前缀，按表序首个「相等或前缀命中」生效（特殊型号排前）。
 */
const KNOWN_MODEL_FAMILIES: readonly {
  prefixes: readonly string[];
  context: number;
  cls: LatencyClass;
  price: PriceTier;
}[] = [
  // —— OpenAI（推理系列 deliberative；mini 档 realtime）——
  { prefixes: ["gpt-5-mini", "gpt-5-nano", "gpt-4o-mini"], context: 400_000, cls: "realtime", price: "low" },
  { prefixes: ["gpt-5"], context: 400_000, cls: "balanced", price: "high" },
  { prefixes: ["gpt-4.1"], context: 1_047_576, cls: "balanced", price: "mid" },
  { prefixes: ["gpt-4o"], context: 128_000, cls: "realtime", price: "mid" },
  { prefixes: ["o3", "o4"], context: 200_000, cls: "deliberative", price: "high" },
  // —— Anthropic（1M 为 beta 扩展头，默认档 200k；opus 深度档 / haiku 实时档）——
  { prefixes: ["claude-haiku"], context: 200_000, cls: "realtime", price: "low" },
  { prefixes: ["claude-opus"], context: 200_000, cls: "deliberative", price: "high" },
  { prefixes: ["claude-sonnet"], context: 200_000, cls: "balanced", price: "mid" },
  { prefixes: ["claude"], context: 200_000, cls: "balanced", price: "mid" },
  // —— Google（flash 实时档 / pro 均衡档）——
  { prefixes: ["gemini-flash"], context: 1_048_576, cls: "realtime", price: "low" },
  { prefixes: ["gemini"], context: 1_048_576, cls: "balanced", price: "mid" },
  // —— Moonshot（k2-0905/turbo 起 256k，初代 k2 128k）——
  { prefixes: ["kimi-k2-0711"], context: 131_072, cls: "balanced", price: "low" },
  { prefixes: ["kimi-k2-turbo"], context: 262_144, cls: "realtime", price: "low" },
  { prefixes: ["kimi-k2"], context: 262_144, cls: "balanced", price: "mid" },
  { prefixes: ["kimi-latest"], context: 131_072, cls: "balanced", price: "mid" },
  { prefixes: ["moonshot-v1-128k"], context: 131_072, cls: "balanced", price: "mid" },
  { prefixes: ["moonshot-v1-32k"], context: 32_768, cls: "realtime", price: "low" },
  { prefixes: ["moonshot-v1-8k"], context: 8_192, cls: "realtime", price: "low" },
  // —— DeepSeek（reasoner 深度档 / chat 均衡档；V3.1+ / R1 128k）——
  { prefixes: ["deepseek-reasoner", "deepseek-r1"], context: 131_072, cls: "deliberative", price: "high" },
  { prefixes: ["deepseek"], context: 131_072, cls: "balanced", price: "low" },
  // —— 智谱（GLM-4.6 起 200k 档；flash 实时档）——
  { prefixes: ["glm-4.5"], context: 131_072, cls: "balanced", price: "mid" },
  { prefixes: ["glm-flash", "glm-air"], context: 204_800, cls: "realtime", price: "low" },
  { prefixes: ["glm"], context: 204_800, cls: "balanced", price: "mid" },
  // —— 阿里通义 ——
  { prefixes: ["qwen3-235b"], context: 262_144, cls: "balanced", price: "mid" },
  { prefixes: ["qwen3-next"], context: 262_144, cls: "balanced", price: "mid" },
  { prefixes: ["qwen3-flash"], context: 131_072, cls: "realtime", price: "low" },
  { prefixes: ["qwen"], context: 131_072, cls: "balanced", price: "mid" },
  // —— 小米 MiMo ——
  { prefixes: ["mimo"], context: 262_144, cls: "balanced", price: "mid" },
  // —— MiniMax（M1 百万上下文；M2.x 均衡档）——
  { prefixes: ["minimax-m1"], context: 1_000_000, cls: "balanced", price: "mid" },
  { prefixes: ["minimax"], context: 204_800, cls: "balanced", price: "mid" },
];

function normalizeModelId(modelId: string): string {
  return modelId.trim().toLowerCase().replace(/^.*\//, "");
}

function findKnownFamily(modelId: string) {
  const id = normalizeModelId(modelId);
  if (!id) return undefined;
  for (const fam of KNOWN_MODEL_FAMILIES) {
    for (const prefix of fam.prefixes) {
      if (id === prefix || id.startsWith(prefix)) return fam;
    }
  }
  return undefined;
}

/** 常见模型的默认上下文窗口（tokens）；未知型号返回 undefined。 */
export function knownModelContextWindow(modelId: string): number | undefined {
  return findKnownFamily(modelId)?.context;
}

/**
 * 档位标记词：版本化型号常把档位放在中段（`glm-5.3-flash`、`gpt-5-nano`），
 * 纯前缀表匹配不到，需按「词元精确匹配」再判一次。
 * 切分后比对可避免 `minimax` 被 `mini` 误伤。
 */
const DELIBERATIVE_MARKERS = ["reasoner", "reasoning", "thinking", "opus", "max"] as const;
const REALTIME_MARKERS = ["flash", "mini", "nano", "light", "instant", "turbo", "haiku", "small"] as const;

function modelTokens(modelId: string): string[] {
  return normalizeModelId(modelId).split(/[^a-z0-9]+/).filter(Boolean);
}

function markerClass(modelId: string): LatencyClass | undefined {
  const tokens = modelTokens(modelId);
  // 深度档优先：误判成实时档会低估成本，方向更危险
  if (tokens.some((t) => (DELIBERATIVE_MARKERS as readonly string[]).includes(t))) return "deliberative";
  if (tokens.some((t) => (REALTIME_MARKERS as readonly string[]).includes(t))) return "realtime";
  return undefined;
}

/**
 * 解析模型的延迟类别与价格档。
 *
 * 优先级：用户钉死（clsPinned）> 已存/探活回填的 cls > 前缀表 + 档位标记词 > 默认均衡。
 * 未知型号一律返回 `source: "default"`，UI 需展示「默认」而非伪装成事实。
 */
export function resolveModelClass(modelId: string, info?: ProviderModelInfo): ResolvedModelClass {
  if (info?.clsPinned && info.cls) {
    return { cls: info.cls, priceTier: info.priceTier ?? "mid", source: "user" };
  }
  const fam = findKnownFamily(modelId);
  if (info?.cls) {
    return { cls: info.cls, priceTier: info.priceTier ?? fam?.price ?? "mid", source: "api" };
  }
  const marked = markerClass(modelId);
  if (fam || marked) {
    return {
      cls: marked ?? fam!.cls,
      priceTier: info?.priceTier ?? (marked === "realtime" ? "low" : fam?.price ?? "mid"),
      source: "table",
    };
  }
  return { cls: "balanced", priceTier: info?.priceTier ?? "mid", source: "default" };
}

/**
 * 条目内「最深」的一档类别：只要有一条模型是深度思考档，整条按深度档处理。
 * 时间大师等成本侧决策用它做保守判断（宁深勿浅，避免低估成本）。
 */
export function maxLatencyClass(entry: Pick<ProviderEntry, "models">): LatencyClass {
  const order: readonly LatencyClass[] = ["balanced", "deliberative", "realtime"];
  let worst: LatencyClass = "balanced";
  let seen = false;
  for (const id of Object.keys(entry.models ?? {})) {
    if (!isProviderModelEnabled(entry.models?.[id])) continue;
    const { cls } = resolveModelClass(id, entry.models?.[id]);
    if (!seen || order.indexOf(cls) > order.indexOf(worst)) worst = cls;
    seen = true;
  }
  return seen ? worst : "balanced";
}

/**
 * 会话当前模型的类别：内核 → 绑定 provider → 该 provider 下这条模型的元信息。
 *
 * 与 main 侧记账用同一套判定，避免 UI 显示的类别与账本记的不一致。
 * 未绑定 provider 或模型缺失时回落到按型号前缀查表。
 */
export function resolveSessionModelClass(args: {
  kernel?: string;
  model?: string;
  providers?: Record<string, ProviderEntry>;
  kernelProviders?: Record<string, { provider?: string } | undefined>;
}): ResolvedModelClass {
  const model = args.model?.trim();
  if (!model) return { cls: "balanced", priceTier: "mid", source: "default" };
  const providerId = args.kernel ? args.kernelProviders?.[args.kernel]?.provider : undefined;
  const info = providerId ? args.providers?.[providerId]?.models?.[model] : undefined;
  return resolveModelClass(model, info);
}

/** 条目内是否存在深度思考档模型（时间大师「临期优先用」的排除条件）。 */
export function hasDeliberativeModel(entry: Pick<ProviderEntry, "models">): boolean {
  return Object.keys(entry.models ?? {}).some(
    (id) =>
      isProviderModelEnabled(entry.models?.[id]) &&
      resolveModelClass(id, entry.models?.[id]).cls === "deliberative",
  );
}

/** 由模板实例化注册表条目（内置条目 id 固定为 builtin:<templateId>）。 */
export function entryFromTemplate(
  template: ProviderTemplate,
  overrides?: { baseURL?: string; apiKey?: string },
): ProviderEntry {
  const baseURL = overrides?.baseURL?.trim() || template.baseURL;
  const apiKey = overrides?.apiKey?.trim() || template.defaultApiKey;
  return {
    id: `builtin:${template.templateId}`,
    name: template.name,
    kind: template.kind,
    enabled: true,
    source: "builtin",
    templateId: template.templateId,
    options: {
      baseURL,
      ...(apiKey ? { apiKey } : {}),
    },
    models: Object.fromEntries(
      template.builtinModelIds.map((m) => {
        const context = knownModelContextWindow(m);
        return [m, context ? { limit: { context } } : {}];
      }),
    ),
    defaultModelId: template.builtinModelIds[0],
  };
}

/** Magpie 模板 id。 */
export function isMagpieProviderTemplateId(templateId: string | undefined): boolean {
  return templateId === "magpie-anthropic" || templateId === "magpie-openai";
}

export function isProviderKind(v: unknown): v is ProviderKind {
  return v === "anthropic" || v === "openai-compatible";
}

/**
 * 旧 preset schema（初版，键=presetId 的 {preset, apiKey, model?, *Override}）
 * → 新注册表条目。返回新 providers 与旧 presetId→新条目 id 的映射（供绑定改写）。
 */
export function migrateLegacyProviders(
  legacy: Record<string, unknown>,
): { providers: Record<string, ProviderEntry>; presetIdMap: Record<string, string> } {
  const LEGACY_TARGET: Record<string, string> = {
    "glm-plan": "bigmodel-coding-plan",
    "glm-api": "bigmodel-standard-api",
    "kimi-plan": "moonshot-kimi",
    "deepseek-api": "deepseek-api",
    "mimo-plan": "xiaomi-mimo",
    "opencode-go": "opencode-go-messages",
  };
  const providers: Record<string, ProviderEntry> = {};
  const presetIdMap: Record<string, string> = {};
  for (const [presetId, raw] of Object.entries(legacy)) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as {
      preset?: string; apiKey?: string; model?: string;
      anthropicBaseOverride?: string; openaiBaseOverride?: string;
    };
    if (r.preset !== presetId) continue;
    if (presetId === "custom") {
      const id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const base = r.anthropicBaseOverride ?? r.openaiBaseOverride ?? "";
      if (!base) continue;
      providers[id] = {
        id, name: "自定义（迁移）", kind: r.anthropicBaseOverride ? "anthropic" : "openai-compatible",
        enabled: true, source: "custom",
        options: { baseURL: base, apiKey: r.apiKey },
        models: r.model ? { [r.model]: {} } : {},
        defaultModelId: r.model,
      };
      presetIdMap[presetId] = id;
      continue;
    }
    const templateId = LEGACY_TARGET[presetId];
    const template = templateId ? findProviderTemplate(templateId) : undefined;
    if (!template) continue;
    const entry = entryFromTemplate(template);
    const override = template.kind === "anthropic" ? r.anthropicBaseOverride : r.openaiBaseOverride;
    if (override && /^https?:\/\//i.test(override)) entry.options.baseURL = override;
    if (r.apiKey) entry.options.apiKey = r.apiKey;
    if (r.model) {
      entry.models = { [r.model]: {}, ...entry.models };
      entry.defaultModelId = r.model;
    }
    entry.builtinModified = true; // 有 key/覆盖/模型即视为已编辑
    providers[entry.id] = entry;
    presetIdMap[presetId] = entry.id;
  }
  return { providers, presetIdMap };
}
