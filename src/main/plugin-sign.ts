/**
 * 插件目录 Ed25519 分离签名校验（P6b）。
 * 签名对象 = UTF-8(lowercase sha256 hex)；公钥为 SPKI PEM / SPKI DER base64 / raw 32 字节。
 * 主进程不执行插件 JS。
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import {
  catalogSignMessage,
  type PluginSignatureStatus,
} from "../shared/plugin-sign";
import type { PluginCatalog, PluginCatalogEntry } from "../shared/plugin-catalog";

/** 内置信任根（可后续填入发行方公钥）；缺省为空。 */
export const BUILTIN_PLUGIN_TRUST_ROOTS: readonly string[] = [];

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function resolveTrustRoots(userRoots: readonly string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...BUILTIN_PLUGIN_TRUST_ROOTS, ...(userRoots ?? [])]) {
    const s = typeof raw === "string" ? raw.trim() : "";
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** 解析 catalog `signature`：base64 或 hex → 64 字节。 */
export function parseSignatureBytes(raw: string): Buffer | null {
  const s = raw.trim();
  if (!s || s.length > 512) return null;
  if (/^[0-9a-fA-F]{128}$/.test(s)) {
    return Buffer.from(s, "hex");
  }
  try {
    const b = Buffer.from(s, "base64");
    if (b.length === 64) return b;
  } catch {
    /* ignore */
  }
  return null;
}

/** 解析 Ed25519 公钥：PEM / SPKI DER base64 / raw 32-byte（hex 或 base64）。 */
export function parseEd25519PublicKey(raw: string): KeyObject | null {
  const s = raw.trim();
  if (!s || s.length > 4096) return null;
  if (s.includes("BEGIN PUBLIC KEY")) {
    try {
      return createPublicKey(s);
    } catch {
      return null;
    }
  }
  if (/^[0-9a-fA-F]{64}$/.test(s)) {
    return keyFromRaw32(Buffer.from(s, "hex"));
  }
  try {
    const b = Buffer.from(s, "base64");
    if (b.length === 32) return keyFromRaw32(b);
    if (b.length === 44) {
      try {
        return createPublicKey({ key: b, format: "der", type: "spki" });
      } catch {
        return null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function keyFromRaw32(raw32: Buffer): KeyObject | null {
  if (raw32.length !== 32) return null;
  try {
    return createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw32]),
      format: "der",
      type: "spki",
    });
  } catch {
    return null;
  }
}

export function verifyEd25519Detached(
  message: Buffer,
  signature: Buffer,
  publicKeyRaw: string,
): boolean {
  const key = parseEd25519PublicKey(publicKeyRaw);
  if (!key || signature.length !== 64) return false;
  try {
    return verify(null, message, key, signature);
  } catch {
    return false;
  }
}

/**
 * 评估目录条目签名状态。
 * - 无 signature → unsigned
 * - 有 signature、无可用信任根 → unverified
 * - 有 signature、任一信任根通过 → verified
 * - 有 signature、信任根均失败或签名不可解析 → invalid
 */
export function evaluateCatalogSignature(
  entry: Pick<PluginCatalogEntry, "sha256" | "signature">,
  trustRoots: readonly string[],
): PluginSignatureStatus {
  const sigRaw = entry.signature?.trim();
  if (!sigRaw) return "unsigned";

  const sig = parseSignatureBytes(sigRaw);
  if (!sig) return "invalid";

  const keys = trustRoots.filter((k) => parseEd25519PublicKey(k));
  if (keys.length === 0) return "unverified";

  const msg = Buffer.from(catalogSignMessage(entry.sha256), "utf8");
  for (const k of keys) {
    if (verifyEd25519Detached(msg, sig, k)) return "verified";
  }
  return "invalid";
}

/** 为目录条目注解 `signatureStatus`（不改动目录 JSON 契约字段）。 */
export function annotateCatalogSignatures(
  catalog: PluginCatalog,
  trustRoots: readonly string[],
): PluginCatalog {
  return {
    ...catalog,
    plugins: catalog.plugins.map((p) => ({
      ...p,
      signatureStatus: evaluateCatalogSignature(p, trustRoots),
    })),
  };
}

/** requireSignedCatalog 时仅 verified 可通过。 */
export function catalogSignatureBlocksInstall(
  status: PluginSignatureStatus,
  requireSigned: boolean,
): boolean {
  if (!requireSigned) return false;
  return status !== "verified";
}
