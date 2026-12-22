/**
 * 工作流内核侧 LLM HTTP 客户端（与 src/main/workflow-llm.ts 同构）。
 * 从 env WORKFLOW_LLM_ROUTES 解析路由并发非流式 completion。
 * 双端点网关纠偏见 ./gateway-route-coerce.mjs。
 */
import { randomUUID } from "node:crypto";
import {
  COMMAND_CODE_ANTHROPIC_BASE,
  COMMAND_CODE_OPENAI_BASE,
  coerceCommandCodeRoute,
  coerceOpenCodeGoRoute,
  coerceWorkflowLlmRoute,
  commandCodeProtocolForModel,
  isCommandCodeBaseUrl,
  isOpenCodeGoBaseUrl,
  OPENCODE_GO_ANTHROPIC_BASE,
  OPENCODE_GO_OPENAI_BASE,
  openCodeGoProtocolForModel,
} from "./gateway-route-coerce.mjs";

export const WORKFLOW_LLM_USER_AGENT = "visual-agent-shell/0.1.0";
export {
  COMMAND_CODE_ANTHROPIC_BASE,
  COMMAND_CODE_OPENAI_BASE,
  coerceCommandCodeRoute,
  coerceOpenCodeGoRoute,
  coerceWorkflowLlmRoute,
  commandCodeProtocolForModel,
  isCommandCodeBaseUrl,
  isOpenCodeGoBaseUrl,
  OPENCODE_GO_ANTHROPIC_BASE,
  OPENCODE_GO_OPENAI_BASE,
  openCodeGoProtocolForModel,
};

export function parseRoutes(raw) {
  if (!raw || typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed;
  } catch {
    return {};
  }
}

export function anthropicMessagesUrl(baseURL) {
  const base = String(baseURL).replace(/\/+$/, "");
  if (/\/v1$/i.test(base)) return `${base}/messages`;
  return `${base}/v1/messages`;
}

