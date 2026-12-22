/**
 * 最小 ZIP 解压（STORE / DEFLATE），供插件包安装使用。
 * 不依赖第三方库；拒绝 zip-slip 与绝对路径。
 */
import fs from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

const LOCAL_SIG = 0x04034b50;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

function u16(buf: Buffer, off: number): number {
  return buf.readUInt16LE(off);
}

function u32(buf: Buffer, off: number): number {
  return buf.readUInt32LE(off);
}

/** 将 zip 条目名规范为相对 posix 路径；危险路径返回 null。 */
export function safeZipEntryName(name: string): string | null {
  const n = name.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!n || n.endsWith("/")) return null; // 目录条目跳过（由文件路径隐式创建）
  if (n.includes("\0")) return null;
  if (n.split("/").some((p) => p === ".." || p === "")) return null;
  if (path.isAbsolute(n)) return null;
  return n;
}

/**
 * 解压 zip 到 destDir（须已存在或可创建）。
 * 仅支持 compression method 0/8；data descriptor（flag bit 3）不支持。
 */
export function extractZipArchive(
  zipPath: string,
  destDir: string,
): { ok: true; files: number } | { ok: false; error: string } {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(zipPath);
  } catch (err) {
    return { ok: false, error: `无法读取 zip：${String(err)}` };
  }
  if (buf.length < 30) return { ok: false, error: "zip 过短或损坏" };

  fs.mkdirSync(destDir, { recursive: true });
  const destRoot = path.resolve(destDir);
  let offset = 0;
  let files = 0;

  while (offset + 4 <= buf.length) {
    const sig = u32(buf, offset);
    if (sig !== LOCAL_SIG) break; // 进入 central directory / 结束

    if (offset + 30 > buf.length) return { ok: false, error: "zip 局部头截断" };
    const flags = u16(buf, offset + 6);
    const method = u16(buf, offset + 8);
    const compSize = u32(buf, offset + 18);
    const nameLen = u16(buf, offset + 26);
    const extraLen = u16(buf, offset + 28);
    const headerEnd = offset + 30 + nameLen + extraLen;
    if (headerEnd > buf.length) return { ok: false, error: "zip 文件名区截断" };

    if (flags & 0x08) {
      return { ok: false, error: "不支持带 data descriptor 的 zip（请用常规 zip 工具重打包）" };
    }

    const nameRaw = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const rel = safeZipEntryName(nameRaw);
    const dataStart = headerEnd;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) return { ok: false, error: `zip 条目数据截断：${nameRaw}` };
    offset = dataEnd;

    if (rel === null) continue; // 目录或跳过

    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      return { ok: false, error: `不支持的压缩方式 ${method}（${rel}）` };
    }

    const compressed = buf.subarray(dataStart, dataEnd);
    let data: Buffer;
    try {
      data =
        method === METHOD_STORE ? Buffer.from(compressed) : inflateRawSync(compressed);
    } catch (err) {
      return { ok: false, error: `解压失败 ${rel}：${String(err)}` };
    }

    const abs = path.resolve(destRoot, ...rel.split("/"));
    if (abs !== destRoot && !abs.startsWith(destRoot + path.sep)) {
      return { ok: false, error: `拒绝路径逃逸：${nameRaw}` };
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
    files += 1;
  }

  if (files === 0) return { ok: false, error: "zip 内无文件" };
  return { ok: true, files };
}

/**
 * 在解压根下定位插件根：自身含 manifest，或唯一一级子目录含 manifest。
 */
export function findPluginRootInExtract(extractDir: string, manifestFile = "vca-plugin.json"): string | null {
  const direct = path.join(extractDir, manifestFile);
  if (fs.existsSync(direct)) return extractDir;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(extractDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const dirs = entries.filter((e) => e.isDirectory());
  const hits = dirs
    .map((d) => path.join(extractDir, d.name))
    .filter((d) => fs.existsSync(path.join(d, manifestFile)));
  return hits.length === 1 ? hits[0]! : null;
}
