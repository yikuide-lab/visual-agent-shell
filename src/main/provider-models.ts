/**
 * Provider 模型列表探活 —— 对齐 dsh-llm-pi-ai discovery。
 *
 * - openai-compatible → GET {baseURL}/models + Authorization: Bearer
 * - anthropic → GET {root}/v1/models?limit=1000 + x-api-key + anthropic-version
 *
 * 结果仅作候选；是否写入 ProviderEntry.models 由渲染端勾选决定。
 */
import type { ProviderKind } from "../shared/providers";
import { resolveFetch } from "./network-proxy";

export interface DiscoveredProviderModel {
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
}

export type DiscoverModelsResult =
  | { ok: true; models: DiscoveredProviderModel[]; url: string }
  | { ok: false; error: string };

const ANTHROPIC_VERSION = "2023-06-01";
const ANTHROPIC_MODEL_LIMIT = 1000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

function capacity(...candidates: readonly unknown[]): number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate > 0) return candidate;
  }
  return undefined;
}

function label(...candidates: readonly unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return undefined;
}

/** OpenAI: `{base}/models`；Anthropic: `{root}/v1/models`（剥尾 `/v1`）。 */
export function listingUrl(baseURL: string, kind: ProviderKind): string {
  const base = baseURL.replace(/\/+$/, "");
  if (kind !== "anthropic") return `${base}/models`;
  const root = base.endsWith("/v1") ? base.slice(0, -3) : base;
  return `${root}/v1/models?limit=${String(ANTHROPIC_MODEL_LIMIT)}`;
}

type ListingAuth = "anthropic" | "bearer";

export interface ListingCandidate {
  url: string;
  auth: ListingAuth;
}

/**
 * 探活候选 URL。
 * 国内 Anthropic 兼容网关（MiMo / Moonshot / DeepSeek 等）常用 `…/anthropic` 跑 messages，
 * 但不实现 Anthropic 原生 `GET …/v1/models`；模型列表在同主机 OpenAI 侧 `/v1/models`。
 * 故 anthropic kind 在主候选后追加剥离 `/anthropic` 的 Bearer 回退。
 */
export function listingCandidates(baseURL: string, kind: ProviderKind): ListingCandidate[] {
  const base = baseURL.replace(/\/+$/, "");
  if (kind !== "anthropic") {
    return [{ url: `${base}/models`, auth: "bearer" }];
  }
  const anthropicRoot = base.endsWith("/v1") ? base.slice(0, -3) : base;
  const out: ListingCandidate[] = [
    { url: `${anthropicRoot}/v1/models?limit=${String(ANTHROPIC_MODEL_LIMIT)}`, auth: "anthropic" },
  ];
  // …/anthropic 或 …/api/anthropic → 同主机 OpenAI 列表
  const stripped = anthropicRoot.replace(/\/anthropic$/i, "");
  if (stripped !== anthropicRoot && stripped.length > 0) {
    out.push({ url: `${stripped}/v1/models`, auth: "bearer" });
    out.push({ url: `${stripped}/models`, auth: "bearer" });
  }
  // 少数网关把列表挂在 anthropic 前缀下
  out.push({ url: `${anthropicRoot}/models`, auth: "bearer" });
  // 去重保序
  const seen = new Set<string>();
  return out.filter((c) => {
    if (seen.has(c.url)) return false;
    seen.add(c.url);
    return true;
  });
}

export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** API key 只能进 HTTP header：拒绝空白与非 Latin1。 */
export function normalizeProbeApiKey(raw: string | undefined): { ok: true; value?: string } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) > 0xff) {
      return { ok: false, error: "API Key 含非法字符，请粘贴原始 Key" };
    }
  }
  return { ok: true, value: trimmed };
}

interface ListingEntry {
  id?: unknown;
  name?: unknown;
  display_name?: unknown;
  displayName?: unknown;
  contextWindow?: unknown;
  context_window?: unknown;
  context_length?: unknown;
  max_input_tokens?: unknown;
  maxOutputTokens?: unknown;
  max_tokens?: unknown;
  max_output_tokens?: unknown;
  maxTokens?: unknown;
  limit?: { context?: unknown; output?: unknown } | null;
  top_provider?: { max_completion_tokens?: unknown } | null;
}

