/**
 * 资源授权存储层 —— 四处作用域的读写与合并。
 *
 * | 层 | 位置 | 形态 |
 * |---|---|---|
 * | builtin | 代码内置 | `builtinResourceGrants()` |
 * | global | `<userData>/resources.json` | `{ version: 1, rules }` |
 * | project | `<cwd>/.vca/resources.json` | 同上 |
 * | session | `Settings.sessionCaps[sessionId].resources` | 复用 SettingsStore |
 * | managed | `<userData>/managed-settings.json` → `resources` | 只读，硬天花板 |
 *
 * **run 层不在这里**：它来自工作流 YAML 的 `spec.grants`（bead 5），
 * 由引擎传给调用方，不落盘成设置。
 *
 * ## 为什么 session 层不复用 `SessionCaps.mcp`
 *
 * `SessionCaps.mcp` 是「MCP 服务器**名字**白名单」，喂给既有的 `filterMcpByAllow`
 * （`src/main/mcp.ts:266`）给内核注入用；资源授权是 **URI + allow/deny/denyAll 三态**，
 * 表达力不同、且要走 `resource-grants` 的判定。强行合并会让既有 MCP 过滤路径
 * 承担新语义、拖垮「换会话重配 MCP」这条已稳定的路径。故并列而非替换 ——
 * 二者的桥接（`SessionCaps.mcp` → mcp kind 的 allow）列为后续独立议题。
 *
 * ## 安全边界
 * - 项目文件路径经 `assertInsideCwd`（词法 + realpath + 祖先三层，防 symlink 逃逸）。
 * - 全部写盘为 tmp + rename 原子写。
 * - 不可信输入（IPC / 磁盘 JSON）统一经 `sanitizeResourceKindRules` 收窄，
 *   该实现放在 `src/shared/resource-registry.ts`（渲染端也要用），本文件不另写一份。
 * - managed 读失败 → `{ readFailed: true }`，判定层据此整体 fail-closed。
 */
import fs from "node:fs";
import path from "node:path";
import { infoToolGrantUris } from "../shared/info-endpoints";
import { notifierToolGrantUris } from "./notifier-tools";
import { REPORT_TOOL_URI } from "./report-tool";
import { assertInsideCwd } from "./kernels/acp/fs-guard";
import type { BuiltinMcpEntry } from "./builtin-mcp";
import {
  LOCAL_AUTHORITY,
  sanitizeResourceKindRules,
  type ResourceKindRule,
  type ResourceKindRules,
} from "../shared/resource-registry";
import {
  type ManagedGrantPolicy,
  type ResourceGrantLayer,
  type ResourceGrantTier,
} from "../shared/resource-grants";

/** 落盘格式版本。将来加字段时靠它分流，不做「尽力解析旧文件」。 */
export const RESOURCE_GRANTS_FILE_VERSION = 1;

export const GLOBAL_RESOURCE_FILE = "resources.json";
export const PROJECT_RESOURCE_FILE = "resources.json";
export const MANAGED_SETTINGS_FILE = "managed-settings.json";

/** 可落盘的层（managed 只读、builtin 代码内置，不在此列）。 */
export const PERSISTED_RESOURCE_TIERS = ["global", "project", "session"] as const;
export type PersistedResourceTier = (typeof PERSISTED_RESOURCE_TIERS)[number];

interface ResourceGrantsFile {
  version: number;
  rules?: ResourceKindRules;
}

/* ------------------------------------------------------------------ *
 * 原子写
 * ------------------------------------------------------------------ */

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

/** 读一个 grants 文件；不存在 / 读不出 / 版本不符 → undefined（该层无意见）。 */
function readGrantsFile(file: string): ResourceKindRules | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const doc = parsed as Record<string, unknown>;
  if (doc.version !== RESOURCE_GRANTS_FILE_VERSION) return undefined;
  return sanitizeResourceKindRules(doc.rules);
}

/* ------------------------------------------------------------------ *
 * builtin 层
 * ------------------------------------------------------------------ */

/** 内置 MCP 的资源 URI：`mcp://local/<name>`，name 取 `BUILTIN_MCP_NAMES`。 */
export function builtinMcpResourceUri(name: string): string {
  return `mcp://${LOCAL_AUTHORITY}/${name.replace(/[^A-Za-z0-9._-]/g, "-")}`;
}

/**
 * builtin 授权层：默认授予**默认启用**的内置 MCP。
 *
 * 关键取舍：`defaultEnabled: false` 的内置 MCP（playwright 等）**不进 allow** ——
 * 「装了但默认关掉」是产品决定，不是漏洞；用户要在项目/会话层显式授予。
 * 若全量授予，等于把一个刻意的默认关闭变成默认开启。
 */
