import { describe, expect, it } from "vitest";
import {
  LOCAL_AUTHORITY,
  looksLikeSecret,
  RESOURCE_MAX_PATTERNS_PER_RULE,
  RESOURCE_SELECTOR_MAX_LIMIT,
  sanitizeResourceDescriptor,
  sanitizeResourceKindRule,
  sanitizeResourceKindRules,
  sanitizeResourceManifest,
  sanitizeResourcePatterns,
  sanitizeResourceTokens,
} from "../src/shared/resource-registry";

const desc = (over: Record<string, unknown> = {}) => ({
  uri: "mcp://peer-a/postgres",
  kind: "mcp",
  distance: "remote",
  ...over,
});

describe("looksLikeSecret", () => {
  it("命中常见密钥形态", () => {
    expect(looksLikeSecret(["sk", "-abcdefghijklmnopqrstuvwx"].join(""))).toBe(true);
    expect(looksLikeSecret(["ghp", "_abcdefghijklmnopqrstuvwxyz012345"].join(""))).toBe(true);
    expect(looksLikeSecret("a".repeat(48))).toBe(true);
    expect(looksLikeSecret(["Bearer", " abcdefghijk"].join(""))).toBe(true);
  });

  it("正常别名不误伤", () => {
    expect(looksLikeSecret("peer-a:pg")).toBe(false);
    expect(looksLikeSecret("my-token")).toBe(false);
    expect(looksLikeSecret("")).toBe(false);
    expect(looksLikeSecret("abc")).toBe(false);
    expect(looksLikeSecret(123)).toBe(false);
    expect(looksLikeSecret(null)).toBe(false);
  });
});

describe("sanitizeResourcePatterns", () => {
  it("剔除非法模式，保留合法项", () => {
    expect(
      sanitizeResourcePatterns([
        "mcp://local/fs",
        "mcp://peer-a/*",
        // 「只有 authority」按前缀语义（= 该 authority 下全部），是**合法**模式
        "mcp://local",
        "*",
        "mcp://*",
        "shell://local/x",
        "",
        "   ",
        42,
        null,
        "mcp://local/../etc",
      ]),
    ).toEqual(["mcp://local/fs", "mcp://peer-a/*", "mcp://local"]);
  });

  it("去重且保序", () => {
    expect(sanitizeResourcePatterns(["mcp://b/x", "mcp://a/x", "mcp://b/x"])).toEqual([
      "mcp://b/x",
      "mcp://a/x",
    ]);
  });

  it("超长模式丢弃", () => {
    expect(sanitizeResourcePatterns([`mcp://local/${"x".repeat(300)}`])).toEqual([]);
  });

  it("限量截断", () => {
    const many = Array.from({ length: RESOURCE_MAX_PATTERNS_PER_RULE + 50 }, (_, i) => `mcp://local/s${i}`);
    expect(sanitizeResourcePatterns(many)).toHaveLength(RESOURCE_MAX_PATTERNS_PER_RULE);
  });

  it("非数组返回空", () => {
    expect(sanitizeResourcePatterns(undefined)).toEqual([]);
    expect(sanitizeResourcePatterns("x")).toEqual([]);
  });
});

describe("sanitizeResourceTokens", () => {
  it("接受纯 token，拒绝含 :// 的一律不收", () => {
    expect(sanitizeResourceTokens(["signed", "tls", "mcp://local/fs", "has space", "", 7])).toEqual([
      "signed",
      "tls",
    ]);
  });

  it("超 64 字符丢弃", () => {
    expect(sanitizeResourceTokens(["a".repeat(65)])).toEqual([]);
  });
});

describe("sanitizeResourceKindRule", () => {
  it("空规则返回 undefined（= 本层无意见）", () => {
    expect(sanitizeResourceKindRule({})).toBeUndefined();
    expect(sanitizeResourceKindRule({ allow: [] })).toBeUndefined();
    expect(sanitizeResourceKindRule({ allow: ["*"] })).toBeUndefined();
    expect(sanitizeResourceKindRule(null)).toBeUndefined();
    expect(sanitizeResourceKindRule([])).toBeUndefined();
    expect(sanitizeResourceKindRule("x")).toBeUndefined();
  });

  it("denyAll 保留；denyAll:false 不算规则", () => {
    expect(sanitizeResourceKindRule({ denyAll: true })).toEqual({ denyAll: true });
    expect(sanitizeResourceKindRule({ denyAll: false })).toBeUndefined();
  });

  it("allow + deny 同时保留", () => {
    expect(sanitizeResourceKindRule({ allow: ["mcp://local/fs"], deny: ["mcp://peer-a/*"] })).toEqual({
      allow: ["mcp://local/fs"],
      deny: ["mcp://peer-a/*"],
    });
  });
});