/** 解析 `data[]` 或兼容网关的 `models{}`。 */
export function readListing(body: unknown): DiscoveredProviderModel[] {
  const listing = body as { data?: unknown; models?: unknown } | null;
  const data = listing?.data;
  let listed: { readonly key?: string; readonly raw: unknown }[];
  if (Array.isArray(data)) {
    listed = (data as readonly unknown[]).map((raw) => ({ raw }));
  } else {
    const models = listing?.models;
    if (models === null || typeof models !== "object" || Array.isArray(models)) {
      throw new Error('响应既无 "data" 数组也无 "models" 对象；请手填模型 ID');
    }
    listed = Object.entries(models as Record<string, unknown>)
      .filter(([, raw]) => raw !== null && typeof raw === "object" && !Array.isArray(raw))
      .map(([key, raw]) => ({ key, raw }));
  }
  const out: DiscoveredProviderModel[] = [];
  for (const { key, raw } of listed) {
    const entry = raw as ListingEntry | null;
    const id = label(key, entry?.id);
    if (id === undefined) continue;
    const name = label(entry?.name, entry?.display_name, entry?.displayName) ?? id;
    const contextWindow = capacity(
      entry?.contextWindow,
      entry?.context_window,
      entry?.context_length,
      entry?.max_input_tokens,
      entry?.limit?.context,
    );
    const maxTokens = capacity(
      entry?.maxOutputTokens,
      entry?.max_output_tokens,
      entry?.maxTokens,
      entry?.max_tokens,
      entry?.limit?.output,
      entry?.top_provider?.max_completion_tokens,
    );
    out.push({
      id,
      name,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
    });
  }
  return out;
}

async function readBounded(response: Response, url: string): Promise<string> {
  const oversized = () => new Error(`${url} 响应超过 ${MAX_RESPONSE_BYTES} 字节`);
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw oversized();
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw oversized();
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

export interface DiscoverModelsRequest {
  kind: ProviderKind;
  baseURL: string;
  apiKey?: string;
  /** 该套餐是否经 settings.networkProxy */
  useProxy?: boolean;
  /** 测试注入 */
  fetchImpl?: typeof fetch;
}

export async function discoverProviderModels(req: DiscoverModelsRequest): Promise<DiscoverModelsResult> {
  const baseURL = typeof req.baseURL === "string" ? req.baseURL.trim() : "";
  if (!baseURL || !isHttpUrl(baseURL)) {
    return { ok: false, error: "请先填写合法的 http(s) Base URL" };
  }
  if (req.kind !== "anthropic" && req.kind !== "openai-compatible") {
    return { ok: false, error: "未知协议 kind" };
  }
  const keyCheck = normalizeProbeApiKey(req.apiKey);
  if (!keyCheck.ok) return { ok: false, error: keyCheck.error };
  const apiKey = keyCheck.value;
  const candidates = listingCandidates(baseURL, req.kind);
  const fetchImpl = resolveFetch({ useProxy: req.useProxy === true, fetchImpl: req.fetchImpl });
  const tried: string[] = [];
  let lastError = "未找到可用的模型列表端点";

  for (const candidate of candidates) {
    const headers = new Headers({ accept: "application/json" });
    if (candidate.auth === "anthropic") {
      headers.set("anthropic-version", ANTHROPIC_VERSION);
      if (apiKey) headers.set("x-api-key", apiKey);
    } else if (apiKey) {
      headers.set("authorization", `Bearer ${apiKey}`);
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchImpl(candidate.url, { method: "GET", headers, signal: ac.signal });
    } catch (err) {
      const aborted = ac.signal.aborted;
      lastError = aborted
        ? `探测超时（${FETCH_TIMEOUT_MS / 1000}s）：${candidate.url}`
        : `无法连接 ${candidate.url}：${String((err as Error)?.message ?? err)}`;
      tried.push(`${candidate.url} → 网络错误`);
      continue;
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      tried.push(`${candidate.url} → ${response.status}`);
      // 404/405：国内网关常见「Anthropic messages 有、列表无」——继续试 OpenAI 回退
      if (response.status === 404 || response.status === 405) {
        lastError = `${candidate.url} 返回 ${response.status}`;
        continue;
      }
      const hint = response.status === 401 || response.status === 403 ? "；请检查 API Key" : "";
      return { ok: false, error: `${candidate.url} 返回 ${response.status}${hint}` };
    }

    let text: string;
    try {
      text = await readBounded(response, candidate.url);
    } catch (err) {
      lastError = String((err as Error)?.message ?? err);
      tried.push(`${candidate.url} → 读体失败`);
      continue;
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      lastError = `${candidate.url} 未返回 JSON`;
      tried.push(`${candidate.url} → 非 JSON`);
      continue;
    }

    try {
      const models = readListing(body);
      if (models.length === 0) {
        lastError = `${candidate.url} 未返回可用模型 ID`;
        tried.push(`${candidate.url} → 空列表`);
        continue;
      }
      return { ok: true, models, url: candidate.url };
    } catch (err) {
      lastError = String((err as Error)?.message ?? err);
      tried.push(`${candidate.url} → 解析失败`);
    }
  }

  const trail = tried.length > 0 ? `（已试：${tried.join("；")}）` : "";
  return { ok: false, error: `${lastError}${trail}` };
}