export function builtinResourceGrants(
  entries: readonly BuiltinMcpEntry[],
  settings?: { mcpServers?: Record<string, { enabled?: boolean }> },
): ResourceGrantLayer {
  const allow: string[] = [];
  for (const entry of entries) {
    if (!entry.defaultEnabled) continue;
    if (entry.server.enabled === false) continue;
    // 用户显式禁用后不再由 builtin 层授予；启用/覆盖仍保留内置名。
    if (settings?.mcpServers?.[entry.name]?.enabled === false) continue;
    allow.push(builtinMcpResourceUri(entry.name));
  }
  const rule: ResourceKindRule | undefined = allow.length > 0 ? { allow } : undefined;
  return { tier: "builtin", rules: rule ? { mcp: rule } : undefined };
}

/** 内置 MCP 授权，并在信息接口已启用且有 Key 时授予对应进程内工具。 */
function builtinRulesWithInfoTools(ctx: ResourceGrantContext): ResourceKindRules | undefined {
  const base = builtinResourceGrants(ctx.builtinMcp ?? [], ctx.settings).rules;
  const allow = [
    ...(base?.tool?.allow ?? []),
    ...infoToolGrantUris(ctx.settings?.infoEndpoints),
    REPORT_TOOL_URI,
    ...notifierToolGrantUris({ notifiers: ctx.settings?.notifiers }),
  ];
  const unique = [...new Set(allow)];
  if (unique.length === 0) return base;
  return { ...(base ?? {}), tool: { ...(base?.tool ?? {}), allow: unique } };
}

/* ------------------------------------------------------------------ *
 * global 层
 * ------------------------------------------------------------------ */

export function globalResourceGrantsPath(userData: string): string {
  return path.join(userData, GLOBAL_RESOURCE_FILE);
}

export function loadGlobalResourceGrants(userData: string): ResourceGrantLayer {
  return { tier: "global", rules: readGrantsFile(globalResourceGrantsPath(userData)) };
}

/** 校验归一后原子写入；返回落盘后的层。 */
export function saveGlobalResourceGrants(
  userData: string,
  raw: unknown,
): ResourceGrantLayer {
  const rules = sanitizeResourceKindRules(raw);
  const file = globalResourceGrantsPath(userData);
  if (!rules) {
    fs.rmSync(file, { force: true });
    return { tier: "global" };
  }
  const doc: ResourceGrantsFile = { version: RESOURCE_GRANTS_FILE_VERSION, rules };
  writeJsonAtomic(file, doc);
  return { tier: "global", rules };
}

/** 清空 global 层（删除文件，回到「无意见」而非「全禁」——两语义不同，别混）。 */
export function resetGlobalResourceGrants(userData: string): ResourceGrantLayer {
  fs.rmSync(globalResourceGrantsPath(userData), { force: true });
  return { tier: "global" };
}

/* ------------------------------------------------------------------ *
 * project 层
 * ------------------------------------------------------------------ */

export function projectResourceGrantsPath(cwd: string): string {
  // assertInsideCwd 三层校验（词法 + realpath + 最近祖先），防 `.vca` 被 symlink 指到别处。
  return assertInsideCwd(cwd, path.join(".vca", PROJECT_RESOURCE_FILE));
}

export function loadProjectResourceGrants(cwd: string): ResourceGrantLayer {
  let file: string;
  try {
    file = projectResourceGrantsPath(cwd);
  } catch {
    // cwd 不可解析（目录被删/改名）→ 该层无意见。不静默当成全禁（那是判定层的活）。
    return { tier: "project" };
  }
  return { tier: "project", rules: readGrantsFile(file) };
}

export function saveProjectResourceGrants(cwd: string, raw: unknown): ResourceGrantLayer {
  const file = projectResourceGrantsPath(cwd);
  const rules = sanitizeResourceKindRules(raw);
  if (!rules) {
    fs.rmSync(file, { force: true });
    return { tier: "project" };
  }
  writeJsonAtomic(file, { version: RESOURCE_GRANTS_FILE_VERSION, rules } satisfies ResourceGrantsFile);
  return { tier: "project", rules };
}

export function resetProjectResourceGrants(cwd: string): ResourceGrantLayer {
  fs.rmSync(projectResourceGrantsPath(cwd), { force: true });
  return { tier: "project" };
}

/* ------------------------------------------------------------------ *
 * session 层（落在 SettingsStore，不另起文件）
 * ------------------------------------------------------------------ */

