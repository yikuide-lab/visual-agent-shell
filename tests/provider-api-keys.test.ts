import { describe, expect, it } from "vitest";
import {
  normalizeProviderApiKeys,
  withProviderApiKeys,
  type ProviderEntry,
} from "../src/shared/providers";
import { sanitizeProviderEntry } from "../src/main/settings";

function baseEntry(partial: Partial<ProviderEntry["options"]> = {}): ProviderEntry {
  return {
    id: "p1",
    name: "P",
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: { baseURL: "https://api.example.com", ...partial },
    models: { m: {} },
  };
}

describe("normalizeProviderApiKeys", () => {
  it("把旧单字段 apiKey 迁入池并设为 active", () => {
    const opts = normalizeProviderApiKeys({
      baseURL: "https://x",
      apiKey: "sk-old",
    });
    expect(opts.apiKeys).toHaveLength(1);
    expect(opts.apiKeys?.[0]?.key).toBe("sk-old");
    expect(opts.activeApiKeyId).toBe("key-legacy");
    expect(opts.apiKey).toBe("sk-old");
  });

  it("切换 active 同步 options.apiKey", () => {
    const entry = withProviderApiKeys(
      baseEntry(),
      [
        { id: "a", key: "sk-a", label: "A" },
        { id: "b", key: "sk-b", label: "B" },
      ],
      "b",
    );
    expect(entry.options.activeApiKeyId).toBe("b");
    expect(entry.options.apiKey).toBe("sk-b");
    expect(entry.options.apiKeys).toHaveLength(2);
  });

  it("改写 key-legacy 明文时不以旧 apiKey 覆盖 active", () => {
    const started = baseEntry({ apiKey: "sk-old-invalid" });
    const migrated = normalizeProviderApiKeys(started.options);
    expect(migrated.activeApiKeyId).toBe("key-legacy");
    const updated = withProviderApiKeys(
      { ...started, options: migrated },
      [{ id: "key-legacy", key: "sk-new-valid", label: "默认" }],
      "key-legacy",
    );
    expect(updated.options.apiKey).toBe("sk-new-valid");
    expect(updated.options.apiKeys).toEqual([
      { id: "key-legacy", key: "sk-new-valid", label: "默认" },
    ]);
    expect(updated.options.activeApiKeyId).toBe("key-legacy");
  });

  it("sanitizeProviderEntry 保留 apiKeys 池", () => {
    const e = sanitizeProviderEntry("p1", {
      kind: "openai-compatible",
      name: "x",
      enabled: true,
      source: "custom",
      options: {
        baseURL: "https://api.example.com/v1",
        apiKeys: [
          { id: "k1", key: "sk-1", label: "主" },
          { id: "k2", key: "sk-2" },
        ],
        activeApiKeyId: "k2",
      },
      models: { m: {} },
    });
    expect(e?.options.apiKey).toBe("sk-2");
    expect(e?.options.apiKeys?.map((k) => k.id)).toEqual(["k1", "k2"]);
    expect(e?.options.activeApiKeyId).toBe("k2");
  });
});
