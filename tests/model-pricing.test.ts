import { describe, expect, it } from "vitest";
import {
  applyParsedRatesToModels,
  designCostBiasInstruction,
  formatModelPricingBrief,
  formatUsdPer1M,
  looksLikePricingAuthWall,
  matchModelIdToRate,
  normalizeModelPriceKey,
  parseCommandCodeGoatMd,
  parseLlmPricingRates,
  parseOpenCodeConsoleModelsMd,
  parseUsdCell,
  priceTierFromRates,
  resolvePricingCatalog,
  sanitizeModelTokenPricing,
} from "../src/shared/model-pricing";
import { entryFromTemplate, findProviderTemplate } from "../src/shared/providers";

describe("model-pricing", () => {
  it("priceTierFromRates 按 input 阈值分档", () => {
    expect(priceTierFromRates({ inputPer1M: 0 })).toBe("free");
    expect(priceTierFromRates({ inputPer1M: 0.1 })).toBe("low");
    expect(priceTierFromRates({ inputPer1M: 2 })).toBe("mid");
    expect(priceTierFromRates({ inputPer1M: 10 })).toBe("high");
  });

  it("normalize + match 容忍 vendor/ 与大小写连字符", () => {
    expect(normalizeModelPriceKey("moonshotai/Kimi-K2.7-Code")).toContain("kimik27code");
    expect(matchModelIdToRate(["deepseek/deepseek-v4-flash"], "DeepSeek V4.1 Flash")).toBe(
      "deepseek/deepseek-v4-flash",
    );
    expect(matchModelIdToRate(["claude-haiku-4-5-20251001"], "Claude Haiku 5.5")).toBe(
      "claude-haiku-4-5-20251001",
    );
  });

  it("parseUsdCell / format", () => {
    expect(parseUsdCell("Free")).toBe(0);
    expect(parseUsdCell("$1.25")).toBe(1.25);
    expect(parseUsdCell("Not listed")).toBeUndefined();
    expect(formatUsdPer1M(0)).toBe("Free");
    expect(formatModelPricingBrief({ inputPer1M: 0.1, outputPer1M: 0.5 })).toMatch(/in/);
  });

  it("sanitizeModelTokenPricing 剔除脏值", () => {
    expect(sanitizeModelTokenPricing({ inputPer1M: -1 })).toBeUndefined();
    expect(sanitizeModelTokenPricing({ inputPer1M: 0.5, source: "sync" })).toEqual({
      inputPer1M: 0.5,
      currency: "USD",
      source: "sync",
    });
  });

  it("applyParsedRatesToModels 回填 pricing 与 priceTier", () => {
    const { models, updated } = applyParsedRatesToModels(
      { "glm-5.3-flash": {}, "other": {} },
      [{ name: "GLM-5.3-Flash", inputPer1M: 0.1, outputPer1M: 0.4 }],
      { source: "seed", syncedAt: 1 },
    );
    expect(updated).toEqual(["glm-5.3-flash"]);
    expect(models["glm-5.3-flash"]?.pricing?.inputPer1M).toBe(0.1);
    expect(models["glm-5.3-flash"]?.priceTier).toBe("low");
  });

  it("OpenCode / Command Code Markdown 价表可解析", () => {
    const oc = parseOpenCodeConsoleModelsMd(`
| Model | Features | Input | Output | Cache read | Cache write |
| --- | --- | --- | --- | --- | --- |
| Claude Haiku 5.5 | Reasoning | $0.10 | $0.50 | $0.01 | $0.125 |
| DeepSeek V4.1 Flash | Tool use | $0.30 | $1.20 | $0.006 | Not listed |
`);
    expect(oc).toHaveLength(2);
    expect(oc[0]?.inputPer1M).toBe(0.1);

    const goat = parseCommandCodeGoatMd(`
|  |  |  |  |  |  |
| --- | --- | --- | --- | --- | --- |
| [Claude Haiku 5.5](/models/x) | 1M | 43.4 | $0.10 | $0.50 | $0.01 |
| [Beam 1.0](/models/beam)[Free](#) | 1M | n/a | Free | Free | Free |
`);
    expect(goat.length).toBeGreaterThanOrEqual(1);
    expect(goat.some((r) => /haiku/i.test(r.name) && r.inputPer1M === 0.1)).toBe(true);
  });

  it("模板含 pricingCatalogUrl；designCostBias 文案区分", () => {
    const tp = findProviderTemplate("commandcode-chat")!;
    expect(tp.pricingCatalogUrl).toContain("commandcode.ai");
    const entry = entryFromTemplate(tp);
    expect(resolvePricingCatalog(entry)?.kind).toBe("commandcode-goat");
    expect(designCostBiasInstruction("cheap")).toMatch(/CHEAP/);
    expect(designCostBiasInstruction("ignore")).toMatch(/IGNORE/);
  });

  it("options.pricingCatalogUrl 覆盖模板 URL；登录墙与 LLM JSON 解析", () => {
    const entry = entryFromTemplate(findProviderTemplate("commandcode-chat")!);
    entry.options.pricingCatalogUrl = "https://example.com/prices.md";
    expect(resolvePricingCatalog(entry)?.url).toBe("https://example.com/prices.md");
    expect(looksLikePricingAuthWall("<html>Please sign in to continue</html>")).toBe(true);
    expect(looksLikePricingAuthWall("| Model | Input |\n| --- | --- |\n| X | $1 |")).toBe(false);
    const rates = parseLlmPricingRates(`\`\`\`json
[{"name":"GLM Flash","inputPer1M":0.1,"outputPer1M":0.4}]
\`\`\``);
    expect(rates).toEqual([{ name: "GLM Flash", inputPer1M: 0.1, outputPer1M: 0.4 }]);
  });
});
