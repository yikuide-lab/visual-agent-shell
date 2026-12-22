import fs from "node:fs";
import path from "node:path";

/** ACP fs 请求的大小上限（超出即拒绝，防止巨型文件冻结主进程）。 */
const MAX_FILE_BYTES = 8 * 1024 * 1024;

/**
 * 归一化到会话 cwd 内的绝对路径，越界即抛错（ACP 客户端文件能力的安全边界）。
 *
 * 三层校验，任一失败都显式拒绝（安全校验失败绝不静默放行）：
 * 1. 词法包含：path.relative 判定 `..` 逃逸 / 绝对路径注入；
 * 2. symlink 逃逸：目标已存在时对 realpath 再做一次包含性校验；
 * 3. 目标尚不存在（新建文件）时，沿最近的已存在祖先做 realpath 包含性校验；
 *    根目录本身不可解析（会话目录被删除/改名）直接拒绝。
 */
export function assertInsideCwd(root: string, input: string): string {
  if (typeof input !== "string" || input.trim() === "") {
    throw new Error("路径不能为空");
  }
  const rootAbs = path.resolve(root);
  const target = path.resolve(rootAbs, input);
  const rel = path.relative(rootAbs, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`拒绝访问会话目录之外的路径: ${input}`);
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(rootAbs);
  } catch {
    // 会话目录本身不可解析：所有文件操作都拒绝
    throw new Error(`会话目录不可用: ${root}`);
  }

  const containedInRealRoot = (p: string): boolean => {
    const relReal = path.relative(realRoot, p);
    // 注意：祖先目录（含根目录本身）允许 relReal === ""，
    // 越界仅指逃出根目录（../ 前缀或绝对路径）
    return !(relReal.startsWith(`..${path.sep}`) || path.isAbsolute(relReal));
  };

  let targetMissing = false;
  try {
    const real = fs.realpathSync(target);
    if (!containedInRealRoot(real)) {
      throw new Error(`拒绝访问会话目录之外的路径（符号链接）: ${input}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    // 目标尚不存在：校验最近的已存在祖先
    targetMissing = true;
  }
  if (targetMissing) {
    let ancestor = path.dirname(target);
    for (;;) {
      try {
        if (!containedInRealRoot(fs.realpathSync(ancestor))) {
          throw new Error(`拒绝访问会话目录之外的路径（符号链接）: ${input}`);
        }
        break;
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code !== "ENOENT") throw e2;
        const parent = path.dirname(ancestor);
        if (parent === ancestor) break;
        ancestor = parent;
      }
    }
  }
  return target;
}

/** 读文件：仅允许会话 cwd 内的常规文件（拒绝 FIFO/设备等特殊文件），限大小。 */
export function readWithinCwd(file: string, cwd: string, line?: number, limit?: number): string {
  const target = assertInsideCwd(cwd, file);
  let st: fs.Stats;
  try {
    st = fs.statSync(target);
  } catch {
    throw new Error(`文件不存在: ${file}`);
  }
  if (!st.isFile()) throw new Error(`拒绝读取非常规文件: ${file}`);
  if (st.size > MAX_FILE_BYTES) throw new Error(`文件超过大小上限 (${MAX_FILE_BYTES} 字节): ${file}`);
  const raw = fs.readFileSync(target, "utf8");
  if (line === undefined && limit === undefined) return raw;
  // 内核侧参数不可信：非整数/越界一律拒绝（fail-closed）
  if (line !== undefined && (!Number.isInteger(line) || line < 1)) {
    throw new Error(`无效的起始行: ${String(line)}`);
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
    throw new Error(`无效的行数限制: ${String(limit)}`);
  }
  const lines = raw.split("\n");
  const start = Math.max(0, (line ?? 1) - 1);
  const end = limit === undefined ? lines.length : start + limit;
  return lines.slice(start, end).join("\n");
}

/**
 * 写文件：仅允许会话 cwd 内的路径，父目录存在时必须是常规目录。
 * `resolved`（可选）：调用方（noteWrite）已经 assertInsideCwd 校验过的同一目标绝对路径，
 * 提供时跳过重复校验——省去内核写路径上的第二次 realpath 链（每次 2-4 个 syscall）。
 */
export function writeWithinCwd(file: string, cwd: string, content: string, resolved?: string): void {
  if (typeof content !== "string") throw new Error("写入内容必须是字符串");
  const target = resolved ?? assertInsideCwd(cwd, file);
  const dir = path.dirname(target);
  try {
    if (!fs.statSync(dir).isDirectory()) throw new Error(`父目录不是目录: ${file}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(target, content);
}

/** 列目录（文件面板用）：只允许会话 cwd 内的目录，cwd 自身（""/"."）放行。
 * realpath 包含性校验防 symlink 逃逸；条目数封顶防巨型目录冻结 UI。 */
export function listWithinCwd(
  dir: string,
  cwd: string,
): { name: string; type: "file" | "dir" }[] {
  if (typeof dir !== "string") throw new Error("无效的目录路径");
  if (dir.includes("\0")) throw new Error("路径包含非法字符");
  const rootAbs = path.resolve(cwd);
  const target = dir === "" || dir === "." ? rootAbs : assertInsideCwd(cwd, dir);

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(rootAbs);
  } catch {
    throw new Error(`会话目录不可用: ${cwd}`);
  }
  try {
    const real = fs.realpathSync(target);
    const rel = path.relative(realRoot, real);
    if (rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error(`拒绝访问会话目录之外的路径（符号链接）: ${dir}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`目录不存在: ${dir || "."}`, { cause: err });
    }
    throw err;
  }

  let st: fs.Stats;
  try {
    st = fs.statSync(target);
  } catch {
    throw new Error(`目录不存在: ${dir || "."}`);
  }
  if (!st.isDirectory()) throw new Error(`不是目录: ${dir || "."}`);

  const entries = fs.readdirSync(target, { withFileTypes: true });
  return entries
    .map((e) => ({
      name: e.name,
      type: (e.isDirectory() ? "dir" : "file") as "file" | "dir",
    }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1))
    .slice(0, 500);
}
