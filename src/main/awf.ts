import fs from "node:fs";
import path from "node:path";
import type { AwfSettings } from "../shared/settings";
import {
  buildOfflineDomainCatalog,
  domainCatalogFromAwfExport,
  type DomainCatalogCache,
} from "../shared/domain-catalog";
import {
  mergeCatalog,
  normalizeCatalogExport,
  type WorkflowCatalogSnapshot,
} from "../shared/workflow-catalog";
import {
  authorFromAwfPayload,
  stampImportProvenance,
  type ProvenanceAuthor,
  type ProvenanceKind,
} from "../shared/workflow-provenance";
import {
  ensureDomainCatalogCache,
  loadDomainCatalogCache,
  saveDomainCatalogCache,
} from "./domain-catalog-cache";
import {
  ensureMergedCatalog,
  loadCatalogLocal,
  saveCatalogCache,
} from "./workflow-catalog-cache";
import { resolveFetch } from "./network-proxy";
import { writeGlobalWorkflow } from "./workflow-global-store";
import { isSafeWorkflowStem } from "../shared/workflow-scope";

/**
 * AWF 平台主进程代理：
 * - 渲染端（无 Node / 受 CORS 限制）不能直连本地 API，统一经主进程 fetch。
 * - 安全：baseUrl 仅 http(s)（settings 已校验）；path 白名单 /api/ 前缀，
 *   拒绝 ..、反斜杠、#、scheme 注入 → host 固定为 settings 的本地平台地址（防 SSRF）。
 */

export interface AwfProxyResult {
  ok: boolean;
  status?: number;
  json?: unknown;
  error?: string;
}

const METHOD_WHITELIST = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const PATH_MAX = 1000;
const TIMEOUT_MS = 15000;

/** 校验并规范化代理路径；非法返回 null。 */
export function validateAwfPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  if (raw.length > PATH_MAX) return null;
  if (!raw.startsWith("/api/")) return null;
  if (raw.includes("..") || raw.includes("\\") || raw.includes("#") || raw.includes("\0")) return null;
  // 拒绝 scheme 注入（如 /api/foo:bar@evil 或 //host）
  if (raw.startsWith("/api//")) return null;
  if (/^\/api\/[a-z]+:/i.test(raw)) return null;
  return raw;
}

