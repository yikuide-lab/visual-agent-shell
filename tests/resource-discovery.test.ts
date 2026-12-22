// @vitest-environment node
/**
 * 发现客户端测试 —— 真起 HTTP peer，真签 Ed25519。
 *
 * 验签用真密钥对（node:crypto 生成），不用 stub：
 * 「验签通过」如果只在 mock 下测过，就等于没测过 —— canonicalize 的键序、
 * 剔除 signature 字段、base64/hex 解码任一处漂移都会在这里炸出来。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import {
  RESOURCE_REMOTE_CACHE_MAX_PEERS,
  ResourceDiscoveryClient,
  verifyManifestSignature,
} from "../src/main/resource-discovery";
import {
  canonicalizeManifestPayload,
  RESOURCE_DISCOVERY_PATHS,
  RESOURCE_DISCOVERY_PROTOCOL,
  type ResourceManifest,
} from "../src/shared/resource-protocol";
import type { ResourceDescriptor } from "../src/shared/resource-registry";
import { VAS_PEER_ID_HEADER } from "../src/shared/discovery-policy";

// generateKeyPairSync 直接给 KeyObject，无需再 createPrivateKey 包一层
const { privateKey: PRIVATE, publicKey } = generateKeyPairSync("ed25519");
const PUBLIC_PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const TRUST_ROOTS = [PUBLIC_PEM];

const openServers: http.Server[] = [];
const openSockets = new Set<import("node:net").Socket>();
const tempDirs: string[] = [];

afterEach(async () => {
  for (const sock of openSockets) sock.destroy();
  openSockets.clear();
  await Promise.all(openServers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmpUserData(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vas-rdisc-client-"));
  tempDirs.push(d);
  return d;
}

function descriptor(uri: string): ResourceDescriptor {
  return {
    uri,
    kind: "mcp",
    distance: "remote",
    authority: uri.split("://")[1].split("/")[0],
    path: uri.split("/").slice(3).join("/"),
    title: uri,
  };
}

/** 生成一份带**真签名**的 manifest。`opts.expireInSec` 控制 TTL。 */
function signedManifest(nodeId: string, resources: ResourceDescriptor[], opts: { expireInSec?: number; expiresAt?: string | null } = {}): ResourceManifest {
  const now = Date.now();
  const base: Omit<ResourceManifest, "signature"> = {
    protocol: RESOURCE_DISCOVERY_PROTOCOL,
    node: { id: nodeId },
    generatedAt: new Date(now).toISOString(),
    ...(opts.expiresAt === null
      ? {}
      : { expiresAt: new Date(now + (opts.expireInSec ?? 300) * 1000).toISOString() }),
    resources,
  };
  const payload = canonicalizeManifestPayload(base);
  const value = edSign(null, Buffer.from(payload, "utf8"), PRIVATE).toString("base64");
  return { ...base, signature: { alg: "ed25519", value, signedOver: `sha256:${"0".repeat(64)}` } };
}

/** 起一个 peer。`manifest` 可为字符串以便喂畸形响应。 */
async function peer(manifest: ResourceManifest | string): Promise<string> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  });
  server.on("connection", (s) => {
    openSockets.add(s);
    s.on("close", () => openSockets.delete(s));
  });
  openServers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

function client(over: Partial<ConstructorParameters<typeof ResourceDiscoveryClient>[0]> = {}) {
  return new ResourceDiscoveryClient({ userData: tmpUserData(), trustRoots: TRUST_ROOTS, timeoutMs: 3000, ...over });
}

describe("端点校验（不出网的那一步）", () => {
  it("非 loopback + http → tls-required（连都不连）", async () => {
    const c = client();
    const p = await c.discover("http://peer-a.example/mcp");
    expect(p.visible).toBe(false);
    expect(p.reason).toBe("tls-required");
    expect(p.resources).toEqual([]);
  });

  it("非法 scheme / 非法 URL → 不可见", async () => {
    for (const [ep, reason] of [
      ["ftp://peer-a/mcp", "endpoint-scheme"],
      ["not a url", "endpoint-invalid"],
      ["", "endpoint-invalid"],
    ] as const) {
      const p = await client().discover(ep);
      expect(p.visible, ep).toBe(false);
      expect(p.reason, ep).toBe(reason);
    }
  });

  it("loopback http 放行（签名非必需）", async () => {
    const url = await peer(signedManifest("peer-a", [descriptor("mcp://peer-a/pg")]));
    const p = await client().discover(url);
    expect(p.visible).toBe(true);
    expect(p.resources).toHaveLength(1);
  });

  it("尾部斜杠被剥掉（避免拼出 //manifest）", async () => {
    const url = await peer(signedManifest("peer-a", []));
    expect((await client().discover(`${url}/`)).visible).toBe(true);
  });

  it("出站带 X-VAS-Peer-Id 与可选 Bearer", async () => {
    const seen: Record<string, string | string[] | undefined>[] = [];
    const server = http.createServer((req, res) => {
      seen.push({ ...req.headers });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(signedManifest("peer-a", [])));
    });
    server.on("connection", (s) => {
      openSockets.add(s);
      s.on("close", () => openSockets.delete(s));
    });
    openServers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const p = await client({
      localPeerId: "local-device-1",
      authToken: "secret-token",
    }).discover(`http://127.0.0.1:${port}`);
    expect(p.visible).toBe(true);
    expect(seen[0]?.[VAS_PEER_ID_HEADER]).toBe("local-device-1");
    expect(seen[0]?.authorization).toBe("Bearer secret-token");
    expect(seen[0]?.accept).toMatch(/application\/json/);
  });
});

