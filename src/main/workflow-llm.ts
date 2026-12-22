/**
 * 工作流 Host LLM：从 VAS providers + 机器级 capability 绑定组装路由，
 * 并提供 Anthropic / OpenAI 兼容 completion（默认非流式；`onChunk` 时走 OpenAI SSE）。
 * 真内核经 env `WORKFLOW_LLM_ROUTES` 注入后在 workflow-agent 内自行 fetch。
 *
 * 双端点网关（OpenCode Go / Command Code）协议纠偏见 `../shared/gateway-route-coerce`：
 * 组装路由、pick、complete 均走 coerce，避免 model↔endpoint 错配。
 */
import { randomUUID } from "node:crypto";
import type { ProviderEntry, ProviderKind } from "../shared/providers";
import { normalizeProviderApiKeys } from "../shared/providers";
import {
  bumpUsage,
  isRateLimitFailure,
  isRetriableLlmFailure,
  noteRateLimitMoveToEnd,
  orderedApiKeyAttempts,
  parseRouteGroupRef,
  planCandidateOrder,
  routeGroupKeys,
  setStickyRoute,
  stickyKey,
  toRouteGroupRuntimePolicy,
  type RouteCandidateMeta,
  type RouteGroup,
  type RouteGroupIntentCondition,
  type RouteGroupRuntimePolicy,
} from "../shared/route-groups";
import type { DifficultyTier, WorkflowSettings } from "../shared/workflow-settings";
import {
  bindingModelCandidates,
  resolveDefaultCapability,
  resolveDefaultDomain,
  resolveDefaultRole,
  routeBindingKey,
} from "../shared/workflow-settings";
import {
  COMMAND_CODE_ANTHROPIC_BASE,
  COMMAND_CODE_OPENAI_BASE,
  coerceCommandCodeRoute,
  coerceGatewayRoute,
  coerceOpenCodeGoRoute,
  commandCodeProtocolForModel,
  isCommandCodeBaseUrl,
  isOpenCodeGoBaseUrl,
  OPENCODE_GO_ANTHROPIC_BASE,
  OPENCODE_GO_OPENAI_BASE,
  openCodeGoProtocolForModel,
  type CommandCodeProtocol,
  type OpenCodeGoProtocol,
} from "../shared/gateway-route-coerce";
import { providerIsUsable } from "../shared/default-kernel";
import { resolveModelClass } from "../shared/providers";
import { resolveFetch } from "./network-proxy";

/** 裸键 `capability`/`role` 的档位回落顺序（standard 为文档化默认）。 */
const BARE_KEY_TIER_ORDER: readonly DifficultyTier[] = ["standard", "hard", "easy"];

/** OpenCode Go 网关要求稳定会话头；见 https://opencode.ai/docs/go/#where-can-i-use-it */
export const WORKFLOW_LLM_USER_AGENT = "visual-agent-shell/0.1.0";

export {
  COMMAND_CODE_ANTHROPIC_BASE,
  COMMAND_CODE_OPENAI_BASE,
  coerceCommandCodeRoute,
  coerceOpenCodeGoRoute,
  commandCodeProtocolForModel,
  isCommandCodeBaseUrl,
  isOpenCodeGoBaseUrl,
  OPENCODE_GO_ANTHROPIC_BASE,
  OPENCODE_GO_OPENAI_BASE,
  openCodeGoProtocolForModel,
  type CommandCodeProtocol,
  type OpenCodeGoProtocol,
};

/** 路由组 failover 候选（不含嵌套 routeAlternates，避免序列化膨胀）。 */
export type WorkflowLlmRouteAlternate = {
  kind: ProviderKind;
  baseURL: string;
  apiKey: string;
  model: string;
  route: string;
  useProxy?: boolean;
  apiKeyAlternates?: string[];
};

export interface WorkflowLlmRoute {
  /** Conceptual capability (CWF)，或 `__default__` / `providerId/modelId` 直指键 */
  key: string;
  kind: ProviderKind;
  baseURL: string;
  apiKey: string;
  model: string;
  /** Fully-qualified providerId/modelId（与 settings 绑定字符串一致） */
  route: string;
  /** 该路由是否经 settings.networkProxy（来自 ProviderEntry.useProxy） */
  useProxy?: boolean;
  /** 同套餐备用 Key（不含当前 apiKey）；401/429 等可重试错误时轮询 */
  apiKeyAlternates?: string[];
  /** 路由组 / 绑定多模型下的后续候选 */
  routeAlternates?: WorkflowLlmRouteAlternate[];
  /** 来自 settings.routeGroups 的运行时策略（仅 group 键或绑到组时附带） */
  groupPolicy?: RouteGroupRuntimePolicy;
}

export type BuildWorkflowLlmRoutesOpts = {
  routeGroups?: RouteGroup[];
  /** 全局成本偏向；路由组 strategy=inherit 时使用 */
  costBias?: import("../shared/model-pricing").DesignCostBias;
};

/** 网关侧协议纠偏（OpenCode Go → Command Code）；Host LLM / 路由表共用。 */
export function coerceWorkflowLlmRoute(route: WorkflowLlmRoute): WorkflowLlmRoute {
  return coerceGatewayRoute(route);
}