export function openaiChatCompletionsUrl(baseURL) {
  const base = String(baseURL).replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

/**
 * 从 Anthropic Messages（及常见兼容网关）响应中提取可见 text。
 * 容忍：content 为 string、混有 thinking/tool_use、顶层 text、message/choices 包装。
 * 不把 thinking 块当作最终答复（避免假阳性）；真正无 text 时返回 ""。
 */
export function extractAnthropicResponseText(json) {
  if (json == null || typeof json !== "object") return "";

  const fromBlocks = (content) => {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    const texts = [];
    for (const block of content) {
      if (typeof block === "string") {
        if (block) texts.push(block);
        continue;
      }
      if (!block || typeof block !== "object") continue;
      const type = typeof block.type === "string" ? block.type.toLowerCase() : "";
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
      if (typeof block.text === "string") {
        texts.push(block.text);
        continue;
      }
      if (block.text && typeof block.text === "object" && typeof block.text.value === "string") {
        texts.push(block.text.value);
        continue;
      }
      if ((type === "text" || type === "output_text" || type === "") && typeof block.content === "string") {
        texts.push(block.content);
      }
    }
    return texts.join("");
  };

  const candidates = [];
  if (typeof json.text === "string") candidates.push(json.text);
  if (json.content !== undefined) candidates.push(fromBlocks(json.content));
  if (json.output !== undefined) candidates.push(fromBlocks(json.output));
  const message = json.message && typeof json.message === "object" ? json.message : null;
  if (message) {
    if (typeof message.text === "string") candidates.push(message.text);
    if (message.content !== undefined) candidates.push(fromBlocks(message.content));
  }
  const data = json.data && typeof json.data === "object" ? json.data : null;
  if (data) {
    if (typeof data.text === "string") candidates.push(data.text);
    if (data.content !== undefined) candidates.push(fromBlocks(data.content));
  }
  // 部分网关在 /messages 上仍返回 OpenAI chat 形
  const choice0 = Array.isArray(json.choices) ? json.choices[0] : undefined;
  if (choice0 && typeof choice0 === "object") {
    if (typeof choice0.text === "string") candidates.push(choice0.text);
    const cm = choice0.message && typeof choice0.message === "object" ? choice0.message : null;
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

/** 组装 Anthropic / OpenAI 请求头；OpenCode Go 额外带 x-opencode-session。 */
export function workflowLlmRequestHeaders(route, opts = {}) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    "user-agent": WORKFLOW_LLM_USER_AGENT,
  };
  if (route.kind === "anthropic") {
    headers["x-api-key"] = route.apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else {
    headers.authorization = `Bearer ${route.apiKey}`;
  }
  if (isOpenCodeGoBaseUrl(route.baseURL)) {
    const sid = typeof opts.sessionId === "string" ? opts.sessionId.trim() : "";
    headers["x-opencode-session"] = sid || `vas-${randomUUID()}`;
  }
  return headers;
}

/**
 * 路由解析：domain@difficulty@role → general 回落 → standard 回落 → role@tier → 裸 role → capability 旧键 → __default__。
 *
 * @param {object} routes
 * @param {{ model?: string; capability?: string; tier?: string; domain?: string; role?: string; difficulty?: string }} [opts]
 */
export function pickRoute(routes, { model, capability, tier, domain, role, difficulty } = {}) {
  let hit;
  if (typeof model === "string" && model.includes("/")) {
    hit = routes[model.toLowerCase()] ?? routes[model];
  }
  if (!hit) {
    const d =
      typeof domain === "string" && domain.trim() ? domain.trim().toLowerCase() : "general";
    const r =
      (typeof role === "string" && role.trim()
        ? role.trim().toLowerCase()
        : typeof capability === "string" && capability.trim()
          ? capability.trim().toLowerCase()
          : "") || "";
    let wantDiff = "standard";
    if (typeof difficulty === "string" && difficulty.trim()) {
      wantDiff = difficulty.trim().toLowerCase();
    } else if (typeof tier === "string" && tier.trim()) {
      wantDiff = tier.trim().toLowerCase();
    }

    if (r) {
      const triple = `${d}@${wantDiff}@${r}`;
      if (routes[triple]) hit = routes[triple];
      else {
        const generalTriple = `general@${wantDiff}@${r}`;
        if (d !== "general" && routes[generalTriple]) hit = routes[generalTriple];
        else if (wantDiff !== "standard") {
          const std = `${d}@standard@${r}`;
          if (routes[std]) hit = routes[std];
          else if (d !== "general" && routes[`general@standard@${r}`]) {
            hit = routes[`general@standard@${r}`];
          }
        }
      }
      if (!hit) {
        const byRoleTier =
          routes[`${r}@${wantDiff}`] ??
          (wantDiff === "standard" ? undefined : routes[`${r}@standard`]);
        if (byRoleTier) hit = byRoleTier;
        else if (routes[r]) hit = routes[r];
      }
    }

    if (!hit) {
      const cap = typeof capability === "string" ? capability.trim().toLowerCase() : "";
      if (cap && cap !== r) {
        const want = tier === "easy" || tier === "hard" ? tier : "standard";
        const byTier =
          routes[`${cap}@${want}`] ?? (want === "standard" ? undefined : routes[`${cap}@standard`]);
        if (byTier) hit = byTier;
        else if (routes[cap]) hit = routes[cap];
      }
    }
  }
  if (!hit) hit = routes.__default__;
  return hit ? coerceWorkflowLlmRoute(hit) : hit;
}

/** 与 src/shared/route-groups.ts isRetriableLlmFailure 同构。 */
function isRetriableLlmFailure(error) {
  const msg = String(error ?? "").trim();
  if (!msg) return false;
  const statusMatch = / (\d{3}): /.exec(msg);
  if (statusMatch) {
    const status = Number(statusMatch[1]);
    if (status === 401 || status === 403 || status === 408 || status === 429) return true;
    if (status >= 500 && status <= 599) return true;
    return false;
  }
  return /timeout|first_token_timeout|etimedout|econnreset|econnrefused|enotfound|network|fetch failed|socket hang up/i.test(
    msg,
  );
}

function orderedApiKeyAttempts(primary, alternates) {
  const out = [];
  const seen = new Set();
  for (const k of [primary, ...(Array.isArray(alternates) ? alternates : [])]) {
    const t = typeof k === "string" ? k.trim() : "";
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function lastFailureChunk(error) {
  const parts = String(error).split(" | ");
  return parts[parts.length - 1] ?? error;
}

const DEFAULT_MAX_TOKENS = 8192;
const CONTINUATION_MAX_TOKENS = 16384;
const NETWORK_RETRIES = 2;
const TRUNCATION_NUDGE =
  "上一轮回复因长度上限被截断，且没有可见正文。请直接输出完整最终内容，不要只保留思考过程。";

function isTruncatedWithoutText(error) {
  return /stop_reason=max_tokens|finish_reason=(?:length|max_tokens)/.test(error) && /无 text|无 content/.test(error);
}

function isTransportLlmFailure(error) {
  return !/ \d{3}: /.test(error) && isRetriableLlmFailure(error);
}

function delay(ms, signal) {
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

/**
 * @param {object} route
 * @param {string} prompt
 * @param {{ signal?: AbortSignal; sessionId?: string }} opts
 */
async function completeWithRouteOnce(route, prompt, opts) {
  let maxTokens = DEFAULT_MAX_TOKENS;
  let promptText = prompt;
  let disableThinking = false;
  let continued = false;
  let networkLeft = NETWORK_RETRIES;
  let last = { ok: false, error: "LLM 请求失败" };
  while (true) {
    if (opts.signal?.aborted) return { ok: false, error: "aborted" };
    try {
      last = await postWorkflowLlm(route, promptText, { ...opts, maxTokens, disableThinking });
    } catch (err) {
      last = { ok: false, error: String(err?.message ?? err) };
    }
    if (last.ok) return last;
    if (!continued && isTruncatedWithoutText(last.error)) {
      continued = true;
      maxTokens = Math.min(Math.max(maxTokens * 2, CONTINUATION_MAX_TOKENS), 32000);
      disableThinking = true;
      promptText = `${prompt}\n\n${TRUNCATION_NUDGE}`;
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

async function postWorkflowLlm(route, prompt, opts) {
  route = coerceWorkflowLlmRoute(route);
  if (openCodeGoProtocolForModel(route.model) === "responses" && isOpenCodeGoBaseUrl(route.baseURL)) {
    return {
      ok: false,
      error: `OpenCode Go 模型 ${route.model} 仅支持 /v1/responses，工作流 Host LLM 暂未接入该协议；请改绑 chat 或 messages 模型`,
    };
  }
  const headers = workflowLlmRequestHeaders(route, { sessionId: opts.sessionId });
  const signal = opts.signal;
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;

  if (route.kind === "anthropic") {
    const url = anthropicMessagesUrl(route.baseURL);
    let thinkingEnabled = opts.disableThinking === true;
    let res;
    let textBody;
    while (true) {
      res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: route.model,
          max_tokens: maxTokens,
          ...(thinkingEnabled ? { thinking: { type: "disabled" } } : {}),
          messages: [{ role: "user", content: prompt }],
        }),
        signal,
      });
      textBody = await res.text();
      if (thinkingEnabled && res.status === 400 && /thinking/i.test(textBody)) {
        thinkingEnabled = false;
        continue;
      }
      break;
    }
    if (!res.ok) return { ok: false, error: `${url} ${res.status}: ${textBody.slice(0, 200)}` };
    let json;
    try {
      json = JSON.parse(textBody);
    } catch {
      return { ok: false, error: `${url} 非 JSON` };
    }
    const text = extractAnthropicResponseText(json);
    if (!text) {
      const hint =
        typeof json?.stop_reason === "string"
          ? ` (stop_reason=${json.stop_reason})`
          : Array.isArray(json?.content)
            ? ` (content types: ${json.content.map((b) => b?.type ?? typeof b).join(",") || "empty"})`
            : "";
      return {
        ok: false,
        error: (typeof json.error?.message === "string" && json.error.message) || `Anthropic 响应无 text${hint}`,
      };
    }
    return { ok: true, text, raw: json };
  }

  if (route.kind === "openai-compatible") {
    const url = openaiChatCompletionsUrl(route.baseURL);
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: route.model,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: prompt }],
      }),
      signal,
    });
    const textBody = await res.text();
    if (!res.ok) return { ok: false, error: `${url} ${res.status}: ${textBody.slice(0, 200)}` };
    let json;
    try {
      json = JSON.parse(textBody);
    } catch {
      return { ok: false, error: `${url} 非 JSON` };
    }
    const choice = json.choices?.[0];
    const text = choice?.message?.content;
    if (typeof text !== "string" || !text) {
      const finish = choice?.finish_reason;
      const hint = typeof finish === "string" ? ` (finish_reason=${finish})` : "";
      return { ok: false, error: json.error?.message ?? `OpenAI 响应无 content${hint}` };
    }
    return { ok: true, text, raw: json };
  }

  return { ok: false, error: `未知 kind: ${route.kind}` };
}

