/**
 * 本机敏感串按设备加密（Electron safeStorage）。
 * 换机 / 密钥环不可用导致解密失败 → 调用方应清空凭据。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

export type SecretInvalidReason = "device_mismatch" | "decrypt_failed" | "unavailable" | "invalid";

export interface SecretEnvelopeV1 {
  v: 1;
  deviceId: string;
  alg: "safeStorage";
  ciphertext: string;
}

/** 可注入，便于单测不依赖 Electron。 */
export interface SecretBoxCrypto {
  isAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

const DEVICE_ID_FILE = "device-id";
const ENVELOPE_MARK = '"alg":"safeStorage"';

let cachedDeviceId: string | null = null;

/** 首次生成并固定的本机 deviceId（存 userData/device-id）。 */
export function getOrCreateDeviceId(userData: string): string {
  if (cachedDeviceId) return cachedDeviceId;
  const file = path.join(userData, DEVICE_ID_FILE);
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (/^[a-f0-9]{16,64}$/i.test(existing)) {
      cachedDeviceId = existing.toLowerCase();
      return cachedDeviceId;
    }
  } catch {
    /* create */
  }
  const id = createHash("sha256").update(randomUUID()).digest("hex").slice(0, 32);
  try {
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(file, `${id}\n`, { encoding: "utf8", mode: 0o600 });
  } catch (err) {
    console.error("[secret-box] 写入 device-id 失败:", err);
  }
  cachedDeviceId = id;
  return id;
}

/** 测试用：重置缓存。 */
export function resetDeviceIdCacheForTests(): void {
  cachedDeviceId = null;
}

export function createElectronSafeStorageCrypto(): SecretBoxCrypto {
  // 延迟 require；非 Electron（vitest）回落为不可用实现，禁止明文落盘
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { safeStorage } = require("electron") as typeof import("electron");
    return {
      isAvailable: () => {
        try {
          return typeof safeStorage?.isEncryptionAvailable === "function" && safeStorage.isEncryptionAvailable();
        } catch {
          return false;
        }
      },
      encryptString: (plain) => Buffer.from(safeStorage.encryptString(plain)),
      decryptString: (encrypted) => safeStorage.decryptString(encrypted),
    };
  } catch {
    return {
      isAvailable: () => false,
      encryptString: () => {
        throw new Error("safeStorage unavailable");
      },
      decryptString: () => {
        throw new Error("safeStorage unavailable");
      },
    };
  }
}

/** 内存 XOR 伪加密（仅单测）。 */
export function createTestCrypto(available = true): SecretBoxCrypto {
  return {
    isAvailable: () => available,
    encryptString: (plain) => Buffer.from(`test:${plain}`, "utf8"),
    decryptString: (encrypted) => {
      const s = encrypted.toString("utf8");
      if (!s.startsWith("test:")) throw new Error("bad cipher");
      return s.slice(5);
    },
  };
}

export function isSecretEnvelopeString(raw: string): boolean {
  const t = raw.trim();
  if (!t.startsWith("{") || !t.includes(ENVELOPE_MARK)) return false;
  try {
    const o = JSON.parse(t) as Partial<SecretEnvelopeV1>;
    return o.v === 1 && o.alg === "safeStorage" && typeof o.deviceId === "string" && typeof o.ciphertext === "string";
  } catch {
    return false;
  }
}

export function parseSecretEnvelope(raw: string): SecretEnvelopeV1 | null {
  if (!isSecretEnvelopeString(raw)) return null;
  try {
    return JSON.parse(raw.trim()) as SecretEnvelopeV1;
  } catch {
    return null;
  }
}

/**
 * 加密为信封 JSON 字符串。加密不可用时返回 null（禁止回落明文落盘）。
 */
export function sealSecret(
  plaintext: string,
  deviceId: string,
  crypto: SecretBoxCrypto,
): string | null {
  if (!plaintext) return null;
  if (!crypto.isAvailable()) return null;
  try {
    const buf = crypto.encryptString(plaintext);
    const env: SecretEnvelopeV1 = {
      v: 1,
      deviceId,
      alg: "safeStorage",
      ciphertext: buf.toString("base64"),
    };
    return JSON.stringify(env);
  } catch (err) {
    console.error("[secret-box] seal 失败:", err);
    return null;
  }
}

export function openSecret(
  stored: string,
  deviceId: string,
  crypto: SecretBoxCrypto,
): { ok: true; plain: string } | { ok: false; reason: SecretInvalidReason } {
  const env = parseSecretEnvelope(stored);
  if (!env) return { ok: false, reason: "invalid" };
  if (env.deviceId !== deviceId) return { ok: false, reason: "device_mismatch" };
  if (!crypto.isAvailable()) return { ok: false, reason: "unavailable" };
  try {
    const plain = crypto.decryptString(Buffer.from(env.ciphertext, "base64"));
    if (typeof plain !== "string" || !plain) return { ok: false, reason: "decrypt_failed" };
    return { ok: true, plain };
  } catch {
    return { ok: false, reason: "decrypt_failed" };
  }
}

/**
 * 加载磁盘上的 token：信封则解密；明文则原样返回（调用方应迁移）。
 */
export function unwrapStoredSecret(
  stored: string | undefined,
  deviceId: string,
  crypto: SecretBoxCrypto,
): {
  plain?: string;
  /** 磁盘仍是明文，应加密回写 */
  needsMigrate?: boolean;
  invalidReason?: SecretInvalidReason;
} {
  if (!stored || !stored.trim()) return {};
  if (isSecretEnvelopeString(stored)) {
    const opened = openSecret(stored, deviceId, crypto);
    if (opened.ok) return { plain: opened.plain };
    return { invalidReason: opened.reason };
  }
  // 旧明文
  return { plain: stored, needsMigrate: true };
}
