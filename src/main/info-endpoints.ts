/**
 * 信息接口的主进程客户端。渲染进程不直连外网。
 * 安全边界与 AWF 代理一致：只出 http(s)，拒绝用户信息与路径注入（见 shared canonical）。
 */
import type { NetworkProxySettings } from "../shared/settings";
import {
  INFO_ENDPOINT_ERRORS,
  INFO_FETCH_PROVIDER_PRIORITY,
  INFO_SEARCH_PROVIDER_PRIORITY,
  buildInfoHttpCall,
  endpointHasUsableKey,
  infoEndpointCapabilities,
  parseProviderFetchResponse,
  parseProviderSearchResponse,
  readInfoApiErrorMessage,
  type DeepSeekSearchHit,
  type InfoEndpoint,
  type InfoProvider,
} from "../shared/info-endpoints";
import { resolveFetch } from "./network-proxy";

const TIMEOUT_MS = 20_000;
const BODY_MAX = 2_000_000;

export type InfoCallInput =
  | {
      kind: "search";
      query: string;
      count?: number;
      oriQuestion?: string | null;
      localization?: string;
      needContent?: boolean;
    }
  | { kind: "fetch"; url: string };

export type InfoCallResult =
  | { ok: true; kind: "search"; results: DeepSeekSearchHit[] }
  | { ok: true; kind: "fetch"; title: string; content: string }
  | { ok: false; error: string };

function parseJsonSafe(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export async function callInfoEndpoint(
  endpoint: Pick<InfoEndpoint, "kind" | "provider" | "baseUrl" | "apiKey">,
  input: InfoCallInput,
  opts: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    useProxy?: boolean;
    networkProxy?: NetworkProxySettings;
  } = {},
): Promise<InfoCallResult> {
  const key = typeof endpoint.apiKey === "string" ? endpoint.apiKey.trim() : "";
  const built = buildInfoHttpCall(endpoint, input);
  if (!built.ok) return { ok: false, error: redactSecret(built.error, key) };

  const timeoutMs =
    typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 && opts.timeoutMs <= 60_000
      ? opts.timeoutMs
      : TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = resolveFetch({
    useProxy: opts.useProxy === true,
    networkProxy: opts.networkProxy,
    fetchImpl: opts.fetchImpl,
  });
  try {
    const res = await fetchImpl(built.call.url, {
      method: built.call.method,
      headers: built.call.headers,
      ...(built.call.body !== undefined ? { body: built.call.body } : {}),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const text = await res.text();
    if (text.length > BODY_MAX) return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    const json = text ? parseJsonSafe(text) : undefined;
    if (!res.ok) {
      const message = readInfoApiErrorMessage(json);
      return { ok: false, error: redactSecret(message ?? `HTTP ${res.status}`, key) };
    }
    if (input.kind === "search") {
      const parsed = parseProviderSearchResponse(endpoint.provider, json);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      return { ok: true, kind: "search", results: parsed.results };
    }
    const parsed = parseProviderFetchResponse(endpoint.provider, json);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return { ok: true, kind: "fetch", title: parsed.page.title, content: parsed.page.content };
  } catch (err) {
    clearTimeout(timer);
    const aborted = err instanceof Error && err.name === "AbortError";
    const message = aborted ? INFO_ENDPOINT_ERRORS.timeout : String(err).slice(0, 300);
    return { ok: false, error: redactSecret(message, key) };
  }
}

function redactSecret(message: string, key: string): string {
  if (!key) return message;
  return message.split(key).join("[redacted]");
}

/**
 * 选择唯一的信息接口。
 * 1. 调用方显式 endpointId（工作流 args 可指定）
 * 2. 设置里的首选（preferredInfoSearch / preferredInfoFetch）
 * 3. 内置固定优先级：搜索 DeepSeek → Brave → Tavily → Firecrawl；
 *    抓取 DeepSeek → Firecrawl → Tavily（Brave 无抓取）
 * 4. 自定义 DeepSeek 同形接口里第一个可用项
 * 只返回一家，调用方不得并行打多家。
 */
export function pickInfoEndpoint(
  endpoints: readonly InfoEndpoint[] | undefined,
  kind: InfoEndpoint["kind"],
  endpointId?: string,
  preferenceId?: string,
): InfoEndpoint | null {
  const list = endpoints ?? [];
  const usable = (e: InfoEndpoint) => {
    if (!endpointHasUsableKey(e)) return false;
    const caps = infoEndpointCapabilities(e);
    return kind === "search" ? caps.search : caps.fetch;
  };
  if (endpointId) {
    const found = list.find((e) => e.id === endpointId && usable(e));
    return found ?? null;
  }
  if (preferenceId) {
    const preferred = list.find((e) => e.id === preferenceId && usable(e));
    if (preferred) return preferred;
  }
  const priority: readonly InfoProvider[] =
    kind === "search" ? INFO_SEARCH_PROVIDER_PRIORITY : INFO_FETCH_PROVIDER_PRIORITY;
  for (const provider of priority) {
    const found = list.find((e) => e.provider === provider && e.builtin === true && usable(e));
    if (found) return found;
  }
  return list.find((e) => !e.builtin && usable(e)) ?? null;
}
