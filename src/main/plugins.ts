import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HookConfig, McpServer } from "../shared/settings";
import type { PluginInfo } from "../shared/ipc";
import {
  parseCommandAction,
  parseCommandName,
  resolveShellUiTarget,
  type PluginCommand,
} from "../shared/plugin-commands";
import { compareVersions } from "../shared/update-check";
import { sanitizeMcpServer } from "./settings";
import { sanitizeHooks } from "./hooks";
import { extractZipArchive, findPluginRootInExtract } from "./plugin-zip";

/**
 * 插件机制（静态资源包，不执行 JS）：
 * - 目录内含 vca-plugin.json manifest，可携带 skills（SKILL.md 子目录）
 *   与 mcpServers（并入 MCP 中心）与 commands（元数据 + slash）与 hooks（静态配置）。
 * - 安装到 userData/plugins/<name>/；启停存 settings.plugins.enabled。
 * - 资源聚合：启用插件的 MCP/Skills/hooks 由调用方并入发现/注入/合并流程。
 * - 分发：目录或 zip；同名升级需合法 semver 且新 > 旧（force 可覆盖）；可选 integrity.sha256。
 * - 规范见 docs/plugin-spec.md；JSON Schema 见 schemas/vca-plugin.schema.json。
 */

const MANIFEST_FILE = "vca-plugin.json";
const INTEGRITY_SIDECAR = "integrity.sha256";
const NAME_RE = /^[A-Za-z0-9._@-]{1,80}$/;
/** 宽松 semver：可选 v 前缀；core X.Y.Z；可选 pre/build。 */
const LOOSE_SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** 宿主当前支持的最高 manifest schemaVersion（含）。更大版本 → sanitize 失败。 */
export const SUPPORTED_PLUGIN_SCHEMA_VERSION = 1;

export function pluginsDir(userData: string): string {
  return path.join(userData, "plugins");
}

function sanitizeStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (x): x is string => typeof x === "string" && x.length > 0 && x.length <= 200 && !x.includes("\0"),
  );
}

/**
 * 解析 schemaVersion：缺省 1；须为正整数且 ≤ SUPPORTED_PLUGIN_SCHEMA_VERSION。
 * 未知高版本或非法值 → null（fail-closed）。
 */
export function parsePluginSchemaVersion(raw: unknown): number | null {
  if (raw === undefined || raw === null) return 1;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) return null;
  if (raw > SUPPORTED_PLUGIN_SCHEMA_VERSION) return null;
  return raw;
}

/** 校验 manifest → 合法 PluginInfo 骨架（enabled 由调用方按设置补）。 */
export function sanitizePluginManifest(
  raw: unknown,
  dir: string,
): Omit<PluginInfo, "enabled"> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.name !== "string" || !NAME_RE.test(m.name)) return null;

  const schemaVersion = parsePluginSchemaVersion(m.schemaVersion);
  if (schemaVersion === null) return null;

  const mcpServers: Record<string, McpServer> = {};
  if (typeof m.mcpServers === "object" && m.mcpServers !== null && !Array.isArray(m.mcpServers)) {
    for (const [key, val] of Object.entries(m.mcpServers as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(key)) continue;
      const s = sanitizeMcpServer(val);
      if (s) mcpServers[key] = s;
    }
  }

  const commands: PluginCommand[] = [];
  if (Array.isArray(m.commands)) {
    for (const c of m.commands.slice(0, 50)) {
      if (typeof c !== "object" || c === null || Array.isArray(c)) continue;
      const cmd = c as Record<string, unknown>;
      if (typeof cmd.title !== "string" || !cmd.title) continue;
      const title = cmd.title.slice(0, 200);
      const name = parseCommandName(cmd.name, title);
      if (!name) continue;
      const args = Array.isArray(cmd.args)
        ? cmd.args.filter((a): a is string => typeof a === "string").slice(0, 30)
        : [];
      const action = parseCommandAction(cmd.action);
      if (action === "shell-ui" && !resolveShellUiTarget(args)) continue;
      const submit = cmd.submit === true;
      commands.push({ title, args, name, action, submit });
    }
  }

  // 静态 hooks：复用壳 sanitizeHooks（HOOK_PROGRAMS 白名单 + 事件校验）
  const hooks = sanitizeHooks(m.hooks);

  const integrity = parseIntegrity(m.integrity);

  return {
    name: m.name,
    version: typeof m.version === "string" ? m.version.slice(0, 40) : undefined,
    description: typeof m.description === "string" ? m.description.slice(0, 500) : undefined,
    author: typeof m.author === "string" ? m.author.slice(0, 120) : undefined,
    schemaVersion,
    dir,
    skills: sanitizeStringArray(m.skills).slice(0, 50),
    mcpServers,
    commands,
    hooks,
    integrity: integrity ?? undefined,
  };
}

