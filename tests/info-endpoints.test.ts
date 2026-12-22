import { describe, expect, it, vi } from "vitest";
import { sanitizeSettingsPatch } from "../src/main/settings";
import { callInfoEndpoint, pickInfoEndpoint } from "../src/main/info-endpoints";
import {
  BRAVE_INFO_BASE_URL,
  DEEPSEEK_INFO_BASE_URL,
  FIRECRAWL_INFO_BASE_URL,
  INFO_ENDPOINT_ERRORS,
  INFO_TOOL_URIS,
  TAVILY_INFO_BASE_URL,
  buildFetchRequestBody,
  buildSearchRequestBody,
  canonicalInfoBaseUrl,
  infoToolGrantUris,
  parseFetchResponse,
  parseSearchResponse,
  resolveInfoEndpointUrl,
  type InfoEndpoint,
} from "../src/shared/info-endpoints";

const SEARCH_HIT = {
  rerank_score: 2.4,
  title: "DeepSeek V4 模型发布",
  url: "https://example.com/deepseek-v4",
  snippet: "DeepSeek V4 已上线，支持工具调用与长上下文。",
  summary: "DeepSeek 发布了 V4 模型。此次发布改进了工具调用与长上下文能力，适合 Agent 工作流。",
  content: "DeepSeek V4 现已正式上线……",
  site_name: "Example News",
  site_icon: "https://example.com/favicon.ico",
  date: "2026-06-01T00:00:00+00:00",
  authority: 3,
};

describe("信息接口 URL", () => {
  it("拼出文档中的 search / fetch endpoint", () => {
    expect(resolveInfoEndpointUrl(DEEPSEEK_INFO_BASE_URL, "search")).toBe(
      "https://api.deepseek.com/v1/tools/search",
    );
    expect(resolveInfoEndpointUrl(DEEPSEEK_INFO_BASE_URL, "fetch")).toBe(
      "https://api.deepseek.com/v1/tools/fetch",
    );
    expect(canonicalInfoBaseUrl("https://api.deepseek.com/v1/tools/search")).toBe(DEEPSEEK_INFO_BASE_URL);
    expect(resolveInfoEndpointUrl("https://gw.example/ds/", "fetch")).toBe(
      "https://gw.example/ds/v1/tools/fetch",
    );
  });

  it("拒绝非 http(s)、用户信息与路径注入，且不会改写 host", () => {
    expect(canonicalInfoBaseUrl("file:///etc/passwd")).toBeNull();
    expect(canonicalInfoBaseUrl("javascript:alert(1)")).toBeNull();
    expect(canonicalInfoBaseUrl("https://user:pass@api.deepseek.com/v1/tools/search")).toBeNull();
    expect(canonicalInfoBaseUrl("https://api.deepseek.com@evil.com/v1/tools/search")).toBeNull();
    expect(canonicalInfoBaseUrl("https://api.deepseek.com/../../evil")).toBeNull();
    expect(canonicalInfoBaseUrl("https://api.deepseek.com/%2e%2e/secret")).toBeNull();
    expect(canonicalInfoBaseUrl("https://api.deepseek.com/foo\\bar")).toBeNull();
    expect(resolveInfoEndpointUrl("https://api.deepseek.com/../../evil", "search")).toBeNull();
  });
});

describe("请求体与响应", () => {
  it("按文档构造 search / fetch 请求体", () => {
    expect(
      buildSearchRequestBody({
        query: "DeepSeek V4 模型 发布",
        count: 5,
        needContent: true,
      }),
    ).toEqual({
      ok: true,
      body: { query: "DeepSeek V4 模型 发布", count: 5, need_content: true },
    });
    const withNull = buildSearchRequestBody({ query: "q", oriQuestion: null });
    expect(withNull).toEqual({ ok: true, body: { query: "q", ori_question: null } });
    expect(buildFetchRequestBody("https://example.com/article")).toEqual({
      ok: true,
      body: { url: "https://example.com/article" },
    });
  });

  it("拒绝空搜索词、越界条数和带凭据的抓取地址", () => {
    expect(buildSearchRequestBody({ query: "   " })).toEqual({ ok: false, error: INFO_ENDPOINT_ERRORS.query });
    expect(buildSearchRequestBody({ query: "q", count: 0 })).toEqual({ ok: false, error: INFO_ENDPOINT_ERRORS.count });
    expect(buildSearchRequestBody({ query: "q", count: 51 })).toEqual({ ok: false, error: INFO_ENDPOINT_ERRORS.count });
    expect(buildSearchRequestBody({ query: "x".repeat(129) }).ok).toBe(false);
    expect(buildFetchRequestBody("https://user:pass@example.com/a")).toEqual({
      ok: false,
      error: INFO_ENDPOINT_ERRORS.fetchUrl,
    });
    expect(buildFetchRequestBody("not a url")).toEqual({ ok: false, error: INFO_ENDPOINT_ERRORS.fetchUrl });
  });

  it("解析文档中的 search / fetch 响应", () => {
    expect(parseSearchResponse({ results: [SEARCH_HIT] })).toEqual({ ok: true, results: [SEARCH_HIT] });
    expect(parseSearchResponse({ results: [] })).toEqual({ ok: true, results: [] });
    expect(
      parseSearchResponse({
        results: [{ ...SEARCH_HIT, site_name: null, site_icon: null, date: null }],
      }).ok,
    ).toBe(true);
    expect(
      parseFetchResponse({ title: "Example article", content: "# Example article\n\nArticle content." }),
    ).toEqual({
      ok: true,
      page: { title: "Example article", content: "# Example article\n\nArticle content." },
    });
    expect(parseSearchResponse({}).ok).toBe(false);
    expect(parseFetchResponse({ title: 1, content: "x" }).ok).toBe(false);
  });
});

