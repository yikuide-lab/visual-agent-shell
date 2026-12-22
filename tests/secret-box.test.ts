// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createTestCrypto,
  getOrCreateDeviceId,
  isSecretEnvelopeString,
  openSecret,
  resetDeviceIdCacheForTests,
  sealSecret,
  unwrapStoredSecret,
} from "../src/main/secret-box";

describe("secret-box", () => {
  let tmp: string;
  beforeEach(() => {
    resetDeviceIdCacheForTests();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-secret-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    resetDeviceIdCacheForTests();
  });

  it("getOrCreateDeviceId 首次生成并固定", () => {
    const a = getOrCreateDeviceId(tmp);
    expect(a).toMatch(/^[a-f0-9]{32}$/);
    resetDeviceIdCacheForTests();
    expect(getOrCreateDeviceId(tmp)).toBe(a);
  });

  it("seal/open round-trip（mock crypto）", () => {
    const crypto = createTestCrypto();
    const deviceId = getOrCreateDeviceId(tmp);
    const sealed = sealSecret("bearer-plain", deviceId, crypto);
    expect(sealed).toBeTruthy();
    expect(isSecretEnvelopeString(sealed!)).toBe(true);
    expect(sealed!).not.toContain("bearer-plain");
    const opened = openSecret(sealed!, deviceId, crypto);
    expect(opened).toEqual({ ok: true, plain: "bearer-plain" });
  });

  it("deviceId 不匹配 → device_mismatch", () => {
    const crypto = createTestCrypto();
    const deviceId = getOrCreateDeviceId(tmp);
    const sealed = sealSecret("x", deviceId, crypto)!;
    const opened = openSecret(sealed, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", crypto);
    expect(opened).toEqual({ ok: false, reason: "device_mismatch" });
  });

  it("加密不可用时 seal 返回 null（禁止明文）", () => {
    const crypto = createTestCrypto(false);
    expect(sealSecret("secret", getOrCreateDeviceId(tmp), crypto)).toBeNull();
  });

  it("unwrap：明文标记 needsMigrate；信封解密", () => {
    const crypto = createTestCrypto();
    const deviceId = getOrCreateDeviceId(tmp);
    expect(unwrapStoredSecret("legacy-plain", deviceId, crypto)).toEqual({
      plain: "legacy-plain",
      needsMigrate: true,
    });
    const sealed = sealSecret("enc-plain", deviceId, crypto)!;
    expect(unwrapStoredSecret(sealed, deviceId, crypto)).toEqual({ plain: "enc-plain" });
  });
});
