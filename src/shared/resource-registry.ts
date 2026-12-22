/**
 * 资源注册表 —— 「工作流能用什么」的统一模型，纯类型 + 纯函数，无 IO。
 *
 * 一句话：工作流（workflow）可使用的对象一律称 *resource*，共四类：
 * `tool`（壳内置进程内函数）/ `mcp`（MCP server）/ `agent`（agent 人格或一次性内核）
 * / `workflow`（另一个可运行工作流）；每类分近程 `local` 与远程 `remote`。
 *
 * 为什么选 URI 而非纯 id 字符串：
 * 1. authority 进句柄后「同名不同机」天然不冲突（`mcp://peer-a/fs` ≠ `mcp://local/fs`）；
 * 2. grant 可以按 authority 前缀整段授权（`mcp://peer-a/*`）；
 * 3. 远程发现协议 `vas-resource/v1` 的 manifest 里天然需要 authority 字段。
 *
 * 前缀通配的安全边界（**易错，改动前先读**）：
 * - 通配只在 `authority + path` 的**段边界**生效：`mcp://peer-a/*` 命中该 authority 全部，
 *   但绝不命中 `mcp://peer-a-evil/...`；
 * - 禁止裸 `*`（`mcp://*` / `*`）跨 authority 授权 —— 那等于把整台机器的远端能力一次性放开。
 *
 * 本文件只定义「资源长什么样、怎么寻址、怎么匹配」。**谁能调用**由
 * `./resource-grants`（作用域分层解析）决定，**怎么调用**由 `src/main/resource-invoke.ts`
 * 决定。三者职责不交叉。
 *
 */

