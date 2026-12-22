import fs from "node:fs";
import path from "node:path";

/**
 * 项目 git 信息（顶栏项目卡）：纯 fs 解析，不 exec、不 spawn。
 * - 向上查找 .git（上限 10 层）
 * - .git 为目录：读 HEAD（`ref: refs/heads/<branch>` 或 detached sha）
 * - .git 为文件（worktree/submodule）：`gitdir: <path>` 经边界校验后解析
 *   （只允许指向 dir 自身或 dir 任一祖先下的 .git，防任意路径读取）
 */

const MAX_UP = 10;

function readHeadBranch(gitDir: string): { branch: string | null; head: string } {
  let head: string;
  try {
    head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
  } catch {
    return { branch: null, head: "" };
  }
  const m = head.match(/^ref:\s+refs\/heads\/(.+)$/);
  return { branch: m ? m[1] : null, head };
}

/** 解析出的 gitdir 是否落在 dir 自身或 dir 某祖先的 .git 内（合法 worktree/submodule 形态）。 */
function gitdirWithinAncestorGit(dir: string, gitDir: string): boolean {
  let anc = dir;
  for (;;) {
    const allowed = path.join(anc, ".git");
    if (gitDir === allowed || gitDir.startsWith(allowed + path.sep)) return true;
    const parent = path.dirname(anc);
    if (parent === anc) return false;
    anc = parent;
  }
}

/** 找到 cwd 所属 git 仓库根与其 git 目录；非仓库返回 null。 */
function locateGit(startDir: string): { root: string; gitDir: string } | null {
  let dir = startDir;
  for (let i = 0; i < MAX_UP; i += 1) {
    const dotGit = path.join(dir, ".git");
    let st: fs.Stats;
    try {
      st = fs.statSync(dotGit);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
      continue;
    }
    if (st.isDirectory()) return { root: dir, gitDir: dotGit };
    if (st.isFile()) {
      // worktree / submodule：.git 文件内容形如 `gitdir: /path/to/main/.git/worktrees/x`
      try {
        const content = fs.readFileSync(dotGit, "utf8").trim();
        const m = content.match(/^gitdir:\s*(.+)$/);
        if (!m) return null;
        const gitDir = path.resolve(dir, m[1]);
        // 边界：只接受 dir 或其祖先 .git 下的 gitdir，拒绝指向任意位置的读取
        if (!gitdirWithinAncestorGit(dir, gitDir)) return null;
        if (!fs.existsSync(path.join(gitDir, "HEAD"))) return null;
        return { root: dir, gitDir };
      } catch {
        return null;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** 解析 cwd 的 git 信息（纯函数风格，可直测）。 */
export function readGitInfo(cwd: string): { ok: boolean; branch?: string; root?: string; error?: string } {
  if (!cwd || !path.isAbsolute(cwd)) return { ok: false, error: "非绝对路径" };
  let st: fs.Stats;
  try {
    st = fs.statSync(cwd);
  } catch {
    return { ok: false, error: "目录不存在" };
  }
  if (!st.isDirectory()) return { ok: false, error: "不是目录" };
  const located = locateGit(cwd);
  if (!located) return { ok: true }; // 合法目录但非 git 仓库：ok=true、无 branch
  const { branch, head } = readHeadBranch(located.gitDir);
  if (!branch) {
    // detached HEAD：展示短 sha
    if (/^[0-9a-f]{40}$/i.test(head)) {
      return { ok: true, branch: head.slice(0, 7), root: located.root };
    }
    return { ok: true, root: located.root };
  }
  return { ok: true, branch, root: located.root };
}
