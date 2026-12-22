import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { McpServer } from "../shared/settings";
import type { McpImportSource, McpInjectResult, McpProbeResult } from "../shared/ipc";
import { isAllowedMcpStdioCommand } from "../shared/mcp-stdio-policy";

export type { McpImportSource, McpInjectResult, McpProbeResult };

export type ProbeResult = McpProbeResult;
export type InjectResult = McpInjectResult;

/** 注入足迹：每个目标文件里由本应用写入的键/id。 */
interface InjectedSet {
  opencode: string[];
  kimi: string[];
  dsh: string[];
}

const EMPTY_INJECT: InjectedSet = { opencode: [], kimi: [], dsh: [] };

export function defaultImportSources(home: string): { id: string; label: string; file: string }[] {
  return [
    { id: "opencode", label: "OpenCode (~/.config/opencode)", file: path.join(home, ".config", "opencode", "opencode.json") },
    { id: "kimi", label: "Kimi (~/.kimi-code)", file: path.join(home, ".kimi-code", "mcp.json") },
    { id: "claude", label: "Claude (~/.claude)", file: path.join(home, ".claude", "settings.json") },
    { id: "claude2", label: "Claude (~/.claude.json)", file: path.join(home, ".claude.json") },
    { id: "agents", label: ".agents (~/.agents/mcp.json)", file: path.join(home, ".agents", "mcp.json") },
  ];
}

export function defaultInjectPaths(home: string): {
  opencode: string;
  kimi: string;
  dsh: string;
  injectedSet: string;
} {
  return {
    opencode: path.join(home, ".config", "opencode", "opencode.json"),
    kimi: path.join(home, ".kimi-code", "mcp.json"),
    dsh: path.join(home, ".dsh", "profiles", "acp", "cordis.patch.yml"),
    injectedSet: "", // 由调用方（userData）补充
  };
}

function readJsonSafe(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function asStrRecord(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === "string") out[k] = val;
  }
  return out;
}

/** 从 Claude 风格 mcpServers 条目翻译为统一 schema。 */
function fromClaudeStyle(raw: unknown): McpServer | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.command === "string" && r.command) {
    const out: McpServer = {
      type: "stdio",
      enabled: typeof r.enabled === "boolean" ? r.enabled : true,
      command: r.command,
    };
    if (Array.isArray(r.args) && r.args.every((a) => typeof a === "string")) out.args = r.args as string[];
    if (r.env !== undefined) out.env = asStrRecord(r.env);
    if (typeof r.toolTimeoutMs === "number") out.timeoutMs = r.toolTimeoutMs;
    else if (typeof r.timeoutMs === "number") out.timeoutMs = r.timeoutMs;
    return out;
  }
  if (typeof r.url === "string") {
    const out: McpServer = {
      type: "remote",
      enabled: typeof r.enabled === "boolean" ? r.enabled : true,
      url: r.url,
    };
    if (r.headers !== undefined) out.headers = asStrRecord(r.headers);
    if (typeof r.timeoutMs === "number") out.timeoutMs = r.timeoutMs;
    return out;
  }
  return null;
}

/** opencode mcp 条目（command 为数组 / remote 用 url）。 */
function fromOpencodeStyle(raw: unknown): McpServer | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.url === "string") {
    const out: McpServer = {
      type: "remote",
      enabled: typeof r.enabled === "boolean" ? r.enabled : true,
      url: r.url,
    };
    if (r.headers !== undefined) out.headers = asStrRecord(r.headers);
    return out;
  }
  if (Array.isArray(r.command) && r.command.length > 0 && r.command.every((c) => typeof c === "string")) {
    const [cmd, ...rest] = r.command as string[];
    const out: McpServer = {
      type: "stdio",
      enabled: typeof r.enabled === "boolean" ? r.enabled : true,
      command: cmd,
      args: rest,
    };
    if (r.environment !== undefined) out.env = asStrRecord(r.environment);
    return out;
  }
  if (typeof r.command === "string") return fromClaudeStyle(r);
  return null;
}

