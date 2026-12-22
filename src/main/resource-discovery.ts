/**
 * 资源发现客户端 —— 取 manifest、验签、TTL 缓存、selector 查询。
 *
 * ## 复用而非另造
 * Ed25519 全部走 `src/main/plugin-sign.ts` 的
 * `parseEd25519PublicKey` / `verifyEd25519Detached` / `resolveTrustRoots` ——
 * **不写第二套验签**。信任根仍为空起步（`BUILTIN_PLUGIN_TRUST_ROOTS`），
 * 这意味着新装机器在配信任根之前，非 loopback peer 一律 `no-trust-roots`。
 * 这是刻意的：默认不信任任何远端，要信任得显式配置。
 *
 * ## fail-closed（一条都不做「尽力而为」）
 *
 * | 情形 | 结果 |
 * |---|---|
 * | 非 loopback 且非 HTTPS | 拒连 |
 * | 协议未知 / 报文结构坏 | 该 peer 无任何可见资源 |
 * | 签名验不过 | 该 peer 无任何可见资源 |
 * | `expiresAt` 缺失或已过 | 该 peer 无任何可见资源 |
 * | 配了信任根但一条都没验过 | `invalid`，不可见 |
 * | 有签名但没配信任根 | `no-trust-roots` —— **不是** `verified` |
 *
 * 密钥**只在本机解析**：manifest 里的 `auth.tokenRef` 是别名，真实凭据从本机
 * 存储取（复用 AWF 的 safeStorage 信封），**从不随清单出网**。
 *
 * ## 缓存与隐私
 * `<userData>/resources-remote.json`，每条带 `expiresAt`。**默认无后台轮询**
 * ——与「壳自身无遥测」的立场一致（docs/security.md「数据驻留」）。只在
 * 用户显式刷新，或 invoke 前发现已过期时取一次。
 */
import fs from "node:fs";
import path from "node:path";
import { parseSignatureBytes, resolveTrustRoots, verifyEd25519Detached } from "./plugin-sign";
import { resolveFetch, type FetchLike } from "./network-proxy";
import {
  canonicalizeManifestPayload,
  isManifestExpired,
  manifestSignatureRequired,
  manifestTtlMs,
  parseDiscoverRequest,
  parseErrorResponse,
  parseResourceManifest,
  RESOURCE_DISCOVERY_PATHS,
  RESOURCE_DISCOVERY_PROTOCOL,
  type ResourceDiscoverResponse,
  type ResourceManifest,
  type ResourceProtocolError,
  type ResourceSignatureStatus,
} from "../shared/resource-protocol";
import {
  RESOURCE_SELECTOR_MAX_LIMIT,
  selectResources,
  type ResourceDescriptor,
  type ResourceSelector,
} from "../shared/resource-registry";
import { buildDiscoveryClientHeaders } from "../shared/discovery-policy";

export const RESOURCE_REMOTE_CACHE_FILE = "resources-remote.json";

/** 缓存体积上限（peer 数量）。防配置文件无限膨胀。 */
export const RESOURCE_REMOTE_CACHE_MAX_PEERS = 32;

export interface CachedPeer {
  endpoint: string;
  nodeId: string;
  fetchedAt: number;
  expiresAt: number;
  signatureStatus: ResourceSignatureStatus;
  resources: ResourceDescriptor[];
}

interface RemoteCacheFile {
  version: 1;
  peers: CachedPeer[];
}

/** 一台 peer 的发现结论。`visible` 为 false 时 `resources` 必为空。 */
export interface DiscoveredPeer {
  endpoint: string;
  nodeId?: string;
  /** 该 peer 的资源是否**可见**（验签 + TTL 都过）。不可见时 resources 为空。 */
  visible: boolean;
  signatureStatus: ResourceSignatureStatus;
  /** 不可见的原因（进 UI 的「为什么不给」）。 */
  reason?: string;
  resources: ResourceDescriptor[];
  fetchedAt: number;
  expiresAt: number;
}

export interface ResourceDiscoveryClientOptions {
  userData: string;
  /** 本机配置的信任根（SPKI PEM / hex / base64）。缺省 = 空 = 非 loopback 全不可信。 */
  trustRoots?: readonly string[];
  /**
   * 本机 peer id（建议 deviceId），写入 `X-VAS-Peer-Id`，供对端 ACL。
   * 可传惰性函数以便热更新。
   */
  localPeerId?: string | (() => string | undefined);
  /**
   * 对端 Control Plane Bearer（或等价 token）。缺省 = 不带 Authorization。
   * 可传惰性函数。
   */
  authToken?: string | (() => string | undefined);
  fetchImpl?: FetchLike;
  useProxy?: boolean;
  timeoutMs?: number;
  now?(): number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

export class ResourceDiscoveryClient {
  private readonly now: () => number;