/** 组装 Anthropic / OpenAI 请求头；OpenCode Go 额外带 x-opencode-session。 */
export function workflowLlmRequestHeaders(
  route: Pick<WorkflowLlmRoute, "kind" | "baseURL" | "apiKey">,
  opts: { sessionId?: string } = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    "user-agent": WORKFLOW_LLM_USER_AGENT,
  };
  const apiKey = route.apiKey?.trim() ?? "";
  if (route.kind === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    // 本机网关可无 Key；有 Key 才带 x-api-key
    if (apiKey) headers["x-api-key"] = apiKey;
  } else if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  if (isOpenCodeGoBaseUrl(route.baseURL)) {
    const sid = opts.sessionId?.trim();
    headers["x-opencode-session"] = sid && sid.length > 0 ? sid : `vas-${randomUUID()}`;
  }
  return headers;
}

export function anthropicMessagesUrl(baseURL: string): string {
  const base = baseURL.replace(/\/+$/, "");
  // 已含 /v1 的（含 …/anthropic/v1）直接 /messages；否则补 /v1/messages
  if (/\/v1$/i.test(base)) return `${base}/messages`;
  return `${base}/v1/messages`;
}

/**
 * 从 Anthropic Messages（及常见兼容网关）响应中提取可见 text。
 * 容忍：content 为 string、混有 thinking/tool_use、顶层 text、message/choices 包装。
 * 不把 thinking 块当作最终答复；真正无 text 时返回 ""。
 */
export function extractAnthropicResponseText(json: unknown): string {
  if (json == null || typeof json !== "object") return "";
  const root = json as Record<string, unknown>;

  const fromBlocks = (content: unknown): string => {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    const texts: string[] = [];
    for (const block of content) {
      if (typeof block === "string") {
        if (block) texts.push(block);
        continue;
      }
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      const type = typeof b.type === "string" ? b.type.toLowerCase() : "";
      if (
        type === "thinking" ||
        type === "redacted_thinking" ||
        type === "tool_use" ||
        type === "tool_result" ||
        type === "server_tool_use" ||
        type === "web_search_tool_result"
      ) {
        continue;
      }
      if (typeof b.text === "string") {
        texts.push(b.text);
        continue;
      }
      if (b.text && typeof b.text === "object" && typeof (b.text as { value?: unknown }).value === "string") {
        texts.push((b.text as { value: string }).value);
        continue;
      }
      if ((type === "text" || type === "output_text" || type === "") && typeof b.content === "string") {
        texts.push(b.content);
      }
    }
    return texts.join("");
  };

  const candidates: string[] = [];
  if (typeof root.text === "string") candidates.push(root.text);
  if (root.content !== undefined) candidates.push(fromBlocks(root.content));
  if (root.output !== undefined) candidates.push(fromBlocks(root.output));
  const message = root.message && typeof root.message === "object" ? (root.message as Record<string, unknown>) : null;
  if (message) {
    if (typeof message.text === "string") candidates.push(message.text);
    if (message.content !== undefined) candidates.push(fromBlocks(message.content));
  }
  const data = root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : null;
  if (data) {
    if (typeof data.text === "string") candidates.push(data.text);
    if (data.content !== undefined) candidates.push(fromBlocks(data.content));
  }
  const choice0 = Array.isArray(root.choices) ? root.choices[0] : undefined;
  if (choice0 && typeof choice0 === "object") {
    const c0 = choice0 as Record<string, unknown>;
    if (typeof c0.text === "string") candidates.push(c0.text);
    const cm = c0.message && typeof c0.message === "object" ? (c0.message as Record<string, unknown>) : null;
    if (cm) {
      if (typeof cm.content === "string") candidates.push(cm.content);
      else if (cm.content !== undefined) candidates.push(fromBlocks(cm.content));
      if (typeof cm.text === "string") candidates.push(cm.text);
    }
  }

  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0) return c;
  }
  return "";
}

