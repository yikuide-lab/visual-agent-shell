/**
 * `vas-resource/v1` 线格式的解析与签名姿态 —— 纯逻辑层，无 IO、无 crypto。
 * 协议用途：让一台机器（或一个 peer）**声明**它现在能提供哪些资源，
 * 供别人的工作流去发现。**它不是授权协议** —— 清单里的任何一条，
 * 没有 effective grant 都不可调用（判定在 `src/shared/resource-grants.ts`）。
 *
 * ## 为什么不寄生 AWF
 *
 * AWF 是商业平台，承担**分发与调度**；发现是本地 peer 的**在途依赖**。
 * 平台离线时本机 peer 互调不该失效，换传输要迁全链。故协议独立定义，
 * AWF 侧只做桥接（工作流里的 `mcp://peer-a/…` 指向一台在途 peer）。
 *
 * ## fail-closed 清单（一律不做「尽力解析」）
 *
 * | 情形 | 行为 |
 * |---|---|
 * | `protocol` 不是 `vas-resource/v1` | 整份清单忽略 |
 * | `expiresAt` 缺失或已过 | 每条都不可见 |
 * | `uri` 非法 / 与 kind·distance 不自洽 | 该条丢弃 |
 * | `tokenRef` 疑似明文密钥 | 该条接口丢弃（不降级成无鉴权） |
 * | 远程 endpoint 非 https | 该条接口丢弃 |
 *
 * 密码学校验在主进程（`src/main/resource-discovery.ts`），复用
 * `src/main/plugin-sign.ts` 的 Ed25519 实现 —— **不另造轮子**。
 *
 */

import {
  parseResourceURI,
  RESOURCE_DISCOVERY_PROTOCOL as PROTOCOL_ID,
  sanitizeResourceDescriptor,
  sanitizeResourceManifest,
  sanitizeResourceSelector,
  type ResourceDescriptor,
  type ResourceSelector,
} from "./resource-registry";

// 协议标识在 registry 定义（那里是 URI 体系的地基），这里 re-export 一份，
// 免得「协议相关的一切」散在两个模块、调用方各处 import。
export { PROTOCOL_ID as RESOURCE_DISCOVERY_PROTOCOL };

/** 本协议的三个端点路径。服务端与客户端共用，避免两处各写一份字符串。 */
export const RESOURCE_DISCOVERY_PATHS = {
  manifest: "/.well-known/vas-resource/v1/manifest",
  discover: "/.well-known/vas-resource/v1/discover",
  invoke: "/.well-known/vas-resource/v1/invoke",
} as const;

/** 清单体积上限（解码后 UTF-8 字节）。防畸形对端把内存打爆。 */
export const RESOURCE_MANIFEST_MAX_BYTES = 1024 * 1024;

/** 无签名时的信任结论（仅 loopback 可接受，见 `manifestSignatureRequired`）。 */
export type ResourceSignatureStatus =
  | "unsigned"
  | "verified"
  | "invalid"
  | "unverified"
  /** 清单自带签名，但调用方没提供信任根 —— 无法判定，不能当「已验证」 */
  | "no-trust-roots";

export interface ResourceManifestNode {
  id: string;
  name?: string;
  version?: string;
  vendor?: string;
  trustDomain?: string;
}

export interface ResourceManifest {
  protocol: typeof PROTOCOL_ID;
  node: ResourceManifestNode;
  generatedAt: string;
  /** 缺省 = 不可见（fail-closed），不是「永久有效」。 */
  expiresAt?: string;
  resources: ResourceDescriptor[];
  signature?: ResourceManifestSignature;
}

export interface ResourceManifestSignature {
  alg: "ed25519";
  keyId?: string;
  value: string;
  signedOver: string;
}

/** 协议级错误码。与 `McpErrorCode` 同一套词汇，便于调用方一处分支。 */
export type ResourceProtocolErrorCode =
  | "unauthorized"
  | "not-found"
  | "denied"
  | "expired"
  | "protocol"
  | "internal";

export interface ResourceProtocolError {
  code: ResourceProtocolErrorCode;
  message: string;
  detail?: string;
}

/** 清单解析结论 —— 失败时 `manifest` 为 null，`reason` 说明为何整份作废。 */
export type ResourceManifestParse =
  | { ok: true; manifest: ResourceManifest }
  | { ok: false; reason: string };