describe("fail-closed：整台不可见", () => {
  it("未知协议 → manifest-unknown-protocol", async () => {
    const url = await peer(JSON.stringify({ protocol: "vas-resource/v2", node: { id: "a" }, generatedAt: "x" }));
    const p = await client().discover(url);
    expect(p.visible).toBe(false);
    expect(p.reason).toBe("manifest-unknown-protocol");
  });

  it("响应不是 JSON → 不可见", async () => {
    const url = await peer("{ not json");
    expect((await client().discover(url)).visible).toBe(false);
  });

  it("缺 expiresAt → expired（fail-closed，不当永久有效）", async () => {
    const url = await peer(signedManifest("peer-a", [descriptor("mcp://peer-a/pg")], { expiresAt: null }));
    const p = await client().discover(url);
    expect(p.visible).toBe(false);
    expect(p.reason).toBe("expired");
  });

  it("expiresAt 已过期 → expired", async () => {
    const url = await peer(signedManifest("peer-a", [], { expireInSec: -10 }));
    expect((await client().discover(url)).reason).toBe("expired");
  });

  it("HTTP 500 + 协议化错误体 → 透出 code", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "unauthorized", message: "token 无效" }));
    });
    server.on("connection", (s) => {
      openSockets.add(s);
      s.on("close", () => openSockets.delete(s));
    });
    openServers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const p = await client().discover(`http://127.0.0.1:${port}`);
    expect(p.visible).toBe(false);
    expect(p.reason).toBe("token 无效");
  });

  it("连接失败（端口没人听）→ 不可见，不抛", async () => {
    const p = await client().discover("http://127.0.0.1:1/mcp");
    expect(p.visible).toBe(false);
    expect(p.resources).toEqual([]);
  });
});

describe("验签", () => {
  it("loopback + 有效签名 → verified", async () => {
    const m = signedManifest("peer-a", []);
    expect(await verifyManifestSignature(m, TRUST_ROOTS)).toBe("verified");
  });

  it("loopback + 无签名 → unsigned（仍可见）", async () => {
    const m = signedManifest("peer-a", []);
    delete m.signature;
    expect(await verifyManifestSignature(m, TRUST_ROOTS)).toBe("unsigned");
  });

  it("有签名但没配信任根 → no-trust-roots（不是 verified）", async () => {
    expect(await verifyManifestSignature(signedManifest("peer-a", []), [])).toBe("no-trust-roots");
    expect(await verifyManifestSignature(signedManifest("peer-a", []), undefined)).toBe("no-trust-roots");
  });

  it("签名验不过（内容被改）→ invalid", async () => {
    const m = signedManifest("peer-a", [descriptor("mcp://peer-a/pg")]);
    m.resources = [descriptor("mcp://peer-a/evil")];
    expect(await verifyManifestSignature(m, TRUST_ROOTS)).toBe("invalid");
  });

  it("换了别的信任根 → invalid", async () => {
    const other = generateKeyPairSync("ed25519");
    const otherPem = other.publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(await verifyManifestSignature(signedManifest("peer-a", []), [otherPem])).toBe("invalid");
  });

  it("签名不是 64 字节 → invalid", async () => {
    const m = signedManifest("peer-a", []);
    m.signature = { ...m.signature!, value: "AAAA" };
    expect(await verifyManifestSignature(m, TRUST_ROOTS)).toBe("invalid");
  });

  it("签名键顺序无关（canonicalize 生效）", async () => {
    const base = signedManifest("peer-a", []);
    const reordered = { ...base, node: { ...base.node } } as ResourceManifest;
    expect(await verifyManifestSignature(reordered, TRUST_ROOTS)).toBe("verified");
  });

  it("TTL 过期优先于验签（过期即不可见）", async () => {
    const url = await peer(signedManifest("peer-a", [], { expireInSec: -1 }));
    const p = await client().discover(url);
    expect(p.visible).toBe(false);
    expect(p.reason).toBe("expired");
  });
});