export function openaiChatCompletionsUrl(baseURL: string): string {
  const base = baseURL.replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

/** 从套餐条目解析单条路由叶（含备用 Key）；不可用返回 undefined。 */
export function resolveProviderModelRoute(
  providers: Record<string, ProviderEntry>,
  routeStr: string,
  key: string,
): WorkflowLlmRoute | undefined {
  const slash = routeStr.indexOf("/");
  if (slash <= 0) return undefined;
  const providerId = routeStr.slice(0, slash);
  const model = routeStr.slice(slash + 1);
  const entry = providers[providerId];
  if (!providerIsUsable(entry)) return undefined;
  const normalized = normalizeProviderApiKeys(entry.options);
  // 允许空 Key（本机 OpenAI 兼容）；请求头侧按需省略 Authorization
  const apiKey = normalized.apiKey?.trim() ?? "";
  const modelInfo = entry.models?.[model];
  if (modelInfo !== undefined && modelInfo.enabled === false) return undefined;
  const alternates = (normalized.apiKeys ?? [])
    .map((s) => s.key.trim())
    .filter((k) => k && k !== apiKey);
  return coerceWorkflowLlmRoute({
    key,
    kind: entry.kind,
    baseURL: entry.options.baseURL,
    apiKey,
    model,
    route: routeStr,
    ...(entry.useProxy === true ? { useProxy: true } : {}),
    ...(alternates.length > 0 ? { apiKeyAlternates: alternates } : {}),
  });
}

function toRouteAlternate(route: WorkflowLlmRoute): WorkflowLlmRouteAlternate {
  return {
    kind: route.kind,
    baseURL: route.baseURL,
    apiKey: route.apiKey,
    model: route.model,
    route: route.route,
    ...(route.useProxy === true ? { useProxy: true } : {}),
    ...(route.apiKeyAlternates?.length
      ? { apiKeyAlternates: route.apiKeyAlternates }
      : {}),
  };
}

/**
 * 将 routeBindings（+ 过渡 capabilityBindings）+ providers 展开为 agent 可用路由表。
 *
 * 键：
 * - `domain@difficulty@role`（新主键）
 * - `role@difficulty` / 裸 `role`（过渡双写，兼容旧 pickRoute）
 * - `__default__`、`providerId/modelId` 直指
 * - `group:<id>` / `rg:<id>`（settings.routeGroups）
 */
export function buildWorkflowLlmRoutes(
  providers: Record<string, ProviderEntry> | undefined,
  workflowSettings: WorkflowSettings,
  opts: BuildWorkflowLlmRoutesOpts = {},
): Record<string, WorkflowLlmRoute> {
  const out: Record<string, WorkflowLlmRoute> = {};
  if (!providers) return out;

  const put = (key: string, routeStr: string): void => {
    const rec = resolveProviderModelRoute(providers, routeStr, key);
    if (!rec) return;
    out[key] = rec;
    out[routeStr.toLowerCase()] = rec;
  };

  for (const entry of Object.values(providers)) {
    if (!providerIsUsable(entry)) continue;
    const modelIds = Object.keys(entry.models ?? {}).filter(
      (id) => entry.models[id]?.enabled !== false,
    );
    if (
      entry.defaultModelId &&
      entry.models[entry.defaultModelId]?.enabled !== false &&
      !modelIds.includes(entry.defaultModelId)
    ) {
      modelIds.unshift(entry.defaultModelId);
    }
    for (const model of modelIds) {
      const routeStr = `${entry.id}/${model}`;
      put(routeStr, routeStr);
    }
  }

  const byRole = new Map<string, Map<string, string>>();

  const candidateMeta = (routeStr: string): RouteCandidateMeta => {
    const slash = routeStr.indexOf("/");
    const meta: RouteCandidateMeta = { route: routeStr };
    if (slash <= 0) return meta;
    const providerId = routeStr.slice(0, slash);
    const modelId = routeStr.slice(slash + 1);
    const entry = providers[providerId];
    const info = entry?.models?.[modelId];
    if (info?.limit?.context && info.limit.context > 0) {
      meta.contextTokens = info.limit.context;
    }
    if (entry) {
      const cls = resolveModelClass(modelId, info);
      meta.cls = cls.cls;
      meta.priceTier = cls.priceTier;
      meta.free = cls.priceTier === "free";
    }
    if (typeof info?.usagePriority === "number") meta.usagePriority = info.usagePriority;
    return meta;
  };

  // 路由组先展开，便于绑定 models 引用 group:<id>
  for (const group of opts.routeGroups ?? []) {
    if (group.enabled === false) continue;
    const leaves: WorkflowLlmRoute[] = [];
    const metaByRoute: Record<string, RouteCandidateMeta> = {};
    for (const candidate of group.candidates) {
      const leaf = resolveProviderModelRoute(providers, candidate, candidate);
      if (!leaf) continue;
      leaves.push(leaf);
      metaByRoute[candidate] = candidateMeta(candidate);
      metaByRoute[candidate.toLowerCase()] = metaByRoute[candidate]!;
    }
    if (leaves.length === 0) continue;
    const [primary, ...rest] = leaves;
    const groupPolicy = toRouteGroupRuntimePolicy(group, metaByRoute, {
      costBias: opts.costBias,
    });
    const groupRoute: WorkflowLlmRoute = {
      ...primary!,
      key: `group:${group.id}`,
      ...(rest.length > 0 ? { routeAlternates: rest.map(toRouteAlternate) } : {}),
      groupPolicy,
    };
    for (const gk of routeGroupKeys(group.id)) {
      out[gk] = { ...groupRoute, key: gk };
    }
  }

  const resolveBindingLeaf = (routeStr: string, key: string): WorkflowLlmRoute | undefined => {
    const trimmed = routeStr.trim();
    if (!trimmed) return undefined;
    const groupId = parseRouteGroupRef(trimmed);
    if (groupId) {
      const hit = out[`group:${groupId}`] ?? out[`rg:${groupId}`];
      return hit ? { ...hit, key } : undefined;
    }
    return resolveProviderModelRoute(providers, trimmed, key);
  };

  const attachAlternates = (
    primary: WorkflowLlmRoute,
    extraModels: string[],
  ): WorkflowLlmRoute => {
    const alts: WorkflowLlmRouteAlternate[] = [...(primary.routeAlternates ?? [])];
    const seen = new Set(alts.map((a) => a.route.toLowerCase()));
    seen.add(primary.route.toLowerCase());
    for (const m of extraModels) {
      const leaf = resolveBindingLeaf(m, m);
      if (!leaf || seen.has(leaf.route.toLowerCase())) continue;
      seen.add(leaf.route.toLowerCase());
      alts.push(toRouteAlternate(leaf));
      if (alts.length >= 16) break;
    }
    return alts.length ? { ...primary, routeAlternates: alts } : primary;
  };

  const emitBinding = (
    domain: string,
    difficulty: string,
    role: string,
    models: string[],
  ): void => {
    const list = models.map((m) => m.trim()).filter(Boolean);
    if (list.length === 0) return;
    const d = domain.trim().toLowerCase() || "general";
    const tier = difficulty.trim().toLowerCase() || "standard";
    const r = role.trim().toLowerCase();
    if (!r) return;
    const triple = routeBindingKey(d, tier, r);
    const primary = resolveBindingLeaf(list[0]!, triple);
    if (!primary) return;
    const withAlts = attachAlternates(primary, list.slice(1));
    out[triple] = withAlts;
    out[`${r}@${tier}`] = { ...withAlts, key: `${r}@${tier}` };
    // 直指物理键仍登记，便于 pick
    if (!parseRouteGroupRef(list[0]!)) {
      out[list[0]!.toLowerCase()] = { ...withAlts, key: list[0]!.toLowerCase() };
    }
    const tiers = byRole.get(r) ?? new Map<string, string>();
    if (!tiers.has(tier)) tiers.set(tier, list[0]!);
    byRole.set(r, tiers);
  };

  for (const binding of workflowSettings.routeBindings ?? []) {
    if (!binding.models?.length) continue;
    emitBinding(binding.domain, binding.difficulty, binding.role, binding.models);
  }

  // 过渡：尚未迁完的 capabilityBindings
  if ((workflowSettings.routeBindings ?? []).length === 0) {
    for (const binding of workflowSettings.capabilityBindings ?? []) {
      const models = bindingModelCandidates(binding);
      if (!models.length) continue;
      const role = binding.capability.trim().toLowerCase();
      const tier: DifficultyTier =
        binding.difficulty === "easy" || binding.difficulty === "hard"
          ? binding.difficulty
          : "standard";
      const domain =
        role.includes(".") && /^[a-z][a-z0-9_-]+/.test(role.split(".")[0]!)
          ? role.split(".")[0]!
          : "general";
      emitBinding(domain, tier, role, models);
    }
  }

  for (const [role, tiers] of byRole) {
    for (const tier of BARE_KEY_TIER_ORDER) {
      const routeStr = tiers.get(tier);
      if (!routeStr) continue;
      const leaf = resolveBindingLeaf(routeStr, role);
      if (leaf) {
        out[role] = leaf;
        break;
      }
    }
    if (!out[role]) {
      const first = tiers.values().next().value;
      if (first) {
        const leaf = resolveBindingLeaf(first, role);
        if (leaf) out[role] = leaf;
      }
    }
  }

  const defaultRole = resolveDefaultRole(workflowSettings).toLowerCase();
  const defaultDomain = resolveDefaultDomain(workflowSettings).toLowerCase();
  const defaultTriple = routeBindingKey(defaultDomain, "standard", defaultRole);
  if (out[defaultTriple]) {
    out.__default__ = out[defaultTriple];
  } else if (out[defaultRole]) {
    out.__default__ = out[defaultRole];
  } else {
    for (const entry of Object.values(providers)) {
      if (!providerIsUsable(entry)) continue;
      const model =
        (entry.defaultModelId && entry.models[entry.defaultModelId]?.enabled !== false
          ? entry.defaultModelId
          : undefined) ??
        Object.keys(entry.models).find((id) => entry.models[id]?.enabled !== false);
      if (!model) continue;
      put("__default__", `${entry.id}/${model}`);
      put(defaultRole, `${entry.id}/${model}`);
      put(defaultTriple, `${entry.id}/${model}`);
      break;
    }
  }

  // 兼容旧调用：defaultCapability 别名
  const defaultCap = resolveDefaultCapability(workflowSettings).toLowerCase();
  if (!out[defaultCap] && out[defaultRole]) {
    out[defaultCap] = out[defaultRole];
  }

  return out;
}

export function serializeWorkflowLlmRoutes(routes: Record<string, WorkflowLlmRoute>): string {
  return JSON.stringify(routes);
}

function parseRouteAlternate(v: unknown): WorkflowLlmRouteAlternate | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  if (r.kind !== "anthropic" && r.kind !== "openai-compatible") return undefined;
  if (typeof r.baseURL !== "string" || typeof r.apiKey !== "string" || typeof r.model !== "string") {
    return undefined;
  }
  const route = typeof r.route === "string" ? r.route : r.model;
  const altKeys = Array.isArray(r.apiKeyAlternates)
    ? r.apiKeyAlternates.filter((k): k is string => typeof k === "string" && k.trim().length > 0)
    : undefined;
  return {
    kind: r.kind,
    baseURL: r.baseURL,
    apiKey: r.apiKey,
    model: r.model,
    route,
    ...(r.useProxy === true ? { useProxy: true } : {}),
    ...(altKeys?.length ? { apiKeyAlternates: altKeys } : {}),
  };
}

