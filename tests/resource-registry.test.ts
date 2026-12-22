import { describe, expect, it } from "vitest";
import {
  formatResourceURI,
  isResourceKind,
  isValidAuthority,
  isValidResourceURI,
  LOCAL_AUTHORITY,
  matchesGrant,
  matchesSelector,
  normalizeSelectorLimit,
  parseResourceURI,
  RESOURCE_KINDS,
  RESOURCE_SELECTOR_DEFAULT_LIMIT,
  RESOURCE_SELECTOR_MAX_LIMIT,
  selectResources,
  type ResourceDescriptor,
} from "../src/shared/resource-registry";

function desc(uri: string, extra: Partial<ResourceDescriptor> = {}): ResourceDescriptor {
  const parsed = parseResourceURI(uri);
  if (!parsed) throw new Error(`bad test uri: ${uri}`);
  return { uri, kind: parsed.kind, distance: "local", authority: parsed.authority, path: parsed.path, ...extra };
}

describe("parseResourceURI", () => {
  it("解析四类资源与显式 local authority", () => {
    expect(parseResourceURI("tool://local/kb.search")).toEqual({
      kind: "tool",
      authority: "local",
      path: "kb.search",
    });
    expect(parseResourceURI("mcp://peer-a/postgres")).toEqual({
      kind: "mcp",
      authority: "peer-a",
      path: "postgres",
    });
    expect(parseResourceURI("agent://local/reviewer")).toMatchObject({ kind: "agent" });
    expect(parseResourceURI("workflow://peer-b/etl/nightly")).toMatchObject({
      kind: "workflow",
      authority: "peer-b",
      path: "etl/nightly",
    });
  });

  it("缺省 authority 归一为 local", () => {
    expect(parseResourceURI("mcp:///fs")).toEqual({ kind: "mcp", authority: LOCAL_AUTHORITY, path: "fs" });
  });

  it("format 回写规范形式（非规范输入归一为 local）", () => {
    for (const uri of ["tool://local/kb.search", "workflow://peer-b/etl/nightly", "mcp://local/fs"]) {
      expect(formatResourceURI(parseResourceURI(uri)!)).toBe(uri);
    }
    expect(formatResourceURI(parseResourceURI("mcp:///fs")!)).toBe("mcp://local/fs");
  });

  it("非法输入一律 null，绝不尽力解析", () => {
    const bad = [
      "",
      "   ",
      "mcp:/fs",
      "mcp//peer-a/fs",
      "shell://local/rm", // 未知 kind
      "MCP://local/fs", // 大写 kind
      "mcp://local", // 缺 path
      "mcp://local/",
      "mcp://local//fs", // 空段
      "mcp://local/../etc", // 路径穿越
      "mcp://local/a/../b",
      "mcp://bad authority/fs", // authority 空格
      "mcp://local/UPPER", // path 大写
      `mcp://local/${"x".repeat(200)}`, // 超长
      123,
      null,
      undefined,
      {},
    ];
    for (const raw of bad) {
      expect(parseResourceURI(raw as unknown)).toBeNull();
    }
  });

  it("isValidResourceURI 与 parse 同源", () => {
    expect(isValidResourceURI("mcp://peer-a/postgres")).toBe(true);
    expect(isValidResourceURI("shell://local/rm")).toBe(false);
  });

  it("种类与 authority 收窄", () => {
    expect(RESOURCE_KINDS).toEqual(["tool", "mcp", "agent", "workflow"]);
    expect(isResourceKind("mcp")).toBe(true);
    expect(isResourceKind("MCP")).toBe(false);
    expect(isValidAuthority("peer-a")).toBe(true);
    expect(isValidAuthority("a/b")).toBe(false);
  });
});