describe("设置 sanitize", () => {
  it("保留本机 API Key，丢弃非法 URL，并把旧 DeepSeek 条目折成一个提供方", () => {
    const out = sanitizeSettingsPatch({
      infoEndpoints: [
        {
          id: "deepseek-search",
          name: "DeepSeek Search",
          kind: "fetch",
          baseUrl: "https://api.deepseek.com/v1/tools/search?x=1",
          apiKey: " sk-test \n",
          enabled: true,
          builtin: true,
        },
        {
          id: "corp-search",
          name: "公司搜索",
          kind: "search",
          baseUrl: "https://user:pass@evil.example/search",
          apiKey: "should-drop",
          enabled: true,
        },
        {
          id: "corp-fetch",
          name: "公司抓取",
          kind: "fetch",
          baseUrl: "https://gw.example/ds",
          apiKey: "corp-key",
          enabled: true,
        },
      ],
      preferredInfoSearch: "brave",
      preferredInfoFetch: "../evil",
    });
    const list = out.infoEndpoints ?? [];
    const search = list.find((e) => e.id === "deepseek");
    expect(search).toMatchObject({
      provider: "deepseek",
      kind: "search",
      baseUrl: DEEPSEEK_INFO_BASE_URL,
      apiKey: "sk-test",
      enabled: true,
      builtin: true,
    });
    expect(list.some((e) => e.id === "deepseek-search" || e.id === "deepseek-fetch")).toBe(false);
    expect(list.filter((e) => e.builtin).map((e) => e.id)).toEqual(["deepseek", "brave", "tavily", "firecrawl"]);
    expect(list.find((e) => e.id === "brave")).toMatchObject({ baseUrl: BRAVE_INFO_BASE_URL, enabled: false });
    expect(list.some((e) => e.id === "corp-search")).toBe(false);
    expect(list.find((e) => e.id === "corp-fetch")).toMatchObject({
      baseUrl: "https://gw.example/ds",
      apiKey: "corp-key",
      kind: "fetch",
      enabled: true,
    });
    expect(infoToolGrantUris(list)).toEqual([INFO_TOOL_URIS.search, INFO_TOOL_URIS.fetch]);
    expect(out.preferredInfoSearch).toBe("brave");
    expect(out.preferredInfoFetch).toBeUndefined();
  });

  it("只填 Key 的内置项拼出官方 URL", () => {
    const out = sanitizeSettingsPatch({
      infoEndpoints: [
        { id: "deepseek", apiKey: "sk-ds", enabled: true },
        { id: "brave", apiKey: "BSA-key", enabled: true },
        { id: "tavily", apiKey: "tvly-test", enabled: true },
        { id: "firecrawl", apiKey: "fc-test", enabled: true },
      ],
    });
    const list = out.infoEndpoints ?? [];
    expect(resolveInfoEndpointUrl(list.find((e) => e.id === "deepseek")!.baseUrl, "search", "deepseek")).toBe(
      "https://api.deepseek.com/v1/tools/search",
    );
    expect(resolveInfoEndpointUrl(list.find((e) => e.id === "deepseek")!.baseUrl, "fetch", "deepseek")).toBe(
      "https://api.deepseek.com/v1/tools/fetch",
    );
    expect(resolveInfoEndpointUrl(BRAVE_INFO_BASE_URL, "search", "brave")).toBe(
      "https://api.search.brave.com/res/v1/web/search",
    );
    expect(resolveInfoEndpointUrl(BRAVE_INFO_BASE_URL, "fetch", "brave")).toBeNull();
    expect(resolveInfoEndpointUrl(TAVILY_INFO_BASE_URL, "search", "tavily")).toBe("https://api.tavily.com/search");
    expect(resolveInfoEndpointUrl(TAVILY_INFO_BASE_URL, "fetch", "tavily")).toBe("https://api.tavily.com/extract");
    expect(resolveInfoEndpointUrl(FIRECRAWL_INFO_BASE_URL, "search", "firecrawl")).toBe(
      "https://api.firecrawl.dev/v2/search",
    );
    expect(resolveInfoEndpointUrl(FIRECRAWL_INFO_BASE_URL, "fetch", "firecrawl")).toBe(
      "https://api.firecrawl.dev/v2/scrape",
    );
    expect(canonicalInfoBaseUrl("https://api.tavily.com/search", "tavily")).toBe(TAVILY_INFO_BASE_URL);
    expect(canonicalInfoBaseUrl("https://api.firecrawl.dev/v2/scrape", "firecrawl")).toBe(FIRECRAWL_INFO_BASE_URL);
  });
});

