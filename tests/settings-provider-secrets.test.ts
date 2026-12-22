// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { restoreMaskedProviderSecrets, SettingsStore } from "../src/main/settings";
import { createTestCrypto, resetDeviceIdCacheForTests } from "../src/main/secret-box";
import { isMaskedSecret, maskSecret, MASKED_SECRET_PREFIX } from "../src/shared/secret-mask";
import type { ProviderEntry } from "../src/shared/providers";

const sampleProvider = (apiKey: string): ProviderEntry => ({
  id: "p1",
  name: "P1",
  kind: "openai-compatible",
  enabled: true,
  source: "custom",
  options: { baseURL: "https://example.test", apiKey },
  models: {},
});

describe("secret-mask", () => {
  it("maskSecret 带前缀与末四位", () => {
    expect(maskSecret("sk-secret-key-9999")).toBe(`${MASKED_SECRET_PREFIX}9999`);
    expect(isMaskedSecret(maskSecret("abcd"))).toBe(true);
    expect(isMaskedSecret("sk-plain")).toBe(false);
  });
});

describe("SettingsStore 套餐 API Key 信封", () => {
  let tmp: string;
  let file: string;
  const crypto = createTestCrypto();
  const store = () => new SettingsStore(file, undefined, crypto);

  beforeEach(() => {
    resetDeviceIdCacheForTests();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-prov-sec-"));
    file = path.join(tmp, "settings.json");
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    resetDeviceIdCacheForTests();
  });

  it("落盘加密；内存明文；getForRenderer 脱敏；回写掩码保留明文", () => {
    const s = store();
    s.update({ providers: { p1: sampleProvider("sk-secret-key-9999") } });
    s.flush();
    const disk = JSON.parse(fs.readFileSync(file, "utf8")) as {
      providers: { p1: { options: { apiKey: string; apiKeys?: { key: string }[] } } };
    };
    expect(disk.providers.p1.options.apiKey).toContain("safeStorage");
    expect(disk.providers.p1.options.apiKey).not.toContain("sk-secret");
    for (const slot of disk.providers.p1.options.apiKeys ?? []) {
      expect(slot.key).toContain("safeStorage");
      expect(slot.key).not.toContain("sk-secret");
    }
    expect(s.get().providers.p1.options.apiKey).toBe("sk-secret-key-9999");

    const redacted = s.getForRenderer();
    expect(redacted.providers.p1.options.apiKey).toBe(`${MASKED_SECRET_PREFIX}9999`);
    expect(redacted.providers.p1.options.apiKey).not.toContain("sk-secret");

    s.update({ providers: redacted.providers });
    expect(s.get().providers.p1.options.apiKey).toBe("sk-secret-key-9999");
  });

  it("旧明文 Key 加载后迁移为信封", () => {
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          providers: {
            p1: sampleProvider("legacy-plain-key-abcd"),
          },
        },
        null,
        2,
      ),
    );
    const s = store();
    expect(s.get().providers.p1.options.apiKey).toBe("legacy-plain-key-abcd");
    s.flush();
    const disk = JSON.parse(fs.readFileSync(file, "utf8")) as {
      providers: { p1: { options: { apiKey: string } } };
    };
    expect(disk.providers.p1.options.apiKey).toContain("safeStorage");
    expect(disk.providers.p1.options.apiKey).not.toContain("legacy-plain");
  });

  it("换 deviceId 后 Key 失效并抹盘", () => {
    const s = store();
    s.update({ providers: { p1: sampleProvider("sk-device-bound") } });
    s.flush();
    fs.writeFileSync(path.join(tmp, "device-id"), "ffffffffffffffffffffffffffffffff\n");
    resetDeviceIdCacheForTests();
    const other = store();
    expect(other.get().providers.p1?.options.apiKey).toBeUndefined();
    other.flush();
    const disk = JSON.parse(fs.readFileSync(file, "utf8")) as {
      providers: { p1?: { options: { apiKey?: string } } };
    };
    expect(disk.providers.p1?.options.apiKey).toBeUndefined();
  });

  it("safeStorage 不可用时拒绝明文落盘", () => {
    const unavailable = createTestCrypto(false);
    const s = new SettingsStore(file, undefined, unavailable);
    s.update({ providers: { p1: sampleProvider("must-not-persist") } });
    s.flush();
    const disk = JSON.parse(fs.readFileSync(file, "utf8")) as {
      providers: { p1: { options: { apiKey?: string; apiKeys?: unknown } } };
    };
    expect(disk.providers.p1.options.apiKey).toBeUndefined();
    expect(disk.providers.p1.options.apiKeys).toBeUndefined();
    expect(JSON.stringify(disk)).not.toContain("must-not-persist");
    // 内存仍可暂用（与 AWF 一致：会话内可用，退出即失）
    expect(s.get().providers.p1.options.apiKey).toBe("must-not-persist");
  });

  it("restoreMaskedProviderSecrets 按 slot id 还原", () => {
    const existing: Record<string, ProviderEntry> = {
      p1: {
        ...sampleProvider("plain-a"),
        options: {
          baseURL: "https://example.test",
          apiKey: "plain-a",
          apiKeys: [
            { id: "k1", key: "plain-a" },
            { id: "k2", key: "plain-b" },
          ],
          activeApiKeyId: "k1",
        },
      },
    };
    const incoming: Record<string, ProviderEntry> = {
      p1: {
        ...existing.p1,
        options: {
          ...existing.p1.options,
          apiKey: maskSecret("plain-a"),
          apiKeys: [
            { id: "k1", key: maskSecret("plain-a") },
            { id: "k2", key: "brand-new-plain" },
          ],
        },
      },
    };
    const restored = restoreMaskedProviderSecrets(incoming, existing);
    expect(restored.p1.options.apiKeys?.find((x) => x.id === "k1")?.key).toBe("plain-a");
    expect(restored.p1.options.apiKeys?.find((x) => x.id === "k2")?.key).toBe("brand-new-plain");
    expect(restored.p1.options.apiKey).toBe("plain-a");
  });
});
