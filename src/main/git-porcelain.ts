import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { GitChangeFile, GitStatusSnapshot } from "../shared/shell";

const GIT_TIMEOUT_MS = 8_000;
const MAX_FILES = 400;

function assertDir(cwd: string): string {
  const abs = path.resolve(cwd);
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new Error(`目录不存在: ${cwd}`);
  }
  if (!st.isDirectory()) throw new Error(`不是目录: ${cwd}`);
  return abs;
}

function execGit(cwd: string, args: readonly string[]): Promise<{ stdout: string; code: number }> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...args],
      { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err && typeof (err as NodeJS.ErrnoException & { code?: number }).code === "number"
          ? (err as NodeJS.ErrnoException & { code: number }).code
          : err
            ? 1
            : 0;
        if (err && (err as NodeJS.ErrnoException).code === "ENOENT") {
          reject(new Error("未找到 git"));
          return;
        }
        resolve({ stdout: String(stdout ?? ""), code });
        void stderr;
      },
    );
  });
}

/** 解析 `git status --porcelain=v1 -b`。 */
export function parsePorcelain(stdout: string): {
  branch?: string;
  ahead?: number;
  behind?: number;
  files: GitChangeFile[];
} {
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  let branch: string | undefined;
  let ahead: number | undefined;
  let behind: number | undefined;
  const files: GitChangeFile[] = [];
  for (const line of lines) {
    if (line.startsWith("## ")) {
      const rest = line.slice(3);
      const aheadM = rest.match(/ahead (\d+)/);
      const behindM = rest.match(/behind (\d+)/);
      if (aheadM) ahead = Number(aheadM[1]);
      if (behindM) behind = Number(behindM[1]);
      const name = rest.split("...")[0]?.trim();
      if (name && name !== "HEAD (no branch)") branch = name.replace(/^No commits yet on /, "");
      continue;
    }
    if (line.length < 4) continue;
    const status = line.slice(0, 2).trim() || line.slice(0, 2);
    let filePath = line.slice(3);
    const arrow = filePath.indexOf(" -> ");
    if (arrow >= 0) filePath = filePath.slice(arrow + 4);
    files.push({ path: filePath, status });
    if (files.length >= MAX_FILES) break;
  }
  return { branch, ahead, behind, files };
}

/** 解析 `git diff --numstat HEAD`（含未暂存；未跟踪不在 numstat 里）。 */
export function parseNumstat(stdout: string): Map<string, { insertions: number; deletions: number }> {
  const map = new Map<string, { insertions: number; deletions: number }>();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const ins = parts[0] === "-" ? 0 : Number(parts[0]);
    const del = parts[1] === "-" ? 0 : Number(parts[1]);
    map.set(parts.slice(2).join("\t"), {
      insertions: Number.isFinite(ins) ? ins : 0,
      deletions: Number.isFinite(del) ? del : 0,
    });
  }
  return map;
}

export async function readGitStatus(cwd: string): Promise<GitStatusSnapshot> {
  const dir = assertDir(cwd);
  const sampledAt = Date.now();
  try {
    const status = await execGit(dir, ["status", "--porcelain=v1", "-b", "-uall"]);
    if (status.code !== 0 && !status.stdout.trim()) {
      return { cwd: dir, ok: false, dirty: false, files: [], insertions: 0, deletions: 0, error: "不是 git 仓库", sampledAt };
    }
    const parsed = parsePorcelain(status.stdout);
    let numstat = new Map<string, { insertions: number; deletions: number }>();
    try {
      const ns = await execGit(dir, ["diff", "--numstat", "HEAD"]);
      numstat = parseNumstat(ns.stdout);
    } catch {
      // 无 HEAD（空仓库）时忽略
    }
    const files = parsed.files.map((f) => {
      const n = numstat.get(f.path);
      return n ? { ...f, insertions: n.insertions, deletions: n.deletions } : f;
    });
    let insertions = 0;
    let deletions = 0;
    for (const f of files) {
      insertions += f.insertions ?? 0;
      deletions += f.deletions ?? 0;
    }
    return {
      cwd: dir,
      ok: true,
      branch: parsed.branch,
      ahead: parsed.ahead,
      behind: parsed.behind,
      dirty: files.length > 0,
      files,
      insertions,
      deletions,
      sampledAt,
    };
  } catch (err) {
    return {
      cwd: dir,
      ok: false,
      dirty: false,
      files: [],
      insertions: 0,
      deletions: 0,
      error: err instanceof Error ? err.message : String(err),
      sampledAt,
    };
  }
}

export async function readGitDiff(cwd: string, relPath?: string): Promise<{ ok: boolean; diff: string; error?: string }> {
  const dir = assertDir(cwd);
  const args = relPath
    ? (["diff", "HEAD", "--", relPath] as const)
    : (["diff", "HEAD"] as const);
  try {
    const r = await execGit(dir, args);
    return { ok: true, diff: r.stdout.slice(0, 512 * 1024) };
  } catch (err) {
    return { ok: false, diff: "", error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * 恢复单个工作区文件的改动（文件级变更审阅 · 拒绝）：
 * - 已跟踪文件：`git checkout HEAD -- <relPath>`（同时还原暂存与工作区改动）；
 * - 未跟踪文件：仅在确认位于会话目录内且为普通文件/符号链接时删除。
 */
export async function revertGitFile(
  cwd: string,
  relPath: string,
): Promise<{ ok: boolean; action?: "restored" | "removed"; error?: string }> {
  const dir = assertDir(cwd);
  const trimmed = relPath.trim();
  if (!trimmed || path.isAbsolute(trimmed)) {
    return { ok: false, error: "路径越界" };
  }
  const normalized = path.normalize(trimmed);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    return { ok: false, error: "路径越界" };
  }
  const realDir = fs.realpathSync(dir);
  const absTarget = path.resolve(realDir, normalized);
  if (absTarget !== realDir && !absTarget.startsWith(`${realDir}${path.sep}`)) {
    return { ok: false, error: "路径越界" };
  }

  try {
    const tracked = await execGit(dir, ["ls-files", "--error-unmatch", "--", normalized]);
    if (tracked.code === 0) {
      const r = await execGit(dir, ["checkout", "HEAD", "--", normalized]);
      if (r.code === 0) {
        return { ok: true, action: "restored" };
      }
      // 新建且已 git add 暂存（HEAD 中尚无此文件）：从索引与工作区一并移除
      const inHead = await execGit(dir, ["cat-file", "-e", `HEAD:${normalized}`]);
      if (inHead.code !== 0) {
        const rm = await execGit(dir, ["rm", "-f", "--", normalized]);
        if (rm.code === 0) {
          return { ok: true, action: "removed" };
        }
      }
      return { ok: false, error: "恢复文件失败" };
    }
    // 未跟踪文件：校验父目录真实路径防止符号链接逃逸，仅删除非目录文件
    const parentReal = fs.realpathSync(path.dirname(absTarget));
    if (parentReal !== realDir && !parentReal.startsWith(`${realDir}${path.sep}`)) {
      return { ok: false, error: "路径越界" };
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(absTarget);
    } catch {
      return { ok: true, action: "removed" };
    }
    if (st.isDirectory()) {
      return { ok: false, error: "不支持直接删除未跟踪目录" };
    }
    fs.rmSync(absTarget, { force: true });
    return { ok: true, action: "removed" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
