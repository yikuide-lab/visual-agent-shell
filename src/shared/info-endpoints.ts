/**
 * 信息接口（网页搜索 / 抓取）—— 纯函数层，不发网络请求。
 * 主进程客户端在 `src/main/info-endpoints.ts`。
 *
 * 内置提供方（2026-10 官方文档）：
 * - DeepSeek：POST `{base}/v1/tools/search` 与 `{base}/v1/tools/fetch`，`Authorization: Bearer`
 *   https://api-docs.deepseek.com/zh-cn/api/search
 *   https://api-docs.deepseek.com/zh-cn/api/fetch
 * - Brave Search：GET `{base}/res/v1/web/search?q=`，头 `X-Subscription-Token`。无通用抓取。
 *   https://api-dashboard.search.brave.com/app/documentation/web-search/get-started
 * - Tavily：POST `{base}/search` 与 `{base}/extract`，`Authorization: Bearer`
 *   https://docs.tavily.com/documentation/api-reference/endpoint/search
 *   https://docs.tavily.com/documentation/api-reference/endpoint/extract
 * - Firecrawl：POST `{base}/v2/search` 与 `{base}/v2/scrape`，`Authorization: Bearer`
 *   https://docs.firecrawl.dev/api-reference/endpoint/search
 *   https://docs.firecrawl.dev/api-reference/endpoint/scrape
 *
 * 多个搜索同时启用时只打第一家，不并行（省配额）。
 * 搜索优先级：DeepSeek → Brave → Tavily → Firecrawl。
 * 抓取优先级：DeepSeek fetch → Firecrawl scrape → Tavily extract。
 * `preferredInfoSearch` / `preferredInfoFetch` 可覆盖该顺序；显式 endpointId 再优先。
 * 自定义接口仍是 DeepSeek 同形：只换 Base URL 与 Key。
 */

export const DEEPSEEK_INFO_BASE_URL = "https://api.deepseek.com";
export const BRAVE_INFO_BASE_URL = "https://api.search.brave.com";
export const TAVILY_INFO_BASE_URL = "https://api.tavily.com";
export const FIRECRAWL_INFO_BASE_URL = "https://api.firecrawl.dev";

export const INFO_ENDPOINT_PATHS = {
  search: "/v1/tools/search",
  fetch: "/v1/tools/fetch",
} as const;

export const INFO_PROVIDER_PATHS = {
  deepseek: { search: "/v1/tools/search", fetch: "/v1/tools/fetch" },
  brave: { search: "/res/v1/web/search" },
  tavily: { search: "/search", fetch: "/extract" },
  firecrawl: { search: "/v2/search", fetch: "/v2/scrape" },
} as const;

/** 搜索：第一个已启用且有 Key 的提供方。不要改成并行。 */
export const INFO_SEARCH_PROVIDER_PRIORITY = ["deepseek", "brave", "tavily", "firecrawl"] as const;
/** 抓取：DeepSeek fetch、Firecrawl scrape、Tavily extract。Brave 没有抓取。 */
export const INFO_FETCH_PROVIDER_PRIORITY = ["deepseek", "firecrawl", "tavily"] as const;

export const INFO_TOOL_URIS = {
  search: "tool://local/web.search",
  fetch: "tool://local/web.fetch",
} as const;

export const INFO_ENDPOINT_ERRORS = {
  badUrl: "信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转",
  missingKey: "缺少信息接口 API Key",
  query: "搜索词须为 1～128 个字符且不能全为空白",
  count: "返回条数须在 1～50 之间",
  oriQuestion: "原始问题须为 1～128 个字符",
  localization: "localization 须为不超过 128 个字符的文本",
  fetchUrl: "抓取地址须为不超过 8192 字符的 http/https URL，且不能带用户名或密码",
  kindMismatch: "信息接口类型与请求不一致",
  badResponse: "信息接口响应无法解析",
  timeout: "信息接口请求超时",
  noSearch: "未配置可用的搜索接口",
  noFetch: "未配置可用的抓取接口",
} as const;

export type InfoEndpointKind = "search" | "fetch";

export type InfoProvider = "deepseek" | "brave" | "tavily" | "firecrawl";

