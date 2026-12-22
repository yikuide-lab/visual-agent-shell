/**
 * 资源发现服务端 —— `vas-resource/v1` 三个端点的处理逻辑。
 *
 * 挂进既有 `ControlPlaneHttpServer`（`src/main/control-plane-http.ts`）而不是另起
 * 一个监听器：ControlPlane 已经有 Bearer 鉴权、看门狗、自动重启、loopback 绑定，
 * 另开一个端口等于把这些安全面复制一遍（ADR 决策 6）。
 *
 * ## 边界（沿用 ControlPlane 的立场，不放宽）
 * - **默认 loopback-only**。暴露到局域网要显式开启，且开启后 manifest **必须验签**
 *   —— 「不验签」的宽松只在 loopback 成立。
 * - `invoke` 端点是给**不会 MCP 的对端**兜底的。本机不实现 inproc/tool 的对外执行
 *   （没有理由把进程内工具开到网络上）；没有注册执行器时一律回 `not-found` / `unsupported`，
 *   **绝不代跑**。
 *
 * ## 清单里放什么
 *
 * 只放**本机真实具备**的资源：内置 MCP + 已登记的内置 tool。
 * 用户的 global/project 授权配置**不放进清单** —— 清单是「有什么」，
 * 授权是「谁能用」，两者混在一份文档里会让远端误以为「出现在清单 = 已授权」。
 */
import {
  evaluateDiscoveryAccess,
  isDiscoveryServing,
  type DiscoveryAccessDenyCode,
  type DiscoveryPolicy,
} from "../shared/discovery-policy";
import {
  RESOURCE_DISCOVERY_PATHS,
  canonicalizeManifestPayload,
  parseDiscoverRequest,
  parseInvokeRequest,
  type ResourceManifest,
  type ResourceManifestSignature,
} from "../shared/resource-protocol";
import { selectResources, type ResourceDescriptor, type ResourceSelector } from "../shared/resource-registry";
import type { ResourceProtocolErrorCode } from "../shared/resource-protocol";

/** 默认 TTL：5 分钟。短到能反映上下线，又长到不至于每次调用都重新发现。 */
export const RESOURCE_MANIFEST_TTL_MS = 5 * 60 * 1000;

export interface ResourceDiscoveryServerDeps {
  /** 本机 node 身份（安装级稳定 id + 展示名）。 */
  node(): { id: string; name?: string; version?: string; vendor?: string; trustDomain?: string };
  /** 本机当前实际具备的资源（已 sanitize 的 descriptor）。 */
  resources(): ResourceDescriptor[];
  /**
   * 对待签名载荷签名。返回 undefined = 本机不签（仅 loopback 可接受）。
   * 实现方须复用 `src/main/plugin-sign.ts` 的 Ed25519，不要另写。
   */
  sign?(payload: string): Promise<ResourceManifestSignature | undefined>;
  /** 授权的 invoke 执行器表：operation 名 → 实现。缺省 = 不对外提供 invoke。 */
  invokers?: Readonly<Record<string, (args: Record<string, unknown>) => Promise<unknown>>>;
  /**
   * 发现策略（advertise / ACL）。缺省 = 视为未配置策略、保持旧行为（端点可用且 ACL open）。
   * 生产路径应注入 `DiscoveryPolicyStore.get`；测试可省略。
   */
  discoveryPolicy?(): DiscoveryPolicy;
  now?(): number;
}

export type DiscoveryGateResult =
  | { ok: true }
  | { ok: false; httpStatus: 404 | 403; code: DiscoveryAccessDenyCode | "not-found"; message: string };

const DENY_MESSAGES: Record<DiscoveryAccessDenyCode, string> = {
  disabled: "resource discovery 未启用",
  "peer-required": "缺少合法 X-VAS-Peer-Id",
  "not-allowlisted": "对端不在发现白名单",
  denylisted: "对端在发现黑名单中",
};

/**
 * 在 Bearer 鉴权之后、业务处理之前的发现门控。
 * advertise/scope off → 404（与「未挂载端点」同形，不额外泄露）；ACL 拒绝 → 403。
 */
export function gateDiscoveryRequest(
  deps: ResourceDiscoveryServerDeps,
  peerId: string | null | undefined,
): DiscoveryGateResult {
  if (!deps.discoveryPolicy) return { ok: true };
  const policy = deps.discoveryPolicy();
  if (!isDiscoveryServing(policy)) {
    return { ok: false, httpStatus: 404, code: "not-found", message: DENY_MESSAGES.disabled };
  }
  const access = evaluateDiscoveryAccess(policy, peerId);
  if (access.ok) return { ok: true };
  return {
    ok: false,
    httpStatus: 403,
    code: access.code,
    message: DENY_MESSAGES[access.code],
  };
}