export function parseWorkflowLlmRoutes(raw: string | undefined): Record<string, WorkflowLlmRoute> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, WorkflowLlmRoute> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const v = value as Record<string, unknown>;
      if (v.kind !== "anthropic" && v.kind !== "openai-compatible") continue;
      if (typeof v.baseURL !== "string" || typeof v.apiKey !== "string" || typeof v.model !== "string") continue;
      const route = typeof v.route === "string" ? v.route : `${key}/${v.model}`;
      const altKeys = Array.isArray(v.apiKeyAlternates)
        ? v.apiKeyAlternates.filter((k): k is string => typeof k === "string" && k.trim().length > 0)
        : undefined;
      const routeAlts = Array.isArray(v.routeAlternates)
        ? v.routeAlternates
            .map(parseRouteAlternate)
            .filter((x): x is WorkflowLlmRouteAlternate => !!x)
            .slice(0, 16)
        : undefined;
      const groupPolicy =
        v.groupPolicy && typeof v.groupPolicy === "object" && !Array.isArray(v.groupPolicy)
          ? (v.groupPolicy as RouteGroupRuntimePolicy)
          : undefined;
      out[key] = {
        key,
        kind: v.kind,
        baseURL: v.baseURL,
        apiKey: v.apiKey,
        model: v.model,
        route,
        ...(v.useProxy === true ? { useProxy: true } : {}),
        ...(altKeys?.length ? { apiKeyAlternates: altKeys } : {}),
        ...(routeAlts?.length ? { routeAlternates: routeAlts } : {}),
        ...(groupPolicy ? { groupPolicy } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

export type CompleteWorkflowLlmResult =
  | { ok: true; text: string; raw?: unknown }
  | { ok: false; error: string };

export type CompleteWorkflowLlmOpts = {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  maxTokens?: number;
  /** OpenCode Go 等网关用的稳定会话 id（缺省自动生成） */
  sessionId?: string;
  /** 多轮消息；缺省为单条 user=prompt */
  messages?: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  /** 关闭 Key/路由组 failover（单测或显式单次尝试） */
  disableFailover?: boolean;
  /** 组内意图条件（覆盖启发式） */
  groupIntent?: RouteGroupIntentCondition;
  /** 全局意图档案 id（如 compress → intent:compress） */
  activeIntentId?: string;
  /** 单次候选超时覆盖（ms）；缺省用 groupPolicy.firstTokenTimeoutMs */
  firstTokenTimeoutMs?: number;
  /**
   * OpenAI 兼容 SSE：每段 `delta.content` 回调一次（增量文本）。
   * 设置后 openai-compatible 路由走 `stream:true`；Anthropic 仍非流式。
   */
  onChunk?: (delta: string) => void;
};

/** 本机慢速模型（如 Qwen4 ~10 tok/s）默认 4k，避免 8k 空等十余分钟。 */
const DEFAULT_MAX_TOKENS = 4096;
const CONTINUATION_MAX_TOKENS = 8192;
const NETWORK_RETRIES = 2;
const TRUNCATION_NUDGE =
  "上一轮回复因长度上限被截断，且没有可见正文。请直接输出完整最终内容，不要只保留思考过程。";

function isTruncatedWithoutText(error: string): boolean {
  return /stop_reason=max_tokens|finish_reason=(?:length|max_tokens)/.test(error) && /无 text|无 content/.test(error);
}

function isTransportLlmFailure(error: string): boolean {
  return !/ \d{3}: /.test(error) && isRetriableLlmFailure(error);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}

/** 单次请求（无 failover）；供内部与单测。截断无正文会续写一次，瞬时网络错误会重试。 */
export async function completeWorkflowLlmOnce(
  route: WorkflowLlmRoute,
  prompt: string,
  opts: CompleteWorkflowLlmOpts = {},
): Promise<CompleteWorkflowLlmResult> {
  let maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
  let messages =
    opts.messages && opts.messages.length > 0
      ? opts.messages
      : ([{ role: "user" as const, content: prompt }]);
  let disableThinking = false;
  let continued = false;
  let networkLeft = NETWORK_RETRIES;
  let last: CompleteWorkflowLlmResult;
  while (true) {
    if (opts.signal?.aborted) return { ok: false, error: "aborted" };
    last = await postWorkflowLlm(route, prompt, { ...opts, maxTokens, messages, disableThinking });
    if (last.ok) return last;
    if (!continued && isTruncatedWithoutText(last.error)) {
      continued = true;
      maxTokens = Math.min(Math.max(maxTokens * 2, CONTINUATION_MAX_TOKENS), 32000);
      disableThinking = true;
      const tail = messages[messages.length - 1];
      messages =
        tail?.role === "user"
          ? [...messages.slice(0, -1), { role: "user", content: `${tail.content}\n\n${TRUNCATION_NUDGE}` }]
          : [...messages, { role: "user", content: TRUNCATION_NUDGE }];
      continue;
    }
    if (networkLeft > 0 && isTransportLlmFailure(last.error)) {
      networkLeft -= 1;
      try {
        await delay(400 * (NETWORK_RETRIES - networkLeft), opts.signal);
      } catch {
        return { ok: false, error: "aborted" };
      }
      continue;
    }
    if (networkLeft < NETWORK_RETRIES) {
      return { ok: false, error: `${last.error}（已重试 ${NETWORK_RETRIES - networkLeft} 次）` };
    }
    return last;
  }
}

async function postWorkflowLlm(
  route: WorkflowLlmRoute,
  prompt: string,
  opts: CompleteWorkflowLlmOpts & { disableThinking?: boolean },
): Promise<CompleteWorkflowLlmResult> {
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
  const messages =
    opts.messages && opts.messages.length > 0
      ? opts.messages
      : ([{ role: "user" as const, content: prompt }]);
  const effective = coerceWorkflowLlmRoute(route);
  const fetchImpl =
    opts.fetchImpl ??
    resolveFetch({ useProxy: route.useProxy === true || effective.useProxy === true });
  if (openCodeGoProtocolForModel(effective.model) === "responses" && isOpenCodeGoBaseUrl(effective.baseURL)) {
    return {
      ok: false,
      error: `OpenCode Go 模型 ${effective.model} 仅支持 /v1/responses，工作流 Host LLM 暂未接入该协议；请改绑 chat（/chat/completions）或 messages（/messages）模型`,
    };
  }
  const headers = workflowLlmRequestHeaders(effective, { sessionId: opts.sessionId });
  try {
    if (effective.kind === "anthropic") {
      const url = anthropicMessagesUrl(effective.baseURL);
      // Anthropic Messages：system 单独字段；其余仅 user/assistant
      let system: string | undefined;
      const anthMessages: Array<{ role: "user" | "assistant"; content: string }> = [];
      for (const m of messages) {
        if (m.role === "system") {
          system = system ? `${system}\n${m.content}` : m.content;
          continue;
        }
        anthMessages.push({ role: m.role, content: m.content });
      }
      if (anthMessages.length === 0) {
        anthMessages.push({ role: "user", content: prompt || "" });
      }
      let thinkingEnabled = opts.disableThinking === true;
      let res: Response;
      let textBody: string;
      while (true) {
        res = await fetchImpl(url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: effective.model,
            max_tokens: maxTokens,
            ...(system ? { system } : {}),
            ...(thinkingEnabled ? { thinking: { type: "disabled" } } : {}),
            messages: anthMessages,
          }),
          signal: opts.signal,
        });
        textBody = await res.text();
        if (thinkingEnabled && res.status === 400 && /thinking/i.test(textBody)) {
          thinkingEnabled = false;
          continue;
        }
        break;
      }
      if (!res.ok) return { ok: false, error: `${url} ${res.status}: ${textBody.slice(0, 200)}` };
      const json = JSON.parse(textBody) as {
        content?: unknown;
        stop_reason?: string;
        error?: { message?: string };
      };
      const text = extractAnthropicResponseText(json);
      if (!text) {
        const hint =
          typeof json.stop_reason === "string"
            ? ` (stop_reason=${json.stop_reason})`
            : Array.isArray(json.content)
              ? ` (content types: ${(json.content as Array<{ type?: string }>).map((b) => b?.type ?? typeof b).join(",") || "empty"})`
              : "";
        return {
          ok: false,
          error: (typeof json.error?.message === "string" && json.error.message) || `Anthropic 响应无 text${hint}`,
        };
      }
      return { ok: true, text, raw: json };
    }

    const url = openaiChatCompletionsUrl(effective.baseURL);
    if (opts.onChunk) {
      return streamOpenAiChatCompletions({
        url,
        headers,
        model: effective.model,
        maxTokens,
        messages,
        fetchImpl,
        signal: opts.signal,
        onChunk: opts.onChunk,
      });
    }
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: effective.model,
        max_tokens: maxTokens,
        messages,
      }),
      signal: opts.signal,
    });
    const textBody = await res.text();
    if (!res.ok) return { ok: false, error: `${url} ${res.status}: ${textBody.slice(0, 200)}` };
    const json = JSON.parse(textBody) as {
      choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
      error?: { message?: string };
    };
    const choice = json.choices?.[0];
    const text = choice?.message?.content;
    if (typeof text !== "string" || !text) {
      const finish = choice?.finish_reason;
      const hint = typeof finish === "string" ? ` (finish_reason=${finish})` : "";
      return { ok: false, error: json.error?.message ?? `OpenAI 响应无 content${hint}` };
    }
    return { ok: true, text, raw: json };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  }
}

