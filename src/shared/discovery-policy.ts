/**
 * VAS 资源发现策略：本机是否对外暴露 vas-resource/v1，以及按 peer 的 ACL。
 *
 * 与 AWF 节点配置（awf-node.json）分离：AWF 管算力认领；本策略管 P2P 发现面。
 * 默认 fail-closed：不广告、作用域 off、白名单模式且名单为空。
 *
 * ACL 建议态（discovery-acl-suggest）。scope=awf 时随 executor
 * labels 广播 peer id。ASP 向导种子名单。绑定面仍为 ControlPlane loopback。
 */

/** 对外发现作用域。loopback/lan/awf 均可落盘；HTTP 绑定面仍走 ControlPlane loopback。lan 暴露另议。 */
export const DISCOVERY_SCOPES = ["off", "loopback", "lan", "awf"] as const;
export type DiscoveryScope = (typeof DISCOVERY_SCOPES)[number];

export const DISCOVERY_ACL_MODES = ["open", "allowlist", "denylist"] as const;
export type DiscoveryAclMode = (typeof DISCOVERY_ACL_MODES)[number];

/** 对端在请求里声明身份时使用的头（小写；Node IncomingMessage 头键已小写）。 */
export const VAS_PEER_ID_HEADER = "x-vas-peer-id";

/** 名单条目：对端 node id（建议与 deviceId / 对端 manifest.node.id 对齐）。 */
export interface DiscoveryPeerRef {
  id: string;
  /** 可选备注，仅本机展示 */
  note?: string;
}

export interface DiscoveryPolicy {
  /** 总开关：false 时所有发现端点视为未启用（404）。 */
  advertise: boolean;
  scope: DiscoveryScope;
  aclMode: DiscoveryAclMode;
  allowlist: DiscoveryPeerRef[];
  denylist: DiscoveryPeerRef[];
}

export type DiscoveryAccessDenyCode =
  | "disabled"
  | "peer-required"
  | "not-allowlisted"
  | "denylisted";

export type DiscoveryAccessResult =
  | { ok: true }
  | { ok: false; code: DiscoveryAccessDenyCode };

const PEER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_PEERS = 256;
const MAX_NOTE = 120;

export function defaultDiscoveryPolicy(): DiscoveryPolicy {
  return {
    advertise: false,
    scope: "off",
    aclMode: "allowlist",
    allowlist: [],
    denylist: [],
  };
}

/** 规范化 peer id；非法返回 undefined。 */
export function sanitizePeerId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const id = raw.trim();
  if (!PEER_ID_RE.test(id)) return undefined;
  return id;
}

export function sanitizePeerRef(raw: unknown): DiscoveryPeerRef | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const id = sanitizePeerId(o.id);
  if (!id) return undefined;
  const note =
    typeof o.note === "string" ? o.note.trim().slice(0, MAX_NOTE) : undefined;
  return note ? { id, note } : { id };
}

function sanitizePeerList(raw: unknown): DiscoveryPeerRef[] {
  if (!Array.isArray(raw)) return [];
  const out: DiscoveryPeerRef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_PEERS) break;
    const peer = sanitizePeerRef(item);
    if (!peer) continue;
    const key = peer.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(peer);
  }
  return out;
}

export function sanitizeDiscoveryPolicy(raw: unknown): DiscoveryPolicy {
  const base = defaultDiscoveryPolicy();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const o = raw as Record<string, unknown>;
  const scope =
    typeof o.scope === "string" && (DISCOVERY_SCOPES as readonly string[]).includes(o.scope)
      ? (o.scope as DiscoveryScope)
      : base.scope;
  const aclMode =
    typeof o.aclMode === "string" && (DISCOVERY_ACL_MODES as readonly string[]).includes(o.aclMode)
      ? (o.aclMode as DiscoveryAclMode)
      : base.aclMode;
  return {
    advertise: o.advertise === true,
    scope,
    aclMode,
    allowlist: sanitizePeerList(o.allowlist),
    denylist: sanitizePeerList(o.denylist),
  };
}

/** 是否应对外提供发现端点（总开关 × 作用域）。 */
export function isDiscoveryServing(policy: DiscoveryPolicy): boolean {
  return policy.advertise === true && policy.scope !== "off";
}

/**
 * 按 peer 判定是否放行发现请求。fail-closed：
 * - 未启用 → disabled
 * - allowlist/denylist 且缺 peer id → peer-required
 * - allowlist 不在名单 → not-allowlisted
 * - denylist 命中 → denylisted
 */
export function evaluateDiscoveryAccess(
  policy: DiscoveryPolicy,
  peerId: string | null | undefined,
): DiscoveryAccessResult {
  if (!isDiscoveryServing(policy)) return { ok: false, code: "disabled" };
  if (policy.aclMode === "open") return { ok: true };

  const id = typeof peerId === "string" ? peerId.trim() : "";
  if (!id || !PEER_ID_RE.test(id)) return { ok: false, code: "peer-required" };
  const key = id.toLowerCase();

  if (policy.aclMode === "allowlist") {
    return policy.allowlist.some((p) => p.id.toLowerCase() === key)
      ? { ok: true }
      : { ok: false, code: "not-allowlisted" };
  }

  // denylist
  if (policy.denylist.some((p) => p.id.toLowerCase() === key)) {
    return { ok: false, code: "denylisted" };
  }
  return { ok: true };
}

/** 从 HTTP 头提取 peer id（已小写键）。 */
export function peerIdFromHeaders(
  headers: Record<string, string | string[] | undefined> | undefined,
): string | undefined {
  if (!headers) return undefined;
  const raw = headers[VAS_PEER_ID_HEADER] ?? headers["X-VAS-Peer-Id" as keyof typeof headers];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return sanitizePeerId(value);
}

/**
 * 发现客户端出站请求头：accept + 可选本机 peer id + 可选 Bearer。
 * peer id 非法则省略（宁可不带头，也不发伪造串）。
 */
export function buildDiscoveryClientHeaders(opts: {
  localPeerId?: string | null;
  authToken?: string | null;
}): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  const peer = sanitizePeerId(opts.localPeerId ?? undefined);
  if (peer) headers[VAS_PEER_ID_HEADER] = peer;
  const token = typeof opts.authToken === "string" ? opts.authToken.trim() : "";
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}