/** 本地 CLI 配置中的 MCP 条目（type stdio + command；或 url）。 */
function fromNestedMcpStyle(raw: unknown): McpServer | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.type === "stdio" && typeof r.command === "string") {
    const out: McpServer = {
      type: "stdio",
      enabled: typeof r.enabled === "boolean" ? r.enabled : true,
      command: r.command,
    };
    if (Array.isArray(r.args) && r.args.every((a) => typeof a === "string")) out.args = r.args as string[];
    if (r.env !== undefined) out.env = asStrRecord(r.env);
    if (typeof r.timeoutMs === "number") out.timeoutMs = r.timeoutMs;
    return out;
  }
  if (typeof r.url === "string") {
    const out: McpServer = {
      type: "remote",
      enabled: typeof r.enabled === "boolean" ? r.enabled : true,
      url: r.url,
    };
    if (r.headers !== undefined) out.headers = asStrRecord(r.headers);
    if (typeof r.timeoutMs === "number") out.timeoutMs = r.timeoutMs;
    return out;
  }
  return fromClaudeStyle(r);
}

type TranslateKind = "nested-mcp" | "opencode" | "claude";

function extractServers(file: string, kind: TranslateKind): Record<string, McpServer> {
  const out: Record<string, McpServer> = {};
  const json = readJsonSafe(file);
  if (!json) return out;
  const container =
    kind === "opencode"
      ? (json.mcp as unknown)
      : ((json.mcpServers ?? (kind === "nested-mcp" ? json.mcp : undefined)) as unknown);
  let entries: unknown = container;
  if (kind === "nested-mcp" && entries && typeof entries === "object" && "servers" in (entries as object)) {
    entries = (entries as { servers: unknown }).servers;
  }
  if (typeof entries !== "object" || entries === null || Array.isArray(entries)) return out;
  for (const [name, raw] of Object.entries(entries as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) continue;
    const s =
      kind === "opencode" ? fromOpencodeStyle(raw) : kind === "nested-mcp" ? fromNestedMcpStyle(raw) : fromClaudeStyle(raw);
    if (s) out[name] = s;
  }
  return out;
}

/** 扫描全部可导入来源。 */
export function discoverImportSources(home: string): McpImportSource[] {
  const result: McpImportSource[] = [];
  for (const src of defaultImportSources(home)) {
    if (!fs.existsSync(src.file)) continue;
    const kind: TranslateKind =
      src.id === "opencode" ? "opencode" : "claude";
    const servers = extractServers(src.file, kind);
    if (Object.keys(servers).length > 0) {
      result.push({ ...src, servers: Object.fromEntries(
        Object.entries(servers).map(([k, v]) => [k, { ...v, source: `import:${src.id}` }]),
      ) });
    }
  }
  return result;
}

/** 统一 schema → opencode mcp 条目。 */
export function toOpencodeEntry(s: McpServer): Record<string, unknown> {
  if (s.type === "remote") {
    const out: Record<string, unknown> = { enabled: s.enabled, type: "remote", url: s.url };
    if (s.headers) out.headers = s.headers;
    return out;
  }
  const out: Record<string, unknown> = {
    enabled: s.enabled,
    command: [s.command ?? "", ...(s.args ?? [])],
  };
  if (s.env && Object.keys(s.env).length > 0) out.environment = s.env;
  return out;
}

/** 统一 schema → kimi/claude mcpServers 条目。 */
export function toClaudeEntry(s: McpServer): Record<string, unknown> {
  if (s.type === "remote") {
    // compat = 旧版 HTTP+SSE（2024-11-05）；缺省 v2 = streamable HTTP
    const out: Record<string, unknown> = { url: s.url, type: s.transport === "compat" ? "sse" : "http" };
    if (s.headers) out.headers = s.headers;
    return out;
  }
  const out: Record<string, unknown> = { command: s.command, args: s.args ?? [] };
  if (s.env && Object.keys(s.env).length > 0) out.env = s.env;
  if (s.timeoutMs) out.toolTimeoutMs = s.timeoutMs;
  return out;
}