/** 生成一份待签名的清单（不含 signature）。 */
export function buildManifest(deps: ResourceDiscoveryServerDeps, now = Date.now()): Omit<ResourceManifest, "signature"> {
  const node = deps.node();
  return {
    protocol: "vas-resource/v1",
    node: {
      id: node.id,
      ...(node.name ? { name: node.name } : {}),
      ...(node.version ? { version: node.version } : {}),
      ...(node.vendor ? { vendor: node.vendor } : {}),
      ...(node.trustDomain ? { trustDomain: node.trustDomain } : {}),
    },
    generatedAt: new Date(now).toISOString(),
    // 必须带 expiresAt：消费端把「缺 expiresAt」当已过期（fail-closed）。
    expiresAt: new Date(now + RESOURCE_MANIFEST_TTL_MS).toISOString(),
    resources: deps.resources(),
  };
}

/** 产出完整清单（含签名）。签名失败时返回**不带签名**的清单 —— 调用方据 loopback 判定是否放行。 */
export async function serveManifest(deps: ResourceDiscoveryServerDeps, now = Date.now()): Promise<ResourceManifest> {
  const payload = buildManifest(deps, now);
  if (!deps.sign) return payload as ResourceManifest;
  try {
    const sig = await deps.sign(canonicalizeManifestPayload(payload));
    return sig ? { ...payload, signature: sig } : (payload as ResourceManifest);
  } catch {
    // 签名失败不抛：loopback 场景仍可用；但**不要**伪造一个空签名糊弄过去。
    return payload as ResourceManifest;
  }
}

export interface DiscoverOutcome {
  resources: ResourceDescriptor[];
  truncated: boolean;
}

/** `POST .../discover` —— selector 查询。与本地 in-proc 发现同一套 `ResourceSelector`。 */
export function serveDiscover(
  body: unknown,
  deps: ResourceDiscoveryServerDeps,
): { ok: true; value: DiscoverOutcome } | { ok: false; error: ResourceProtocolErrorCode; message: string } {
  const parsed = parseDiscoverRequest(body);
  if (!parsed) return { ok: false, error: "protocol", message: "select 格式非法" };

  const all = deps.resources();
  const picked = selectResources(all, parsed.select);
  return {
    ok: true,
    value: {
      resources: picked,
      truncated: picked.length < all.length && Boolean(parsed.select.limit),
    },
  };
}

export interface InvokeOutcome {
  isError: boolean;
  content: { type: string; text: string }[];
}

/**
 * `POST .../invoke` —— 给不会 MCP 的对端兜底。
 *
 * 本机默认**不提供** inproc/tool 的对外执行（`deps.invokers` 缺省即空）：
 * 没有理由把进程内工具开到网络上。找不到执行器一律 `not-found` / `unsupported`，
 * 不代跑、不回落到本机的 MCP 通道（那等于绕过 MCP 的鉴权与审计）。
 */
export async function serveInvoke(
  body: unknown,
  deps: ResourceDiscoveryServerDeps,
): Promise<{ ok: true; value: InvokeOutcome } | { ok: false; error: ResourceProtocolErrorCode; message: string }> {
  const parsed = parseInvokeRequest(body);
  if (!parsed) return { ok: false, error: "protocol", message: "resource / operation 缺失或非法" };

  const invokers = deps.invokers ?? {};
  const impl = invokers[parsed.operation];
  if (!impl) {
    return {
      ok: false,
      error: "not-found",
      message: `本机未提供 ${parsed.operation} 的对外执行器`,
    };
  }

  try {
    const raw = await impl(parsed.args ?? {});
    const text = typeof raw === "string" ? raw : (JSON.stringify(raw) ?? "");
    return { ok: true, value: { isError: false, content: [{ type: "text", text }] } };
  } catch (err) {
    // 执行器业务失败仍回 200 + isError，与 MCP 的 tools/call 语义一致；
    // 传输/协议层失败才用 4xx/5xx。
    return {
      ok: true,
      value: { isError: true, content: [{ type: "text", text: String(err).slice(0, 2000) }] },
    };
  }
}

/** 路径归属判定 —— 供 ControlPlaneHttpServer 决定走不走本处理器。 */
export function isResourceDiscoveryPath(pathname: string): boolean {
  return pathname.startsWith("/.well-known/vas-resource/v1");
}

export { RESOURCE_DISCOVERY_PATHS };
export type { ResourceSelector };