export interface InfoEndpoint {
  id: string;
  name: string;
  /**
   * 自定义同形接口用 kind 区分 search/fetch。
   * 内置提供方以 provider 决定能力，kind 固定为 search（两种能力都可能具备）。
   */
  kind: InfoEndpointKind;
  /** 缺省表示自定义 DeepSeek 同形接口。 */
  provider?: InfoProvider;
  /** 不含官方路径后缀、不含 query/hash/用户信息的 http(s) 根。 */
  baseUrl: string;
  apiKey?: string;
  enabled: boolean;
  /** 内置提供方不可删除，provider 固定。 */
  builtin?: boolean;
}

export interface DeepSeekSearchBody {
  query: string;
  count?: number;
  ori_question?: string | null;
  localization?: string;
  need_content?: boolean;
}

export interface DeepSeekSearchHit {
  rerank_score: number;
  title: string;
  url: string;
  snippet: string;
  summary: string;
  content: string;
  site_name: string | null;
  site_icon: string | null;
  date: string | null;
  authority: number;
}

export interface DeepSeekFetchBody {
  url: string;
}

export interface DeepSeekFetchPage {
  title: string;
  content: string;
}

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

const BUILTIN_ORDER = ["deepseek", "brave", "tavily", "firecrawl"] as const;

const BUILTIN_PRESET: Record<
  (typeof BUILTIN_ORDER)[number],
  { name: string; provider: InfoProvider; baseUrl: string }
> = {
  deepseek: { name: "DeepSeek", provider: "deepseek", baseUrl: DEEPSEEK_INFO_BASE_URL },
  brave: { name: "Brave Search", provider: "brave", baseUrl: BRAVE_INFO_BASE_URL },
  tavily: { name: "Tavily", provider: "tavily", baseUrl: TAVILY_INFO_BASE_URL },
  firecrawl: { name: "Firecrawl", provider: "firecrawl", baseUrl: FIRECRAWL_INFO_BASE_URL },
};

/** 旧版两个 DeepSeek 条目折叠成一个提供方（同一把 Key 同时覆盖 search 与 fetch）。 */
const LEGACY_BUILTIN_ID: Record<string, (typeof BUILTIN_ORDER)[number]> = {
  "deepseek-search": "deepseek",
  "deepseek-fetch": "deepseek",
};

/** 路径注入与凭据：`..`、反斜杠、空字节、百分号编码的 `..` / `\`。 */
const PATH_INJECTION = /(\.\.|\\|%5c|%2e%2e|\0)/i;

const MAX_ENDPOINTS = 24;
const MAX_KEY = 300;

export function unicodeLength(s: string): number {
  return Array.from(s).length;
}

function hasPathInjection(raw: string): boolean {
  if (PATH_INJECTION.test(raw)) return true;
  try {
    return PATH_INJECTION.test(decodeURIComponent(raw));
  } catch {
    return true;
  }
}

function providerPathSuffixes(provider?: InfoProvider): string[] {
  const deepseek = [INFO_ENDPOINT_PATHS.search, INFO_ENDPOINT_PATHS.fetch];
  if (!provider) return [...deepseek];
  const spec = INFO_PROVIDER_PATHS[provider];
  const extra = "fetch" in spec ? [spec.search, spec.fetch] : [spec.search];
  return [...extra, ...deepseek].sort((a, b) => b.length - a.length);
}

/**
 * 把用户填写的 Base URL 收成「协议 + host + 可选路径前缀」。
 * 拒绝非 http(s)、用户信息、`..`、以及解析后 host 被改写的输入。
 * 若路径已经以该提供方的官方后缀结尾，剥掉后缀，避免拼接两次。
 */
export function canonicalInfoBaseUrl(raw: unknown, provider?: InfoProvider): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return null;
  if (hasPathInjection(trimmed)) return null;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (!u.hostname) return null;
  if (hasPathInjection(u.pathname)) return null;
  let path = u.pathname.replace(/\/+$/, "");
  for (const suffix of providerPathSuffixes(provider)) {
    if (path === suffix || path.endsWith(suffix)) {
      path = path.slice(0, path.length - suffix.length);
      break;
    }
  }
  path = path.replace(/\/+$/, "");
  if (path === "/") path = "";
  const base = `${u.protocol}//${u.host}${path}`;
  let again: URL;
  try {
    again = new URL(base);
  } catch {
    return null;
  }
  if (again.host !== u.host || again.protocol !== u.protocol) return null;
  if (again.username || again.password) return null;
  if (again.pathname.replace(/\/+$/, "") !== (path || "")) {
    // `https://host` 的 pathname 是 `/`，path 为空，上面已放行。
    if (!(path === "" && again.pathname === "/")) return null;
  }
  return base;
}