/** 资源种类。工具 / MCP server / agent / 另一个工作流。 */
export const RESOURCE_KINDS = ["tool", "mcp", "agent", "workflow"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** 程：近程（同机进程内或同机子进程）/ 远程（另一台主机，经网络）。 */
export const RESOURCE_DISTANCES = ["local", "remote"] as const;
export type ResourceDistance = (typeof RESOURCE_DISTANCES)[number];

/** 本机 authority 的规范写法（缺省即本机）。 */
export const LOCAL_AUTHORITY = "local";

/** URI 的发现协议标识，同时用作「未知协议 → 整份忽略」的判据（fail-closed）。 */
export const RESOURCE_DISCOVERY_PROTOCOL = "vas-resource/v1";

/**
 * authority 段：安装级稳定 id（沿用 deviceId 机制），或规范化的 `host:port`。
 * 限长收紧到防注入；解析失败一律返回 null。
 */
const AUTHORITY_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** path 段：小写字母、数字、`.`/`-`/`_`/`/`；首尾不得为 `/`，不得含 `..`。 */
const PATH_RE = /^[a-z0-9][a-z0-9._/-]{0,127}$/;

/** 资源发现时 selector 的默认/上限条数，避免一次把整个远端清单拉进内存。 */
export const RESOURCE_SELECTOR_DEFAULT_LIMIT = 20;
export const RESOURCE_SELECTOR_MAX_LIMIT = 100;

/** 风险等级；`write` 一律走授权硬门，`read` 可由上层放宽（对齐 permission-policy.ts 的 read/write 口径）。 */
export type ResourceRisk = "read" | "write";

/** 一条资源描述 —— 清单、发现查询、UI 展示共用同一形状（本地/远端同构）。 */
export interface ResourceDescriptor {
  /** 规范 URI，如 `mcp://peer-a/postgres`。唯一标识。 */
  uri: string;
  kind: ResourceKind;
  distance: ResourceDistance;
  /** 解析后的 authority，缺省 `local`。便于按 authority 过滤而不重复解析 URI。 */
  authority: string;
  /** 解析后的 path（不含 scheme 与 authority）。 */
  path: string;
  title?: string;
  summary?: string;
  version?: string;
  /** 该资源的实际调用接口（一个资源可暴露多种）。 */
  interfaces?: ResourceInterface[];
  /** 资源可做的操作（人读 + selector 匹配用）。 */
  operations?: ResourceOperation[];
  labels?: Record<string, string>;
  limits?: ResourceLimits;
  /** 资源自述的策略前提（如 `["signed"]`）；上层据此要求验签。 */
  requires?: string[];
}

/** 调用接口：4 类资源收敛到 3 种协议面（ADR 决策 5）。 */
export type ResourceInterfaceProtocol = "mcp" | "run" | "inproc";

export interface ResourceInterface {
  protocol: ResourceInterfaceProtocol;
  /** mcp 时：`v2` = streamable HTTP（远端唯一允许值），`stdio` = 仅本机子进程。 */
  transport?: "v2" | "stdio";
  /** 远端调用地址；stdio 与 inproc 无此字段。 */
  endpoint?: string;
  /** 鉴权描述。`tokenRef` 是**本机别名**，绝不是密钥本身（ADR 决策 7）。 */
  auth?: { type: "none" | "bearer"; tokenRef?: string };
}

export interface ResourceOperation {
  name: string;
  risk: ResourceRisk;
  summary?: string;
}

export interface ResourceLimits {
  timeoutMs?: number;
  maxConcurrency?: number;
  dailyCalls?: number;
}

/** 资源查询条件 —— 本地 in-proc 发现与远程 `POST .../discover` 共用同一类型（ADR 决策 6）。 */
export interface ResourceSelector {
  /** 空/缺省 = 全部种类。 */
  kinds?: ResourceKind[];
  /** 空/缺省 = 本机 + 已发现 peer。 */
  authorities?: string[];
  /** 前缀匹配，如 `mcp://peer-a/`；按段边界截断。 */
  pathPrefix?: string;
  labels?: Record<string, string>;
  /** 对 title / summary / operations.name 做不区分大小写子串匹配。 */
  text?: string;
  limit?: number;
}

/** 解析结果：URI 的三个组成部分。 */
export interface ParsedResourceURI {
  kind: ResourceKind;
  authority: string;
  path: string;
}

/**
 * 一层对某个 kind 的规则。
 *
 * 与 `SessionCaps` 的映射：
 * - `mcp: undefined`（字段缺省）→ `{ allow: undefined }`（本层对该 kind 无意见）
 * - `mcp: []` → `{ denyAll: true }`（该 kind 全禁，跨层不可上抬）
 * - `mcp: ["a","b"]` → `{ allow: ["a","b"] }`（授予这两条）
 *
 * 定义放在本文件而非 `resource-grants.ts` —— 它是**数据形状**，
 * 与「怎么分层判定」（grants）无关，且 grants 依赖 registry，反向依赖会成环。
 */
export interface ResourceKindRule {
  /** 本层授予的 URI 模式（支持 `mcp://peer-a/*` 前缀通配；非法模式忽略）。 */
  allow?: string[];
  /** 本层硬否决的 URI 模式；任一层命中即否，跨层不可上抬。 */
  deny?: string[];
  /** 本层对该 kind 全禁；跨层不可上抬。 */
  denyAll?: boolean;
}

/** 一整层（四种 kind）的规则表。 */
export type ResourceKindRules = Partial<Record<ResourceKind, ResourceKindRule>>;

/** 是否是四种资源种类之一（用于不可信输入的收窄）。 */
export function isResourceKind(raw: unknown): raw is ResourceKind {
  return typeof raw === "string" && (RESOURCE_KINDS as readonly string[]).includes(raw);
}

/** 是否是合法的本机 authority 字符串。 */
export function isValidAuthority(raw: unknown): raw is string {
  return typeof raw === "string" && AUTHORITY_RE.test(raw);
}

/**
 * 解析资源 URI：`"<kind>://<authority>/<path>"`。
 *
 * 缺省 authority 允许省略（`mcp:///fs` 与 `mcp://local/fs` 等价，均归一为 `local`）。
 * 非法输入一律返回 null —— 调用方必须自行处理，**不做「尽力解析」**（fail-closed）。
 */
export function parseResourceURI(raw: unknown): ParsedResourceURI | null {
  return parseUriParts(raw, false);
}

/**
 * URI 拆解内核。`allowEmptyPath` 仅供 grant 模式 / selector 前缀复用 ——
 * 那两处允许 `mcp://peer-a` 表示「该 authority 全部」，但**具体资源 URI 一律不允许空 path**。
 */
function parseUriParts(raw: unknown, allowEmptyPath: boolean): ParsedResourceURI | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 256) return null;

  const sep = s.indexOf("://");
  if (sep <= 0) return null;
  const kind = s.slice(0, sep);
  if (!isResourceKind(kind)) return null;

  const rest = s.slice(sep + 3);
  if (!rest) return null;

  const slash = rest.indexOf("/");
  if (slash < 0) return allowEmptyPath && isValidAuthority(rest) ? { kind, authority: rest, path: "" } : null;

  const authority = slash === 0 ? LOCAL_AUTHORITY : rest.slice(0, slash);
  const path = rest.slice(slash + 1);

  if (!isValidAuthority(authority)) return null;
  if (!path) return allowEmptyPath ? { kind, authority, path: "" } : null;
  if (!PATH_RE.test(path)) return null;
  // `..` 段拒绝：path 不是文件系统路径，但保留该拒绝以免将来误接 fs 语义时出现逃逸。
  if (path.split("/").some((seg) => seg === ".." || seg.length === 0)) return null;

  return { kind, authority, path };
}