async function completeWithKeyFailover(route, prompt, opts) {
  const keys = orderedApiKeyAttempts(route.apiKey, route.apiKeyAlternates);
  const errors = [];
  for (const apiKey of keys) {
    const result = await completeWithRouteOnce({ ...route, apiKey }, prompt, opts);
    if (result.ok) return result;
    errors.push(result.error);
    if (!isRetriableLlmFailure(result.error)) {
      return { ok: false, error: errors.join(" | ") };
    }
  }
  return { ok: false, error: errors.join(" | ") || "无可用 API Key" };
}

function delayMs(ms, signal) {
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

function withTimeoutSignal(parent, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0) {
    return { signal: parent, clear() {}, wasAttemptTimeout() { return false; } };
  }
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const onParent = () => ctrl.abort();
  parent?.addEventListener("abort", onParent, { once: true });
  return {
    signal: ctrl.signal,
    clear() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParent);
    },
    wasAttemptTimeout() {
      return timedOut && !parent?.aborted;
    },
  };
}

/** 与 shared resolveGroupIntentCondition / infer 对齐的轻量子集。 */
function resolveAgentGroupIntent(prompt, policy, explicit, activeIntentId) {
  if (explicit) return explicit;
  const id = typeof activeIntentId === "string" ? activeIntentId.trim().toLowerCase() : "";
  if (id === "compress") return "intent:compress";
  if (id === "review") return "intent:hard";
  if (id === "chat") return "intent:easy";
  const rules = Array.isArray(policy?.rules) ? policy.rules : [];
  const need =
    rules.length > 0 || policy?.strategy === "smart";
  if (!need) return undefined;
  const t = String(prompt ?? "").toLowerCase();
  if (/压缩上下文|context.?compress|summarize.?context|压缩对话/.test(t)) return "intent:compress";
  if (/设计|架构|调试|debug|规划|plan|refactor|难题|复杂/.test(t)) return "intent:hard";
  if (/快问|小改|lookup|查一下|简单|hello|你好|thanks|谢谢/.test(t)) return "intent:easy";
  return undefined;
}