function ready(id: InfoEndpoint["id"], provider: NonNullable<InfoEndpoint["provider"]>, baseUrl: string): InfoEndpoint {
  return { id, name: id, kind: "search", provider, baseUrl, apiKey: `${id}-key`, enabled: true, builtin: true };
}

describe("提供方优先级", () => {
  it("搜索与抓取各只用固定顺序里的第一家，首选可覆盖", () => {
    const list = [
      ready("deepseek", "deepseek", DEEPSEEK_INFO_BASE_URL),
      ready("brave", "brave", BRAVE_INFO_BASE_URL),
      ready("tavily", "tavily", TAVILY_INFO_BASE_URL),
      ready("firecrawl", "firecrawl", FIRECRAWL_INFO_BASE_URL),
    ];
    expect(pickInfoEndpoint(list, "search")?.id).toBe("deepseek");
    expect(pickInfoEndpoint(list.map((e) => (e.id === "deepseek" ? { ...e, enabled: false } : e)), "search")?.id).toBe(
      "brave",
    );
    expect(pickInfoEndpoint(list, "fetch")?.id).toBe("deepseek");
    const noDeepseek = list.map((e) => (e.id === "deepseek" ? { ...e, enabled: false } : e));
    expect(pickInfoEndpoint(noDeepseek, "fetch")?.id).toBe("firecrawl");
    expect(pickInfoEndpoint(noDeepseek.map((e) => (e.id === "firecrawl" ? { ...e, enabled: false } : e)), "fetch")?.id).toBe(
      "tavily",
    );
    expect(pickInfoEndpoint(list, "search", undefined, "tavily")?.id).toBe("tavily");
    expect(pickInfoEndpoint(list, "search", "brave", "tavily")?.id).toBe("brave");
    expect(pickInfoEndpoint(list, "fetch", "brave")).toBeNull();
  });
});