function parseJsonSafe(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** 代理一次 AWF API 请求（JSON）。 */
export async function awfRequest(
  cfg: AwfSettings,
  rawPath: unknown,
  opts: {
    method?: unknown;
    body?: unknown;
    bearer?: string;
    timeoutMs?: number;
    /** 测试注入；缺省按 cfg.useProxy + 全局 networkProxy 解析 */
    fetchImpl?: typeof fetch;
  } = {},
): Promise<AwfProxyResult> {
  const p = validateAwfPath(rawPath);
  if (!p) return { ok: false, error: "非法请求路径（仅允许 /api/ 前缀）" };
  const method = typeof opts.method === "string" ? opts.method.toUpperCase() : "GET";
  if (!METHOD_WHITELIST.has(method)) return { ok: false, error: `不支持的方法: ${method}` };

  let baseUrl: string;
  try {
    const u = new URL(cfg.baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return { ok: false, error: "baseUrl 仅允许 http/https" };
    }
    baseUrl = u.toString().replace(/\/+$/, "");
  } catch {
    return { ok: false, error: "baseUrl 非法" };
  }

  const timeoutMs =
    typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 && opts.timeoutMs <= 60_000
      ? opts.timeoutMs
      : TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = resolveFetch({ useProxy: cfg.useProxy === true, fetchImpl: opts.fetchImpl });
  try {
    const headers: Record<string, string> = { accept: "application/json" };
    const bearer = typeof opts.bearer === "string" && opts.bearer.trim() ? opts.bearer.trim() : cfg.token;
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    const init: RequestInit = { method, headers, signal: controller.signal };
    if (opts.body !== undefined && method !== "GET") {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    const res = await fetchImpl(baseUrl + p, init);
    clearTimeout(timer);
    const text = await res.text();
    const json = text ? parseJsonSafe(text) : undefined;
    if (res.ok) return { ok: true, status: res.status, json };
    const detail =
      typeof json === "object" && json !== null && "detail" in json
        ? String((json as { detail: unknown }).detail)
        : text.slice(0, 300);
    return { ok: false, status: res.status, json, error: detail || `HTTP ${res.status}` };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      error: err instanceof Error && err.name === "AbortError" ? "请求超时" : String(err).slice(0, 300),
    };
  }
}

const PROBE_METHODS = new Set(["POST", "GET", "PUT", "PATCH", "HEAD"]);
const PROBE_TIMEOUT_MS = 8000;

/** 提交能力市场实现前探测 HTTP Endpoint 连通性（主进程直连，避开渲染端 CORS）。 */
export async function awfProbeCapabilityEndpoint(
  cfg: Pick<AwfSettings, "useProxy">,
  args: { url?: unknown; method?: unknown; authToken?: unknown; body?: unknown },
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status?: number; latencyMs?: number; error?: string }> {
  const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
  if (!rawUrl || rawUrl.length > 2000) return { ok: false, error: "无效的 URL" };
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "无效的 URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "不允许的协议" };
  }
  const method = typeof args.method === "string" && args.method.trim()
    ? args.method.trim().toUpperCase()
    : "POST";
  if (!PROBE_METHODS.has(method)) {
    return { ok: false, error: `不支持的方法: ${method}` };
  }

  const timeoutMs =
    typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 && opts.timeoutMs <= 30_000
      ? opts.timeoutMs
      : PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = resolveFetch({ useProxy: cfg.useProxy === true, fetchImpl: opts.fetchImpl });
  const startedAt = Date.now();
  try {
    const headers: Record<string, string> = { accept: "application/json" };
    const authToken = typeof args.authToken === "string" ? args.authToken.trim() : "";
    if (authToken) headers.authorization = `Bearer ${authToken}`;
    const init: RequestInit = { method, headers, signal: controller.signal };
    if (method !== "GET" && method !== "HEAD") {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(args.body !== undefined && args.body !== null ? args.body : { probe: true });
    }
    const res = await fetchImpl(parsed.toString(), init);
    clearTimeout(timer);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (res.ok) return { ok: true, status: res.status, latencyMs };
    return { ok: false, status: res.status, latencyMs, error: `HTTP ${res.status}` };
  } catch (err) {
    clearTimeout(timer);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    return {
      ok: false,
      latencyMs,
      error: err instanceof Error && err.name === "AbortError" ? "请求超时" : String(err).slice(0, 200),
    };
  }
}

const TEMPLATE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const NUMERIC_ID_RE = /^\d{1,12}$/;
const YAML_MAX = 2 * 1024 * 1024;

export type AwfImportKind = "template" | "catalog" | "share";

function yamlFromDetail(json: unknown): { yaml: string; title?: string } | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const j = json as Record<string, unknown>;
  const yaml = typeof j.yaml_text === "string" ? j.yaml_text : "";
  if (!yaml.trim()) return null;
  const title =
    typeof j.title === "string"
      ? j.title
      : typeof j.workflow_title === "string"
        ? j.workflow_title
        : undefined;
  return { yaml, title };
}

function mergeAuthorHint(fromPayload: ProvenanceAuthor, hint?: ProvenanceAuthor): ProvenanceAuthor {
  return {
    email: hint?.email || fromPayload.email,
    name: hint?.name || fromPayload.name,
    userId: hint?.userId ?? fromPayload.userId,
  };
}

function prepareImportedYaml(
  fileStem: string,
  yaml: string,
  opts?: {
    title?: string;
    provenance?: { kind: ProvenanceKind; id: string; author?: ProvenanceAuthor };
  },
): { ok: true; stem: string; body: string; title?: string } | { ok: false; error: string } {
  if (yaml.length > YAML_MAX) return { ok: false, error: "模板 YAML 超过 2MB" };
  if (yaml.includes("\0")) return { ok: false, error: "模板 YAML 非法字符" };
  if (!/workflow-wise|workflow_id|\bsteps\s*:/.test(yaml)) {
    return { ok: false, error: "模板内容不像 workflow DSL" };
  }
  let body = yaml;
  if (opts?.provenance) {
    body = stampImportProvenance(body, opts.provenance).yaml;
  }
  let stem = fileStem.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "imported";
  if (!/^[A-Za-z0-9]/.test(stem)) stem = `wf-${stem}`.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64);
  return { ok: true, stem, body, title: opts?.title };
}

