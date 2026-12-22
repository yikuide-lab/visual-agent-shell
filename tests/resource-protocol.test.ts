// @vitest-environment node
/**
 * `vas-resource/v1` 契约测试 —— 对拍 `schemas/vas-resource-v1.schema.json`。
 *
 * 与 `tests/awf-domains-contract.test.ts` 同一路子：**抓真响应对拍**，但本协议的
 * 服务端就在本仓（`src/main/control-plane-http.ts`，bead 8/12），所以这里直接
 * 喂「源码生成的样例清单 + 手写畸形变体」，刻意**不在 CI 里依赖一个运行中的 peer**。
 *
 * 三条断言线：
 * 1. 样例清单符合 schema 的必填/枚举/长度约束；
 * 2. 每条 fail-closed 分支（未知协议 / 无 TTL / 非法 URI / 明文密钥 / http endpoint）确实被拒；
 * 3. **canonicalize 的键序无关性** —— 这是签发方与验签方唯一的耦合点，
 *    两边算法一旦漂移，验签会随机失败且极难定位，故单独锁死。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalizeManifestPayload,
  isManifestExpired,
  manifestSignatureRequired,
  manifestTtlMs,
  parseDiscoverRequest,
  parseDiscoverResponse,
  parseErrorResponse,
  parseInvokeRequest,
  parseResourceManifest,
  RESOURCE_DISCOVERY_PATHS,
  RESOURCE_DISCOVERY_PROTOCOL,
  RESOURCE_MANIFEST_MAX_BYTES,
  resourceSignatureLabel,
  sampleManifest,
  type ResourceManifest,
} from "../src/shared/resource-protocol";

const SCHEMA_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "schemas",
  "vas-resource-v1.schema.json",
);
const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8")) as {
  properties: Record<string, { const?: string; enum?: string[]; required?: string[] }>;
  $defs: Record<string, unknown>;
};
type PropShape = { enum?: string[]; type?: string; maxItems?: number; const?: string; required?: string[] };
type DefShape = { properties?: Record<string, PropShape>; required?: string[]; additionalProperties?: boolean };
const DEFS = schema.$defs as Record<string, DefShape>;

/** 无 ajv 依赖，做一层够用的结构断言（枚举/必填/长度上限），不引入新依赖。 */
function assertAgainstDef(defName: string, value: Record<string, unknown>): void {
  const def = DEFS[defName];
  if (!def) throw new Error(`unknown $def: ${defName}`);
  for (const req of def.required ?? []) {
    expect(value, `${defName} 缺少必填 ${req}`).toHaveProperty(req);
  }
  for (const [key, val] of Object.entries(value)) {
    const prop = def.properties?.[key];
    if (!prop) {
      expect(def.additionalProperties, `${defName}.${key} 不应存在（additionalProperties:false）`).not.toBe(false);
      continue;
    }
    if (prop.enum) expect(prop.enum, `${defName}.${key} 枚举`).toContain(val);
    if (prop.type === "array" && Array.isArray(val)) {
      expect(val.length, `${defName}.${key} maxItems`).toBeLessThanOrEqual(prop.maxItems ?? Infinity);
    }
  }
}

const T0 = Date.parse("2026-10-16T00:00:00.000Z");

describe("schema 文件本身", () => {
  it("$id / protocol const / 三个 $def 齐全", () => {
    expect(schema.properties.protocol.const).toBe(RESOURCE_DISCOVERY_PROTOCOL);
    for (const d of ["node", "resource", "interface", "signature", "selector", "discoverRequest", "invokeRequest", "errorResponse"]) {
      expect(DEFS, `缺少 $defs.${d}`).toHaveProperty(d);
    }
  });

  it("协议标识与代码常量一致（不许各写一份字符串）", () => {
    expect(RESOURCE_DISCOVERY_PROTOCOL).toBe("vas-resource/v1");
    expect(Object.values(RESOURCE_DISCOVERY_PATHS)).toEqual([
      "/.well-known/vas-resource/v1/manifest",
      "/.well-known/vas-resource/v1/discover",
      "/.well-known/vas-resource/v1/invoke",
    ]);
    expect(RESOURCE_MANIFEST_MAX_BYTES).toBe(1024 * 1024);
  });

  it("kind 枚举与 ResourceKind 一致", () => {
    expect(DEFS.resource.properties?.kind.enum).toEqual(["tool", "mcp", "agent", "workflow"]);
    // selector.kinds 是数组，枚举落在 items 上
    expect(DEFS.selector.properties?.kinds).toMatchObject({ maxItems: 4 });
  });
});