export function infoProviderPath(provider: InfoProvider | undefined, kind: InfoEndpointKind): string | null {
  const spec = INFO_PROVIDER_PATHS[provider ?? "deepseek"];
  if (kind === "search") return spec.search;
  return "fetch" in spec ? spec.fetch : null;
}

/** 拼出实际请求地址。host 必须与 canonical base 一致。Brave 的抓取没有路径，返回 null。 */
export function resolveInfoEndpointUrl(
  baseUrl: string,
  kind: InfoEndpointKind,
  provider?: InfoProvider,
): string | null {
  const base = canonicalInfoBaseUrl(baseUrl, provider);
  if (!base) return null;
  const root = new URL(base);
  const prefix = root.pathname === "/" ? "" : root.pathname.replace(/\/+$/, "");
  const suffix = infoProviderPath(provider, kind);
  if (!suffix) return null;
  const fullPath = `${prefix}${suffix}`;
  if (hasPathInjection(fullPath) || !fullPath.startsWith("/")) return null;
  const out = new URL(`${root.protocol}//${root.host}${fullPath}`);
  if (out.host !== root.host || out.protocol !== root.protocol) return null;
  if (out.username || out.password) return null;
  if (out.search || out.hash) return null;
  if (out.pathname !== fullPath) return null;
  return out.toString();
}

export function validateFetchTargetUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const url = raw.trim();
  if (!url || unicodeLength(url) > 8192) return null;
  if (hasPathInjection(url)) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (!u.hostname) return null;
  return url;
}

export function buildSearchRequestBody(input: {
  query: unknown;
  count?: unknown;
  oriQuestion?: unknown;
  localization?: unknown;
  needContent?: unknown;
}): { ok: true; body: DeepSeekSearchBody } | { ok: false; error: string } {
  if (typeof input.query !== "string") return { ok: false, error: INFO_ENDPOINT_ERRORS.query };
  const query = input.query;
  const n = unicodeLength(query);
  if (n < 1 || n > 128 || query.trim().length === 0) {
    return { ok: false, error: INFO_ENDPOINT_ERRORS.query };
  }
  const body: DeepSeekSearchBody = { query };
  if (input.count !== undefined) {
    if (typeof input.count !== "number" || !Number.isInteger(input.count) || input.count < 1 || input.count > 50) {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.count };
    }
    body.count = input.count;
  }
  if (input.oriQuestion !== undefined) {
    if (input.oriQuestion === null) {
      body.ori_question = null;
    } else if (typeof input.oriQuestion !== "string") {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.oriQuestion };
    } else {
      const len = unicodeLength(input.oriQuestion);
      if (len < 1 || len > 128 || input.oriQuestion.trim().length === 0) {
        return { ok: false, error: INFO_ENDPOINT_ERRORS.oriQuestion };
      }
      body.ori_question = input.oriQuestion;
    }
  }
  if (input.localization !== undefined) {
    if (typeof input.localization !== "string" || unicodeLength(input.localization) > 128) {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.localization };
    }
    if (/[\0\r\n]/.test(input.localization)) return { ok: false, error: INFO_ENDPOINT_ERRORS.localization };
    body.localization = input.localization;
  }
  if (input.needContent !== undefined) {
    if (typeof input.needContent !== "boolean") return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    body.need_content = input.needContent;
  }
  return { ok: true, body };
}

export function buildFetchRequestBody(rawUrl: unknown): { ok: true; body: DeepSeekFetchBody } | { ok: false; error: string } {
  const url = validateFetchTargetUrl(rawUrl);
  if (!url) return { ok: false, error: INFO_ENDPOINT_ERRORS.fetchUrl };
  return { ok: true, body: { url } };
}

function nullableString(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v === "string") return v;
  return undefined;
}