describe("主进程请求", () => {
  it("用 mock fetch 按 Bearer 调用文档 endpoint，非法 URL 不发请求", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ results: [SEARCH_HIT] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const ok = await callInfoEndpoint(
      { kind: "search", baseUrl: DEEPSEEK_INFO_BASE_URL, apiKey: "sk-test" },
      { kind: "search", query: "DeepSeek V4 模型 发布", count: 5, needContent: true },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(ok).toEqual({ ok: true, kind: "search", results: [SEARCH_HIT] });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/v1/tools/search");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-test");
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({
      query: "DeepSeek V4 模型 发布",
      count: 5,
      need_content: true,
    });

    fetchImpl.mockClear();
    const blocked = await callInfoEndpoint(
      { kind: "fetch", baseUrl: "https://user:pass@api.deepseek.com", apiKey: "sk-test" },
      { kind: "fetch", url: "https://example.com/article" },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(blocked).toEqual({ ok: false, error: INFO_ENDPOINT_ERRORS.badUrl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("解析错误体中的 message，不把 Key 写进错误", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: { message: "'count' must be between 1 and 50", type: "invalid_request_error", param: null, code: "invalid_request_error" },
        }),
        { status: 400 },
      ),
    );
    const result = await callInfoEndpoint(
      { kind: "search", baseUrl: DEEPSEEK_INFO_BASE_URL, apiKey: "sk-secret" },
      { kind: "search", query: "q", count: 5 },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result).toEqual({ ok: false, error: "'count' must be between 1 and 50" });
    expect(JSON.stringify(result)).not.toContain("sk-secret");
  });

  it("Brave、Tavily、Firecrawl 按官方方法和鉴权发请求，非法 URL 不调用 fetch", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const href = String(url);
      if (href.includes("api.search.brave.com")) {
        return new Response(
          JSON.stringify({ web: { results: [{ title: "Brave", url: "https://example.com/b", description: "d" }] } }),
          { status: 200 },
        );
      }
      if (href.endsWith("/extract")) {
        return new Response(JSON.stringify({ results: [{ url: "https://example.com/a", raw_content: "# A" }] }), {
          status: 200,
        });
      }
      if (href.includes("api.tavily.com")) {
        return new Response(
          JSON.stringify({ results: [{ title: "T", url: "https://example.com/t", content: "c", score: 0.5 }] }),
          { status: 200 },
        );
      }
      if (href.endsWith("/v2/scrape")) {
        return new Response(JSON.stringify({ success: true, data: { markdown: "# P", metadata: { title: "P" } } }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({ success: true, data: { web: [{ title: "F", url: "https://example.com/f", description: "s" }] } }),
        { status: 200 },
      );
    });
    const impl = fetchImpl as unknown as typeof fetch;

    const brave = await callInfoEndpoint(
      { kind: "search", provider: "brave", baseUrl: BRAVE_INFO_BASE_URL, apiKey: "BSA-secret" },
      { kind: "search", query: "brave query", count: 5 },
      { fetchImpl: impl },
    );
    expect(brave.ok).toBe(true);
    const braveCall = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(braveCall[0]).toBe("https://api.search.brave.com/res/v1/web/search?q=brave+query&count=5");
    expect(braveCall[1].method).toBe("GET");
    expect((braveCall[1].headers as Record<string, string>)["X-Subscription-Token"]).toBe("BSA-secret");
    expect(braveCall[0]).not.toContain("BSA-secret");
    expect(braveCall[1].body).toBeUndefined();

    const tavily = await callInfoEndpoint(
      { kind: "search", provider: "tavily", baseUrl: TAVILY_INFO_BASE_URL, apiKey: "tvly-secret" },
      { kind: "search", query: "tavily query", count: 3 },
      { fetchImpl: impl },
    );
    expect(tavily.ok).toBe(true);
    const tavilyCall = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect(tavilyCall[0]).toBe("https://api.tavily.com/search");
    expect(tavilyCall[1].method).toBe("POST");
    expect((tavilyCall[1].headers as Record<string, string>).authorization).toBe("Bearer tvly-secret");
    expect(JSON.parse(String(tavilyCall[1].body))).toEqual({ query: "tavily query", max_results: 3 });
    expect(String(tavilyCall[1].body)).not.toContain("tvly-secret");

    const extracted = await callInfoEndpoint(
      { kind: "fetch", provider: "tavily", baseUrl: TAVILY_INFO_BASE_URL, apiKey: "tvly-secret" },
      { kind: "fetch", url: "https://example.com/a" },
      { fetchImpl: impl },
    );
    expect(extracted).toEqual({ ok: true, kind: "fetch", title: "", content: "# A" });
    const extractCall = fetchImpl.mock.calls[2] as unknown as [string, RequestInit];
    expect(extractCall[0]).toBe("https://api.tavily.com/extract");
    expect(JSON.parse(String(extractCall[1].body))).toEqual({ urls: "https://example.com/a", format: "markdown" });

    const firecrawl = await callInfoEndpoint(
      { kind: "search", provider: "firecrawl", baseUrl: FIRECRAWL_INFO_BASE_URL, apiKey: "fc-secret" },
      { kind: "search", query: "fc query", count: 2 },
      { fetchImpl: impl },
    );
    expect(firecrawl.ok).toBe(true);
    const fcCall = fetchImpl.mock.calls[3] as unknown as [string, RequestInit];
    expect(fcCall[0]).toBe("https://api.firecrawl.dev/v2/search");
    expect((fcCall[1].headers as Record<string, string>).authorization).toBe("Bearer fc-secret");
    expect(JSON.parse(String(fcCall[1].body))).toEqual({ query: "fc query", limit: 2, sources: ["web"] });

    const scraped = await callInfoEndpoint(
      { kind: "fetch", provider: "firecrawl", baseUrl: FIRECRAWL_INFO_BASE_URL, apiKey: "fc-secret" },
      { kind: "fetch", url: "https://example.com/p" },
      { fetchImpl: impl },
    );
    expect(scraped).toEqual({ ok: true, kind: "fetch", title: "P", content: "# P" });
    const scrapeCall = fetchImpl.mock.calls[4] as unknown as [string, RequestInit];
    expect(scrapeCall[0]).toBe("https://api.firecrawl.dev/v2/scrape");
    expect(JSON.parse(String(scrapeCall[1].body))).toEqual({
      url: "https://example.com/p",
      formats: ["markdown"],
    });

    const callsBefore = fetchImpl.mock.calls.length;
    const blocked = await callInfoEndpoint(
      { kind: "search", provider: "brave", baseUrl: "https://user:pass@api.search.brave.com", apiKey: "BSA-secret" },
      { kind: "search", query: "nope" },
      { fetchImpl: impl },
    );
    expect(blocked).toEqual({ ok: false, error: INFO_ENDPOINT_ERRORS.badUrl });
    expect(fetchImpl.mock.calls.length).toBe(callsBefore);
    expect(JSON.stringify(blocked)).not.toContain("BSA-secret");
  });
});