/** 统一 schema → dsh cordis patch 条目（@deepseek-ai/dsh-mcp-client）。 */
export function toDshPatchEntry(name: string, s: McpServer): Record<string, unknown> {
  const config: Record<string, unknown> =
    s.type === "remote"
      ? { serverName: name, transport: s.transport === "compat" ? "sse" : "streamable-http", url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
      : {
          serverName: name,
          transport: "stdio",
          command: s.command,
          ...(s.args?.length ? { args: s.args } : {}),
          ...(s.env && Object.keys(s.env).length > 0 ? { env: s.env } : {}),
        };
  if (s.timeoutMs) config.toolCallTimeoutMs = s.timeoutMs;
  return { id: `vca-mcp-${name}`, name: "@deepseek-ai/dsh-mcp-client", config };
}

function loadInjectedSet(file: string): InjectedSet {
  if (!file) return { ...EMPTY_INJECT };
  const json = readJsonSafe(file);
  if (!json) return { ...EMPTY_INJECT };
  return {
    opencode: Array.isArray(json.opencode) ? json.opencode.filter((x): x is string => typeof x === "string") : [],
    kimi: Array.isArray(json.kimi) ? json.kimi.filter((x): x is string => typeof x === "string") : [],
    dsh: Array.isArray(json.dsh) ? json.dsh.filter((x): x is string => typeof x === "string") : [],
  };
}

function saveInjectedSet(file: string, set: InjectedSet): void {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(set, null, 2));
  } catch (err) {
    console.error("[mcp] 注入足迹写入失败:", err);
  }
}

/**
 * 按会话白名单裁剪 MCP 服务器集合（会话能力面板）。
 * allow 缺省 = 跟随全局（不过滤）；空数组 = 本会话全禁（返回空集）。
 * 被裁掉的条目不写入内核配置——注意注入目标是内核用户级配置，
 * 因此只影响之后启动的内核，运行中的会话不受影响。
 */
export function filterMcpByAllow(
  servers: Record<string, McpServer>,
  allow: string[] | undefined,
): Record<string, McpServer> {
  if (allow === undefined) return servers;
  const keep = new Set(allow);
  const out: Record<string, McpServer> = {};
  for (const [name, s] of Object.entries(servers)) {
    if (keep.has(name)) out[name] = s;
  }
  return out;
}

/** 会话级 MCP 覆盖文件（不改用户主目录下的内核配置）。 */
export interface SessionMcpOverlay {
  dir: string;
  opencodeConfig: string;
  claudeMcpConfig: string;
  dshPatch: string;
  /** 会话 kimi 数据根（KIMI_CODE_HOME）；其余文件软链自 ~/.kimi-code */
  kimiHome: string;
  /** 会话 pi agent 目录（PI_CODING_AGENT_DIR）；auth 等软链自 ~/.pi/agent */
  piAgentDir: string;
  /** 会话 dsh home（DSH_HOME）；profile patch 换成白名单 */
  dshHome: string;
}

function splitRel(rel: string): string[] {
  return rel.split(/[/\\]/).filter(Boolean);
}

/**
 * 把 sourceDir 物化到 destDir：未覆盖的条目软链到源文件，replacements 写成实文件。
 * 认证/插件目录因此仍指向用户主目录，mcp.json 等可按会话替换。
 */
export function materializeHomeOverlay(
  sourceDir: string,
  destDir: string,
  replacements: Record<string, string>,
): void {
  linkWithReplacements(sourceDir, destDir, replacements, []);
}