  constructor(private readonly opts: ResourceDiscoveryClientOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * 取一台 peer 的清单。**不抛异常**：一切失败都表现为「不可见 + 原因」，
   * 因为发现是尽力而为的旁路，不该让一个远端离线把启动流程带崩。
   */
  async discover(endpoint: string): Promise<DiscoveredPeer> {
    const now = this.now();
    const base = normalizeEndpoint(endpoint);
    if (!base) return invisible(endpoint, now, "endpoint-invalid");
    if (!base.ok) return invisible(endpoint, now, base.reason);

    const res = await this.get(`${base.url}${RESOURCE_DISCOVERY_PATHS.manifest}`);
    if (!res.ok) return invisible(endpoint, now, res.code === "expired" ? "expired" : res.message);

    const parsed = parseResourceManifest(res.json);
    if (!parsed.ok) return invisible(endpoint, now, `manifest-${parsed.reason}`);
    const manifest = parsed.manifest;

    // TTL：缺 expiresAt 或已过 → 整台不可见
    if (isManifestExpired(manifest, now)) {
      return invisible(endpoint, now, "expired", manifest.node.id, signatureState(manifest, this.opts.trustRoots));
    }

    const status = await verifyManifestSignature(manifest, this.opts.trustRoots);
    if (status !== "verified" && manifestSignatureRequired(base.url)) {
      return invisible(endpoint, now, `signature-${status}`, manifest.node.id, status);
    }

    const peer: DiscoveredPeer = {
      endpoint,
      nodeId: manifest.node.id,
      visible: true,
      signatureStatus: status,
      resources: manifest.resources,
      fetchedAt: now,
      expiresAt: now + manifestTtlMs(manifest, now),
    };
    // 成功后落缓存：这是 **memo**，不是轮询 —— 不后台跑，只让后续 discoverMatching
    // 在 TTL 内免出网。否则一个每步都 discover 的工作流会把网络打满。
    this.writeCache([...this.readCache(), peer]);
    return peer;
  }

  /**
   * selector 查询。
   *
   * 先查本地缓存（TTL 有效就不出网）；缓存不可用或已过期才回源。
   * 这样「每步都 discover」的工作流不会把网络打满。
   */
  async discoverMatching(
    endpoint: string,
    selector?: ResourceSelector,
    opts: { force?: boolean } = {},
  ): Promise<ResourceDiscoverResponse> {
    if (!opts.force) {
      const cached = this.readCache().find((p) => p.endpoint === endpoint);
      if (cached && cached.expiresAt > this.now()) {
        return { resources: selectResources(cached.resources, selector) };
      }
    }
    const peer = await this.discover(endpoint);
    if (!peer.visible) return { resources: [] };
    return { resources: selectResources(peer.resources, selector) };
  }

  /** 本机 + 各 peer 的合并视图（本地资源在前，按 uri 排序去重）。 */
  aggregate(local: readonly ResourceDescriptor[], peers: readonly DiscoveredPeer[]): ResourceDescriptor[] {
    // 按 uri 去重：同一资源可能同时来自本地与多台 peer（peer 之间也可能重叠）。
    // 先去重再排序截断，否则重复项会把 limit 额度吃掉。
    const seen = new Set<string>();
    const all: ResourceDescriptor[] = [];
    for (const r of [...local, ...peers.filter((p) => p.visible).flatMap((p) => p.resources)]) {
      if (seen.has(r.uri)) continue;
      seen.add(r.uri);
      all.push(r);
    }
    return selectResources(all, { limit: RESOURCE_SELECTOR_MAX_LIMIT });
  }

  /** 写缓存。自动剔除过期/不可见条目并限量。 */
  writeCache(peers: readonly (DiscoveredPeer | CachedPeer)[]): void {
    const now = this.now();
    const visible = (p: DiscoveredPeer | CachedPeer): boolean =>
      "visible" in p ? p.visible === true : true;
    const fresh = peers
      .filter((p) => visible(p) && p.expiresAt > now)
      .slice(0, RESOURCE_REMOTE_CACHE_MAX_PEERS)
      .map<CachedPeer>((p) => ({
        endpoint: p.endpoint,
        nodeId: "nodeId" in p ? p.nodeId ?? "" : "",
        fetchedAt: p.fetchedAt,
        expiresAt: p.expiresAt,
        signatureStatus: p.signatureStatus,
        resources: p.resources,
      }));
    const prev = this.readCache().filter((p) => !peers.some((n) => n.endpoint === p.endpoint));
    const merged = [...prev, ...fresh].slice(0, RESOURCE_REMOTE_CACHE_MAX_PEERS);
    const file = this.cachePath();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ version: 1, peers: merged } satisfies RemoteCacheFile, null, 2), "utf8");
    } catch {
      /* 缓存写失败不影响本次发现 */
    }
  }

  readCache(): CachedPeer[] {
    const file = this.cachePath();
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return [];
    }
    if (typeof parsed !== "object" || parsed === null) return [];
    const peers = (parsed as RemoteCacheFile).peers;
    if (!Array.isArray(peers)) return [];
    const now = this.now();
    const out: CachedPeer[] = [];
    for (const p of peers) {
      if (typeof p !== "object" || p === null) continue;
      const o = p as unknown as Record<string, unknown>;
      if (typeof o.endpoint !== "string" || !o.endpoint) continue;
      if (typeof o.expiresAt !== "number" || o.expiresAt <= now) continue; // 陈旧缓存不得继续可用
      out.push({
        endpoint: o.endpoint,
        nodeId: typeof o.nodeId === "string" ? o.nodeId : "",
        fetchedAt: typeof o.fetchedAt === "number" ? o.fetchedAt : 0,
        expiresAt: o.expiresAt,
        signatureStatus: (typeof o.signatureStatus === "string" ? o.signatureStatus : "unsigned") as ResourceSignatureStatus,
        resources: Array.isArray(o.resources) ? o.resources.filter((r): r is ResourceDescriptor => isDescriptor(r)) : [],
      });
      if (out.length >= RESOURCE_REMOTE_CACHE_MAX_PEERS) break;
    }
    return out;
  }

  private cachePath(): string {
    return path.join(this.opts.userData, RESOURCE_REMOTE_CACHE_FILE);
  }

  private resolveOpt(value: string | (() => string | undefined) | undefined): string | undefined {
    if (typeof value === "function") {
      const v = value();
      return typeof v === "string" && v.trim() ? v.trim() : undefined;
    }
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  private requestHeaders(): Record<string, string> {
    return buildDiscoveryClientHeaders({
      localPeerId: this.resolveOpt(this.opts.localPeerId),
      authToken: this.resolveOpt(this.opts.authToken),
    });
  }

  private async get(url: string): Promise<{ ok: true; json: unknown } | { ok: false; code?: string; message: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const fetchImpl = resolveFetch({ useProxy: this.opts.useProxy, fetchImpl: this.opts.fetchImpl });
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        headers: this.requestHeaders(),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const parsed = parseErrorResponse(safeJson(text));
        return { ok: false, code: parsed?.code, message: parsed?.message ?? `HTTP ${res.status}` };
      }
      return { ok: true, json: safeJson(text) };
    } catch (err) {
      const aborted = err instanceof Error && err.name === "AbortError";
      return { ok: false, message: aborted ? "超时" : String(err).slice(0, 200) };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * 端点校验：非 loopback 必须 https。
 * 返回 `{ ok:false, reason }` 而不是抛 —— 上层据此把 peer 标为不可见。
 */
function normalizeEndpoint(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "endpoint-invalid" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "endpoint-scheme" };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopback = host === "127.0.0.1" || host === "::1" || host === "localhost";
  if (!isLoopback && u.protocol !== "https:") return { ok: false, reason: "tls-required" };
  // 去掉尾部斜杠，避免拼出 `//manifest`
  return { ok: true, url: raw.replace(/\/+$/, "") };
}