/**
 * OpenAI `/v1/chat/completions` SSE 消费：解析 `data: {... delta.content ...}`，拼出全文。
 * @param opts.onChunk 每段增量文本（供 UI `assistant.chunk` 追加渲染）
 */
async function streamOpenAiChatCompletions(opts: {
  url: string;
  headers: Record<string, string>;
  model: string;
  maxTokens: number;
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  onChunk: (delta: string) => void;
}): Promise<CompleteWorkflowLlmResult> {
  const res = await opts.fetchImpl(opts.url, {
    method: "POST",
    headers: opts.headers,
    body: JSON.stringify({
      model: opts.model,
      max_tokens: opts.maxTokens,
      messages: opts.messages,
      stream: true,
    }),
    signal: opts.signal,
  });
  if (!res.ok) {
    const textBody = await res.text().catch(() => "");
    return { ok: false, error: `${opts.url} ${res.status}: ${textBody.slice(0, 200)}` };
  }
  if (!res.body) return { ok: false, error: `${opts.url}: 缺少 SSE body` };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let text = "";
  let finishReason: string | undefined;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf("\n")) >= 0) {
      let line = buf.slice(0, sep);
      buf = buf.slice(sep + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const chunk = JSON.parse(payload) as {
          choices?: Array<{ finish_reason?: string | null; delta?: { content?: string } }>;
          error?: { message?: string };
        };
        if (typeof chunk.error?.message === "string" && chunk.error.message) {
          return { ok: false, error: chunk.error.message };
        }
        const choice = chunk.choices?.[0];
        const delta = choice?.delta?.content;
        if (typeof delta === "string" && delta) {
          text += delta;
          opts.onChunk(delta);
        }
        if (typeof choice?.finish_reason === "string" && choice.finish_reason) {
          finishReason = choice.finish_reason;
        }
      } catch {
        // 半截 JSON 或非 JSON 注释行：忽略，等后续帧
      }
    }
  }
  if (!text) {
    const hint = finishReason ? ` (finish_reason=${finishReason})` : "";
    return { ok: false, error: `OpenAI 流式响应无 content${hint}` };
  }
  return { ok: true, text, raw: { stream: true, finish_reason: finishReason } };
}