function writeImportedYaml(
  projectCwd: string,
  fileStem: string,
  yaml: string,
  opts?: {
    title?: string;
    provenance?: { kind: ProvenanceKind; id: string; author?: ProvenanceAuthor };
  },
): { ok: true; file: string; title?: string } | { ok: false; error: string } {
  const prepared = prepareImportedYaml(fileStem, yaml, opts);
  if (!prepared.ok) return prepared;
  try {
    const dir = path.join(projectCwd, ".vca", "workflows");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${prepared.stem}.yaml`);
    fs.writeFileSync(file, prepared.body);
    return { ok: true, file, title: prepared.title };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function projectCwdOrError(projectCwd: unknown): { ok: true; cwd: string } | { ok: false; error: string } {
  if (typeof projectCwd !== "string" || !projectCwd) return { ok: false, error: "缺少项目目录" };
  try {
    const st = fs.statSync(projectCwd);
    if (!st.isDirectory()) return { ok: false, error: `不是目录: ${projectCwd}` };
  } catch {
    return { ok: false, error: `目录不存在: ${projectCwd}` };
  }
  return { ok: true, cwd: projectCwd };
}

/**
 * 公开资源导入本地 .vca/workflows（免登录）：内置模板 / 公开目录 / 社区分享。
 * 社区/目录导入时写入 metadata.provenance.imported_from（含作者标记）。
 */
export async function importPublicToProject(
  cfg: AwfSettings,
  args: {
    kind?: AwfImportKind;
    id: unknown;
    projectCwd: unknown;
    /** 渲染端列表已知作者时可透传，补全详情缺字段 */
    authorHint?: ProvenanceAuthor;
  },
): Promise<{ ok: true; file: string; title?: string } | { ok: false; error: string }> {
  const dir = projectCwdOrError(args.projectCwd);
  if (!dir.ok) return dir;
  const kind: AwfImportKind = args.kind === "catalog" || args.kind === "share" ? args.kind : "template";
  const rawId = typeof args.id === "string" || typeof args.id === "number" ? String(args.id) : "";
  const hint = args.authorHint;
  if (kind === "template") {
    if (!TEMPLATE_ID_RE.test(rawId)) return { ok: false, error: "非法模板 id" };
    const detail = await awfRequest(cfg, `/api/templates/${rawId}`);
    if (!detail.ok) return { ok: false, error: `拉取模板失败: ${detail.error ?? detail.status}` };
    const parsed = yamlFromDetail(detail.json);
    if (!parsed) return { ok: false, error: "模板不含 yaml_text" };
    return writeImportedYaml(dir.cwd, rawId, parsed.yaml, {
      title: parsed.title,
      provenance: {
        kind: "template",
        id: rawId,
        author: mergeAuthorHint(authorFromAwfPayload(detail.json), hint),
      },
    });
  }
  if (!NUMERIC_ID_RE.test(rawId)) return { ok: false, error: "非法公开工作流 id" };
  if (kind === "catalog") {
    const detail = await awfRequest(cfg, `/api/catalog/${rawId}`);
    if (!detail.ok) return { ok: false, error: `拉取公开工作流失败: ${detail.error ?? detail.status}` };
    const parsed = yamlFromDetail(detail.json);
    if (!parsed) return { ok: false, error: "公开工作流不含 yaml_text" };
    return writeImportedYaml(dir.cwd, `catalog-${rawId}`, parsed.yaml, {
      title: parsed.title,
      provenance: {
        kind: "catalog",
        id: rawId,
        author: mergeAuthorHint(authorFromAwfPayload(detail.json), hint),
      },
    });
  }
  const share = await awfRequest(cfg, `/api/community/shares/${rawId}`);
  if (!share.ok) return { ok: false, error: `拉取社区分享失败: ${share.error ?? share.status}` };
  const shareAuthor = mergeAuthorHint(authorFromAwfPayload(share.json), hint);
  const fromShare = yamlFromDetail(share.json);
  if (fromShare) {
    return writeImportedYaml(dir.cwd, `share-${rawId}`, fromShare.yaml, {
      title: fromShare.title,
      provenance: { kind: "share", id: rawId, author: shareAuthor },
    });
  }
  const wfId =
    typeof share.json === "object" && share.json !== null && "workflow_id" in share.json
      ? String((share.json as { workflow_id: unknown }).workflow_id)
      : "";
  if (!NUMERIC_ID_RE.test(wfId)) return { ok: false, error: "分享未关联公开工作流" };
  const detail = await awfRequest(cfg, `/api/catalog/${wfId}`);
  if (!detail.ok) return { ok: false, error: `该分享需登录后才能获取更多（或工作流未公开）: ${detail.error ?? detail.status}` };
  const parsed = yamlFromDetail(detail.json);
  if (!parsed) return { ok: false, error: "关联工作流不含 yaml_text" };
  // 分享详情已有作者；catalog 回退时仍用分享作者标记「来自社区某用户」
  return writeImportedYaml(dir.cwd, `share-${rawId}`, parsed.yaml, {
    title: parsed.title,
    provenance: { kind: "share", id: rawId, author: shareAuthor },
  });
}

/**
 * 拉取模板详情并把 yaml_text 落盘到项目 .vca/workflows/<id>.yaml。
 * 项目目录必须真实存在（主进程校验，渲染端不可写任意路径）。
 */
export async function importTemplateToProject(
  cfg: AwfSettings,
  templateId: unknown,
  projectCwd: unknown,
): Promise<{ ok: true; file: string; title?: string } | { ok: false; error: string }> {
  return importPublicToProject(cfg, { kind: "template", id: templateId, projectCwd });
}

/**
 * 公开模板写入全局库 userData/workflow-global/。
 * 名字经 prepareImportedYaml 收成安全 stem，再由 writeGlobalWorkflow 做 realpath 包含性校验。
 */
export async function importPublicToGlobal(
  cfg: AwfSettings,
  userData: string,
  args: {
    kind?: AwfImportKind;
    id: unknown;
    authorHint?: ProvenanceAuthor;
  },
): Promise<{ ok: true; name: string; file: string; title?: string } | { ok: false; error: string }> {
  const kind: AwfImportKind = args.kind === "catalog" || args.kind === "share" ? args.kind : "template";
  const rawId = typeof args.id === "string" || typeof args.id === "number" ? String(args.id) : "";
  const hint = args.authorHint;
  let stem: string;
  let parsed: { yaml: string; title?: string } | null;
  let provenance: { kind: ProvenanceKind; id: string; author?: ProvenanceAuthor } | undefined;
  if (kind === "template") {
    if (!TEMPLATE_ID_RE.test(rawId)) return { ok: false, error: "非法模板 id" };
    const detail = await awfRequest(cfg, `/api/templates/${rawId}`);
    if (!detail.ok) return { ok: false, error: `拉取模板失败: ${detail.error ?? detail.status}` };
    parsed = yamlFromDetail(detail.json);
    if (!parsed) return { ok: false, error: "模板不含 yaml_text" };
    stem = rawId;
    provenance = {
      kind: "template",
      id: rawId,
      author: mergeAuthorHint(authorFromAwfPayload(detail.json), hint),
    };
  } else if (!NUMERIC_ID_RE.test(rawId)) {
    return { ok: false, error: "非法公开工作流 id" };
  } else if (kind === "catalog") {
    const detail = await awfRequest(cfg, `/api/catalog/${rawId}`);
    if (!detail.ok) return { ok: false, error: `拉取公开工作流失败: ${detail.error ?? detail.status}` };
    parsed = yamlFromDetail(detail.json);
    if (!parsed) return { ok: false, error: "公开工作流不含 yaml_text" };
    stem = `catalog-${rawId}`;
    provenance = {
      kind: "catalog",
      id: rawId,
      author: mergeAuthorHint(authorFromAwfPayload(detail.json), hint),
    };
  } else {
    const share = await awfRequest(cfg, `/api/community/shares/${rawId}`);
    if (!share.ok) return { ok: false, error: `拉取社区分享失败: ${share.error ?? share.status}` };
    const shareAuthor = mergeAuthorHint(authorFromAwfPayload(share.json), hint);
    parsed = yamlFromDetail(share.json);
    stem = `share-${rawId}`;
    provenance = { kind: "share", id: rawId, author: shareAuthor };
    if (!parsed) {
      const wfId =
        typeof share.json === "object" && share.json !== null && "workflow_id" in share.json
          ? String((share.json as { workflow_id: unknown }).workflow_id)
          : "";
      if (!NUMERIC_ID_RE.test(wfId)) return { ok: false, error: "分享未关联公开工作流" };
      const detail = await awfRequest(cfg, `/api/catalog/${wfId}`);
      if (!detail.ok) {
        return { ok: false, error: `该分享需登录后才能获取更多（或工作流未公开）: ${detail.error ?? detail.status}` };
      }
      parsed = yamlFromDetail(detail.json);
      if (!parsed) return { ok: false, error: "关联工作流不含 yaml_text" };
    }
  }
  const prepared = prepareImportedYaml(stem, parsed.yaml, { title: parsed.title, provenance });
  if (!prepared.ok) return prepared;
  if (!isSafeWorkflowStem(prepared.stem)) return { ok: false, error: "非法工作流名称" };
  try {
    const file = writeGlobalWorkflow(userData, prepared.stem, prepared.body);
    return { ok: true, name: prepared.stem, file, title: prepared.title };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function tokenFingerprint(token: string): string {
  if (token.length <= 12) return "••••";
  return `${token.slice(0, 8)}…${token.slice(-4)}`;
}

/** 从登录/注册响应取出 access（及可选 refresh）。兼容 `access_token` 与 `token`。 */
export function tokenFromAuthPayload(json: unknown): { access: string; refresh?: string } | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const r = json as Record<string, unknown>;
  const access =
    typeof r.access_token === "string" && r.access_token
      ? r.access_token
      : typeof r.token === "string" && r.token
        ? r.token
        : "";
  if (!access) return null;
  const refresh = typeof r.refresh_token === "string" && r.refresh_token ? r.refresh_token : undefined;
  return refresh ? { access, refresh } : { access };
}

/** 从登录/注册/me 响应取出数字 userId（兼容 user.id / user_id / userId / id）。 */
export function userIdFromAuthPayload(json: unknown): number | undefined {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined;
  const r = json as Record<string, unknown>;
  const userObj =
    typeof r.user === "object" && r.user !== null && !Array.isArray(r.user)
      ? (r.user as Record<string, unknown>)
      : null;
  for (const raw of [userObj?.id, r.user_id, r.userId, r.id]) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return Math.floor(raw);
    }
  }
  return undefined;
}

export function normalizeAwfEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !email.includes("@")) return null;
  return email;
}

export interface AwfAuthMeta {
  email: string;
  userId?: number;
  displayName?: string;
  refreshToken?: string;
}

export function awfAuthMetaPath(userData: string): string {
  return path.join(userData, "awf-auth.json");
}

export function readAwfAuthMeta(userData: string): AwfAuthMeta | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(awfAuthMetaPath(userData), "utf8")) as Partial<AwfAuthMeta>;
    if (typeof parsed.email === "string" && parsed.email) {
      const userId =
        typeof parsed.userId === "number" && Number.isFinite(parsed.userId) && parsed.userId > 0
          ? Math.floor(parsed.userId)
          : undefined;
      return {
        email: parsed.email,
        ...(userId !== undefined ? { userId } : {}),
        ...(typeof parsed.displayName === "string" && parsed.displayName ? { displayName: parsed.displayName } : {}),
        ...(typeof parsed.refreshToken === "string" && parsed.refreshToken ? { refreshToken: parsed.refreshToken } : {}),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function writeAwfAuthMeta(userData: string, meta: AwfAuthMeta): void {
  const file = awfAuthMetaPath(userData);
  fs.writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function clearAwfAuthMeta(userData: string): void {
  try {
    fs.rmSync(awfAuthMetaPath(userData), { force: true });
  } catch {
    /* ignore */
  }
}

export async function awfAccountCredential(
  cfg: AwfSettings,
  args: {
    path: "/api/auth/login" | "/api/auth/register";
    email: string;
    password: string;
    displayName?: string;
  },
): Promise<{ ok: true; access: string; refresh?: string; userId?: number } | { ok: false; error: string }> {
  const body: Record<string, string> = { email: args.email, password: args.password };
  if (args.path === "/api/auth/register" && args.displayName) body.display_name = args.displayName;
  // 登录/注册不带旧 Bearer，避免过期令牌干扰
  const r = await awfRequest({ ...cfg, token: undefined }, args.path, { method: "POST", body });
  if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status ?? "?"}` };
  const pair = tokenFromAuthPayload(r.json);
  if (!pair) return { ok: false, error: "平台鉴权响应不含 access_token" };
  const userId = userIdFromAuthPayload(r.json);
  return { ok: true, ...pair, ...(userId !== undefined ? { userId } : {}) };
}