/**
 * 把 grant 模式 / selector 前缀拆成「kind + authority + path 前缀」。
 *
 * `path` 为空串 = 该 kind+authority 下的全部资源。非法输入返回 null（调用方一律视为不匹配）。
 * 只接受 `<kind>://<authority>[/<path 前缀>]` 形式 —— 裸 path 由 selector 侧另行处理。
 */
function parsePatternPrefix(raw: string): ParsedResourceURI | null {
  const s = raw.trim();
  if (!s || !s.includes("://")) return null;
  return parseUriParts(s, true);
}

/** 尾部 `/*` 或 `/` 都视为「前缀模式」；其余为精确模式。 */
function isPrefixPattern(raw: string): boolean {
  return raw.endsWith("/*") || raw.endsWith("/");
}

function patternStem(raw: string): string {
  const s = raw.endsWith("/*") ? raw.slice(0, -2) : raw;
  return s.replace(/\/+$/, "");
}

/** 拼回规范 URI（`local` authority 保留显式写法，便于人工核对清单）。 */
export function formatResourceURI(uri: ParsedResourceURI): string {
  return `${uri.kind}://${uri.authority}/${uri.path}`;
}

/**
 * URI 是否合法 —— 授权判定与 UI 输入校验的通用入口。
 * 一律 fail-closed：拿不准就当不合法。
 */
export function isValidResourceURI(raw: unknown): raw is string {
  return parseResourceURI(raw) !== null;
}

/**
 * 判断一个 grant 模式是否命中某 URI。
 *
 * 支持两种形态：
 * - 精确：`mcp://peer-a/postgres`
 * - 前缀通配：`mcp://peer-a/*`（该 authority 全部）、`mcp://peer-a/db/*`（该前缀子树）
 *
 * 安全边界：通配只在**段边界**生效；`mcp://peer-a*` 不会命中 `mcp://peer-a-evil/...`。
 * 裸 `*` / `mcp://*` 一律视为非法模式（返回 false），防止一键放开全部远端。
 */
export function matchesGrant(pattern: string, uri: string): boolean {
  const pat = pattern.trim();
  if (!pat) return false;

  const target = parseResourceURI(uri);
  if (!target) return false;

  const stem = patternStem(pat);
  const prefix = parsePatternPrefix(stem);
  // 「只有 authority、没有 path 段」也按前缀语义处理：`mcp://local` 显然是
  // 「local 这个 authority 下的全部」。若按精确匹配，它会因 parseResourceURI 拒绝空 path
  // 而**永远匹配不到任何东西** —— 落盘后就是个静默空操作，比不写更坏。
  const isPrefix = isPrefixPattern(pat) || prefix?.path === "";
  if (!isPrefix) {
    const p = parseResourceURI(pat);
    if (!p) return false;
    return p.kind === target.kind && p.authority === target.authority && p.path === target.path;
  }

  if (!prefix || prefix.kind !== target.kind || prefix.authority !== target.authority) return false;
  return prefix.path === "" || target.path === prefix.path || target.path.startsWith(`${prefix.path}/`);
}

