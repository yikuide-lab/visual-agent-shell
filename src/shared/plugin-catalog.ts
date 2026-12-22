/**
 * 插件目录（catalog）契约 — 静态 JSON 索引，非完整应用商店。
 * 与 AWF workflow catalog 独立；下载 zip 后走安装路径。
 */

import type { PluginSignatureStatus } from "./plugin-sign";

export const PLUGIN_CATALOG_SCHEMA_VERSION = 1;

export interface PluginCatalogEntry {
  name: string;
  version: string;
  description?: string;
  /** 发布者展示名（展示用；密码学见 signature） */
  publisher?: string;
  downloadUrl: string;
  /** zip 字节 SHA-256（小写 hex）；安装前校验 */
  sha256: string;
  /**
   * 可选 Ed25519 分离签名（base64 或 128 hex）。
   * 签名消息 = UTF-8(lowercase sha256 hex)。见 docs/plugin-spec.md §11。
   */
  signature?: string;
  /**
   * 运行时注解（非目录 JSON）：相对当前信任根的校验结果。
   * sanitize 时剥离；由主进程 annotateCatalogSignatures 写入。
   */
  signatureStatus?: PluginSignatureStatus;
}

export interface PluginCatalog {
  schemaVersion: number;
  updatedAt?: string;
  plugins: PluginCatalogEntry[];
}

const NAME_RE = /^[A-Za-z0-9._@-]{1,80}$/;
const HEX64 = /^[a-fA-F0-9]{64}$/;

export function emptyPluginCatalog(): PluginCatalog {
  return { schemaVersion: PLUGIN_CATALOG_SCHEMA_VERSION, plugins: [] };
}

function parseSha256(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const first = raw.trim().split(/\s+/)[0] ?? "";
  if (!HEX64.test(first)) return null;
  return first.toLowerCase();
}

function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "file:";
  } catch {
    return false;
  }
}

/** 解析单条目录条目；非法返回 null。 */
export function sanitizePluginCatalogEntry(raw: unknown): PluginCatalogEntry | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.name !== "string" || !NAME_RE.test(o.name)) return null;
  if (typeof o.version !== "string" || !o.version.trim() || o.version.length > 40) return null;
  if (typeof o.downloadUrl !== "string" || !isHttpUrl(o.downloadUrl.trim())) return null;
  const sha256 = parseSha256(o.sha256);
  if (!sha256) return null;
  const entry: PluginCatalogEntry = {
    name: o.name,
    version: o.version.trim().slice(0, 40),
    downloadUrl: o.downloadUrl.trim(),
    sha256,
  };
  if (typeof o.description === "string" && o.description.trim()) {
    entry.description = o.description.trim().slice(0, 500);
  }
  if (typeof o.publisher === "string" && o.publisher.trim()) {
    entry.publisher = o.publisher.trim().slice(0, 120);
  }
  if (typeof o.signature === "string" && o.signature.trim()) {
    entry.signature = o.signature.trim().slice(0, 512);
  }
  return entry;
}

/** 解析目录 JSON；schemaVersion 过大 → null（fail-closed）。 */
export function parsePluginCatalog(raw: unknown): PluginCatalog | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  let schemaVersion = 1;
  if (o.schemaVersion !== undefined && o.schemaVersion !== null) {
    if (typeof o.schemaVersion !== "number" || !Number.isInteger(o.schemaVersion) || o.schemaVersion < 1) {
      return null;
    }
    if (o.schemaVersion > PLUGIN_CATALOG_SCHEMA_VERSION) return null;
    schemaVersion = o.schemaVersion;
  }
  const plugins: PluginCatalogEntry[] = [];
  const seen = new Set<string>();
  if (Array.isArray(o.plugins)) {
    for (const item of o.plugins.slice(0, 200)) {
      const e = sanitizePluginCatalogEntry(item);
      if (!e) continue;
      const key = `${e.name}@${e.version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      plugins.push(e);
    }
  }
  const out: PluginCatalog = { schemaVersion, plugins };
  if (typeof o.updatedAt === "string" && o.updatedAt.trim()) {
    out.updatedAt = o.updatedAt.trim().slice(0, 64);
  }
  return out;
}