/** 解析 manifest.integrity；非法形状忽略（不拖垮整包）。 */
export function parseIntegrity(raw: unknown): { sha256: string } | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const sha = parseSha256Hex((raw as Record<string, unknown>).sha256);
  return sha ? { sha256: sha } : null;
}

/** 接受裸 64 位 hex，或 `hex  filename` 行首。 */
export function parseSha256Hex(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const first = raw.trim().split(/\s+/)[0] ?? "";
  if (!/^[a-fA-F0-9]{64}$/.test(first)) return null;
  return first.toLowerCase();
}

export function isLooseSemver(version: string | undefined): boolean {
  if (typeof version !== "string") return false;
  return LOOSE_SEMVER_RE.test(version.trim());
}

/**
 * 同名升级门闸：无旧包 → 允许；force → 允许；
 * 双方均为宽松 semver 且新 > 旧 → 允许；否则拒绝（upgradeBlocked）。
 */
export function evaluatePluginUpgrade(
  existingVersion: string | undefined,
  incomingVersion: string | undefined,
  force: boolean,
): { allow: true; upgraded: boolean } | { allow: false; error: string; upgradeBlocked: true } {
  if (force) {
    return { allow: true, upgraded: existingVersion !== undefined };
  }
  if (!isLooseSemver(existingVersion) || !isLooseSemver(incomingVersion)) {
    return {
      allow: false,
      error: "同名插件已安装：双方须为合法 semver 且新版本更高，或使用强制重装",
      upgradeBlocked: true,
    };
  }
  const cmp = compareVersions(incomingVersion!.trim(), existingVersion!.trim());
  if (cmp > 0) return { allow: true, upgraded: true };
  if (cmp === 0) {
    return {
      allow: false,
      error: `同名插件已安装相同版本 ${existingVersion}（可强制重装）`,
      upgradeBlocked: true,
    };
  }
  return {
    allow: false,
    error: `已安装版本 ${existingVersion} 不低于新版本 ${incomingVersion}（可强制重装）`,
    upgradeBlocked: true,
  };
}

/** 稳定 JSON（键排序）供树哈希剥离 integrity 后重序列化。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function walkFiles(root: string, dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      walkFiles(root, abs, out);
      continue;
    }
    if (!e.isFile()) continue;
    const rel = path.relative(root, abs).split(path.sep).join("/");
    out.push(rel);
  }
}

/**
 * 插件文件树 SHA-256：对每个相对路径（posix、排序）写入
 * `<fileSha256>  <rel>\n`；跳过 `integrity.sha256`；
 * `vca-plugin.json` 先剥离 `integrity` 再 stableStringify 后哈希。
 */
