import fs from "node:fs";
import path from "node:path";

/**
 * Skills 发现与注入：
 * - 多根扫描（~/.agents/skills、~/.claude/skills、本地 CLI 技能目录、项目 .agents/skills、extraRoots、插件）
 * - frontmatter 解析（name/description）
 * - 聚合 bundle（userData/skills-bundle）供 kimi --skills-dir；
 *   pi 直接 --skill <path>×N；
 *   claude 用会话级 Claude plugin pack（.claude-plugin + skills/）+ --plugin-dir。
 */

export interface SkillEntry {
  /** skill 目录绝对路径（唯一 id，也是禁用键） */
  id: string;
  name: string;
  description?: string;
  root: string;
  source: "default" | "extra" | "project" | "plugin";
}

function readFrontmatter(skillMd: string): { name?: string; description?: string } {
  try {
    const text = fs.readFileSync(skillMd, "utf8");
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) return {};
    const out: { name?: string; description?: string } = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^(\w+):\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1];
      let value = kv[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key === "name" && value) out.name = value;
      if (key === "description" && value) out.description = value;
    }
    return out;
  } catch {
    return {};
  }
}

function scanRoot(root: string, source: SkillEntry["source"]): SkillEntry[] {
  const out: SkillEntry[] = [];
  let st: fs.Stats;
  try {
    st = fs.statSync(root);
  } catch {
    return out;
  }
  // root 本身就是一个 skill 目录
  if (st.isDirectory() && fs.existsSync(path.join(root, "SKILL.md"))) {
    const fm = readFrontmatter(path.join(root, "SKILL.md"));
    out.push({
      id: root,
      name: fm.name ?? path.basename(root),
      description: fm.description,
      root: path.dirname(root),
      source,
    });
    return out;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const dir = path.join(root, e.name);
    const md = path.join(dir, "SKILL.md");
    if (!fs.existsSync(md)) continue;
    const fm = readFrontmatter(md);
    out.push({ id: dir, name: fm.name ?? e.name, description: fm.description, root, source });
  }
  return out;
}

export function defaultSkillRoots(home: string): { root: string; source: SkillEntry["source"] }[] {
  return [
    { root: path.join(home, ".agents", "skills"), source: "default" },
    { root: path.join(home, ".claude", "skills"), source: "default" },
  ];
}

export interface CreateSkillOptions {
  scope: "project" | "global";
  /** project 范围必填（Skill 写入 <cwd>/.agents/skills/） */
  cwd?: string;
  name: string;
  content: string;
  home: string;
}

export interface CreateSkillResult {
  ok: boolean;
  path?: string;
  error?: string;
}

/** Skill 名校验：防路径穿越（与 workflow 名称同款的保守白名单口径）。 */
export const SKILL_NAME_RE = /^[\w][\w.-]{0,63}$/;

/**
 * 会话蒸馏产物落盘：写入 <cwd|home>/.agents/skills/<name>/SKILL.md。
 * 已存在则报错（不静默覆盖）；写入后即被 discoverSkills 自动发现。
 */
export function createSkill(opts: CreateSkillOptions): CreateSkillResult {
  const name = opts.name.trim();
  if (!SKILL_NAME_RE.test(name)) return { ok: false, error: "非法 Skill 名称" };
  if (opts.scope !== "project" && opts.scope !== "global") return { ok: false, error: "未知的保存范围" };
  if (opts.scope === "project" && (typeof opts.cwd !== "string" || !opts.cwd.trim())) {
    return { ok: false, error: "项目级 Skill 需要项目目录" };
  }
  if (typeof opts.content !== "string" || !opts.content.trim()) return { ok: false, error: "内容为空" };
  const base =
    opts.scope === "project"
      ? path.join(opts.cwd!, ".agents", "skills", name)
      : path.join(opts.home, ".agents", "skills", name);
  if (fs.existsSync(base)) return { ok: false, error: "Skill 已存在" };
  try {
    fs.mkdirSync(base, { recursive: true });
    const target = path.join(base, "SKILL.md");
    fs.writeFileSync(target, opts.content, "utf8");
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  }
}

export interface DiscoverOptions {
  home: string;
  projectCwd?: string;
  extraRoots?: string[];
  pluginSkillRoots?: string[];
  disabled?: string[];
}

/** 扫描全部根，按 id 去重（project > extra > plugin > default 的先到先得：显式根优先）。 */
export function discoverSkills(opts: DiscoverOptions): (SkillEntry & { enabled: boolean })[] {
  const disabled = new Set(opts.disabled ?? []);
  const seen = new Set<string>();
  const out: (SkillEntry & { enabled: boolean })[] = [];
  const push = (list: SkillEntry[]): void => {
    for (const s of list) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push({ ...s, enabled: !disabled.has(s.id) });
    }
  };
  if (opts.projectCwd) push(scanRoot(path.join(opts.projectCwd, ".agents", "skills"), "project"));
  for (const r of opts.extraRoots ?? []) push(scanRoot(r, "extra"));
  for (const r of opts.pluginSkillRoots ?? []) push(scanRoot(r, "plugin"));
  for (const d of defaultSkillRoots(opts.home)) push(scanRoot(d.root, d.source));
  return out;
}

/**
 * 重建聚合 bundle 目录（symlink 每个启用的 skill），返回 bundle 路径。
 * 每次全量重建：先删后建，保证禁用即时生效。
 */
export function syncSkillBundle(
  enabledSkills: { id: string; name: string }[],
  bundleDir: string,
): string {
  try {
    fs.rmSync(bundleDir, { recursive: true, force: true });
    fs.mkdirSync(bundleDir, { recursive: true });
    const used = new Set<string>();
    for (const s of enabledSkills) {
      let linkName = s.name.replace(/[^\w.@-]/g, "_");
      let n = 1;
      while (used.has(linkName)) linkName = `${s.name}_${n++}`;
      used.add(linkName);
      try {
        fs.symlinkSync(s.id, path.join(bundleDir, linkName), "dir");
      } catch {
        // 已存在/权限问题：跳过单个，不阻断整体
      }
    }
    return bundleDir;
  } catch (err) {
    console.error("[skills] bundle 同步失败:", err);
    return bundleDir;
  }
}

/**
 * 重建 Claude Code 会话级 plugin pack：`.claude-plugin/plugin.json` + `skills/` symlink 聚合。
 * 供 `claude --plugin-dir` 加载；不执行包内 JS，仅静态资源。
 */
export function syncClaudeSkillPluginPack(
  enabledSkills: { id: string; name: string }[],
  packDir: string,
): string {
  try {
    fs.rmSync(packDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(packDir, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(
      path.join(packDir, ".claude-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: "vas-session-skills",
          description: "VAS session skill pack (static symlinks; host does not execute package JS)",
          version: "0.0.0",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    syncSkillBundle(enabledSkills, path.join(packDir, "skills"));
    return packDir;
  } catch (err) {
    console.error("[skills] claude plugin pack 同步失败:", err);
    return packDir;
  }
}