export function parseSearchResponse(json: unknown): { ok: true; results: DeepSeekSearchHit[] } | { ok: false; error: string } {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  }
  const results = (json as { results?: unknown }).results;
  if (!Array.isArray(results)) return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  const out: DeepSeekSearchHit[] = [];
  for (const item of results) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    const o = item as Record<string, unknown>;
    if (typeof o.rerank_score !== "number" || !Number.isFinite(o.rerank_score)) {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    if (typeof o.title !== "string" || typeof o.url !== "string") {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    if (typeof o.snippet !== "string" || typeof o.summary !== "string" || typeof o.content !== "string") {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    if (typeof o.authority !== "number" || !Number.isInteger(o.authority)) {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    const site_name = nullableString(o.site_name);
    const site_icon = nullableString(o.site_icon);
    const date = nullableString(o.date);
    if (site_name === undefined || site_icon === undefined || date === undefined) {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    out.push({
      rerank_score: o.rerank_score,
      title: o.title,
      url: o.url,
      snippet: o.snippet,
      summary: o.summary,
      content: o.content,
      site_name,
      site_icon,
      date,
      authority: o.authority,
    });
  }
  return { ok: true, results: out };
}

export function parseFetchResponse(json: unknown): { ok: true; page: DeepSeekFetchPage } | { ok: false; error: string } {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  }
  const o = json as { title?: unknown; content?: unknown };
  const title = typeof o.title === "string" ? o.title : "";
  const content = typeof o.content === "string" ? o.content : "";
  if (o.title !== undefined && typeof o.title !== "string") return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  if (o.content !== undefined && typeof o.content !== "string") return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  if (typeof o.title !== "string" || typeof o.content !== "string") {
    return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  }
  return { ok: true, page: { title, content } };
}

/** 错误体里的 message。兼容 OpenAI `error.message`、Firecrawl 顶层 `error` 字符串。 */
export function readInfoApiErrorMessage(json: unknown): string | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  const err = o.error;
  if (typeof err === "string" && err.trim()) return err.trim().slice(0, 300);
  if (typeof err === "object" && err !== null && !Array.isArray(err)) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim().slice(0, 300);
  }
  if (typeof o.message === "string" && o.message.trim()) return o.message.trim().slice(0, 300);
  return null;
}

export function builtinInfoEndpointPresets(): InfoEndpoint[] {
  return BUILTIN_ORDER.map((id) => {
    const preset = BUILTIN_PRESET[id];
    return {
      id,
      name: preset.name,
      kind: "search" as const,
      provider: preset.provider,
      baseUrl: preset.baseUrl,
      enabled: false,
      builtin: true,
    };
  });
}

function cleanApiKey(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const key = v.replace(/[\0\r\n]/g, "").trim().slice(0, MAX_KEY);
  return key || undefined;
}

function reservedBuiltinId(id: string): (typeof BUILTIN_ORDER)[number] | null {
  if (id in BUILTIN_PRESET) return id as (typeof BUILTIN_ORDER)[number];
  return LEGACY_BUILTIN_ID[id] ?? null;
}

export function infoEndpointCapabilities(
  endpoint: Pick<InfoEndpoint, "kind" | "provider">,
): { search: boolean; fetch: boolean } {
  if (endpoint.provider === "brave") return { search: true, fetch: false };
  if (endpoint.provider === "deepseek" || endpoint.provider === "tavily" || endpoint.provider === "firecrawl") {
    return { search: true, fetch: true };
  }
  return { search: endpoint.kind === "search", fetch: endpoint.kind === "fetch" };
}

export function endpointHasUsableKey(endpoint: Pick<InfoEndpoint, "enabled" | "apiKey">): boolean {
  return endpoint.enabled === true && typeof endpoint.apiKey === "string" && endpoint.apiKey.trim().length > 0;
}