export function computePluginTreeSha256(pluginDir: string): string {
  const files: string[] = [];
  walkFiles(pluginDir, pluginDir, files);
  files.sort();
  const acc = createHash("sha256");
  for (const rel of files) {
    if (rel === INTEGRITY_SIDECAR) continue;
    const abs = path.join(pluginDir, ...rel.split("/"));
    let body: Buffer;
    if (rel === MANIFEST_FILE) {
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(abs, "utf8"));
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          const clone = { ...(parsed as Record<string, unknown>) };
          delete clone.integrity;
          body = Buffer.from(stableStringify(clone), "utf8");
        } else {
          body = fs.readFileSync(abs);
        }
      } catch {
        body = fs.readFileSync(abs);
      }
    } else {
      body = fs.readFileSync(abs);
    }
    const fileHash = createHash("sha256").update(body).digest("hex");
    acc.update(`${fileHash}  ${rel}\n`, "utf8");
  }
  return acc.digest("hex");
}

/** 读取包内 sidecar `integrity.sha256`（若存在）。 */
export function readIntegritySidecar(pluginDir: string): string | null {
  try {
    const text = fs.readFileSync(path.join(pluginDir, INTEGRITY_SIDECAR), "utf8");
    return parseSha256Hex(text);
  } catch {
    return null;
  }
}

/** 读取 zip 旁路 `<zip>.sha256`（校验 zip 字节）。 */
export function readZipSidecarSha256(zipPath: string): string | null {
  try {
    const text = fs.readFileSync(`${zipPath}.sha256`, "utf8");
    return parseSha256Hex(text);
  } catch {
    return null;
  }
}

export function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

/**
 * 汇总并校验树哈希：manifest.integrity / sidecar / 外部 expected 须一致且匹配实际树。
 * 三者皆无 → 跳过（始终 ok）。
 */
export function verifyPluginIntegrity(
  pluginDir: string,
  manifestIntegrity: { sha256: string } | undefined,
  expectedSha256?: string,
): { ok: true; sha256?: string } | { ok: false; error: string } {
  const fromManifest = manifestIntegrity?.sha256 ?? null;
  const fromSidecar = readIntegritySidecar(pluginDir);
  const fromExternal = parseSha256Hex(expectedSha256 ?? null);
  const declared = [fromManifest, fromSidecar, fromExternal].filter((x): x is string => Boolean(x));
  if (declared.length === 0) return { ok: true };
  const unique = new Set(declared);
  if (unique.size > 1) {
    return { ok: false, error: "integrity.sha256 声明不一致（manifest / sidecar / 外部）" };
  }
  const expected = [...unique][0]!;
  const actual = computePluginTreeSha256(pluginDir);
  if (actual !== expected) {
    return { ok: false, error: `完整性校验失败：期望 ${expected.slice(0, 12)}… 实际 ${actual.slice(0, 12)}…` };
  }
  return { ok: true, sha256: actual };
}

export interface InstallPluginOptions {
  /** 忽略 semver 门闸，覆盖同名已安装包 */
  force?: boolean;
  /** 额外期望的树哈希（如 catalog）；有则必须匹配 */
  expectedSha256?: string;
}

export type InstallPluginResult =
  | { ok: true; name: string; upgraded?: boolean }
  | { ok: false; error: string; upgradeBlocked?: boolean };

function readManifest(dir: string): Omit<PluginInfo, "enabled"> | null {
  try {
    const text = fs.readFileSync(path.join(dir, MANIFEST_FILE), "utf8");
    const parsed: unknown = JSON.parse(text);
    return sanitizePluginManifest(parsed, dir);
  } catch {
    return null;
  }
}

/** 读取单个插件目录（无效 manifest 返回 null）。 */
export function readPlugin(dir: string, enabled: boolean): PluginInfo | null {
  const m = readManifest(dir);
  return m ? { ...m, enabled } : null;
}

/**
 * 扫描已安装插件 + 额外来源目录。
 * enabled 缺省视为启用（manifest 合法即可）。
 */