async function completeWithKeyFailover(
  route: WorkflowLlmRoute,
  prompt: string,
  opts: CompleteWorkflowLlmOpts,
): Promise<CompleteWorkflowLlmResult> {
  const keys = orderedApiKeyAttempts(route.apiKey, route.apiKeyAlternates);
  // 无 Key 仍尝试一次（本机网关）；有 Key 则按池轮询
  const attempts = keys.length > 0 ? keys : [""];
  const errors: string[] = [];
  for (const apiKey of attempts) {
    const result = await completeWorkflowLlmOnce({ ...route, apiKey }, prompt, opts);
    if (result.ok) return result;
    errors.push(result.error);
    if (!isRetriableLlmFailure(result.error)) {
      return { ok: false, error: errors.join(" | ") };
    }
  }
  return { ok: false, error: errors.join(" | ") || "无可用 API Key" };
}

function lastFailureChunk(error: string): string {
  const parts = error.split(" | ");
  return parts[parts.length - 1] ?? error;
}

function leafFromAlternate(
  key: string,
  alt: WorkflowLlmRouteAlternate,
  groupPolicy?: RouteGroupRuntimePolicy,
): WorkflowLlmRoute {
  return {
    key,
    kind: alt.kind,
    baseURL: alt.baseURL,
    apiKey: alt.apiKey,
    model: alt.model,
    route: alt.route,
    ...(alt.useProxy === true ? { useProxy: true } : {}),
    ...(alt.apiKeyAlternates?.length ? { apiKeyAlternates: alt.apiKeyAlternates } : {}),
    ...(groupPolicy ? { groupPolicy } : {}),
  };
}