/** 保证四个内置提供方存在；不发明 API Key。 */
export function ensureBuiltinInfoEndpoints(list: readonly InfoEndpoint[]): InfoEndpoint[] {
  const out = [...list];
  for (const preset of builtinInfoEndpointPresets()) {
    if (!out.some((e) => e.id === preset.id)) out.unshift(preset);
  }
  const rank = (e: InfoEndpoint) => {
    const i = BUILTIN_ORDER.indexOf(e.id as (typeof BUILTIN_ORDER)[number]);
    return i === -1 ? BUILTIN_ORDER.length : i;
  };
  return out.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

function mergeBuiltin(prev: InfoEndpoint, incoming: InfoEndpoint): InfoEndpoint {
  const apiKey = prev.apiKey || incoming.apiKey;
  const preset = BUILTIN_PRESET[prev.id as (typeof BUILTIN_ORDER)[number]];
  const baseUrl =
    prev.baseUrl !== preset.baseUrl ? prev.baseUrl : incoming.baseUrl || prev.baseUrl;
  return {
    ...prev,
    enabled: prev.enabled || incoming.enabled,
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
  };
}

/** 不可信设置：丢掉非法自定义项，内置 provider 锁死，Base URL 不合法则回到官方根。 */
export function sanitizeInfoEndpointList(v: unknown): InfoEndpoint[] {
  const rawList = Array.isArray(v) ? v : [];
  const seen = new Set<string>();
  const custom: InfoEndpoint[] = [];
  const builtins = new Map<string, InfoEndpoint>();
  for (const preset of builtinInfoEndpointPresets()) builtins.set(preset.id, { ...preset });

  for (const item of rawList) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!ID_RE.test(rawId)) continue;
    const locked = reservedBuiltinId(rawId);
    if (!locked && (seen.has(rawId) || custom.length >= MAX_ENDPOINTS)) continue;
    if (!locked && seen.has(rawId)) continue;
    const kind: InfoEndpointKind | null = locked
      ? "search"
      : raw.kind === "search" || raw.kind === "fetch"
        ? raw.kind
        : null;
    if (!kind) continue;
    const provider = locked ? BUILTIN_PRESET[locked].provider : undefined;
    const fallback = locked ? BUILTIN_PRESET[locked].baseUrl : null;
    const base = canonicalInfoBaseUrl(raw.baseUrl, provider) ?? fallback;
    if (!base) continue;
    const nameRaw = typeof raw.name === "string" ? raw.name.trim().slice(0, 80) : "";
    const name = nameRaw || (locked ? BUILTIN_PRESET[locked].name : "");
    if (!name) continue;
    const apiKey = cleanApiKey(raw.apiKey);
    const id = locked ?? rawId;
    if (!locked) seen.add(id);
    const entry: InfoEndpoint = {
      id,
      name: locked ? BUILTIN_PRESET[locked].name : name,
      kind,
      baseUrl: base,
      enabled: raw.enabled === true,
      ...(locked ? { builtin: true, provider } : {}),
      ...(apiKey ? { apiKey } : {}),
    };
    if (locked) {
      const prev = builtins.get(id);
      builtins.set(id, prev ? mergeBuiltin(prev, entry) : entry);
    } else custom.push(entry);
  }
  return ensureBuiltinInfoEndpoints([...builtins.values(), ...custom]);
}

/** 空字符串表示清除首选；非法 id 返回 undefined（调用方保持原值）。 */
export function sanitizeInfoPreferenceId(v: unknown): string | undefined {
  if (v === "" || v === null) return "";
  if (typeof v !== "string") return undefined;
  const id = v.trim();
  if (!ID_RE.test(id)) return undefined;
  return id;
}

/** 已启用且写了 Key、并且该提供方具备对应能力时，授予进程内工具。 */
export function infoToolGrantUris(
  endpoints:
    | readonly Pick<InfoEndpoint, "kind" | "provider" | "enabled" | "apiKey">[]
    | undefined,
): string[] {
  const list = endpoints ?? [];
  const out: string[] = [];
  const usable = (kind: InfoEndpointKind) =>
    list.some(
      (e) => endpointHasUsableKey(e) && (kind === "search" ? infoEndpointCapabilities(e).search : infoEndpointCapabilities(e).fetch),
    );
  if (usable("search")) out.push(INFO_TOOL_URIS.search);
  if (usable("fetch")) out.push(INFO_TOOL_URIS.fetch);
  return out;
}

export function newInfoEndpointId(name: string, existing: readonly string[]): string | null {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const base = slug && /^[a-z0-9]/.test(slug) ? slug : `info-${Date.now().toString(36)}`;
  let id = base;
  let n = 2;
  while (existing.includes(id) || reservedBuiltinId(id)) {
    id = `${base}-${n}`;
    n += 1;
    if (n > 50) return null;
  }
  return ID_RE.test(id) ? id : null;
}