export function discoverPlugins(
  userData: string,
  enabledMap: Record<string, boolean>,
  extraSources: string[] = [],
): PluginInfo[] {
  const out: PluginInfo[] = [];
  const seen = new Set<string>();
  const scan = (parent: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(parent, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(parent, e.name);
      const p = readPlugin(dir, enabledMap[e.name] ?? true);
      if (p && !seen.has(p.name)) {
        seen.add(p.name);
        out.push(p);
      }
    }
  };
  scan(pluginsDir(userData));
  for (const src of extraSources) scan(src);
  // 启用表里有、目录已删的键忽略（不返回幽灵插件）
  return out;
}

/** 安装前预览（不写盘）：供确认对话框与单测。 */
export interface PluginInstallPreview {
  name: string;
  version?: string;
  description?: string;
  schemaVersion: number;
  skillsCount: number;
  mcpCount: number;
  commandsCount: number;
  hooksCount: number;
  /** 含至少一个 stdio MCP（与用户 MCP 同级信任） */
  hasStdioMcp: boolean;
  dir: string;
}

export function previewPluginInstall(srcDir: string): PluginInstallPreview | { error: string } {
  const manifest = readManifest(srcDir);
  if (!manifest) return { error: `缺少或非法 ${MANIFEST_FILE}` };
  const mcpValues = Object.values(manifest.mcpServers);
  return {
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    schemaVersion: manifest.schemaVersion ?? 1,
    skillsCount: manifest.skills.length,
    mcpCount: mcpValues.length,
    commandsCount: manifest.commands.length,
    hooksCount: manifest.hooks.length,
    hasStdioMcp: mcpValues.some((s) => s.type === "stdio"),
    dir: srcDir,
  };
}

/** 供 Electron MessageBox / 日志使用的确认文案。 */
export function formatPluginInstallConfirm(preview: PluginInstallPreview): {
  message: string;
  detail: string;
} {
  const ver = preview.version ? ` v${preview.version}` : "";
  const lines = [
    `skills: ${preview.skillsCount} · mcp: ${preview.mcpCount} · commands: ${preview.commandsCount} · hooks: ${preview.hooksCount}`,
    `schemaVersion: ${preview.schemaVersion}`,
    preview.dir,
  ];
  if (preview.description) lines.unshift(preview.description);
  if (preview.hasStdioMcp) {
    lines.push("⚠ 含 stdio MCP：将按与用户 MCP 同级信任启动本地进程。");
  }
  lines.push("静态资源包：主进程不执行包内 JS。");
  return {
    message: `安装插件 ${preview.name}${ver}？`,
    detail: lines.join("\n"),
  };
}

/**
 * 从源目录安装（复制）插件到 userData/plugins。
 * 同名：仅当新 version 合法 semver 且 > 旧 version 时覆盖；`force` 可强制重装。
 * 若声明 integrity.sha256（manifest 或 sidecar）则校验文件树哈希；失败清理。
 */
