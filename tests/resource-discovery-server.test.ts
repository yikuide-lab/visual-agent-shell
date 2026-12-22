// @vitest-environment node
/**
 * 资源发现服务端测试 —— 真起 `ControlPlaneHttpServer`，走 HTTP 往返。
 *
 * 刻意不打桩 HTTP 层：本模块的全部价值在于「路由 / 鉴权 / 状态码 / fail-closed」
 * 在真实 socket 上是否成立（尤其 `.well-known` 必须在鉴权**之后**，否则会裸奔本机能力）。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ControlPlaneHttpServer } from "../src/main/control-plane-http";
import { ControlPlane } from "../src/main/control-plane";
import {
  buildManifest,
  RESOURCE_MANIFEST_TTL_MS,
  serveDiscover,
  serveInvoke,
  serveManifest,
  type ResourceDiscoveryServerDeps,
} from "../src/main/resource-discovery-server";
import { RESOURCE_DISCOVERY_PATHS } from "../src/shared/resource-protocol";
import { isManifestExpired, parseResourceManifest } from "../src/shared/resource-protocol";
import { sanitizeResourceDescriptor, type ResourceDescriptor } from "../src/shared/resource-registry";
import {
  sanitizeDiscoveryPolicy,
  VAS_PEER_ID_HEADER,
  type DiscoveryPolicy,
} from "../src/shared/discovery-policy";

const TOKEN = "test-token";
const NODE_ID = "peer-a";

const openServers: ControlPlaneHttpServer[] = [];
const tempDirs: string[] = [];

/** ControlPlane 的构造签名是 (userDataDir)，配置走 applyConfig —— 照既有 smoke 测试用法。 */
async function boot(over: Partial<ResourceDiscoveryServerDeps> = {}): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-rdisc-"));
  tempDirs.push(dir);
  const port = 24000 + Math.floor(Math.random() * 3000);
  const plane = new ControlPlane(dir);
  plane.applyConfig({
    api: { enabled: true, port, token: TOKEN },
    mcp: { enabled: false },
    agent: { enabled: false },
  });
  const server = new ControlPlaneHttpServer(plane, deps(over));
  openServers.push(server);
  await server.syncFromConfig();
  const st = server.status();
  if (!st.listening || !st.baseUrl) throw new Error(`server failed to listen: ${JSON.stringify(st)}`);
  return st.baseUrl;
}

afterEach(async () => {
  for (const s of openServers.splice(0)) await s.stop().catch(() => {});
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function mcpDescriptor(name: string): ResourceDescriptor {
  return sanitizeResourceDescriptor({
    uri: `mcp://${NODE_ID}/${name}`,
    kind: "mcp",
    distance: "remote",
    title: name,
    interfaces: [{ protocol: "mcp", transport: "v2", endpoint: `https://${NODE_ID}.example/mcp` }],
    operations: [{ name: "query", risk: "read" }],
    labels: { domain: "analysis" },
  })!;
}

function deps(over: Partial<ResourceDiscoveryServerDeps> = {}): ResourceDiscoveryServerDeps {
  return {
    node: () => ({ id: NODE_ID, name: "test-peer", version: "0.1.0" }),
    resources: () => [mcpDescriptor("postgres"), mcpDescriptor("mysql")],
    ...over,
  };
}

async function call(
  baseUrl: string,
  p: string,
  init: { method?: string; body?: unknown; token?: string | null; peerId?: string } = {},
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.token !== null) {
    headers.authorization = `Bearer ${init.token ?? TOKEN}`;
  }
  if (init.peerId) headers[VAS_PEER_ID_HEADER] = init.peerId;
  const res = await fetch(`${baseUrl}${p}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

function policyServing(over: Partial<DiscoveryPolicy> = {}): DiscoveryPolicy {
  return sanitizeDiscoveryPolicy({
    advertise: true,
    scope: "loopback",
    aclMode: "open",
    allowlist: [],
    denylist: [],
    ...over,
  });
}

describe("buildManifest / serveManifest", () => {
  const NOW = Date.parse("2026-10-16T00:00:00.000Z");

  it("带 expiresAt（缺了消费端会当已过期）", () => {
    const m = buildManifest(deps(), NOW);
    expect(m.expiresAt).toBe(new Date(NOW + RESOURCE_MANIFEST_TTL_MS).toISOString());
    expect(isManifestExpired(m as never, NOW)).toBe(false);
  });

  it("清单里只有本机实际具备的资源，不含用户授权配置", async () => {
    const m = await serveManifest(deps({ resources: () => [mcpDescriptor("only-one")] }));
    expect(m.resources.map((r) => r.uri)).toEqual([`mcp://${NODE_ID}/only-one`]);
    expect(JSON.stringify(m)).not.toContain("allow");
    expect(JSON.stringify(m)).not.toContain("denyAll");
  });

  it("无 signer → 不带签名（loopback 可接受，不伪造空签名）", async () => {
    const m = await serveManifest(deps());
    expect(m.signature).toBeUndefined();
  });

  it("有 signer → 带签名", async () => {
    const m = await serveManifest(
      deps({
        sign: async (payload) => {
          expect(typeof payload).toBe("string");
          expect(payload).not.toContain('"signature"');
          return { alg: "ed25519", value: "A".repeat(86), signedOver: `sha256:${"0".repeat(64)}` };
        },
      }),
    );
    expect(m.signature?.alg).toBe("ed25519");
  });

  it("signer 抛错 → 仍返回清单但不带签名（不伪造）", async () => {
    const m = await serveManifest(
      deps({
        sign: async () => {
          throw new Error("no key");
        },
      }),
    );
    expect(m.signature).toBeUndefined();
    expect(m.resources.length).toBe(2);
  });
});