/** selector 的 limit 归一：缺省 20，超限截到 100，非法回落到缺省。 */
export function normalizeSelectorLimit(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return RESOURCE_SELECTOR_DEFAULT_LIMIT;
  const n = Math.floor(raw);
  if (n <= 0) return RESOURCE_SELECTOR_DEFAULT_LIMIT;
  return Math.min(n, RESOURCE_SELECTOR_MAX_LIMIT);
}

/**
 * 用 selector 过滤资源列表。
 *
 * 判定顺序刻意固定（便于写对照测试）：kinds → authorities → pathPrefix → labels → text。
 * `limit` 在**全部**过滤完成后才截断，避免先截断再过滤导致候选不足。
 */
export function matchesSelector(selector: ResourceSelector | undefined, resource: ResourceDescriptor): boolean {
  const sel = selector ?? {};
  const parsed = parseResourceURI(resource.uri);
  if (!parsed) return false;

  if (sel.kinds?.length && !sel.kinds.includes(parsed.kind)) return false;
  if (sel.authorities?.length && !sel.authorities.includes(parsed.authority)) return false;

  if (sel.pathPrefix) {
    const prefix = sel.pathPrefix.trim();
    if (prefix && !uriHasPathPrefix(prefix, parsed)) return false;
  }

  if (sel.labels) {
    for (const [k, v] of Object.entries(sel.labels)) {
      if (resource.labels?.[k] !== v) return false;
    }
  }

  if (sel.text) {
    const needle = sel.text.trim().toLowerCase();
    if (needle && !descriptorContainsText(resource, needle)) return false;
  }

  return true;
}

/** 过滤 + 排序 + 截断。排序按 uri 字典序，保证本地/远端结果顺序一致可测。 */
export function selectResources(
  resources: readonly ResourceDescriptor[],
  selector?: ResourceSelector,
): ResourceDescriptor[] {
  const picked = resources.filter((r) => matchesSelector(selector, r)).sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
  return picked.slice(0, normalizeSelectorLimit(selector?.limit));
}

/**
 * pathPrefix 匹配：前缀必须落在段边界上。
 * `"mcp://peer-a/db"` 命中 `db` 与 `db/x`，但 `mcp://peer-a/dbx` 不命中。
 */
function uriHasPathPrefix(prefix: string, target: ParsedResourceURI): boolean {
  const p = prefix.trim();
  if (!p) return true;

  const stem = patternStem(p);
  if (stem.includes("://")) {
    const parsed = parsePatternPrefix(stem);
    if (!parsed) return false;
    if (parsed.kind !== target.kind || parsed.authority !== target.authority) return false;
    return parsed.path === "" || target.path === parsed.path || target.path.startsWith(`${parsed.path}/`);
  }

  // 不带 scheme 的裸路径前缀（`db/`），便于 UI 里手输。
  if (!isPrefixPattern(p) && !stem) return target.path === stem;
  return target.path === stem || target.path.startsWith(`${stem}/`);
}

function descriptorContainsText(resource: ResourceDescriptor, needleLower: string): boolean {
  if (resource.title?.toLowerCase().includes(needleLower)) return true;
  if (resource.summary?.toLowerCase().includes(needleLower)) return true;
  return (resource.operations ?? []).some((op) => op.name.toLowerCase().includes(needleLower));
}
/* ------------------------------------------------------------------ *
 * sanitize —— 不可信输入的唯一收窄口径
 *
 * 刻意放在 `src/shared/` 而非 `src/main/settings.ts`：渲染端也要校验用户
 * 手输的 grant 模式，放主进程就得平行写一份（违反 code-standards §3）。
 * `src/main/settings.ts` 只做转调。
 * ------------------------------------------------------------------ */