export interface InfoHttpCall {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

function bearerHeaders(key: string, withJson: boolean): Record<string, string> {
  return {
    accept: "application/json",
    authorization: `Bearer ${key}`,
    ...(withJson ? { "content-type": "application/json" } : {}),
  };
}

function clampCount(count: number | undefined, max: number): number | undefined {
  if (count === undefined) return undefined;
  return Math.min(count, max);
}

/**
 * 按提供方拼出一次请求。Key 只出现在头里，不进 URL 与 body。
 * 非法地址、缺少能力或校验失败时不产生 URL。
 */
export function buildInfoHttpCall(
  endpoint: Pick<InfoEndpoint, "provider" | "kind" | "baseUrl" | "apiKey">,
  input:
    | {
        kind: "search";
        query: string;
        count?: number;
        oriQuestion?: string | null;
        localization?: string;
        needContent?: boolean;
      }
    | { kind: "fetch"; url: string },
): { ok: true; call: InfoHttpCall } | { ok: false; error: string } {
  const provider = endpoint.provider;
  const caps = infoEndpointCapabilities({ kind: endpoint.kind, provider });
  if (input.kind === "search" ? !caps.search : !caps.fetch) {
    return { ok: false, error: INFO_ENDPOINT_ERRORS.kindMismatch };
  }
  const key = typeof endpoint.apiKey === "string" ? endpoint.apiKey.trim() : "";
  if (!key) return { ok: false, error: INFO_ENDPOINT_ERRORS.missingKey };
  const url = resolveInfoEndpointUrl(endpoint.baseUrl, input.kind, provider);
  if (!url) return { ok: false, error: INFO_ENDPOINT_ERRORS.badUrl };

  if (input.kind === "fetch") {
    const built = buildFetchRequestBody(input.url);
    if (!built.ok) return built;
    if (provider === "tavily") {
      return {
        ok: true,
        call: {
          method: "POST",
          url,
          headers: bearerHeaders(key, true),
          body: JSON.stringify({ urls: built.body.url, format: "markdown" }),
        },
      };
    }
    if (provider === "firecrawl") {
      return {
        ok: true,
        call: {
          method: "POST",
          url,
          headers: bearerHeaders(key, true),
          body: JSON.stringify({ url: built.body.url, formats: ["markdown"] }),
        },
      };
    }
    return {
      ok: true,
      call: {
        method: "POST",
        url,
        headers: bearerHeaders(key, true),
        body: JSON.stringify(built.body),
      },
    };
  }

  const built = buildSearchRequestBody({
    query: input.query,
    count: input.count,
    oriQuestion: input.oriQuestion,
    localization: input.localization,
    needContent: input.needContent,
  });
  if (!built.ok) return built;

  if (provider === "brave") {
    const target = new URL(url);
    target.searchParams.set("q", built.body.query);
    const count = clampCount(built.body.count, 20);
    if (count !== undefined) target.searchParams.set("count", String(count));
    if (target.username || target.password || (target.protocol !== "https:" && target.protocol !== "http:")) {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badUrl };
    }
    if (target.search.includes(key)) return { ok: false, error: INFO_ENDPOINT_ERRORS.badUrl };
    return {
      ok: true,
      call: {
        method: "GET",
        url: target.toString(),
        headers: {
          accept: "application/json",
          "X-Subscription-Token": key,
        },
      },
    };
  }

  if (provider === "tavily") {
    const count = clampCount(built.body.count, 20);
    return {
      ok: true,
      call: {
        method: "POST",
        url,
        headers: bearerHeaders(key, true),
        body: JSON.stringify({ query: built.body.query, ...(count !== undefined ? { max_results: count } : {}) }),
      },
    };
  }

  if (provider === "firecrawl") {
    const count = clampCount(built.body.count, 100);
    return {
      ok: true,
      call: {
        method: "POST",
        url,
        headers: bearerHeaders(key, true),
        body: JSON.stringify({
          query: built.body.query,
          ...(count !== undefined ? { limit: count } : {}),
          sources: ["web"],
        }),
      },
    };
  }

  return {
    ok: true,
    call: {
      method: "POST",
      url,
      headers: bearerHeaders(key, true),
      body: JSON.stringify(built.body),
    },
  };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  return v as Record<string, unknown>;
}