describe("serveDiscover", () => {
  it("空 selector → 全部（按 uri 排序）", () => {
    const out = serveDiscover({ select: {} }, deps());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.resources.map((r) => r.uri)).toEqual([`mcp://${NODE_ID}/mysql`, `mcp://${NODE_ID}/postgres`]);
  });

  it("text 过滤生效（与本地 in-proc 同一套 selector）", () => {
    const out = serveDiscover({ select: { text: "postgres" } }, deps());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.resources.map((r) => r.uri)).toEqual([`mcp://${NODE_ID}/postgres`]);
  });

  it("limit 生效并标 truncated", () => {
    const out = serveDiscover({ select: { limit: 1 } }, deps());
    if (!out.ok) return;
    expect(out.value.resources).toHaveLength(1);
    expect(out.value.truncated).toBe(true);
  });

  it("labels 过滤", () => {
    const d = deps({ resources: () => [mcpDescriptor("pg"), sanitizeResourceDescriptor({ uri: `mcp://${NODE_ID}/x`, distance: "remote", labels: { domain: "other" } })!] });
    const out = serveDiscover({ select: { labels: { domain: "analysis" } } }, d);
    if (!out.ok) return;
    expect(out.value.resources.map((r) => r.uri)).toEqual([`mcp://${NODE_ID}/pg`]);
  });

  it("select 非法 → protocol", () => {
    const out = serveDiscover({ select: 7 }, deps());
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error).toBe("protocol");
  });
});

describe("serveInvoke", () => {
  it("无执行器 → not-found，绝不代跑", async () => {
    const out = await serveInvoke({ resource: `mcp://${NODE_ID}/pg`, operation: "query" }, deps());
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error).toBe("not-found");
  });

  it("有执行器 → 返回文本", async () => {
    const out = await serveInvoke(
      { resource: `mcp://${NODE_ID}/pg`, operation: "echo" },
      deps({ invokers: { echo: (a) => `got:${JSON.stringify(a)}` } }),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.content[0].text).toBe('got:{"x":1}'.replace('{"x":1}', "{}"));
  });

  it("执行器抛错 → 200 + isError（与 MCP tools/call 同语义）", async () => {
    const out = await serveInvoke(
      { resource: `mcp://${NODE_ID}/pg`, operation: "boom" },
      deps({
        invokers: {
          boom: () => {
            throw new Error("nope");
          },
        },
      }),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.isError).toBe(true);
    expect(out.value.content[0].text).toContain("nope");
  });

  it("报文非法 → protocol", async () => {
    expect((await serveInvoke({ resource: "garbage", operation: "x" }, deps())).ok).toBe(false);
  });
});