/** 单层单 kind 的模式数上限；超限截断而非拒绝（拒绝会静默丢用户的配置）。 */
export const RESOURCE_MAX_PATTERNS_PER_RULE = 200;

/** 疑似明文密钥的判据 —— 命中即拒绝该字段，不做「大概是别名吧」的侥幸。 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /^sk-[A-Za-z0-9_-]{16,}$/, // OpenAI 风格
  /^gh[pousr]_[A-Za-z0-9]{20,}$/, // GitHub token
  /^[A-Za-z0-9_-]{40,}$/, // 长 base64/hex（无分隔的密钥几乎都长这样）
  /^Bearer\s+\S{8,}$/i,
];

/** 纯 token（策略前提、标签值等）字符集；不含 `://`、不含空格。 */
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * 判断一个字符串是否**疑似明文密钥**。
 *
 * 只用于 auth 描述：ADR 决策 7 要求 manifest / 配置里只放 `tokenRef`（本机别名），
 * 一旦出现疑似真密钥就直接拒绝该条目，而不是剥掉字段后假装无事发生 ——
 * 后者会让用户以为配好了，实际调用时才失败。
 */
export function looksLikeSecret(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (!s) return false;
  return SECRET_PATTERNS.some((re) => re.test(s));
}

/** 模式数组归一：去空白、去重、剔除非法模式、限量。非法模式**丢弃**而非整条拒绝。 */
export function sanitizeResourcePatterns(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const s = item.trim();
    if (!s || s.length > 256) continue;
    // 合法判定走匹配用的解析器：非法模式（含裸 `*`）一律丢弃。
    if (!parsePatternPrefix(patternStem(s))) continue;
    if (out.includes(s)) continue;
    out.push(s);
    if (out.length >= RESOURCE_MAX_PATTERNS_PER_RULE) break;
  }
  return out;
}

/**
 * 纯 token 数组归一（如 `ResourceDescriptor.requires` 的 `"signed"`）。
 * 与 `sanitizeResourcePatterns` 分开：token 没有 `://`，走 URI 校验会被全部误杀。
 */
export function sanitizeResourceTokens(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const s = item.trim();
    // 小写字母数字 + `-` / `_` / `.`；含 `://` 的一律不收（那是模式不是 token）
    if (!s || s.length > 64 || !TOKEN_RE.test(s)) continue;
    if (out.includes(s)) continue;
    out.push(s);
    if (out.length >= RESOURCE_MAX_PATTERNS_PER_RULE) break;
  }
  return out;
}

/** 单 kind 规则的 sanitize。空规则返回 undefined（该层对该 kind 无意见）。 */
export function sanitizeResourceKindRule(raw: unknown): ResourceKindRule | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const rule: ResourceKindRule = {};
  if (Array.isArray(o.allow)) rule.allow = sanitizeResourcePatterns(o.allow);
  if (Array.isArray(o.deny)) rule.deny = sanitizeResourcePatterns(o.deny);
  if (o.denyAll === true) rule.denyAll = true;
  if (rule.allow?.length === 0) delete rule.allow;
  if (rule.deny?.length === 0) delete rule.deny;
  if (rule.allow === undefined && rule.deny === undefined && rule.denyAll !== true) return undefined;
  return rule;
}

