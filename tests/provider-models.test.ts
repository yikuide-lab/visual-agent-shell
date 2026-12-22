import { describe, expect, it, vi } from "vitest";
import {
  discoverProviderModels,
  isHttpUrl,
  listingCandidates,
  listingUrl,
  normalizeProbeApiKey,
  readListing,
} from "../src/main/provider-models";

describe("listingUrl / validators", () => {
  it("openai 拼 /models；anthropic 剥尾 /v1 再拼 /v1/models", () => {
    expect(listingUrl("https://api.example/v1/", "openai-compatible")).toBe(
      "https://api.example/v1/models",
    );
    expect(listingUrl("https://api.anthropic.com", "anthropic")).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
    expect(listingUrl("https://api.anthropic.com/v1", "anthropic")).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
  });

  it("anthropic …/anthropic 追加 OpenAI 同主机回退", () => {
    const mimo = listingCandidates("https://token-plan-cn.xiaomimimo.com/anthropic", "anthropic");
    expect(mimo.map((c) => c.url)).toEqual([
      "https://token-plan-cn.xiaomimimo.com/anthropic/v1/models?limit=1000",
      "https://token-plan-cn.xiaomimimo.com/v1/models",
      "https://token-plan-cn.xiaomimimo.com/models",
      "https://token-plan-cn.xiaomimimo.com/anthropic/models",
    ]);
    expect(mimo[1]?.auth).toBe("bearer");
    const ds = listingCandidates("https://api.deepseek.com/anthropic", "anthropic");
    expect(ds.map((c) => c.url)).toContain("https://api.deepseek.com/v1/models");
  });

  it("isHttpUrl 仅允许 http(s)", () => {
    expect(isHttpUrl("https://x.com")).toBe(true);
    expect(isHttpUrl("file:///tmp")).toBe(false);
    expect(isHttpUrl("not-a-url")).toBe(false);
  });

  it("normalizeProbeApiKey 拒绝非 Latin1", () => {
    expect(normalizeProbeApiKey("sk-abc")).toEqual({ ok: true, value: "sk-abc" });
    expect(normalizeProbeApiKey("  ")).toEqual({ ok: true, value: undefined });
    expect(normalizeProbeApiKey("键值")).toMatchObject({ ok: false });
  });
});

describe("readListing", () => {
  it("解析 OpenAI data[]", () => {
    const models = readListing({
      data: [
        { id: "m1", name: "Model One", context_length: 128000, max_tokens: 4096 },
        { id: "m2" },
        { name: "no-id" },
      ],
    });
    expect(models).toEqual([
      { id: "m1", name: "Model One", contextWindow: 128000, maxTokens: 4096 },
      { id: "m2", name: "m2" },
    ]);
  });

  it("解析 enriched models{} map", () => {
    const models = readListing({
      models: {
        "alias-a": { id: "canonical", display_name: "Alias A", limit: { context: 8, output: 2 } },
        meta: "skip-primitive",
      },
    });
    expect(models).toEqual([
      { id: "alias-a", name: "Alias A", contextWindow: 8, maxTokens: 2 },
    ]);
  });
});

describe("discoverProviderModels", () => {
  it("openai-compatible：Bearer + /models", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://gw.example/v1/models");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer sk-test");
      return new Response(JSON.stringify({ data: [{ id: "gpt-x", name: "GPT X" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const result = await discoverProviderModels({
      kind: "openai-compatible",
      baseURL: "https://gw.example/v1",
      apiKey: "sk-test",
      fetchImpl,
    });
    expect(result).toEqual({
      ok: true,
      url: "https://gw.example/v1/models",
      models: [{ id: "gpt-x", name: "GPT X" }],
    });
  });

  it("anthropic：x-api-key + anthropic-version", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("x-api-key")).toBe("ak-test");
      expect(headers.get("anthropic-version")).toBe("2023-06-01");
      expect(headers.get("authorization")).toBeNull();
      return new Response(JSON.stringify({ data: [{ id: "claude-x", display_name: "Claude X" }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await discoverProviderModels({
      kind: "anthropic",
      baseURL: "https://api.anthropic.com",
      apiKey: "ak-test",
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.models[0]).toEqual({ id: "claude-x", name: "Claude X" });
    }
  });

  it("anthropic 404 时回退到同主机 /v1/models（Bearer）", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.includes("/anthropic/v1/models")) {
        return new Response("not found", { status: 404 });
      }
      if (url === "https://token-plan-cn.xiaomimimo.com/v1/models") {
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer tp-test");
        expect(headers.get("x-api-key")).toBeNull();
        return new Response(JSON.stringify({ data: [{ id: "mimo-v2.5-pro", name: "MiMo" }] }), {
          status: 200,
        });
      }
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;

    const result = await discoverProviderModels({
      kind: "anthropic",
      baseURL: "https://token-plan-cn.xiaomimimo.com/anthropic",
      apiKey: "tp-test",
      fetchImpl,
    });
    expect(result).toEqual({
      ok: true,
      url: "https://token-plan-cn.xiaomimimo.com/v1/models",
      models: [{ id: "mimo-v2.5-pro", name: "MiMo" }],
    });
    expect(calls[0]).toContain("/anthropic/v1/models");
    expect(calls).toContain("https://token-plan-cn.xiaomimimo.com/v1/models");
  });

  it("401 提示检查 Key", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    const result = await discoverProviderModels({
      kind: "openai-compatible",
      baseURL: "https://gw.example/v1",
      apiKey: "bad",
      fetchImpl,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/401.*API Key/);
  });

  it("非法 baseURL 早退", async () => {
    const result = await discoverProviderModels({
      kind: "openai-compatible",
      baseURL: "ftp://x",
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(result).toEqual({ ok: false, error: "请先填写合法的 http(s) Base URL" });
  });
});