/**
 * 验签。被签对象是 `canonicalizeManifestPayload`（**剔除 signature 后**的规范 JSON）。
 *
 * 与签发方共用 `canonicalizeManifestPayload` —— 这是两端唯一的耦合点，
 * 任何一边自己拼 key 顺序，验签就会随机失败且极难定位。
 */
export async function verifyManifestSignature(
  manifest: ResourceManifest,
  trustRoots: readonly string[] | undefined,
): Promise<ResourceSignatureStatus> {
  const sig = manifest.signature;
  if (!sig) return "unsigned";

  const roots = resolveTrustRoots(trustRoots).filter((k) => typeof k === "string" && k.length > 0);
  if (roots.length === 0) return "no-trust-roots";

  const sigBytes = parseSignatureBytes(sig.value);
  if (!sigBytes) return "invalid";

  const { signature: _drop, ...payload } = manifest;
  const message = Buffer.from(canonicalizeManifestPayload(payload), "utf8");
  for (const root of roots) {
    if (verifyEd25519Detached(message, sigBytes, root)) return "verified";
  }
  return "invalid";
}

/** 只判「有没有签名」，不验 —— 供无需 trustRoots 的只读路径。 */
function signatureState(manifest: ResourceManifest, roots: readonly string[] | undefined): ResourceSignatureStatus {
  if (!manifest.signature) return "unsigned";
  return resolveTrustRoots(roots).length > 0 ? "unverified" : "no-trust-roots";
}

function invisible(
  endpoint: string,
  now: number,
  reason: string,
  nodeId?: string,
  signatureStatus: ResourceSignatureStatus = "unsigned",
): DiscoveredPeer {
  return {
    endpoint,
    ...(nodeId ? { nodeId } : {}),
    visible: false,
    signatureStatus,
    reason,
    resources: [],
    fetchedAt: now,
    expiresAt: 0,
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isDescriptor(v: unknown): v is ResourceDescriptor {
  return typeof v === "object" && v !== null && typeof (v as { uri?: unknown }).uri === "string";
}

export { RESOURCE_DISCOVERY_PATHS, RESOURCE_DISCOVERY_PROTOCOL, parseDiscoverRequest };
export type { ResourceProtocolError };