function linkWithReplacements(
  src: string,
  dest: string,
  replacements: Record<string, string>,
  relBase: string[],
): void {
  fs.mkdirSync(dest, { recursive: true });
  const firstSegs = new Set<string>();
  const exactHere = new Map<string, string>();
  for (const [rel, content] of Object.entries(replacements)) {
    const segs = splitRel(rel);
    if (segs.length <= relBase.length) continue;
    if (!relBase.every((s, i) => segs[i] === s)) continue;
    const rest = segs.slice(relBase.length);
    firstSegs.add(rest[0]!);
    if (rest.length === 1) exactHere.set(rest[0]!, content);
  }

  let entries: string[];
  try {
    entries = fs.readdirSync(src);
  } catch {
    entries = [];
  }

  for (const name of entries) {
    if (exactHere.has(name)) continue;
    const srcPath = path.join(src, name);
    const destPath = path.join(dest, name);
    if (firstSegs.has(name)) {
      linkWithReplacements(srcPath, destPath, replacements, [...relBase, name]);
    } else {
      try {
        fs.symlinkSync(srcPath, destPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
    }
  }

  for (const [name, content] of exactHere) {
    fs.writeFileSync(path.join(dest, name), content);
  }

  const seen = new Set(entries);
  for (const name of firstSegs) {
    if (seen.has(name) || exactHere.has(name)) continue;
    linkWithReplacements(path.join(src, name), path.join(dest, name), replacements, [...relBase, name]);
  }
}

function composeDshSessionPatch(userPatchFile: string, enabled: [string, McpServer][]): unknown[] {
  let arr: unknown[] = [];
  try {
    if (fs.existsSync(userPatchFile)) {
      const text = fs.readFileSync(userPatchFile, "utf8");
      if (text.trim()) {
        const doc = parseYaml(text);
        if (Array.isArray(doc)) arr = doc;
      }
    }
  } catch {
    arr = [];
  }
  const cleaned = arr.filter((entry) => {
    const id = (entry as { id?: unknown } | null)?.id;
    return !(typeof id === "string" && id.startsWith("vca-mcp-"));
  });
  for (const [name, s] of enabled) cleaned.push(toDshPatchEntry(name, s));
  return cleaned;
}

/**
 * 把白名单 MCP 写到会话目录：opencode.json 保留用户其余字段但 mcp 整表替换；
 * Claude/Kimi/pi 用独立 mcp.json（仅白名单）；dsh 写会话 home 内的 profile patch。
 * kimi/dsh/pi 的认证与其它文件软链回用户主目录，不改写源文件。
 */
export function writeSessionMcpOverlay(
  servers: Record<string, McpServer>,
  sessionDir: string,
  home: string,
): SessionMcpOverlay {
  fs.mkdirSync(sessionDir, { recursive: true });
  const overlay: SessionMcpOverlay = {
    dir: sessionDir,
    opencodeConfig: path.join(sessionDir, "opencode.json"),
    claudeMcpConfig: path.join(sessionDir, "mcp.json"),
    dshPatch: path.join(sessionDir, "cordis.patch.yml"),
    kimiHome: path.join(sessionDir, "kimi-home"),
    piAgentDir: path.join(sessionDir, "pi-agent"),
    dshHome: path.join(sessionDir, "dsh-home"),
  };
  const enabled = Object.entries(servers).filter(([, s]) => s.enabled);
  const user = defaultInjectPaths(home);
  const opencode = readJsonSafe(user.opencode) ?? {};
  const mcp: Record<string, unknown> = {};
  for (const [name, s] of enabled) mcp[name] = toOpencodeEntry(s);
  opencode.mcp = mcp;
  fs.writeFileSync(overlay.opencodeConfig, JSON.stringify(opencode, null, 2));

  const mcpServers: Record<string, unknown> = {};
  for (const [name, s] of enabled) mcpServers[name] = toClaudeEntry(s);
  const mcpJson = JSON.stringify({ mcpServers }, null, 2);
  fs.writeFileSync(overlay.claudeMcpConfig, mcpJson);

  const dshDoc = composeDshSessionPatch(user.dsh, enabled);
  const dshYaml = stringifyYaml(dshDoc);
  fs.writeFileSync(overlay.dshPatch, dshYaml);

  materializeHomeOverlay(path.join(home, ".kimi-code"), overlay.kimiHome, { "mcp.json": mcpJson });
  materializeHomeOverlay(path.join(home, ".pi", "agent"), overlay.piAgentDir, { "mcp.json": mcpJson });
  materializeHomeOverlay(path.join(home, ".dsh"), overlay.dshHome, {
    "profiles/acp/cordis.patch.yml": dshYaml,
  });
  return overlay;
}

/**
 * 把启用的 MCP 服务器注入各内核用户配置（幂等：先清足迹再写新的）。
 * 任一目标失败不影响其他目标；错误汇总返回。
 */
export function injectMcpToKernels(
  servers: Record<string, McpServer>,
  paths: { opencode: string; kimi: string; dsh: string; injectedSet: string },
): InjectResult {
  const written: string[] = [];
  const errors: string[] = [];
  const enabled = Object.entries(servers).filter(([, s]) => s.enabled);
  const prev = loadInjectedSet(paths.injectedSet);
  const next: InjectedSet = { opencode: [], kimi: [], dsh: [] };

  // —— opencode：JSON merge `mcp` ——
  try {
    const json = readJsonSafe(paths.opencode) ?? {};
    const mcp = (typeof json.mcp === "object" && json.mcp !== null && !Array.isArray(json.mcp)
      ? { ...(json.mcp as Record<string, unknown>) }
      : {}) as Record<string, unknown>;
    for (const key of prev.opencode) delete mcp[key];
    for (const [name, s] of enabled) {
      mcp[name] = toOpencodeEntry(s);
      next.opencode.push(name);
    }
    json.mcp = mcp;
    fs.mkdirSync(path.dirname(paths.opencode), { recursive: true });
    fs.writeFileSync(paths.opencode, JSON.stringify(json, null, 2));
    written.push(paths.opencode);
  } catch (err) {
    errors.push(`opencode: ${String(err)}`);
  }

  // —— kimi：JSON merge `mcpServers` ——
  try {
    const json = readJsonSafe(paths.kimi) ?? {};
    const mcps = (typeof json.mcpServers === "object" && json.mcpServers !== null && !Array.isArray(json.mcpServers)
      ? { ...(json.mcpServers as Record<string, unknown>) }
      : {}) as Record<string, unknown>;
    for (const key of prev.kimi) delete mcps[key];
    for (const [name, s] of enabled) {
      mcps[name] = toClaudeEntry(s);
      next.kimi.push(name);
    }
    json.mcpServers = mcps;
    fs.mkdirSync(path.dirname(paths.kimi), { recursive: true });
    fs.writeFileSync(paths.kimi, JSON.stringify(json, null, 2));
    written.push(paths.kimi);
  } catch (err) {
    errors.push(`kimi: ${String(err)}`);
  }

  // —— dsh：cordis.patch.yml 数组（id 标记 vca-mcp-*）——
  try {
    let doc: unknown = [];
    if (fs.existsSync(paths.dsh)) {
      const text = fs.readFileSync(paths.dsh, "utf8");
      if (text.trim()) {
        doc = parseYaml(text);
        if (!Array.isArray(doc)) throw new Error("cordis.patch.yml 顶层必须是数组，拒绝覆盖");
      }
    }
    const arr = (Array.isArray(doc) ? doc : []) as unknown[];
    const cleaned = arr.filter((entry) => {
      const id = (entry as { id?: unknown } | null)?.id;
      return !(typeof id === "string" && id.startsWith("vca-mcp-"));
    });
    for (const [name, s] of enabled) {
      cleaned.push(toDshPatchEntry(name, s));
      next.dsh.push(name);
    }
    fs.mkdirSync(path.dirname(paths.dsh), { recursive: true });
    fs.writeFileSync(paths.dsh, stringifyYaml(cleaned));
    written.push(paths.dsh);
  } catch (err) {
    errors.push(`dsh: ${String(err)}`);
  }

  saveInjectedSet(paths.injectedSet, next);
  return { written, errors };
}

/** stdio 握手探测：spawn → initialize → 等 result/error。 */
function probeStdio(s: McpServer): Promise<ProbeResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    if (!s.command) {
      resolve({ ok: false, detail: "缺少 command", ms: 0 });
      return;
    }
    // 与 settings sanitize 同闸：未进白名单的 command 不 spawn
    if (!isAllowedMcpStdioCommand(s.command)) {
      resolve({ ok: false, detail: "stdio command 不在允许列表（npx/node/uvx 等）", ms: 0 });
      return;
    }
    const child = spawn(s.command, s.args ?? [], {
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      env: { ...process.env, ...(s.env ?? {}) },
    });
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ ok: false, detail: "握手超时", ms: Date.now() - started });
    }, s.timeoutMs ?? 8000);
    let buf = "";
    let settled = false;
    const finish = (ok: boolean, detail: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.kill("SIGKILL");
      resolve({ ok, detail, ms: Date.now() - started });
    };
    child.on("error", (err) => finish(false, String(err)));
    child.on("exit", (code) => {
      if (!settled) finish(false, `进程退出 code=${code ?? "?"}`);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      for (const line of buf.split("\n")) {
        const t = line.trim();
        if (!t.startsWith("{")) continue;
        try {
          const msg: unknown = JSON.parse(t);
          const id = (msg as { id?: unknown }).id;
          if (id !== 1) continue;
          if ((msg as { error?: unknown }).error) {
            finish(false, JSON.stringify((msg as { error: unknown }).error).slice(0, 200));
          } else {
            finish(true, "initialize 成功");
          }
          return;
        } catch {
          // 半行，等下一批
        }
      }
    });
    child.stderr?.on("data", () => {
      /* stderr 忽略（部分 server 打日志） */
    });
    child.stdin?.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
        },
      }) + "\n",
    );
  });
}