describe("HTTP 往返（真起 ControlPlaneHttpServer）", () => {
  it("manifest：需鉴权，且返回可被本仓解析器接受", async () => {
    const base = await boot();
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.manifest, { token: TOKEN });
    expect(r.status).toBe(200);
    const parsed = parseResourceManifest(r.body);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.manifest.node.id).toBe(NODE_ID);
    expect(parsed.manifest.resources).toHaveLength(2);
  });

  it("无 token → 401（.well-known 也在鉴权之后）", async () => {
    const base = await boot();
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.manifest, { token: null });
    expect(r.status).toBe(401);
  });

  it("错 token → 401", async () => {
    const base = await boot();
    expect((await call(base, RESOURCE_DISCOVERY_PATHS.manifest, { token: "wrong" })).status).toBe(401);
  });

  it("discover：POST + selector", async () => {
    const base = await boot();
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.discover, { method: "POST", body: { select: { text: "mysql" } }, token: TOKEN });
    expect(r.status).toBe(200);
    expect(r.body.resources.map((x: ResourceDescriptor) => x.uri)).toEqual([`mcp://${NODE_ID}/mysql`]);
  });

  it("discover：坏 JSON → 400 protocol", async () => {
    const base = await boot();
    const res = await fetch(`${base}${RESOURCE_DISCOVERY_PATHS.discover}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: "{ bad json",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("protocol");
  });

  it("discover：非法 selector → 400", async () => {
    const base = await boot();
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.discover, { method: "POST", body: { select: 7 }, token: TOKEN });
    expect(r.status).toBe(400);
  });

  it("invoke：无执行器 → 404 not-found", async () => {
    const base = await boot();
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.invoke, {
      method: "POST",
      body: { resource: `mcp://${NODE_ID}/pg`, operation: "query" },
      token: TOKEN,
    });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("not-found");
  });

  it("invoke：有执行器 → 200", async () => {
    const base = await boot({ invokers: { echo: (a) => `ok:${Object.keys(a).length}` } });
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.invoke, {
      method: "POST",
      body: { resource: `mcp://${NODE_ID}/pg`, operation: "echo", args: { x: 1 } },
      token: TOKEN,
    });
    expect(r.status).toBe(200);
    expect(r.body.content[0].text).toBe("ok:1");
  });

  it("GET manifest 之外的方法 → 405", async () => {
    const base = await boot();
    expect((await call(base, RESOURCE_DISCOVERY_PATHS.discover, { method: "GET", token: TOKEN })).status).toBe(405);
  });

  it("未知 .well-known 路径 → 404", async () => {
    const base = await boot();
    const r = await call(base, "/.well-known/vas-resource/v1/nope", { token: TOKEN });
    expect(r.status).toBe(404);
  });

  it("未启用发现端点 → 404（而不是泄露端点存在）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-rdisc-off-"));
    tempDirs.push(dir);
    const plane = new ControlPlane(dir);
    plane.applyConfig({ api: { enabled: true, port: 27000 + Math.floor(Math.random() * 3000), token: TOKEN }, mcp: { enabled: false }, agent: { enabled: false } });
    const server = new ControlPlaneHttpServer(plane);
    openServers.push(server);
    await server.syncFromConfig();
    const base = server.status().baseUrl!;
    expect((await call(base, RESOURCE_DISCOVERY_PATHS.manifest, { token: TOKEN })).status).toBe(404);
  });

  it("既有 /health 与 /v1/status 不受影响", async () => {
    const base = await boot();
    expect((await call(base, "/health", { token: null })).status).toBe(200);
    expect((await call(base, "/v1/status", { token: TOKEN })).status).toBe(200);
  });
});

describe("HTTP + DiscoveryPolicy 门控", () => {
  it("advertise off → 404（鉴权之后）", async () => {
    const base = await boot({
      discoveryPolicy: () => sanitizeDiscoveryPolicy({ advertise: false, scope: "loopback", aclMode: "open" }),
    });
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.manifest, { token: TOKEN, peerId: "friend" });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("not-found");
  });

  it("allowlist 缺 peer 头 → 403 peer-required", async () => {
    const base = await boot({
      discoveryPolicy: () =>
        policyServing({ aclMode: "allowlist", allowlist: [{ id: "friend" }] }),
    });
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.manifest, { token: TOKEN });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("peer-required");
  });

  it("allowlist 命中 → 200", async () => {
    const base = await boot({
      discoveryPolicy: () =>
        policyServing({ aclMode: "allowlist", allowlist: [{ id: "Friend" }] }),
    });
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.manifest, {
      token: TOKEN,
      peerId: "friend",
    });
    expect(r.status).toBe(200);
    expect(parseResourceManifest(r.body).ok).toBe(true);
  });

  it("allowlist 未命中 → 403", async () => {
    const base = await boot({
      discoveryPolicy: () =>
        policyServing({ aclMode: "allowlist", allowlist: [{ id: "friend" }] }),
    });
    const r = await call(base, RESOURCE_DISCOVERY_PATHS.manifest, {
      token: TOKEN,
      peerId: "stranger",
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("not-allowlisted");
  });
});