export function installPlugin(
  srcDir: string,
  userData: string,
  opts: InstallPluginOptions = {},
): InstallPluginResult {
  const manifest = readManifest(srcDir);
  if (!manifest) return { ok: false, error: `缺少或非法 ${MANIFEST_FILE}` };

  const integrityCheck = verifyPluginIntegrity(srcDir, manifest.integrity, opts.expectedSha256);
  if (!integrityCheck.ok) return integrityCheck;

  const dest = path.join(pluginsDir(userData), manifest.name);
  if (path.resolve(dest) === path.resolve(srcDir)) {
    return { ok: false, error: "源目录已是安装位置" };
  }

  const existing = fs.existsSync(dest) ? readPlugin(dest, true) : null;
  let upgraded = false;
  if (existing) {
    const gate = evaluatePluginUpgrade(existing.version, manifest.version, opts.force === true);
    if (!gate.allow) {
      return { ok: false, error: gate.error, upgradeBlocked: true };
    }
    upgraded = gate.upgraded;
  }

  try {
    fs.mkdirSync(pluginsDir(userData), { recursive: true });
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(srcDir, dest, { recursive: true });
    const installed = readPlugin(dest, true);
    if (!installed) {
      fs.rmSync(dest, { recursive: true, force: true });
      return { ok: false, error: "安装后校验失败" };
    }
    const post = verifyPluginIntegrity(dest, installed.integrity, opts.expectedSha256);
    if (!post.ok) {
      fs.rmSync(dest, { recursive: true, force: true });
      return post;
    }
    return { ok: true, name: installed.name, upgraded: upgraded || undefined };
  } catch (err) {
    try {
      fs.rmSync(dest, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    return { ok: false, error: String(err) };
  }
}

/**
 * 从 zip 安装：解压到临时目录 → 定位插件根 → installPlugin；成功/失败均清理临时目录。
 * 若存在 `<zip>.sha256` 旁路，先校验 zip 字节哈希。
 */
export function installPluginFromZip(
  zipPath: string,
  userData: string,
  opts: InstallPluginOptions = {},
): InstallPluginResult {
  if (!zipPath || !fs.existsSync(zipPath)) {
    return { ok: false, error: "zip 不存在" };
  }
  const zipSidecar = readZipSidecarSha256(zipPath);
  if (zipSidecar) {
    const actual = sha256File(zipPath);
    if (actual !== zipSidecar) {
      return { ok: false, error: `zip 字节完整性校验失败：期望 ${zipSidecar.slice(0, 12)}…` };
    }
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-plg-zip-"));
  try {
    const extracted = extractZipArchive(zipPath, tmp);
    if (!extracted.ok) return extracted;
    const root = findPluginRootInExtract(tmp, MANIFEST_FILE);
    if (!root) {
      return { ok: false, error: `zip 内未找到唯一 ${MANIFEST_FILE}（根目录或单一子目录）` };
    }
    return installPlugin(root, userData, opts);
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

export function uninstallPlugin(
  name: string,
  userData: string,
): { ok: true } | { ok: false; error: string } {
  if (!NAME_RE.test(name)) return { ok: false, error: "非法插件名" };
  const dest = path.join(pluginsDir(userData), name);
  try {
    if (!fs.existsSync(dest)) return { ok: false, error: "插件不存在" };
    fs.rmSync(dest, { recursive: true, force: true });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** 启用插件的 MCP 服务器（source 标记 plugin:<name>；调用方合并时用户配置优先）。 */
export function collectPluginMcpServers(plugins: PluginInfo[]): Record<string, McpServer> {
  const out: Record<string, McpServer> = {};
  for (const p of plugins) {
    if (!p.enabled) continue;
    for (const [name, s] of Object.entries(p.mcpServers)) {
      if (out[name]) continue; // 先到先得（同名插件间不互相覆盖）
      out[name] = { ...s, source: `plugin:${p.name}` };
    }
  }
  return out;
}

/** 启用插件的 skill 目录绝对路径（manifest skills 相对插件根，须真实存在）。 */
export function collectPluginSkillRoots(plugins: PluginInfo[]): string[] {
  const out: string[] = [];
  for (const p of plugins) {
    if (!p.enabled) continue;
    for (const rel of p.skills) {
      const dir = path.resolve(p.dir, rel);
      // 防目录逃逸：必须仍在插件目录内
      if (dir !== p.dir && !dir.startsWith(p.dir + path.sep)) continue;
      if (fs.existsSync(path.join(dir, "SKILL.md"))) out.push(dir);
    }
  }
  return out;
}

/**
 * 启用插件的静态 hooks（发现/安装序拼接；总数封顶 64）。
 * 合并进壳 hooks 时位于 managed 与 user 之间；program 已受 HOOK_PROGRAMS 约束。
 */
export function collectPluginHooks(plugins: PluginInfo[]): HookConfig[] {
  const out: HookConfig[] = [];
  for (const p of plugins) {
    if (!p.enabled) continue;
    for (const h of p.hooks) {
      out.push(h);
      if (out.length >= 64) return out;
    }
  }
  return out;
}