/** remote 探测：v2 默认 POST initialize；compat（旧版 HTTP+SSE）用 GET + Accept: text/event-stream。 */
async function probeRemote(s: McpServer): Promise<ProbeResult> {
  const started = Date.now();
  if (!s.url) return { ok: false, detail: "缺少 url", ms: 0 };
  try {
    const u = new URL(s.url);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return { ok: false, detail: "仅允许 http/https", ms: 0 };
    }
  } catch {
    return { ok: false, detail: "URL 非法", ms: 0 };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), s.timeoutMs ?? 10000);
  const done = (res: { ok: boolean; detail: string }): ProbeResult => {
    clearTimeout(timer);
    return { ...res, ms: Date.now() - started };
  };
  try {
    if (s.transport === "compat") {
      // 旧版 SSE 端点：GET 建立事件流即视为可达（POST initialize 会 405）
      const res = await fetch(s.url, {
        method: "GET",
        headers: { accept: "text/event-stream", ...(s.headers ?? {}) },
        signal: controller.signal,
      });
      return done({ ok: res.ok, detail: `HTTP ${res.status} (SSE)` });
    }
    const res = await fetch(s.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(s.headers ?? {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: 1, clientCapabilities: {} },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) return { ok: true, detail: `HTTP ${res.status}`, ms: Date.now() - started };
    return { ok: false, detail: `HTTP ${res.status}`, ms: Date.now() - started };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      detail: err instanceof Error && err.name === "AbortError" ? "超时" : String(err).slice(0, 200),
      ms: Date.now() - started,
    };
  }
}

export function probeMcpServer(s: McpServer): Promise<ProbeResult> {
  return s.type === "stdio" ? probeStdio(s) : probeRemote(s);
}
