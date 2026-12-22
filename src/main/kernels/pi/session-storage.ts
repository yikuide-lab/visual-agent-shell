import fs from "node:fs";
import path from "node:path";

/**
 * pi 会话文件定位（恢复前置校验）。
 *
 * 背景：`PiKernelAdapter.start()` 从 `get_state` 记下 sessionId 归档，但 pi 只在
 * 真正持久化过消息后才创建 .jsonl（从未对话的会话 messageCount=0、文件不存在）。
 * 对这种 id 传 `--session <id>`，pi 会打印 "No session found matching" 并立即退出，
 * 续开/自动恢复整段失败（现由 sessionCreate 的降级兜底，但要白拉一次注定失败的
 * 进程并刷一条吓人的日志）。这里复刻 pi 的 sessionDir 解析规则，在 spawn 前先
 * 本地确认文件是否存在。
 *
 * pi 的解析顺序（cli.md / sessions.md / configuration.md）：
 *   --session-dir（CLI，即 settings.kernels.pi.args） >
 *   env PI_CODING_AGENT_SESSION_DIR >
 *   settings.sessionDir（<agentDir>/settings.json 与 <cwd>/.pi/settings.json 合并） >
 *   默认 <agentDir>/sessions（按 cwd 分组子目录；agentDir = env PI_CODING_AGENT_DIR 或 ~/.pi/agent）
 *
 * 判定策略保守——宁可退回 spawn 后降级，也不误跳过有效的恢复：
 * - 任一候选目录命中 → found（即便 pi 最终解析到别处，后续降级仍兜得住）；
 * - settings 读得出但解析失败 / 目录不可读 → unknown（不跳过，交给降级）；
 * - 所有候选都解析正常且都没有该文件 → missing（跳过 --session）。
 */

export type PiSessionLookup =
  | { status: "found"; file: string }
  | { status: "missing" }
  | { status: "unknown" };

/** 会话文件向下搜索的层数：默认布局 sessions/<cwd分组>/<文件> 两层足够；自定义 sessionDir 可能直接放文件。 */
const MAX_DEPTH = 3;

function expandTilde(p: string, home: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(home, p.slice(2));
  return p;
}

/** 相对路径按项目 cwd 解析（pi 的 normalizePath 语义近似）。 */
function resolveDir(p: string, home: string, cwd: string): string {
  const expanded = expandTilde(p, home);
  return path.isAbsolute(expanded) ? expanded : path.resolve(cwd, expanded);
}

function readSessionDirSetting(file: string): { dir?: string; invalid?: boolean } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return {}; // 不存在（常态）或不可读：不可读按存在处理会更保守，但 ENOENT 占绝大多数
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const dir = (parsed as { sessionDir?: unknown } | null)?.sessionDir;
    return typeof dir === "string" && dir.trim() ? { dir: dir.trim() } : {};
  } catch {
    return { invalid: true };
  }
}

/** 收集祖先目录的 .pi/settings.json（pi 的项目配置只认 cwd，但父级兜底更保险）。 */
function projectSettingsDirs(cwd: string): string[] {
  const files: string[] = [];
  let dir = path.resolve(cwd);
  for (let i = 0; i < 8; i += 1) {
    files.push(path.join(dir, ".pi", "settings.json"));
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return files;
}

/** settings.kernels.pi.args 里的 --session-dir[=]<dir>（用户附加参数优先级最高）。 */
function sessionDirsFromArgs(args: string[] | undefined): string[] {
  const out: string[] = [];
  for (let i = 0; i < (args?.length ?? 0); i += 1) {
    const a = args![i]!;
    if (a.startsWith("--session-dir=")) {
      const v = a.slice("--session-dir=".length).trim();
      if (v) out.push(v);
    } else if (a === "--session-dir" && args![i + 1]) {
      out.push(args![i + 1]!);
      i += 1;
    }
  }
  return out;
}

/**
 * 在 root 下找 `<任意前缀>_<sessionId>.jsonl`（pi 文件名形态 `2026-…Z_<uuid>.jsonl`）。
 * ENOENT/ENOTDIR → 无；其它 IO 错误向上抛（调用方转 unknown，不误判 missing）。
 */
function findSessionFile(root: string, sessionId: string, depth: number): string | undefined {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
  const suffix = `${sessionId}.jsonl`;
  for (const e of entries) {
    if (e.name.endsWith(suffix) && !e.isDirectory()) return path.join(root, e.name);
  }
  if (depth <= 0) return undefined;
  for (const e of entries) {
    if (e.isDirectory() || e.isSymbolicLink()) {
      const hit = findSessionFile(path.join(root, e.name), sessionId, depth - 1);
      if (hit) return hit;
    }
  }
  return undefined;
}

/**
 * 查 pi 会话文件是否存在于本地（恢复前调用）。
 * @param extraArgs 用户附加启动参数（settings.kernels.pi.args），其中的 --session-dir 计入候选。
 */
export function lookupPiSessionFile(
  sessionId: string,
  opts: { cwd: string; home: string; env?: Record<string, string | undefined>; extraArgs?: string[] },
): PiSessionLookup {
  const { cwd, home, env = {}, extraArgs } = opts;
  if (!sessionId) return { status: "missing" };
  // --session 也接受路径形态：直接判存在性（不存在 = missing，无需兜底猜测）
  if (sessionId.includes("/") || sessionId.includes("\\") || sessionId.endsWith(".jsonl")) {
    const p = resolveDir(sessionId, home, cwd);
    return fs.existsSync(p) ? { status: "found", file: p } : { status: "missing" };
  }

  const agentDir = env.PI_CODING_AGENT_DIR
    ? resolveDir(env.PI_CODING_AGENT_DIR, home, cwd)
    : path.join(home, ".pi", "agent");
  const roots = new Set<string>();
  let uncertain = false;
  if (env.PI_CODING_AGENT_SESSION_DIR) {
    roots.add(resolveDir(env.PI_CODING_AGENT_SESSION_DIR, home, cwd));
  }
  const settingsFiles = [path.join(agentDir, "settings.json"), ...projectSettingsDirs(cwd)];
  for (const f of settingsFiles) {
    const { dir, invalid } = readSessionDirSetting(f);
    if (invalid) uncertain = true; // settings 损坏：pi 的实际选择无法复刻 → 不做 missing 判定
    if (dir) roots.add(resolveDir(dir, home, cwd));
  }
  for (const d of sessionDirsFromArgs(extraArgs)) roots.add(resolveDir(d, home, cwd));
  roots.add(path.join(agentDir, "sessions")); // 默认布局（即便 settings 指了别处也查：老文件可能在此）

  try {
    for (const root of roots) {
      const hit = findSessionFile(root, sessionId, MAX_DEPTH);
      if (hit) return { status: "found", file: hit };
    }
  } catch {
    return { status: "unknown" };
  }
  return uncertain ? { status: "unknown" } : { status: "missing" };
}
