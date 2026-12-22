/**
 * 从工具输出文本中提取文件路径引用（shell 标准输出、工具结果等），
 * 供工具卡片渲染「双击打开」链接：cwd 内的文本文件走内部文件面板，
 * 其余（二进制 / cwd 外）交给系统默认应用。
 */

export interface FileRef {
  /** 绝对路径（shellOpenFile 用） */
  abs: string;
  /** 相对会话 cwd 的路径（在 cwd 内时非空，内部文件面板用） */
  rel: string | null;
}

/** 已知二进制扩展名：内部只读面板无法预览，直接用系统默认应用打开 */
const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "icns",
  "pdf", "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar",
  "mp3", "mp4", "mov", "avi", "mkv", "wav", "flac",
  "woff", "woff2", "ttf", "otf", "eot",
  "db", "sqlite", "sqlite3", "wasm", "so", "dll", "dylib",
  "exe", "appimage", "deb", "rpm", "dmg", "iso",
  "class", "jar", "pyc",
]);

export function isBinaryPath(p: string): boolean {
  const dot = p.lastIndexOf(".");
  return dot > 0 && BINARY_EXT.has(p.slice(dot + 1).toLowerCase());
}

const SEG = "[\\w.@+\\-~]+";
// 绝对路径：/seg/…/name.ext；相对路径：seg/…/name.ext（至少一个目录段）
// 前置符限定为空白/引号/括号/等号，避免吞掉 URL（http://…）与路径中段
const PATH_RE = new RegExp(
  `(?:^|[\\s"'\`([{=])(\\/(?:${SEG}\\/)+${SEG}\\.\\w{1,10}|(?:${SEG}\\/)+${SEG}\\.\\w{1,10})`,
  "gm",
);

/** 提取去重后的文件引用（最多 max 个，保持出现顺序） */
export function extractFileRefs(text: string, cwd: string, max = 8): FileRef[] {
  const out: FileRef[] = [];
  const seen = new Set<string>();
  const prefix = cwd.endsWith("/") ? cwd : `${cwd}/`;
  for (const m of text.matchAll(PATH_RE)) {
    const raw = m[1];
    let abs: string;
    let rel: string | null;
    if (raw.startsWith("/")) {
      abs = raw;
      rel = raw.startsWith(prefix) ? raw.slice(prefix.length) : null;
    } else {
      abs = prefix + raw;
      rel = raw;
    }
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({ abs, rel });
    if (out.length >= max) break;
  }
  return out;
}