/** 将 groupPolicy 规划出的 route 序映射为可尝试的叶路由列表。 */
export function orderedLeavesForAttempt(
  route: WorkflowLlmRoute,
  prompt: string,
  opts: Pick<
    CompleteWorkflowLlmOpts,
    "sessionId" | "groupIntent" | "activeIntentId" | "messages"
  > = {},
): WorkflowLlmRoute[] {
  const policy = route.groupPolicy;
  const pool: WorkflowLlmRoute[] = [
    { ...route, routeAlternates: undefined },
    ...(route.routeAlternates ?? []).map((a) => leafFromAlternate(route.key, a, policy)),
  ];
  if (!policy) return pool;

  const promptText =
    opts.messages?.map((m) => m.content).join("\n") || prompt || "";
  const ordered = planCandidateOrder({
    baseRoutes: pool.map((r) => r.route),
    policy,
    promptText,
    sessionId: opts.sessionId,
    intent: opts.groupIntent,
    activeIntentId: opts.activeIntentId,
  });
  const byRoute = new Map(pool.map((r) => [r.route.toLowerCase(), r]));
  const out: WorkflowLlmRoute[] = [];
  for (const id of ordered) {
    const hit = byRoute.get(id.toLowerCase());
    if (hit) out.push(hit);
  }
  // 保底：规划结果漏掉的仍追加
  for (const leaf of pool) {
    if (!out.some((r) => r.route.toLowerCase() === leaf.route.toLowerCase())) out.push(leaf);
  }
  return out;
}

type AttemptOpts = CompleteWorkflowLlmOpts & {
  __clearTimeout?: () => void;
  __wasAttemptTimeout?: () => boolean;
};

function withAttemptTimeout(opts: CompleteWorkflowLlmOpts, timeoutMs: number): AttemptOpts {
  if (!timeoutMs || timeoutMs <= 0) return opts;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const parent = opts.signal;
  const onParentAbort = () => ctrl.abort();
  parent?.addEventListener("abort", onParentAbort, { once: true });
  const wrapped: AttemptOpts = {
    ...opts,
    signal: ctrl.signal,
  };
  wrapped.__clearTimeout = () => {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onParentAbort);
  };
  wrapped.__wasAttemptTimeout = () => timedOut && !parent?.aborted;
  return wrapped;
}