/** 整层规则的 sanitize：遍历四种 kind，空层返回 undefined。 */
export function sanitizeResourceKindRules(raw: unknown): ResourceKindRules | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: ResourceKindRules = {};
  for (const kind of RESOURCE_KINDS) {
    const rule = sanitizeResourceKindRule(o[kind]);
    if (rule) out[kind] = rule;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * `ResourceDescriptor` 的 sanitize —— 远程 manifest 与本地缓存共用这一份。
 *
 * 与授权语义无关的硬约束：
 * - `uri` 非法 → 整条丢弃（句柄不合法就没法定位，**不做尽力修补**）
 * - `auth.tokenRef` 疑似明文密钥 → **整条拒绝**（不是剥字段，见 `looksLikeSecret`）
 * - `endpoint` 仅 http/https（inproc / stdio 无 endpoint）
 * - 数值上限防畸形清单把内存打爆
 */
export function sanitizeResourceDescriptor(raw: unknown): ResourceDescriptor | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const parsed = parseResourceURI(o.uri);
  if (!parsed) return null;

  const distance = o.distance === "remote" ? "remote" : "local";
  const out: ResourceDescriptor = {
    uri: formatResourceURI(parsed),
    kind: parsed.kind,
    distance,
    authority: parsed.authority,
    path: parsed.path,
  };

  // distance 与 authority 必须自洽：authority=local 却声称 remote 是自相矛盾的清单，直接丢弃。
  if (distance === "local" && parsed.authority !== LOCAL_AUTHORITY) return null;
  if (distance === "remote" && parsed.authority === LOCAL_AUTHORITY) return null;

  if (typeof o.title === "string" && o.title.trim()) out.title = o.title.trim().slice(0, 200);
  if (typeof o.summary === "string" && o.summary.trim()) out.summary = o.summary.trim().slice(0, 500);
  if (typeof o.version === "string" && o.version.trim()) out.version = o.version.trim().slice(0, 40);

  const interfaces = sanitizeResourceInterfaces(o.interfaces, distance);
  if (interfaces?.length) out.interfaces = interfaces;

  if (Array.isArray(o.operations)) {
    const ops: ResourceOperation[] = [];
    for (const item of o.operations) {
      if (typeof item !== "object" || item === null) continue;
      const op = item as Record<string, unknown>;
      if (typeof op.name !== "string" || !op.name.trim() || op.name.length > 120) continue;
      const entry: ResourceOperation = { name: op.name.trim(), risk: op.risk === "write" ? "write" : "read" };
      if (typeof op.summary === "string" && op.summary.trim()) entry.summary = op.summary.trim().slice(0, 300);
      ops.push(entry);
      if (ops.length >= 200) break;
    }
    if (ops.length) out.operations = ops;
  }

  if (o.labels && typeof o.labels === "object" && !Array.isArray(o.labels)) {
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.labels as Record<string, unknown>)) {
      if (typeof k !== "string" || typeof v !== "string") continue;
      if (k.length > 64 || v.length > 64) continue;
      labels[k] = v;
      if (Object.keys(labels).length >= 32) break;
    }
    if (Object.keys(labels).length) out.labels = labels;
  }

  if (o.limits && typeof o.limits === "object" && !Array.isArray(o.limits)) {
    const l = o.limits as Record<string, unknown>;
    const limits: ResourceLimits = {};
    if (typeof l.timeoutMs === "number" && l.timeoutMs > 0) limits.timeoutMs = Math.min(Math.floor(l.timeoutMs), 600_000);
    if (typeof l.maxConcurrency === "number" && l.maxConcurrency > 0) {
      limits.maxConcurrency = Math.min(Math.floor(l.maxConcurrency), 64);
    }
    if (typeof l.dailyCalls === "number" && l.dailyCalls > 0) limits.dailyCalls = Math.min(Math.floor(l.dailyCalls), 1_000_000);
    if (Object.keys(limits).length) out.limits = limits;
  }

  if (Array.isArray(o.requires)) {
    const req = sanitizeResourceTokens(o.requires);
    if (req.length) out.requires = req;
  }

  return out;
}

/**
 * 接口列表 sanitize。
 *
 * endpoint 不可用时**整条接口丢弃**（而不是只剥掉 endpoint 字段）：接口的定义是
 * 「一条能调用它的路子」，路子坏了就不算能力。descriptor 本身仍会保留（只是
 * `interfaces` 为空），UI 如实显示「已发现但无可调用接口」，而不是假装有。
 *
 * 两条硬约束：
 * - inproc / stdio 不带 endpoint（前者无网络面，后者是本机子进程）。
 * - 远程 endpoint 必须是 https —— 明文 bearer token 不出网。
 */