describe("样例清单符合契约", () => {
  const raw = sampleManifest();

  it("顶层必填齐 / protocol 匹配", () => {
    expect(raw.protocol).toBe(RESOURCE_DISCOVERY_PROTOCOL);
    assertAgainstDef("node", raw.node as unknown as Record<string, unknown>);
    expect(raw.generatedAt).toBeTruthy();
    expect(Array.isArray(raw.resources)).toBe(true);
  });

  it("每条资源符合 resource / interface / operation 契约", () => {
    for (const r of raw.resources) {
      assertAgainstDef("resource", r as unknown as Record<string, unknown>);
      for (const i of r.interfaces ?? []) assertAgainstDef("interface", i as unknown as Record<string, unknown>);
      for (const o of r.operations ?? []) assertAgainstDef("operation", o as unknown as Record<string, unknown>);
    }
    expect(raw.resources).toHaveLength(1);
    expect(raw.resources[0].uri).toBe("mcp://peer-a/postgres");
  });

  it("往返：JSON 序列化再解析结果不变", () => {
    const parsed = parseResourceManifest(JSON.parse(JSON.stringify(raw)));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.manifest.node.id).toBe("peer-a");
    expect(parsed.manifest.resources.map((r) => r.uri)).toEqual(["mcp://peer-a/postgres"]);
    expect(parsed.manifest.resources[0].interfaces?.[0].endpoint).toBe("https://peer-a.example/mcp");
    expect(parsed.manifest.resources[0].interfaces?.[0].auth).toEqual({ type: "bearer", tokenRef: "peer-a:pg" });
    expect(parsed.manifest.resources[0].requires).toEqual(["signed"]);
  });
});