describe("matchesGrant", () => {
  it("精确匹配", () => {
    expect(matchesGrant("mcp://peer-a/postgres", "mcp://peer-a/postgres")).toBe(true);
    expect(matchesGrant("mcp://peer-a/postgres", "mcp://peer-a/mysql")).toBe(false);
    expect(matchesGrant("mcp://peer-a/postgres", "mcp://local/postgres")).toBe(false);
    expect(matchesGrant("mcp://peer-a/postgres", "tool://peer-a/postgres")).toBe(false);
  });

  it("省略 authority 的精确写法等价于 local", () => {
    expect(matchesGrant("mcp:///fs", "mcp://local/fs")).toBe(true);
  });

  it("authority 通配命中该 authority 全部", () => {
    expect(matchesGrant("mcp://peer-a/*", "mcp://peer-a/postgres")).toBe(true);
    expect(matchesGrant("mcp://peer-a/*", "mcp://peer-a/db/primary")).toBe(true);
    expect(matchesGrant("mcp://peer-a/*", "mcp://local/postgres")).toBe(false);
  });

  it("通配只在段边界生效，不命中前缀相似的 authority", () => {
    expect(matchesGrant("mcp://peer-a/*", "mcp://peer-a-evil/x")).toBe(false);
    expect(matchesGrant("mcp://peer-a/db/*", "mcp://peer-a/dbx")).toBe(false);
    expect(matchesGrant("mcp://peer-a/db/*", "mcp://peer-a/db")).toBe(true);
    expect(matchesGrant("mcp://peer-a/db/*", "mcp://peer-a/db/primary")).toBe(true);
    expect(matchesGrant("mcp://peer-a/db/*", "mcp://peer-a/other")).toBe(false);
  });

  it("裸通配与非法模式一律不命中（防一键放开全部远端）", () => {
    expect(matchesGrant("*", "mcp://peer-a/postgres")).toBe(false);
    expect(matchesGrant("mcp://*", "mcp://peer-a/postgres")).toBe(false);
    expect(matchesGrant("mcp://peer-a*", "mcp://peer-a-evil/x")).toBe(false);
    expect(matchesGrant("", "mcp://peer-a/postgres")).toBe(false);
    expect(matchesGrant("   ", "mcp://peer-a/postgres")).toBe(false);
  });

  it("目标 URI 非法时不命中", () => {
    expect(matchesGrant("mcp://peer-a/*", "shell://peer-a/x")).toBe(false);
    expect(matchesGrant("mcp://peer-a/*", "garbage")).toBe(false);
  });
});

describe("normalizeSelectorLimit", () => {
  it("缺省 / 非法回落到 20，超限截到 100", () => {
    expect(normalizeSelectorLimit(undefined)).toBe(RESOURCE_SELECTOR_DEFAULT_LIMIT);
    expect(normalizeSelectorLimit("x")).toBe(RESOURCE_SELECTOR_DEFAULT_LIMIT);
    expect(normalizeSelectorLimit(0)).toBe(RESOURCE_SELECTOR_DEFAULT_LIMIT);
    expect(normalizeSelectorLimit(-3)).toBe(RESOURCE_SELECTOR_DEFAULT_LIMIT);
    expect(normalizeSelectorLimit(7.9)).toBe(7);
    expect(normalizeSelectorLimit(9999)).toBe(RESOURCE_SELECTOR_MAX_LIMIT);
  });
});