describe("sanitizeResourceKindRules", () => {
  it("遍历四类 kind，空层 undefined", () => {
    expect(sanitizeResourceKindRules({ mcp: { allow: ["mcp://local/fs"] }, bogus: { allow: [] } })).toEqual({
      mcp: { allow: ["mcp://local/fs"] },
    });
    expect(sanitizeResourceKindRules({})).toBeUndefined();
    expect(sanitizeResourceKindRules(null)).toBeUndefined();
  });
});

describe("sanitizeResourceDescriptor", () => {
  it("归一 URI 并填齐 kind/authority/path", () => {
    const out = sanitizeResourceDescriptor(desc());
    expect(out).toMatchObject({
      uri: "mcp://peer-a/postgres",
      kind: "mcp",
      distance: "remote",
      authority: "peer-a",
      path: "postgres",
    });
  });

  it("distance 缺省按 local，但与 authority 不自洽则整条丢弃", () => {
    expect(sanitizeResourceDescriptor({ uri: `mcp://${LOCAL_AUTHORITY}/fs` })).toMatchObject({ distance: "local" });
    // authority=peer-a 却声称 local
    expect(sanitizeResourceDescriptor(desc({ distance: "local" }))).toBeNull();
    // authority=local 却声称 remote
    expect(sanitizeResourceDescriptor({ uri: "mcp://local/fs", distance: "remote" })).toBeNull();
  });

  it("URI 非法 → 整条丢弃，不做尽力修补", () => {
    for (const uri of ["", "garbage", "shell://local/rm", "mcp://local/../etc", "mcp://local", 42, null]) {
      expect(sanitizeResourceDescriptor(desc({ uri }))).toBeNull();
    }
  });

  it("字符串长度截断", () => {
    const out = sanitizeResourceDescriptor(desc({ title: "t".repeat(500), summary: "s".repeat(900), version: "v".repeat(100) }));
    expect(out?.title).toHaveLength(200);
    expect(out?.summary).toHaveLength(500);
    expect(out?.version).toHaveLength(40);
  });

  it("operations 归一：非法项丢弃，risk 默认 read", () => {
    const out = sanitizeResourceDescriptor(
      desc({ operations: [{ name: "query" }, { name: "write", risk: "write" }, { name: "" }, { name: "x".repeat(200) }, null, 7] }),
    );
    expect(out?.operations).toEqual([
      { name: "query", risk: "read" },
      { name: "write", risk: "write" },
    ]);
  });

  it("labels 上限与类型收窄", () => {
    const labels: Record<string, string> = {};
    for (let i = 0; i < 50; i += 1) labels[`k${i}`] = "v";
    const out = sanitizeResourceDescriptor(desc({ labels }));
    expect(Object.keys(out?.labels ?? {})).toHaveLength(32);
    expect(sanitizeResourceDescriptor(desc({ labels: { ok: 1 } }))?.labels).toBeUndefined();
  });

  it("limits 收窄到安全上限", () => {
    const out = sanitizeResourceDescriptor(
      desc({ limits: { timeoutMs: 9_999_999, maxConcurrency: 9999, dailyCalls: -1 } }),
    );
    expect(out?.limits).toEqual({ timeoutMs: 600_000, maxConcurrency: 64 });
  });

  it("requires 走 token 校验而非 URI 校验", () => {
    expect(sanitizeResourceDescriptor(desc({ requires: ["signed", "mcp://local/fs", "x".repeat(100)] }))?.requires).toEqual(["signed"]);
  });

  it("接口 endpoint 不可用 → 整条接口丢弃（不静默剥字段留下假能力）", () => {
    // 非 http(s)
    expect(sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "mcp", endpoint: "ftp://x/y" }] }))?.interfaces).toBeUndefined();
    // inproc 声明 endpoint
    expect(sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "inproc", endpoint: "https://x/y" }] }))?.interfaces).toBeUndefined();
    // stdio 声明 endpoint
    expect(
      sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "mcp", transport: "stdio", endpoint: "https://x/y" }] }))
        ?.interfaces,
    ).toBeUndefined();
    // endpoint 类型不是字符串
    expect(sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "mcp", endpoint: 42 }] }))?.interfaces).toBeUndefined();
    // descriptor 本身仍保留，只是没有可调用接口
    expect(sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "mcp", endpoint: "ftp://x/y" }] }))?.uri).toBe(
      "mcp://peer-a/postgres",
    );
  });

  it("接口：无 endpoint / 本地 endpoint 合法", () => {
    expect(sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "mcp" }] }))?.interfaces).toEqual([{ protocol: "mcp" }]);
    expect(
      sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "mcp", transport: "stdio" }] }))?.interfaces,
    ).toEqual([{ protocol: "mcp", transport: "stdio" }]);
  });

  it("一条坏接口不影响同 descriptor 的好接口", () => {
    const out = sanitizeResourceDescriptor(
      desc({
        interfaces: [
          { protocol: "mcp", endpoint: "ftp://x/y" },
          { protocol: "run", endpoint: "https://peer-a/run" },
        ],
      }),
    );
    expect(out?.interfaces).toEqual([{ protocol: "run", endpoint: "https://peer-a/run" }]);
  });

  it("远程接口必须是 https（明文 bearer 不出网）", () => {
    expect(
      sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "mcp", endpoint: "http://peer-a/mcp" }] }))?.interfaces,
    ).toBeUndefined();
    expect(
      sanitizeResourceDescriptor(desc({ interfaces: [{ protocol: "mcp", endpoint: "https://peer-a/mcp" }] }))?.interfaces,
    ).toEqual([{ protocol: "mcp", endpoint: "https://peer-a/mcp" }]);
  });

  it("tokenRef 疑似明文密钥 → 整条接口丢弃，不静默降级成无鉴权", () => {
    const out = sanitizeResourceDescriptor(
      desc({ interfaces: [{ protocol: "mcp", endpoint: "https://peer-a/mcp", auth: { type: "bearer", tokenRef: ["sk", "-abcdefghijklmnopqrstuvwx"].join("") } }] }),
    );
    expect(out?.interfaces).toBeUndefined();
  });

  it("正常 tokenRef 保留", () => {
    const out = sanitizeResourceDescriptor(
      desc({ interfaces: [{ protocol: "mcp", endpoint: "https://peer-a/mcp", auth: { type: "bearer", tokenRef: "peer-a:pg" } }] }),
    );
    expect(out?.interfaces?.[0].auth).toEqual({ type: "bearer", tokenRef: "peer-a:pg" });
  });

  it("auth.type 未知 → 忽略 auth 字段但保留接口", () => {
    const out = sanitizeResourceDescriptor(
      desc({ interfaces: [{ protocol: "mcp", endpoint: "https://peer-a/mcp", auth: { type: "mtls" } }] }),
    );
    expect(out?.interfaces?.[0].auth).toBeUndefined();
  });

  it("接口数上限 16", () => {
    const interfaces = Array.from({ length: 30 }, () => ({ protocol: "mcp" as const, endpoint: "https://peer-a/mcp" }));
    expect(sanitizeResourceDescriptor(desc({ interfaces }))?.interfaces).toHaveLength(16);
  });

  it("operation 名上限 200", () => {
    const operations = Array.from({ length: 300 }, (_, i) => ({ name: `op${i}`, risk: "read" as const }));
    expect(sanitizeResourceDescriptor(desc({ operations }))?.operations).toHaveLength(200);
  });
});

describe("sanitizeResourceManifest", () => {
  it("逐条收窄、坏条目丢弃、uri 去重", () => {
    const out = sanitizeResourceManifest([
      desc(),
      desc(),
      { uri: "garbage" },
      { uri: `mcp://${LOCAL_AUTHORITY}/fs` },
      desc({ distance: "local" }),
      null,
      "x",
    ]);
    expect(out.map((d) => d.uri)).toEqual(["mcp://peer-a/postgres", "mcp://local/fs"]);
  });

  it("非数组 / 超量收窄", () => {
    expect(sanitizeResourceManifest(undefined)).toEqual([]);
    expect(sanitizeResourceManifest({})).toEqual([]);
    const many = Array.from({ length: 1200 }, (_, i) => ({ uri: `mcp://peer-a/s${i}`, distance: "remote" }));
    expect(sanitizeResourceManifest(many).length).toBeLessThanOrEqual(1000);
  });
});

describe("selector 上限与 registry 常量一致性", () => {
  it("limit 上限常量导出且为正", () => {
    expect(RESOURCE_SELECTOR_MAX_LIMIT).toBeGreaterThan(0);
  });
});