function sanitizeResourceInterfaces(
  raw: unknown,
  distance: ResourceDistance,
): ResourceInterface[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ResourceInterface[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const o = item as Record<string, unknown>;
    if (o.protocol !== "mcp" && o.protocol !== "run" && o.protocol !== "inproc") continue;
    const iface: ResourceInterface = { protocol: o.protocol };
    if (o.transport === "v2" || o.transport === "stdio") iface.transport = o.transport;
    if (o.endpoint !== undefined) {
      if (typeof o.endpoint !== "string") continue;
      let u: URL;
      try {
        u = new URL(o.endpoint);
      } catch {
        continue;
      }
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      // inproc / stdio 声明 endpoint 是自相矛盾的清单，整条丢弃。
      if (iface.protocol === "inproc" || iface.transport === "stdio") continue;
      iface.endpoint = o.endpoint.slice(0, 2000);
    }
    // 远程明文 endpoint 直拒：bearer token 不能走 http。
    if (iface.endpoint && distance === "remote" && !iface.endpoint.startsWith("https://")) continue;
    if (o.auth !== undefined) {
      const a = o.auth as Record<string, unknown>;
      if (a && (a.type === "none" || a.type === "bearer")) {
        const auth: NonNullable<ResourceInterface["auth"]> = { type: a.type };
        if (a.type === "bearer" && typeof a.tokenRef === "string" && a.tokenRef.trim()) {
          // 疑似明文密钥 → 整条接口丢弃，不静默降级成「无鉴权」。
          if (looksLikeSecret(a.tokenRef)) continue;
          auth.tokenRef = a.tokenRef.trim().slice(0, 128);
        }
        iface.auth = auth;
      }
    }
    out.push(iface);
    if (out.length >= 16) break;
  }
  return out;
}

/** 清单批量 sanitize：逐条收窄，坏的丢弃（不因一条脏数据废掉整份清单）。 */
export function sanitizeResourceManifest(raw: unknown): ResourceDescriptor[] {
  if (!Array.isArray(raw)) return [];
  const out: ResourceDescriptor[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const d = sanitizeResourceDescriptor(item);
    if (!d || seen.has(d.uri)) continue;
    seen.add(d.uri);
    out.push(d);
    if (out.length >= 1000) break;
  }
  return out;
}

/**
 * `ResourceSelector` 的 sanitize —— 本地 in-proc 发现与远程 `POST .../discover`
 * 的**请求侧**共用同一份收窄，避免两端对「什么算合法 selector」有分歧。
 */
export function sanitizeResourceSelector(raw: unknown): ResourceSelector | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const sel: ResourceSelector = {};

  if (Array.isArray(o.kinds)) {
    const kinds = o.kinds.filter(isResourceKind);
    if (kinds.length > 0) sel.kinds = [...new Set(kinds)];
  }
  if (Array.isArray(o.authorities)) {
    const auths = o.authorities.filter(isValidAuthority);
    if (auths.length > 0) sel.authorities = [...new Set(auths)].slice(0, 64);
  }
  if (typeof o.pathPrefix === "string" && o.pathPrefix.trim()) {
    sel.pathPrefix = o.pathPrefix.trim().slice(0, 256);
  }
  if (o.labels && typeof o.labels === "object" && !Array.isArray(o.labels)) {
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.labels as Record<string, unknown>)) {
      if (typeof k !== "string" || typeof v !== "string") continue;
      if (k.length > 64 || v.length > 64) continue;
      labels[k] = v;
      if (Object.keys(labels).length >= 32) break;
    }
    if (Object.keys(labels).length > 0) sel.labels = labels;
  }
  if (typeof o.text === "string" && o.text.trim()) sel.text = o.text.trim().slice(0, 200);
  if (typeof o.limit === "number") sel.limit = normalizeSelectorLimit(o.limit);

  return sel;
}