describe("matchesSelector", () => {
  const pool: ResourceDescriptor[] = [
    desc("mcp://peer-a/postgres", {
      distance: "remote",
      title: "Postgres 只读",
      operations: [{ name: "query", risk: "read" }],
      labels: { domain: "analysis", difficulty: "standard" },
    }),
    desc("mcp://local/fs", { title: "项目文件" }),
    desc("tool://local/kb.search", { labels: { domain: "analysis" } }),
    desc("agent://local/reviewer", { title: "代码评审" }),
  ];

  it("缺省 selector 全通过", () => {
    for (const d of pool) expect(matchesSelector(undefined, d)).toBe(true);
  });

  it("按 kinds / authorities 过滤（filter 保序，排序由 selectResources 负责）", () => {
    expect(pool.filter((d) => matchesSelector({ kinds: ["mcp"] }, d)).map((d) => d.uri)).toEqual([
      "mcp://peer-a/postgres",
      "mcp://local/fs",
    ]);
    expect(pool.filter((d) => matchesSelector({ authorities: ["peer-a"] }, d)).map((d) => d.uri)).toEqual([
      "mcp://peer-a/postgres",
    ]);
  });

  it("pathPrefix 落在段边界上", () => {
    const one: ResourceDescriptor = desc("mcp://peer-a/db/primary");
    expect(matchesSelector({ pathPrefix: "mcp://peer-a/db" }, one)).toBe(true);
    expect(matchesSelector({ pathPrefix: "mcp://peer-a/" }, one)).toBe(true);
    expect(matchesSelector({ pathPrefix: "mcp://peer-b/" }, one)).toBe(false);
  });

  it("labels 需全等匹配", () => {
    expect(matchesSelector({ labels: { domain: "analysis" } }, pool[0])).toBe(true);
    expect(matchesSelector({ labels: { domain: "analysis" } }, pool[1])).toBe(false);
    expect(matchesSelector({ labels: { domain: "analysis", difficulty: "standard" } }, pool[0])).toBe(true);
    expect(matchesSelector({ labels: { difficulty: "standard" } }, pool[1])).toBe(false);
  });

  it("text 命中 title / summary / operations，不区分大小写", () => {
    expect(matchesSelector({ text: "postgres" }, pool[0])).toBe(true);
    expect(matchesSelector({ text: "QUERY" }, pool[0])).toBe(true);
    expect(matchesSelector({ text: "文件" }, pool[1])).toBe(true);
    expect(matchesSelector({ text: "不存在" }, pool[0])).toBe(false);
  });

  it("descriptor.uri 非法时一律不通过", () => {
    expect(matchesSelector(undefined, { ...pool[1], uri: "garbage" })).toBe(false);
  });

  it("selectResources：先过滤后截断，结果按 uri 排序", () => {
    expect(selectResources(pool).map((d) => d.uri)).toEqual([
      "agent://local/reviewer",
      "mcp://local/fs",
      "mcp://peer-a/postgres",
      "tool://local/kb.search",
    ]);
    expect(selectResources(pool, { kinds: ["mcp"] }).map((d) => d.uri)).toEqual([
      "mcp://local/fs",
      "mcp://peer-a/postgres",
    ]);
    expect(selectResources(pool, { limit: 2 }).map((d) => d.uri)).toEqual([
      "agent://local/reviewer",
      "mcp://local/fs",
    ]);
    // 截断必须发生在过滤之后：否则先截 2 再按 mcp 过滤会只剩 1 条
    expect(selectResources(pool, { kinds: ["mcp"], limit: 1 }).map((d) => d.uri)).toEqual(["mcp://local/fs"]);
  });
});
describe("matchesGrant — 只有 authority 的模式按前缀语义", () => {
  it("`mcp://local` 命中 local 下全部（否则会静默空操作）", () => {
    expect(matchesGrant("mcp://local", "mcp://local/fs")).toBe(true);
    expect(matchesGrant("mcp://local", "mcp://local/db/primary")).toBe(true);
    expect(matchesGrant("mcp://local", "mcp://peer-a/fs")).toBe(false);
    expect(matchesGrant("mcp://peer-a", "mcp://peer-a/x")).toBe(true);
  });

  it("带 path 的模式仍是精确匹配（不因上面这条而放宽）", () => {
    expect(matchesGrant("mcp://peer-a/db", "mcp://peer-a/db")).toBe(true);
    expect(matchesGrant("mcp://peer-a/db", "mcp://peer-a/db/primary")).toBe(false);
  });

  it("非法 authority（含裸 *）仍不命中", () => {
    expect(matchesGrant("mcp://*", "mcp://local/fs")).toBe(false);
    expect(matchesGrant("mcp://local*", "mcp://local-evil/fs")).toBe(false);
  });
});