function leafFromAlt(route, alt) {
  return {
    key: route.key,
    kind: alt.kind,
    baseURL: alt.baseURL,
    apiKey: alt.apiKey,
    model: alt.model,
    route: alt.route,
    ...(alt.useProxy === true ? { useProxy: true } : {}),
    ...(Array.isArray(alt.apiKeyAlternates) ? { apiKeyAlternates: alt.apiKeyAlternates } : {}),
  };
}

/**
 * @param {object} route
 * @param {string} prompt
 * @param {AbortSignal | { signal?: AbortSignal; sessionId?: string; groupIntent?: string; activeIntentId?: string }} [signalOrOpts]
 * @param {{ sessionId?: string; groupIntent?: string; activeIntentId?: string }} [maybeOpts] 兼容旧签名
 *
 * Agent 侧策略子集：意图规则提权 + 首字超时 + 全忙再扫；不含 Host 侧 rotate/粘性/上下文重排。
 */
export async function completeWithRoute(route, prompt, signalOrOpts, maybeOpts) {
  if (!route || typeof route !== "object") return { ok: false, error: "无 LLM 路由" };
  let signal;
  let sessionId;
  let groupIntent;
  let activeIntentId;
  if (signalOrOpts && typeof signalOrOpts === "object" && !("aborted" in signalOrOpts)) {
    signal = signalOrOpts.signal;
    sessionId = signalOrOpts.sessionId;
    groupIntent = signalOrOpts.groupIntent;
    activeIntentId = signalOrOpts.activeIntentId;
  } else {
    signal = signalOrOpts;
    sessionId = maybeOpts?.sessionId;
    groupIntent = maybeOpts?.groupIntent;
    activeIntentId = maybeOpts?.activeIntentId;
  }
  if (!activeIntentId && typeof process !== "undefined") {
    activeIntentId = process.env?.VAS_ACTIVE_INTENT_ID;
  }

  const policy = route.groupPolicy && typeof route.groupPolicy === "object" ? route.groupPolicy : null;
  const timeoutMs = policy?.firstTokenTimeoutMs ?? 0;
  const maxRounds = policy?.allBusy?.maxAttempts ?? 1;
  const baseDelayMs = policy?.allBusy?.baseDelayMs ?? 60_000;

  /** @type {object[]} */
  let leaves = [
    { ...route, routeAlternates: undefined },
    ...((Array.isArray(route.routeAlternates) ? route.routeAlternates : []).map((a) => leafFromAlt(route, a))),
  ];

  // 组内意图规则：最后提权（与 Host planCandidateOrder 规则层对齐）
  const intent = resolveAgentGroupIntent(prompt, policy, groupIntent, activeIntentId);
  const rules = Array.isArray(policy?.rules) ? policy.rules : [];
  if (intent && rules.length) {
    const rule = rules.find((r) => r && r.when === intent);
    if (rule?.target) {
      const key = String(rule.target).toLowerCase();
      const hit = leaves.find((l) => String(l.route).toLowerCase() === key);
      if (hit) leaves = [hit, ...leaves.filter((l) => l !== hit)];
    }
  }

  const errors = [];
  for (let round = 0; round < maxRounds; round++) {
    if (signal?.aborted) return { ok: false, error: "aborted" };
    if (round > 0) {
      try {
        await delayMs(Math.min(baseDelayMs * 2 ** (round - 1), 600_000), signal);
      } catch {
        return { ok: false, error: "aborted" };
      }
    }
    for (const leaf of leaves) {
      if (signal?.aborted) return { ok: false, error: errors.join(" | ") || "aborted" };
      const timed = withTimeoutSignal(signal, timeoutMs);
      try {
        const result = await completeWithKeyFailover(leaf, prompt, {
          signal: timed.signal,
          sessionId,
        });
        if (result.ok) return result;
        if (signal?.aborted) {
          errors.push(result.error);
          return { ok: false, error: errors.join(" | ") || "aborted" };
        }
        const errText = timed.wasAttemptTimeout()
          ? `first_token_timeout after ${timeoutMs}ms`
          : result.error;
        errors.push(errText);
        if (!isRetriableLlmFailure(lastFailureChunk(errText))) {
          return { ok: false, error: errors.join(" | ") };
        }
      } finally {
        timed.clear();
      }
    }
    if (maxRounds <= 1) break;
  }
  return { ok: false, error: errors.join(" | ") || "无可用候选" };
}