/** 从已 sanitize 的 settings 快照取某会话的 session 层。 */
export function sessionResourceGrantsFrom(
  settings: { sessionCaps?: Record<string, { resources?: ResourceKindRules }> } | undefined,
  sessionId: string,
): ResourceGrantLayer {
  const raw = settings?.sessionCaps?.[sessionId]?.resources;
  return { tier: "session", rules: raw ? sanitizeResourceKindRules(raw) : undefined };
}

/**
 * 产出写回 `sessionCaps[sessionId].resources` 的补丁。
 *
 * 返回**整份 sessionCaps**，而不是 `{sessionId, resources}` 片段 —— SettingsStore.update
 * 对 `sessionCaps` 是整对象替换（`src/main/settings.ts:922`），给片段会抹掉其它会话的 caps。
 * 调用方须自行 merge。
 */
export function buildSessionCapsPatch(
  current: Record<string, unknown> | undefined,
  sessionId: string,
  raw: unknown,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  if (!sessionId) return next;
  const rules = sanitizeResourceKindRules(raw);
  const caps = (next[sessionId] ?? {}) as Record<string, unknown>;
  if (rules) caps.resources = rules;
  else delete caps.resources;
  if (Object.keys(caps).length === 0) delete next[sessionId];
  else next[sessionId] = caps;
  return next;
}

/* ------------------------------------------------------------------ *
 * managed 层（只读，硬天花板）
 * ------------------------------------------------------------------ */

const NO_MANAGED: ManagedGrantPolicy | null = null;

/**
 * 读 managed 资源上限。
 * - 文件不存在 → `null`（无策略，不额外限制）
 * - 文件存在但解析失败 → `{ readFailed: true }` → 判定层**整体 fail-closed**
 */
export function loadManagedResourceGrants(userData: string): ManagedGrantPolicy | null {
  const file = path.join(userData, MANAGED_SETTINGS_FILE);
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return NO_MANAGED;
    // 存在但读不出（权限 / IO）→ fail-closed
    return { readFailed: true };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { readFailed: true };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { readFailed: true };
  }
  const rules = sanitizeResourceKindRules((parsed as Record<string, unknown>).resources);
  if (!rules) return NO_MANAGED;
  return { rules };
}

/* ------------------------------------------------------------------ *
 * 合并装配
 * ------------------------------------------------------------------ */

export interface ResourceGrantContext {
  userData: string;
  /** 当前项目目录；缺省表示无项目作用域（如设置页在项目外打开）。 */
  cwd?: string;
  /** 当前会话 id；缺省表示不装配 session 层。 */
  sessionId?: string;
  /** builtin MCP 清单（由主进程按打包形态算出）。 */
  builtinMcp?: readonly BuiltinMcpEntry[];
  /** 预先读好的 settings（避免装配层直接依赖 SettingsStore 实例）。 */
  settings?: {
    sessionCaps?: Record<string, { resources?: ResourceKindRules }>;
    notifiers?: import("../shared/settings").NotifierSettings;
    mcpServers?: Record<string, { enabled?: boolean }>;
    infoEndpoints?: readonly {
      kind: "search" | "fetch";
      provider?: "deepseek" | "brave" | "tavily" | "firecrawl";
      enabled: boolean;
      apiKey?: string;
    }[];
  };
  /** run 层规则（来自工作流 YAML，bead 5）。只收窄，不扩张。 */
  runRules?: ResourceKindRules;
}

/**
 * 按 `builtin → global → project → session → run` 顺序装配授权层。
 *
 * 每一层都**始终存在**（无规则即无意见），因为判定层的 `denyAllFrom` 归因与
 * 「谁授予的」都依赖层序；跳过空层会让 reasons 指向错误的层。
 */
export function buildResourceGrantLayers(ctx: ResourceGrantContext): ResourceGrantLayer[] {
  const layers: ResourceGrantLayer[] = [];
  const push = (tier: ResourceGrantTier, rules: ResourceKindRules | undefined): void => {
    layers.push(rules ? { tier, rules } : { tier });
  };

  push("builtin", builtinRulesWithInfoTools(ctx));
  push("global", loadGlobalResourceGrants(ctx.userData).rules);
  push("project", ctx.cwd ? loadProjectResourceGrants(ctx.cwd).rules : undefined);
  push("session", ctx.sessionId ? sessionResourceGrantsFrom(ctx.settings, ctx.sessionId).rules : undefined);
  push("run", ctx.runRules ? sanitizeResourceKindRules(ctx.runRules) : undefined);
  return layers;
}