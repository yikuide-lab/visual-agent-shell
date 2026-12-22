import fs from "node:fs";
import path from "node:path";

/**
 * 跨内核项目记忆（Repo Wiki-lite）。
 *
 * `.vca/project/context.md`：会话创建时缺失则脚手架生成模板，用户/agent 可维护；
 * 内核无关——首条 prompt 前缀注入（设置可关），所有 ACP 内核同时受益。
 * `.vca/project/index.json`：轻量索引（文件树 + 最近提交摘要）。文件树走纯 fs
 * 遍历（封顶防巨型仓库）；提交摘要读 `.git/logs/HEAD`（reflog，纯 fs，不 spawn
 * git——spawn 白名单只属于内核，见 docs/security.md）。
 */

export const PROJECT_CONTEXT_MARKER = "## 项目上下文";

const CONTEXT_TEMPLATE = `# 项目上下文（本文件由桌面壳生成，可自由编辑）

> 新会话的首条消息会自动附上本文件（设置 → 界面 → 注入项目上下文，可关）。
> 所有内核共享同一份；保持精炼（超过 4KB 会截断）。

## 架构一句话

（例：Electron 壳 + 可切换内核，ACP 协议统一事件流）

## 目录速览

（例：src/main 内核生命周期；src/renderer zustand 单 store；resources mock 内核）

## 约定

- （例：改内核协议先更新 docs/workflow-kernel-spec.md）
- （例：测试跑 npm run verify）

## 常见任务

- （例：加一个 ACP 内核 → docs/kernel-integration.md「接入一个 ACP 内核」）
`;

const MAX_PREFIX_BYTES = 4096;
const MAX_TREE_ENTRIES = 2000;
const MAX_TREE_DEPTH = 6;
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "dist-electron", "dist-renderer",
  "release", ".vca", ".beads", ".dolt", ".mimosa", "shots", "__pycache__",
]);

function projectDir(cwd: string): string {
  return path.join(cwd, ".vca", "project");
}

function contextPath(cwd: string): string {
  return path.join(projectDir(cwd), "context.md");
}

/** 会话创建时调用：缺失则生成 context.md 模板 + index.json（best-effort，绝不抛出阻断建会话）。 */
export function ensureProjectContext(cwd: string): void {
  try {
    fs.mkdirSync(projectDir(cwd), { recursive: true });
    if (!fs.existsSync(contextPath(cwd))) {
      fs.writeFileSync(contextPath(cwd), CONTEXT_TEMPLATE);
    }
    const idx = path.join(projectDir(cwd), "index.json");
    if (!fs.existsSync(idx)) {
      fs.writeFileSync(idx, JSON.stringify(buildIndex(cwd), null, 2));
    }
  } catch {
    // 生成失败不阻断会话创建；注入时自然降级为无前缀
  }
}

interface ProjectIndex {
  version: 1;
  generatedAt: number;
  tree: { path: string; type: "file" | "dir" }[];
  gitRecent: { ts: number; msg: string }[];
}

function buildIndex(cwd: string): ProjectIndex {
  const tree: ProjectIndex["tree"] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    if (tree.length >= MAX_TREE_ENTRIES || depth > MAX_TREE_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (tree.length >= MAX_TREE_ENTRIES) return;
      if (e.name.startsWith(".") && e.name !== ".github") continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        tree.push({ path: childRel, type: "dir" });
        walk(path.join(dir, e.name), childRel, depth + 1);
      } else {
        tree.push({ path: childRel, type: "file" });
      }
    }
  };
  walk(cwd, "", 0);
  return { version: 1, generatedAt: Date.now(), tree, gitRecent: readGitRecent(cwd) };
}

/** 读 .git/logs/HEAD 尾部（reflog：时间戳 + 动作消息）；无 .git 返回空。 */
function readGitRecent(cwd: string): { ts: number; msg: string }[] {
  try {
    const raw = fs.readFileSync(path.join(cwd, ".git", "logs", "HEAD"), "utf8");
    const lines = raw.split("\n").filter(Boolean).slice(-20);
    const out: { ts: number; msg: string }[] = [];
    for (const line of lines) {
      // 形如：<old> <new> <who> <ts> <tz>\t<action>: <msg>
      const m = line.match(/^[0-9a-f]+ [0-9a-f]+ .+? (\d{9,}) [+-]\d{4}\t(.+)$/);
      if (!m) continue;
      out.push({ ts: Number(m[1]) * 1000, msg: m[2].slice(0, 120) });
    }
    return out.reverse();
  } catch {
    return [];
  }
}

/** 读取 context.md 构造注入前缀；缺失或未编辑过的模板返回 null（不注入占位内容）。 */
export function buildContextPrefix(cwd: string): string | null {
  let content: string;
  try {
    content = fs.readFileSync(contextPath(cwd), "utf8").trim();
  } catch {
    return null;
  }
  if (!content || content === CONTEXT_TEMPLATE.trim()) return null;
  if (Buffer.byteLength(content, "utf8") > MAX_PREFIX_BYTES) {
    const sliced = Buffer.from(content, "utf8").subarray(0, MAX_PREFIX_BYTES).toString("utf8");
    const safe = sliced.replace(/[\uD800-\uDFFF]$/, "");
    content = `${safe}\n\n（已截断至 4KB，完整内容见 .vca/project/context.md）`;
  }
  return `${PROJECT_CONTEXT_MARKER}（来自 .vca/project/context.md，各内核共享）\n\n${content}`;
}

/** 把前缀作为独立 text 块前置（不改动用户原始块）。 */
export function injectProjectContext<T extends { type: string }>(
  blocks: T[],
  prefix: string | null,
): T[] {
  if (!prefix) return blocks;
  return [{ type: "text", text: prefix } as unknown as T, ...blocks];
}

/**
 * 判定本条 prompt 是否注入项目上下文，并回报是否应记为「已注水」（纯函数，可测）。
 *
 * 判据是**本会话是否已注水过**，而不是 `turnNo === 1`
 * 后者在回滚场景下失效 —— 回滚到第 N>1 回合后，
 * 渲染端按剩余 user 消息数算出 turnNo = N，永不满足 `=== 1`，于是**回滚后
 * 最需要项目背景的时刻反而不注入**。
 *
 * `markInjected` 只在真的注入了内容时为 true：未编辑模板（prefix 为 null）时
 * 不记账，同一会话的后续 prompt 仍可重新判定（用户可能中途编辑了 context.md）。
 */
export function planProjectContextInjection(input: {
  alreadyInjected: boolean;
  enabled: boolean;
  cwd: string;
}): { inject: boolean; markInjected: boolean; prefix: string | null } {
  if (input.alreadyInjected || !input.enabled) {
    return { inject: false, markInjected: false, prefix: null };
  }
  const prefix = buildContextPrefix(input.cwd);
  return { inject: prefix !== null, markInjected: prefix !== null, prefix };
}
