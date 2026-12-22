import { describe, expect, it, vi, beforeEach } from "vitest";
import { entryFromTemplate, findProviderTemplate } from "../src/shared/providers";
import { parsePricingCatalog, syncProviderPricing } from "../src/main/pricing-sync";

const fetchImpl = vi.fn(async () => ({
  ok: true,
  status: 200,
  text: async () => `
| Model | Features | Input | Output | Cache read | Cache write |
| --- | --- | --- | --- | --- | --- |
| Claude Haiku 5.5 | Reasoning | $0.10 | $0.50 | $0.01 | $0.125 |
| GLM-5.3-Flash | Tool use | $0.10 | $0.40 | Not listed | Not listed |
`,
}));

vi.mock("../src/main/network-proxy", () => ({
  resolveFetch: () => fetchImpl,
}));

describe("pricing-sync", () => {
  beforeEach(() => {
    fetchImpl.mockReset();
    fetchImpl.mockImplementation(async () => ({
      ok: true,
      status: 200,
      text: async () => `
| Model | Features | Input | Output | Cache read | Cache write |
| --- | --- | --- | --- | --- | --- |
| Claude Haiku 5.5 | Reasoning | $0.10 | $0.50 | $0.01 | $0.125 |
| GLM-5.3-Flash | Tool use | $0.10 | $0.40 | Not listed | Not listed |
`,
    }));
  });

  it("parsePricingCatalog 按 kind 分流", () => {
    const md = `| Model | Input | Output |
| --- | --- | --- |
| Foo | $1 | $2 |`;
    expect(parsePricingCatalog("opencode-console", md)[0]?.name).toBe("Foo");
  });

  it("syncProviderPricing 回填 OpenCode Go 条目", async () => {
    const entry = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    const result = await syncProviderPricing(entry);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.source).toBe("sync");
    expect(result.updated.length).toBeGreaterThan(0);
    expect(result.models["glm-5.3-flash"]?.pricing?.inputPer1M).toBe(0.1);
    expect(result.models["glm-5.3-flash"]?.priceTier).toBe("low");
  });

  it("无价表 URL 的套餐拒绝同步", async () => {
    const entry = entryFromTemplate(findProviderTemplate("magpie-openai")!);
    const result = await syncProviderPricing(entry);
    expect(result.ok).toBe(false);
  });

  it("自定义 URL + LLM 辅助在规则为空时抽价", async () => {
    fetchImpl.mockImplementation(async () => ({
      ok: true,
      status: 200,
      text: async () => "<html>Please sign in to continue</html>",
    }));
    const entry = entryFromTemplate(findProviderTemplate("magpie-openai")!);
    entry.options.pricingCatalogUrl = "https://example.com/prices";
    entry.models = { "demo-model": {} };
    const result = await syncProviderPricing(entry, {
      allowSeedFallback: false,
      useLlmAssist: true,
      llmAssist: async () => ({
        ok: true as const,
        text: JSON.stringify([{ name: "demo-model", inputPer1M: 1.5, outputPer1M: 3 }]),
      }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.source).toBe("llm");
    expect(result.models["demo-model"]?.pricing?.inputPer1M).toBe(1.5);
    expect(result.note).toMatch(/AI/i);
  });

  it("规则解析成功时不附登录墙 note；forceLlm 可覆盖规则结果", async () => {
    const entry = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    const ok = await syncProviderPricing(entry, { allowSeedFallback: false });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.note ?? "").not.toMatch(/登录|login/i);

    fetchImpl.mockImplementation(async () => ({
      ok: true,
      status: 200,
      text: async () => `
| Model | Input | Output |
| --- | --- | --- |
| GLM-5.3-Flash | $0.10 | $0.40 |
`,
    }));
    const forced = await syncProviderPricing(entry, {
      allowSeedFallback: false,
      forceLlmAssist: true,
      llmAssist: async () => ({
        ok: true as const,
        text: JSON.stringify([{ name: "glm-5.3-flash", inputPer1M: 9.9, outputPer1M: 9.9 }]),
      }),
    });
    expect(forced.ok).toBe(true);
    if (!forced.ok) return;
    expect(forced.source).toBe("llm");
    expect(forced.models["glm-5.3-flash"]?.pricing?.inputPer1M).toBe(9.9);
    expect(forced.note).toMatch(/强制|AI/);
  });
});