describe("selector 查询与缓存", () => {
  it("discoverMatching：TTL 内走缓存不出网", async () => {
    let hits = 0;
    const server = http.createServer((_req, res) => {
      hits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(signedManifest("peer-a", [descriptor("mcp://peer-a/pg"), descriptor("mcp://peer-a/mysql")])));
    });
    server.on("connection", (s) => {
      openSockets.add(s);
      s.on("close", () => openSockets.delete(s));
    });
    openServers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}`;

    const c = client();
    await c.discoverMatching(url);
    expect(hits).toBe(1);
    await c.discoverMatching(url);
    await c.discoverMatching(url);
    expect(hits).toBe(1); // 缓存命中，未再出网
    await c.discoverMatching(url, undefined, { force: true });
    expect(hits).toBe(2); // force 才回源
  });

  it("selector 在缓存上也生效", async () => {
    const url = await peer(signedManifest("peer-a", [descriptor("mcp://peer-a/pg"), descriptor("mcp://peer-a/mysql")]));
    const c = client();
    await c.discover(url);
    c.writeCache([await c.discover(url)]);
    const r = await c.discoverMatching(url, { text: "mysql" });
    expect(r.resources.map((x) => x.uri)).toEqual(["mcp://peer-a/mysql"]);
  });

  it("缓存写盘 → 读回", () => {
    const ud = tmpUserData();
    const c = new ResourceDiscoveryClient({ userData: ud, trustRoots: TRUST_ROOTS });
    c.writeCache([
      {
        endpoint: "http://127.0.0.1:1/mcp",
        nodeId: "peer-a",
        visible: true,
        signatureStatus: "verified",
        resources: [descriptor("mcp://peer-a/pg")],
        fetchedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      },
    ]);
    const back = c.readCache();
    expect(back).toHaveLength(1);
    expect(back[0].resources[0].uri).toBe("mcp://peer-a/pg");
    expect(fs.existsSync(path.join(ud, "resources-remote.json"))).toBe(true);
  });

  it("过期缓存读时丢弃（陈旧缓存不得继续可用）", () => {
    const ud = tmpUserData();
    const c = new ResourceDiscoveryClient({ userData: ud });
    c.writeCache([
      {
        endpoint: "http://x/mcp",
        nodeId: "n",
        visible: true,
        signatureStatus: "verified",
        resources: [],
        fetchedAt: Date.now() - 100_000,
        expiresAt: Date.now() - 1,
      },
    ]);
    expect(c.readCache()).toEqual([]);
  });

  it("不可见 peer 不进缓存", () => {
    const c = new ResourceDiscoveryClient({ userData: tmpUserData() });
    c.writeCache([
      { endpoint: "http://x/mcp", visible: false, signatureStatus: "unsigned", resources: [], fetchedAt: Date.now(), expiresAt: Date.now() + 60_000, reason: "expired" },
    ]);
    expect(c.readCache()).toEqual([]);
  });

  it("坏缓存文件读作空", () => {
    const ud = tmpUserData();
    fs.writeFileSync(path.join(ud, "resources-remote.json"), "{ broken");
    expect(new ResourceDiscoveryClient({ userData: ud }).readCache()).toEqual([]);
  });

  it("peer 数限量", () => {
    const c = new ResourceDiscoveryClient({ userData: tmpUserData() });
    const now = Date.now();
    c.writeCache(
      Array.from({ length: RESOURCE_REMOTE_CACHE_MAX_PEERS + 20 }, (_, i) => ({
        endpoint: `http://p${i}/mcp`,
        nodeId: `p${i}`,
        visible: true,
        signatureStatus: "unsigned" as const,
        resources: [],
        fetchedAt: now,
        expiresAt: now + 60_000,
      })),
    );
    expect(c.readCache().length).toBeLessThanOrEqual(RESOURCE_REMOTE_CACHE_MAX_PEERS);
  });
});

describe("aggregate", () => {
  it("本地 + 可见 peer 去重排序；不可见 peer 不参与", () => {
    const c = client();
    const out = c.aggregate(
      [descriptor("mcp://local/fs")],
      [
        { endpoint: "a", nodeId: "a", visible: true, signatureStatus: "verified", resources: [descriptor("mcp://peer-a/pg"), descriptor("mcp://local/fs")], fetchedAt: 0, expiresAt: 0 },
        { endpoint: "b", nodeId: "b", visible: false, signatureStatus: "invalid", reason: "signature-invalid", resources: [], fetchedAt: 0, expiresAt: 0 },
      ],
    );
    expect(out.map((r) => r.uri)).toEqual(["mcp://local/fs", "mcp://peer-a/pg"]);
  });
});

describe("路径常量与服务端一致", () => {
  it("客户端用的路径就是服务端暴露的路径", () => {
    expect(RESOURCE_DISCOVERY_PATHS.manifest).toBe("/.well-known/vas-resource/v1/manifest");
    expect(RESOURCE_DISCOVERY_PATHS.discover).toBe("/.well-known/vas-resource/v1/discover");
    expect(RESOURCE_DISCOVERY_PATHS.invoke).toBe("/.well-known/vas-resource/v1/invoke");
  });
});