/** GET /api/auth/me：提取当前用户 userId / email / displayName。 */
export async function awfFetchMe(
  cfg: AwfSettings,
  requester: typeof awfRequest = awfRequest,
): Promise<{ userId?: number; email?: string; displayName?: string } | null> {
  if (!cfg.token) return null;
  const r = await requester(cfg, "/api/auth/me");
  if (!r.ok || typeof r.json !== "object" || r.json === null || Array.isArray(r.json)) return null;
  const raw = r.json as Record<string, unknown>;
  const userObj =
    typeof raw.user === "object" && raw.user !== null && !Array.isArray(raw.user)
      ? (raw.user as Record<string, unknown>)
      : raw;
  const userId = userIdFromAuthPayload(r.json);
  const email = typeof userObj.email === "string" && userObj.email ? userObj.email : undefined;
  const displayName =
    typeof userObj.display_name === "string" && userObj.display_name
      ? userObj.display_name
      : typeof userObj.displayName === "string" && userObj.displayName
        ? userObj.displayName
        : undefined;
  return {
    ...(userId !== undefined ? { userId } : {}),
    ...(email ? { email } : {}),
    ...(displayName ? { displayName } : {}),
  };
}

/** 平台用户鉴权失败（access 过期/无效等）。不含单纯的「未登录」（无 Bearer）。 */
export function isAwfAuthFailure(status?: number, error?: string): boolean {
  if (status === 401 || status === 403) return true;
  if (!error) return false;
  return /无效令牌|invalid\s*token|unauthorized|not\s*authenticated|token.*(expired|invalid)|鉴权失败|未授权|请先登录/i.test(
    error,
  );
}

