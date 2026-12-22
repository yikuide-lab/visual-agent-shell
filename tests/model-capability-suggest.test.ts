import { describe, expect, it } from "vitest";
import {
  assertNoForbiddenKeys,
  buildModelCapabilityAssistPayload,
  suggestCapabilitiesForModel,
  suggestAllModelCapabilities,
} from "../src/shared/model-capability-suggest";
import type { ProviderEntry } from "../src/shared/providers";

describe("model-capability-suggest", () => {
  it("启发式：coder 模型偏向 coding", () => {
    const tags = suggestCapabilitiesForModel("qwen2.5-coder", "balanced");
    expect(tags).toContain("coding");
  });

  it("AI 载荷不含密钥字段", () => {
    const providers: Record<string, ProviderEntry> = {
      p1: {
        id: "p1",
        name: "P1",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "https://x", apiKey: "SECRET" },
        models: { "chat-a": {} },
      },
    };
    const rows = suggestAllModelCapabilities(providers);
    const payload = buildModelCapabilityAssistPayload(rows);
    expect(assertNoForbiddenKeys(payload)).toEqual([]);
    expect(JSON.stringify(payload)).not.toContain("SECRET");
    expect(JSON.stringify(payload)).not.toContain("apiKey");
  });
});