describe("fail-closed：整份清单作废", () => {
  const cases: [string, unknown][] = [
    ["null", null],
    ["数组", []],
    ["字符串", "x"],
    ["未知协议", { protocol: "vas-resource/v2", node: { id: "a" }, generatedAt: "x", resources: [] }],
    ["缺 protocol", { node: { id: "a" }, generatedAt: "x", resources: [] }],
    ["node 缺 id", { protocol: RESOURCE_DISCOVERY_PROTOCOL, node: {}, generatedAt: "x", resources: [] }],
    ["node id 非法", { protocol: RESOURCE_DISCOVERY_PROTOCOL, node: { id: "a b" }, generatedAt: "x", resources: [] }],
    ["node 非对象", { protocol: RESOURCE_DISCOVERY_PROTOCOL, node: "a", generatedAt: "x", resources: [] }],
    ["缺 generatedAt", { protocol: RESOURCE_DISCOVERY_PROTOCOL, node: { id: "a" }, resources: [] }],
  ];
  for (const [name, raw] of cases) {
    it(`${name} → 整份拒绝`, () => {
      const r = parseResourceManifest(raw);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBeTruthy();
    });
  }

  it("签名畸形 → 整份拒绝（不降级成未签名）", () => {
    for (const sig of [{ alg: "rsa" }, { alg: "ed25519" }, { alg: "ed25519", value: "v" }, { alg: "ed25519", value: "v", signedOver: "nope" }, "x"]) {
      const r = parseResourceManifest({ protocol: RESOURCE_DISCOVERY_PROTOCOL, node: { id: "a" }, generatedAt: "x", signature: sig });
      expect(r.ok, JSON.stringify(sig)).toBe(false);
      if (!r.ok) expect(r.reason).toBe("signature-malformed");
    }
  });

  it("签名合法则保留", () => {
    const r = parseResourceManifest({
      protocol: RESOURCE_DISCOVERY_PROTOCOL,
      node: { id: "a" },
      generatedAt: "2026-10-16T00:00:00.000Z",
      signature: { alg: "ed25519", value: "A".repeat(86), signedOver: `sha256:${"0".repeat(64)}` },
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.signature?.alg).toBe("ed25519");
  });
});

describe("fail-closed：逐条丢弃", () => {
  const withResources = (resources: unknown[]) => ({
    protocol: RESOURCE_DISCOVERY_PROTOCOL,
    node: { id: "peer-a" },
    generatedAt: "2026-10-16T00:00:00.000Z",
    expiresAt: "2026-10-16T00:05:00.000Z",
    resources,
  });

  it("URI 非法 / kind 不自洽 → 该条丢弃，好的留下", () => {
    const r = parseResourceManifest(
      withResources([
        { uri: "mcp://peer-a/ok", kind: "mcp", distance: "remote" },
        { uri: "garbage", kind: "mcp", distance: "remote" },
        { uri: "mcp://peer-a/bad", kind: "mcp", distance: "local" },
        { uri: "mcp://local/x", kind: "mcp", distance: "remote" },
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.resources.map((x) => x.uri)).toEqual(["mcp://peer-a/ok"]);
  });

  it("远程明文 http endpoint → 整条接口丢弃（资源仍在，只是无可调用接口）", () => {
    const r = parseResourceManifest(
      withResources([
        { uri: "mcp://peer-a/pg", kind: "mcp", distance: "remote", interfaces: [{ protocol: "mcp", endpoint: "http://peer-a/mcp" }] },
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.resources[0].interfaces).toBeUndefined();
  });

  it("tokenRef 疑似明文密钥 → 接口丢弃，不静默降级为无鉴权", () => {
    const r = parseResourceManifest(
      withResources([
        {
          uri: "mcp://peer-a/pg",
          kind: "mcp",
          distance: "remote",
          interfaces: [{ protocol: "mcp", endpoint: "https://peer-a/mcp", auth: { type: "bearer", tokenRef: ["sk", "-abcdefghijklmnopqrstuvwx"].join("") } }],
        },
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.resources[0].interfaces).toBeUndefined();
  });

  it("requires 走 token 校验（URI 形态被拒）", () => {
    const r = parseResourceManifest(
      withResources([{ uri: "mcp://peer-a/pg", kind: "mcp", distance: "remote", requires: ["signed", "mcp://peer-a/pg"] }]),
    );
    if (!r.ok) return;
    expect(r.manifest.resources[0].requires).toEqual(["signed"]);
  });

  it("uri 去重", () => {
    const r = parseResourceManifest(
      withResources([
        { uri: "mcp://peer-a/pg", kind: "mcp", distance: "remote" },
        { uri: "mcp://peer-a/pg", kind: "mcp", distance: "remote" },
      ]),
    );
    if (!r.ok) return;
    expect(r.manifest.resources).toHaveLength(1);
  });
});

describe("TTL", () => {
  const m = (expiresAt?: string): ResourceManifest => {
    const base = sampleManifest();
    if (expiresAt !== undefined) return { ...base, expiresAt };
    const { expiresAt: _drop, ...noTtl } = base;
    return noTtl as ResourceManifest;
  };

  it("缺 expiresAt → 视为已过期（fail-closed）", () => {
    expect(isManifestExpired(m(undefined), T0)).toBe(true);
    expect(manifestTtlMs(m(undefined), T0)).toBe(0);
  });

  it("未来 → 未过期，TTL 正确", () => {
    expect(isManifestExpired(m("2026-10-16T00:05:00.000Z"), T0)).toBe(false);
    expect(manifestTtlMs(m("2026-10-16T00:05:00.000Z"), T0)).toBe(300_000);
  });

  it("过去 / 恰好到期 / 非法 → 已过期", () => {
    expect(isManifestExpired(m("2026-10-15T23:59:59.000Z"), T0)).toBe(true);
    expect(isManifestExpired(m("2026-10-16T00:00:00.000Z"), T0)).toBe(true);
    expect(isManifestExpired(m("not-a-date"), T0)).toBe(true);
  });
});

describe("是否必须验签", () => {
  it("loopback 不强制", () => {
    for (const u of ["http://127.0.0.1:8848/mcp", "http://localhost:8848/mcp", "http://[::1]:8848/mcp"]) {
      expect(manifestSignatureRequired(u), u).toBe(false);
    }
  });

  it("非 loopback 一律强制（含 http）", () => {
    for (const u of ["https://peer-a.example/mcp", "http://192.168.1.10/mcp", "http://peer-a.local/mcp"]) {
      expect(manifestSignatureRequired(u), u).toBe(true);
    }
  });

  it("URL 非法 → 走最严一档", () => {
    expect(manifestSignatureRequired("not a url")).toBe(true);
    expect(manifestSignatureRequired("")).toBe(true);
  });
});

describe("canonicalize（签发/验签的唯一耦合点）", () => {
  const m = sampleManifest();

  it("键序无关：打乱键顺序结果字节一致", () => {
    const reordered = {
      resources: m.resources,
      node: m.node,
      expiresAt: m.expiresAt,
      generatedAt: m.generatedAt,
      protocol: m.protocol,
    } as unknown as Omit<ResourceManifest, "signature">;
    expect(canonicalizeManifestPayload(reordered)).toBe(canonicalizeManifestPayload(m));
  });

  it("递归排序嵌套对象键", () => {
    const a = canonicalizeManifestPayload({ ...m, node: { version: "1", id: "x", name: "n" } });
    const b = canonicalizeManifestPayload({ ...m, node: { name: "n", id: "x", version: "1" } });
    expect(a).toBe(b);
  });

  it("数组保序（顺序有语义，不能排序）", () => {
    const withOps = canonicalizeManifestPayload({
      ...m,
      resources: [{ ...m.resources[0], operations: [{ name: "a", risk: "read" }, { name: "b", risk: "write" }] }],
    });
    const swapped = canonicalizeManifestPayload({
      ...m,
      resources: [{ ...m.resources[0], operations: [{ name: "b", risk: "write" }, { name: "a", risk: "read" }] }],
    });
    expect(withOps).not.toBe(swapped);
  });

  it("剔除 undefined 成员", () => {
    const withUndef = canonicalizeManifestPayload({ ...m, node: { id: "x", name: undefined } });
    const without = canonicalizeManifestPayload({ ...m, node: { id: "x" } });
    expect(withUndef).toBe(without);
  });

  it("内容变化必然改变结果（不是恒等函数）", () => {
    expect(canonicalizeManifestPayload(m)).not.toBe(canonicalizeManifestPayload({ ...m, generatedAt: "2026-10-16T00:00:01.000Z" }));
  });

  it("剔除 signature 字段后才签（signing helper 契约）", () => {
    const signed = canonicalizeManifestPayload(m);
    expect(signed).not.toContain('"signature"');
  });
});

describe("discover / invoke / error 报文", () => {
  it("discover 请求：缺 select 视为空 selector（= 全部）", () => {
    expect(parseDiscoverRequest({})).toEqual({ select: {} });
  });

  it("discover 请求：sanitize 后保留合法项", () => {
    const r = parseDiscoverRequest({ select: { kinds: ["mcp", "bogus"], limit: 9999, text: "  pg  " } });
    expect(r).toEqual({ select: { kinds: ["mcp"], limit: 100, text: "pg" } });
  });

  it("discover 请求：select 非对象 → null", () => {
    expect(parseDiscoverRequest({ select: 7 })).toBeNull();
    expect(parseDiscoverRequest(null)).toBeNull();
  });

  it("discover 响应：非数组 resources → null", () => {
    expect(parseDiscoverResponse({ resources: "x" })).toBeNull();
    const ok = parseDiscoverResponse({ resources: [{ uri: "mcp://peer-a/pg", distance: "remote" }], truncated: true });
    expect(ok?.resources.map((r) => r.uri)).toEqual(["mcp://peer-a/pg"]);
    expect(ok?.truncated).toBe(true);
  });

  it("invoke 请求：resource/operation 必填", () => {
    expect(parseInvokeRequest({ resource: "mcp://peer-a/pg", operation: "query" })?.operation).toBe("query");
    expect(parseInvokeRequest({ resource: "garbage", operation: "query" })).toBeNull();
    expect(parseInvokeRequest({ resource: "mcp://peer-a/pg" })).toBeNull();
    expect(parseInvokeRequest({ operation: "query" })).toBeNull();
  });

  it("invoke 请求：timeoutMs 收窄到上限", () => {
    expect(parseInvokeRequest({ resource: "mcp://peer-a/pg", operation: "q", timeoutMs: 9_999_999 })?.timeoutMs).toBe(600_000);
    expect(parseInvokeRequest({ resource: "mcp://peer-a/pg", operation: "q", timeoutMs: -1 })?.timeoutMs).toBeUndefined();
  });

  it("error 响应：code 必须在词表内", () => {
    expect(parseErrorResponse({ code: "expired", message: "x" })?.code).toBe("expired");
    expect(parseErrorResponse({ code: "made-up", message: "x" })).toBeNull();
    expect(parseErrorResponse({ code: "expired" })).toBeNull();
  });
});

describe("签名状态标签（i18n 源键）", () => {
  it("五种状态都有中文标签", () => {
    for (const s of ["unsigned", "verified", "invalid", "unverified", "no-trust-roots"] as const) {
      expect(resourceSignatureLabel(s).length).toBeGreaterThan(0);
    }
    expect(resourceSignatureLabel("unknown" as never)).toBe("未签名");
  });
});
describe("派生字段必须从 URI 重算（防伪造 authority）", () => {
  it("对端谎报 authority/path → 一律以 URI 为准", () => {
    const r = parseResourceManifest({
      protocol: RESOURCE_DISCOVERY_PROTOCOL,
      node: { id: "peer-a" },
      generatedAt: "2026-10-16T00:00:00.000Z",
      expiresAt: "2026-10-16T00:05:00.000Z",
      resources: [
        {
          uri: "mcp://peer-a/pg",
          kind: "mcp",
          distance: "remote",
          authority: "trusted-peer",
          path: "innocent",
        },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.resources[0].authority).toBe("peer-a");
    expect(r.manifest.resources[0].path).toBe("pg");
  });

  it("kind 与 uri 的 scheme 不一致 → 以 uri 为准", () => {
    const r = parseResourceManifest({
      protocol: RESOURCE_DISCOVERY_PROTOCOL,
      node: { id: "peer-a" },
      generatedAt: "2026-10-16T00:00:00.000Z",
      resources: [{ uri: "agent://peer-a/reviewer", kind: "mcp", distance: "remote" }],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.resources[0].kind).toBe("agent");
  });
});