function normalizedHit(partial: {
  title: string;
  url: string;
  snippet?: string;
  summary?: string;
  content?: string;
  score?: number;
  date?: string | null;
  site_name?: string | null;
}): DeepSeekSearchHit {
  const snippet = partial.snippet ?? "";
  const summary = partial.summary ?? snippet;
  const score = typeof partial.score === "number" && Number.isFinite(partial.score) ? partial.score : 0;
  return {
    rerank_score: score,
    title: partial.title,
    url: partial.url,
    snippet,
    summary,
    content: partial.content ?? "",
    site_name: partial.site_name ?? null,
    site_icon: null,
    date: partial.date ?? null,
    authority: -1,
  };
}

export function parseProviderSearchResponse(
  provider: InfoProvider | undefined,
  json: unknown,
): { ok: true; results: DeepSeekSearchHit[] } | { ok: false; error: string } {
  if (!provider || provider === "deepseek") return parseSearchResponse(json);
  if (provider === "brave") {
    const root = asRecord(json);
    const web = asRecord(root?.web);
    const results = web?.results;
    if (!Array.isArray(results)) return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    const out: DeepSeekSearchHit[] = [];
    for (const item of results) {
      const o = asRecord(item);
      if (!o || typeof o.title !== "string" || typeof o.url !== "string") {
        return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
      }
      const description = typeof o.description === "string" ? o.description : "";
      const extras = Array.isArray(o.extra_snippets)
        ? o.extra_snippets.filter((s): s is string => typeof s === "string")
        : [];
      out.push(
        normalizedHit({
          title: o.title,
          url: o.url,
          snippet: description,
          summary: description,
          content: extras.join("\n"),
          date: typeof o.age === "string" ? o.age : null,
        }),
      );
    }
    return { ok: true, results: out };
  }
  if (provider === "tavily") {
    const root = asRecord(json);
    const results = root?.results;
    if (!Array.isArray(results)) return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    const out: DeepSeekSearchHit[] = [];
    for (const item of results) {
      const o = asRecord(item);
      if (!o || typeof o.title !== "string" || typeof o.url !== "string") {
        return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
      }
      const content = typeof o.content === "string" ? o.content : "";
      const raw = typeof o.raw_content === "string" ? o.raw_content : "";
      out.push(
        normalizedHit({
          title: o.title,
          url: o.url,
          snippet: content,
          summary: content,
          content: raw || content,
          score: typeof o.score === "number" ? o.score : undefined,
        }),
      );
    }
    return { ok: true, results: out };
  }
  const root = asRecord(json);
  if (root?.success === false) return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  const data = asRecord(root?.data);
  const results = data?.web;
  if (!Array.isArray(results)) return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  const out: DeepSeekSearchHit[] = [];
  for (const item of results) {
    const o = asRecord(item);
    if (!o || typeof o.title !== "string" || typeof o.url !== "string") {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    const description = typeof o.description === "string" ? o.description : "";
    const markdown = typeof o.markdown === "string" ? o.markdown : "";
    out.push(
      normalizedHit({
        title: o.title,
        url: o.url,
        snippet: description,
        summary: description,
        content: markdown,
      }),
    );
  }
  return { ok: true, results: out };
}

export function parseProviderFetchResponse(
  provider: InfoProvider | undefined,
  json: unknown,
): { ok: true; page: DeepSeekFetchPage } | { ok: false; error: string } {
  if (!provider || provider === "deepseek") return parseFetchResponse(json);
  if (provider === "tavily") {
    const root = asRecord(json);
    const results = root?.results;
    if (!Array.isArray(results) || results.length === 0) {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    const first = asRecord(results[0]);
    if (!first || typeof first.raw_content !== "string") {
      return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
    }
    const title = typeof first.title === "string" ? first.title : "";
    return { ok: true, page: { title, content: first.raw_content } };
  }
  const root = asRecord(json);
  if (root?.success === false) return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  const data = asRecord(root?.data);
  if (!data || typeof data.markdown !== "string") return { ok: false, error: INFO_ENDPOINT_ERRORS.badResponse };
  const meta = asRecord(data.metadata);
  const title = meta && typeof meta.title === "string" ? meta.title : "";
  return { ok: true, page: { title, content: data.markdown } };
}
