/**
 * 插件目录：拉取静态 JSON 索引，下载 zip 后走 installPluginFromZip。
 * 主进程不执行包内 JS；仅 http(s)/file URL。
 * P6b：可选 Ed25519 分离签名校验（对照信任根）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  emptyPluginCatalog,
  parsePluginCatalog,
  type PluginCatalog,
  type PluginCatalogEntry,
} from "../shared/plugin-catalog";
import {
  annotateCatalogSignatures,
  catalogSignatureBlocksInstall,
  evaluateCatalogSignature,
  resolveTrustRoots,
} from "./plugin-sign";
import { installPluginFromZip, type InstallPluginResult } from "./plugins";

const FETCH_TIMEOUT_MS = 20_000;
const ZIP_MAX_BYTES = 40 * 1024 * 1024;

export function validateCatalogUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "file:") return null;
    if (u.protocol !== "file:" && (u.username || u.password)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

async function fetchText(url: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    if (url.startsWith("file:")) {
      const filePath = fileURLToPathSafe(url);
      if (!filePath) return { ok: false, error: "非法 file URL" };
      const text = fs.readFileSync(filePath, "utf8");
      return { ok: true, text };
    }
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true, text };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.name === "AbortError" ? "目录请求超时" : String(err).slice(0, 300),
    };
  } finally {
    clearTimeout(timer);
  }
}

function fileURLToPathSafe(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "file:") return null;
    // Node fileURLToPath 行为：decode pathname
    let p = decodeURIComponent(u.pathname);
    if (process.platform === "win32" && /^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
    return p;
  } catch {
    return null;
  }
}

export async function fetchPluginCatalog(catalogUrl: string): Promise<
  | { ok: true; catalog: PluginCatalog; source: "url" | "empty" }
  | { ok: false; error: string; catalog: PluginCatalog }
> {
  const url = validateCatalogUrl(catalogUrl);
  if (!url) {
    return { ok: true, catalog: emptyPluginCatalog(), source: "empty" };
  }
  const got = await fetchText(url);
  if (!got.ok) return { ok: false, error: got.error, catalog: emptyPluginCatalog() };
  let parsed: unknown;
  try {
    parsed = JSON.parse(got.text) as unknown;
  } catch {
    return { ok: false, error: "目录 JSON 无法解析", catalog: emptyPluginCatalog() };
  }
  const catalog = parsePluginCatalog(parsed);
  if (!catalog) {
    return { ok: false, error: "目录 schema 非法或版本过高", catalog: emptyPluginCatalog() };
  }
  return { ok: true, catalog, source: "url" };
}

async function downloadZip(
  url: string,
  destPath: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    if (url.startsWith("file:")) {
      const src = fileURLToPathSafe(url);
      if (!src || !fs.existsSync(src)) return { ok: false, error: "下载源文件不存在" };
      const st = fs.statSync(src);
      if (st.size > ZIP_MAX_BYTES) return { ok: false, error: "zip 超过大小上限（40MB）" };
      fs.copyFileSync(src, destPath);
      return { ok: true };
    }
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return { ok: false, error: `下载失败 HTTP ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > ZIP_MAX_BYTES) return { ok: false, error: "zip 超过大小上限（40MB）" };
    fs.writeFileSync(destPath, buf);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.name === "AbortError" ? "下载超时" : String(err).slice(0, 300),
    };
  } finally {
    clearTimeout(timer);
  }
}

export type InstallFromCatalogOpts = {
  force?: boolean;
  /** 用户信任根（与内置合并） */
  trustRoots?: readonly string[];
  /** 仅允许已验证签名 */
  requireSigned?: boolean;
};

/**
 * 从目录条目下载 zip → 校验字节 sha256 → installPluginFromZip。
 * 签名：对照信任根评估；requireSigned 时非 verified 拒绝；否则未签名仍可装。
 */
export async function installFromCatalogEntry(
  entry: PluginCatalogEntry,
  userData: string,
  opts: InstallFromCatalogOpts = {},
): Promise<InstallPluginResult & { publisher?: string; signatureStatus?: string }> {
  const roots = resolveTrustRoots(opts.trustRoots);
  const status = entry.signatureStatus ?? evaluateCatalogSignature(entry, roots);
  if (catalogSignatureBlocksInstall(status, opts.requireSigned === true)) {
    return {
      ok: false,
      error: `需要已验证的 Ed25519 签名（当前：${status}）`,
      signatureStatus: status,
    };
  }

  const dl = validateCatalogUrl(entry.downloadUrl);
  if (!dl) return { ok: false, error: "非法下载 URL" };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-plg-cat-"));
  const zipPath = path.join(tmpDir, `${entry.name}.zip`);
  try {
    const got = await downloadZip(dl, zipPath);
    if (!got.ok) return got;
    // 旁路 sidecar：复用 zip 字节校验
    fs.writeFileSync(`${zipPath}.sha256`, `${entry.sha256}\n`);
    const r = installPluginFromZip(zipPath, userData, { force: opts.force === true });
    const extra: { publisher?: string; signatureStatus: typeof status } = { signatureStatus: status };
    if (entry.publisher) extra.publisher = entry.publisher;
    return { ...r, ...extra };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 拉取目录并按信任根注解 signatureStatus。 */
export async function fetchAndAnnotatePluginCatalog(
  catalogUrl: string,
  trustRoots: readonly string[] | undefined,
): Promise<
  | { ok: true; catalog: PluginCatalog; source: "url" | "empty" }
  | { ok: false; error: string; catalog: PluginCatalog }
> {
  const r = await fetchPluginCatalog(catalogUrl);
  const roots = resolveTrustRoots(trustRoots);
  if (r.ok) {
    return { ...r, catalog: annotateCatalogSignatures(r.catalog, roots) };
  }
  return { ...r, catalog: annotateCatalogSignatures(r.catalog, roots) };
}