/**
 * 非流式 completion；供单测与 Host LLM 内核。
 * 默认启用：同套餐 Key 池 failover → 路由组/绑定 routeAlternates failover。
 * 若带 groupPolicy：策略排序、限流重排、首字超时、全忙退避、粘性。
 * agent 侧有同构实现（resources/workflow-llm-client.mjs）。
 */
export async function completeWorkflowLlm(
  route: WorkflowLlmRoute,
  prompt: string,
  opts: CompleteWorkflowLlmOpts = {},
): Promise<CompleteWorkflowLlmResult> {
  if (opts.disableFailover) {
    return completeWorkflowLlmOnce(route, prompt, opts);
  }

  const policy = route.groupPolicy;
  const timeoutMs = opts.firstTokenTimeoutMs ?? policy?.firstTokenTimeoutMs ?? 0;
  const maxRounds = policy?.allBusy?.maxAttempts ?? 1;
  const baseDelayMs = policy?.allBusy?.baseDelayMs ?? 60_000;
  const errors: string[] = [];

  for (let round = 0; round < maxRounds; round++) {
    if (opts.signal?.aborted) return { ok: false, error: "aborted" };
    if (round > 0) {
      const wait = Math.min(baseDelayMs * 2 ** (round - 1), 600_000);
      try {
        await delay(wait, opts.signal);
      } catch {
        return { ok: false, error: "aborted" };
      }
    }

    const leaves = orderedLeavesForAttempt(route, prompt, opts);
    let allRetriable = true;

    for (const leaf of leaves) {
      if (opts.signal?.aborted) {
        return { ok: false, error: errors.join(" | ") || "aborted" };
      }
      const attemptOpts = withAttemptTimeout(opts, timeoutMs);
      try {
        const result = await completeWithKeyFailover(leaf, prompt, attemptOpts);
        if (result.ok) {
          if (policy) {
            bumpUsage(policy.groupId, leaf.route);
            const sKey = stickyKey(policy.groupId, opts.sessionId, policy.sessionStickiness);
            setStickyRoute(sKey, leaf.route, policy.sessionStickiness);
          }
          return result;
        }
        // 父级取消：立即停，不 failover
        if (opts.signal?.aborted) {
          errors.push(result.error);
          return { ok: false, error: errors.join(" | ") || "aborted" };
        }
        const timedOut = attemptOpts.__wasAttemptTimeout?.() === true;
        const errText = timedOut
          ? `first_token_timeout after ${timeoutMs}ms`
          : result.error;
        errors.push(errText);
        const chunk = lastFailureChunk(errText);
        if (policy && policy.onRateLimit === "move_to_end" && isRateLimitFailure(chunk)) {
          noteRateLimitMoveToEnd(
            policy.groupId,
            leaves.map((l) => l.route),
            leaf.route,
          );
        }
        if (!isRetriableLlmFailure(chunk)) {
          allRetriable = false;
          return { ok: false, error: errors.join(" | ") };
        }
      } finally {
        attemptOpts.__clearTimeout?.();
      }
    }

    if (!allRetriable || maxRounds <= 1) break;
  }

  return { ok: false, error: errors.join(" | ") || "无可用候选" };
}

/** 按 step 解析路由：直指 model → capability → __default__ */
/**
 * 与引擎侧 `pickRoute`（resources/workflow-llm-client.mjs）保持同序：不传 tier 等价
 * standard，故既有调用方（设计 LLM / 协作 / AWF 节点）行为不变。
 */
export function pickWorkflowLlmRoute(
  routes: Record<string, WorkflowLlmRoute>,
  opts: {
    model?: string;
    capability?: string;
    tier?: DifficultyTier;
    /** 与 role 联用时优先查 domain@difficulty@role 三元组 */
    domain?: string;
    role?: string;
  },
): WorkflowLlmRoute | undefined {
  let hit: WorkflowLlmRoute | undefined;
  if (typeof opts.model === "string" && opts.model.includes("/")) {
    hit = routes[opts.model.toLowerCase()] ?? routes[opts.model];
  }
  const want: DifficultyTier =
    opts.tier === "easy" || opts.tier === "hard" ? opts.tier : "standard";
  if (!hit) {
    const domain = typeof opts.domain === "string" ? opts.domain.trim().toLowerCase() : "";
    const role =
      (typeof opts.role === "string" && opts.role.trim().toLowerCase()) ||
      (typeof opts.capability === "string" ? opts.capability.trim().toLowerCase() : "");
    if (domain && role) {
      const triple = routeBindingKey(domain, want, role);
      hit = routes[triple];
      if (!hit && want !== "standard") {
        hit = routes[routeBindingKey(domain, "standard", role)];
      }
    }
  }
  if (!hit) {
    const cap = typeof opts.capability === "string" ? opts.capability.trim().toLowerCase() : "";
    if (cap) {
      const byTier =
        routes[`${cap}@${want}`] ?? (want === "standard" ? undefined : routes[`${cap}@standard`]);
      if (byTier) hit = byTier;
      else if (routes[cap]) hit = routes[cap];
    }
  }
  if (!hit) hit = routes.__default__;
  return hit ? coerceWorkflowLlmRoute(hit) : undefined;
}