/** POST /api/auth/refresh；不附带旧 access Bearer。 */
export async function awfRefreshTokens(
  cfg: AwfSettings,
  refreshToken: string,
): Promise<{ ok: true; access: string; refresh?: string } | { ok: false; error: string }> {
  const rt = refreshToken.trim();
  if (!rt) return { ok: false, error: "缺少 refresh_token" };
  const r = await awfRequest(
    { ...cfg, token: undefined },
    "/api/auth/refresh",
    { method: "POST", body: { refresh_token: rt } },
  );
  if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status ?? "?"}` };
  const pair = tokenFromAuthPayload(r.json);
  if (!pair) return { ok: false, error: "平台刷新响应不含 access_token" };
  return { ok: true, ...pair };
}

export interface AwfSessionHooks {
  getSettings: () => AwfSettings;
  setAccessToken: (access: string) => void;
  getRefreshToken: () => string | undefined;
  /** 传入 undefined 表示丢弃本机 refresh（保留 email/displayName）。 */
  setRefreshToken: (refresh: string | undefined) => void;
  clearAccessToken: () => void;
}

/**
 * 带会话的 AWF 请求：遇无效/过期 access 时用 refresh_token 换新并重试一次。
 * 并发 401 共享同一次 refresh，避免打爆 /api/auth/refresh。
 */
const DOMAIN_EXPORT_PATHS = ["/api/domains/export", "/api/capability-catalog"] as const;
const CATALOG_EXPORT_PATHS = ["/api/catalog/export", ...DOMAIN_EXPORT_PATHS] as const;

export type FetchDomainCatalogResult =
  | { ok: true; cache: DomainCatalogCache; source: "awf" }
  | {
      ok: false;
      error: string;
      cache: DomainCatalogCache;
      /** 失败时回落来源：既有缓存或内置种子 */
      source: "cache" | "builtin";
    };

/**
 * 经 awfRequest 拉取 AWF 领域全量快照，归一化后写入
 * userData/awf/domains-cache.json（source: awf）。
 * 失败不抛：回落本地缓存或内置 CAPABILITY_PRESETS/builtin 目录。
 */
export async function fetchDomainCatalog(
  cfg: AwfSettings,
  userData: string,
  opts?: {
    request?: typeof awfRequest;
    nowIso?: string;
  },
): Promise<FetchDomainCatalogResult> {
  const request = opts?.request ?? awfRequest;
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  let lastError = "AWF 领域目录不可用";

  for (const apiPath of DOMAIN_EXPORT_PATHS) {
    const res = await request(cfg, apiPath, { method: "GET" });
    if (!res.ok) {
      lastError = res.error ?? `HTTP ${res.status ?? "?"}`;
      continue;
    }
    const cache = domainCatalogFromAwfExport(res.json, nowIso);
    if (!cache) {
      lastError = "AWF 领域目录响应无法解析";
      continue;
    }
    const saved = saveDomainCatalogCache(userData, cache);
    if (!saved.ok) {
      lastError = saved.error;
      continue;
    }
    return { ok: true, cache, source: "awf" };
  }

  const existing = loadDomainCatalogCache(userData);
  if (existing) {
    return { ok: false, error: lastError, cache: existing, source: "cache" };
  }
  const builtin = ensureDomainCatalogCache(userData, { nowIso });
  // ensure 可能已写过；若仍空则内存内置
  const cache =
    builtin.domains.length > 0 ? builtin : buildOfflineDomainCatalog({ nowIso });
  return { ok: false, error: lastError, cache, source: "builtin" };
}

export type FetchWorkflowCatalogResult =
  | { ok: true; catalog: WorkflowCatalogSnapshot; source: "awf" }
  | {
      ok: false;
      error: string;
      catalog: WorkflowCatalogSnapshot;
      source: "cache" | "builtin" | "merged";
    };

/**
 * 拉取 AWF /api/catalog/export（失败回落 domains export → 本地合并目录）。
 */
export async function fetchWorkflowCatalog(
  cfg: AwfSettings,
  userData: string,
  opts?: {
    request?: typeof awfRequest;
    nowIso?: string;
  },
): Promise<FetchWorkflowCatalogResult> {
  const request = opts?.request ?? awfRequest;
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  let lastError = "AWF 目录不可用";

  for (const apiPath of CATALOG_EXPORT_PATHS) {
    const res = await request(cfg, apiPath, { method: "GET" });
    if (!res.ok) {
      lastError = res.error ?? `HTTP ${res.status ?? "?"}`;
      continue;
    }
    const snap = normalizeCatalogExport(res.json, nowIso);
    if (!snap) {
      lastError = "AWF 目录响应无法解析";
      continue;
    }
    const saved = saveCatalogCache(userData, { ...snap, source: "awf" });
    if (!saved.ok) {
      lastError = saved.error;
      continue;
    }
    const local = loadCatalogLocal(userData);
    return {
      ok: true,
      catalog: mergeCatalog({ ...snap, source: "awf" }, local, nowIso),
      source: "awf",
    };
  }

  const merged = ensureMergedCatalog(userData);
  return {
    ok: false,
    error: lastError,
    catalog: merged,
    source: merged.source === "merged" ? "merged" : merged.source === "awf" ? "cache" : "builtin",
  };
}

export function createAwfAuthedRequester(hooks: AwfSessionHooks): typeof awfRequest {
  let refreshGate: Promise<boolean> | null = null;

  const tryRefresh = (): Promise<boolean> => {
    if (!refreshGate) {
      refreshGate = (async () => {
        const rt = hooks.getRefreshToken();
        if (!rt) {
          hooks.clearAccessToken();
          return false;
        }
        const refreshed = await awfRefreshTokens(hooks.getSettings(), rt);
        if (!refreshed.ok) {
          hooks.clearAccessToken();
          hooks.setRefreshToken(undefined);
          return false;
        }
        hooks.setAccessToken(refreshed.access);
        if (refreshed.refresh) hooks.setRefreshToken(refreshed.refresh);
        return true;
      })().finally(() => {
        refreshGate = null;
      });
    }
    return refreshGate;
  };

  return async (cfg, rawPath, opts = {}) => {
    // 调用方传入的 cfg 可能过期；以 hooks 中的当前设置为准（refresh 后已更新）
    void cfg;
    const first = await awfRequest(hooks.getSettings(), rawPath, opts);
    if (first.ok || !isAwfAuthFailure(first.status, first.error)) return first;
    const p = validateAwfPath(rawPath);
    if (!p || p.startsWith("/api/auth/")) return first;
    // 无 access 却报鉴权失败 → 无需 refresh（如社区 feed「未登录」）
    if (!hooks.getSettings().token?.trim()) return first;
    const ok = await tryRefresh();
    if (!ok) return first;
    return awfRequest(hooks.getSettings(), rawPath, opts);
  };
}