const NODE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SIGNED_OVER_RE = /^sha256:[a-f0-9]{64}$/;

/**
 * 解析一份 manifest 响应体。
 *
 * 只做**结构**判定；验签与 TTL 在其后（`isManifestExpired` / 主进程 crypto）。
 * 未知 `protocol` 整份拒绝 —— 宁可「什么都没发现」，也不要按 v1 猜 v2 的字段。
 */
export function parseResourceManifest(raw: unknown): ResourceManifestParse {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: "manifest-not-object" };
  }
  const o = raw as Record<string, unknown>;

  if (o.protocol !== PROTOCOL_ID) {
    return { ok: false, reason: "unknown-protocol" };
  }

  const node = parseNode(o.node);
  if (!node) return { ok: false, reason: "node-invalid" };

  if (typeof o.generatedAt !== "string" || !o.generatedAt) {
    return { ok: false, reason: "generatedAt-invalid" };
  }

  const signature = parseSignature(o.signature);
  if (o.signature !== undefined && !signature) {
    return { ok: false, reason: "signature-malformed" };
  }

  return {
    ok: true,
    manifest: {
      protocol: PROTOCOL_ID,
      node,
      generatedAt: o.generatedAt,
      ...(typeof o.expiresAt === "string" && o.expiresAt ? { expiresAt: o.expiresAt } : {}),
      resources: sanitizeResourceManifest(o.resources),
      ...(signature ? { signature } : {}),
    },
  };
}

function parseNode(raw: unknown): ResourceManifestNode | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !NODE_ID_RE.test(o.id)) return null;
  const node: ResourceManifestNode = { id: o.id };
  for (const key of ["name", "version", "vendor", "trustDomain"] as const) {
    const v = o[key];
    if (typeof v === "string" && v.trim()) node[key] = v.trim().slice(0, 120);
  }
  return node;
}

function parseSignature(raw: unknown): ResourceManifestSignature | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.alg !== "ed25519") return null;
  if (typeof o.value !== "string" || !o.value || o.value.length > 128) return null;
  if (typeof o.signedOver !== "string" || !SIGNED_OVER_RE.test(o.signedOver)) return null;
  return {
    alg: "ed25519",
    value: o.value,
    signedOver: o.signedOver,
    ...(typeof o.keyId === "string" && o.keyId.trim() ? { keyId: o.keyId.trim().slice(0, 120) } : {}),
  };
}

/**
 * TTL 判定：**缺省 `expiresAt` 视为已过期**。
 *
 * 这是刻意的 fail-closed —— 清单没写有效期，客户端就无法判断它有多旧，
 * 按「可能永远有效」处理等于让一份陈旧清单长期可用。
 */
export function isManifestExpired(manifest: ResourceManifest, now: number): boolean {
  if (!manifest.expiresAt) return true;
  const ts = Date.parse(manifest.expiresAt);
  if (Number.isNaN(ts)) return true;
  return ts <= now;
}

/** 剩余 TTL 毫秒；已过期或非法返回 0。 */
export function manifestTtlMs(manifest: ResourceManifest, now: number): number {
  if (!manifest.expiresAt) return 0;
  const ts = Date.parse(manifest.expiresAt);
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, ts - now);
}

/** 该 peer 是否必须验签：非 loopback 的一律必须。 */
export function manifestSignatureRequired(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    // URL.hostname 对 IPv6 保留方括号（"[::1]"），先剥掉再判 loopback。
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "127.0.0.1" || host === "::1" || host === "localhost") return false;
    // 非 loopback 一律必须验签（含 http）—— 没走 TLS 只会让「要不要验签」更难取舍。
    return true;
  } catch {
    // URL 解析不了 = 不信任，走最严的一档。
    return true;
  }
}

/** 验签结论的 UI 标签（中文 i18n 源键）。 */
export function resourceSignatureLabel(status: ResourceSignatureStatus): string {
  switch (status) {
    case "unsigned":
      return "未签名";
    case "verified":
      return "已验证签名";
    case "invalid":
      return "签名无效";
    case "unverified":
      return "签名未校验";
    case "no-trust-roots":
      return "未配置信任根";
    default:
      return "未签名";
  }
}

/* ------------------------------------------------------------------ *
 * discover / invoke 请求响应
 * ------------------------------------------------------------------ */

export interface ResourceDiscoverRequest {
  select: ResourceSelector;
}

export interface ResourceDiscoverResponse {
  resources: ResourceDescriptor[];
  truncated?: boolean;
}

/** 解析 `POST .../discover` 请求体。非法 → null（服务端回 protocol 错）。 */
export function parseDiscoverRequest(raw: unknown): ResourceDiscoverRequest | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.select === undefined || o.select === null) return { select: {} };
  const select = sanitizeResourceSelector(o.select);
  return select ? { select } : null;
}

/** 解析 `POST .../discover` 响应体。 */
export function parseDiscoverResponse(raw: unknown): ResourceDiscoverResponse | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.resources)) return null;
  return {
    resources: sanitizeResourceManifest(o.resources),
    ...(o.truncated === true ? { truncated: true } : {}),
  };
}

export interface ResourceInvokeRequest {
  resource: string;
  operation: string;
  args?: Record<string, unknown>;
  timeoutMs?: number;
}

/** 解析 `POST .../invoke` 请求体；resource 非法 → null。 */
export function parseInvokeRequest(raw: unknown): ResourceInvokeRequest | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.resource !== "string" || !parseResourceURI(o.resource)) return null;
  if (typeof o.operation !== "string" || !o.operation.trim()) return null;
  return {
    resource: o.resource,
    operation: o.operation.trim().slice(0, 120),
    ...(o.args && typeof o.args === "object" && !Array.isArray(o.args)
      ? { args: o.args as Record<string, unknown> }
      : {}),
    ...(typeof o.timeoutMs === "number" && o.timeoutMs > 0
      ? { timeoutMs: Math.min(Math.floor(o.timeoutMs), 600_000) }
      : {}),
  };
}

/** 解析协议错误响应体（服务端 4xx/5xx 时）。 */
export function parseErrorResponse(raw: unknown): ResourceProtocolError | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const CODES: ResourceProtocolErrorCode[] = ["unauthorized", "not-found", "denied", "expired", "protocol", "internal"];
  if (typeof o.code !== "string" || !(CODES as string[]).includes(o.code)) return null;
  if (typeof o.message !== "string" || !o.message) return null;
  return {
    code: o.code as ResourceProtocolErrorCode,
    message: o.message.slice(0, 500),
    ...(typeof o.detail === "string" ? { detail: o.detail.slice(0, 2000) } : {}),
  };
}

/**
 * 序列化待签名的清单载荷：**剔除 `signature` 后**的规范 JSON。
 *
 * 签名双方必须调用**同一个**函数（`src/main/resource-discovery.ts` 验签、
 * `src/main/control-plane-http.ts` 签发）—— 任何一边自己拼 key 顺序，
 * 验签就会随机失败，且极难定位。
 *
 * canonicalize 规则：递归排序对象键、剔除 `undefined`、数组保序。
 * 与 JSON.stringify 的差别**仅在键序**，字节内容一致。
 */
export function canonicalizeManifestPayload(manifest: Omit<ResourceManifest, "signature">): string {
  return JSON.stringify(sortKeys(manifest));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) {
      const v = src[key];
      if (v === undefined) continue;
      out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/** 供 schema 契约测试使用的最小合法 manifest 样例（源码生成，避免 fixture 与实现漂移）。 */
export function sampleManifest(nodeId = "peer-a"): ResourceManifest {
  return {
    protocol: PROTOCOL_ID,
    node: { id: nodeId, name: "test-peer", version: "0.1.0" },
    generatedAt: "2026-10-16T00:00:00.000Z",
    expiresAt: "2026-10-16T00:05:00.000Z",
    resources: [
      sanitizeResourceDescriptor({
        uri: `mcp://${nodeId}/postgres`,
        kind: "mcp",
        distance: "remote",
        title: "Postgres 只读",
        interfaces: [{ protocol: "mcp", transport: "v2", endpoint: `https://${nodeId}.example/mcp`, auth: { type: "bearer", tokenRef: `${nodeId}:pg` } }],
        operations: [{ name: "query", risk: "read" }],
        labels: { domain: "analysis" },
        limits: { timeoutMs: 30_000, maxConcurrency: 2 },
        requires: ["signed"],
      })!,
    ],
  };
}