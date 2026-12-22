import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildResourceGrantLayers,
  buildSessionCapsPatch,
  builtinMcpResourceUri,
  builtinResourceGrants,
  globalResourceGrantsPath,
  loadGlobalResourceGrants,
  loadManagedResourceGrants,
  loadProjectResourceGrants,
  projectResourceGrantsPath,
  resetGlobalResourceGrants,
  resetProjectResourceGrants,
  saveGlobalResourceGrants,
  saveProjectResourceGrants,
  sessionResourceGrantsFrom,
  type PersistedResourceTier,
} from "../src/main/resource-store";
import { evaluateResourceGrant } from "../src/shared/resource-grants";
import type { BuiltinMcpEntry } from "../src/main/builtin-mcp";
import type { McpServer, Settings } from "../src/shared/settings";
import { builtinResourceDescriptors } from "../src/main/resource-runtime";

let userData = "";
let cwd = "";

function entry(id: string, name: string, defaultEnabled: boolean, enabled = defaultEnabled): BuiltinMcpEntry {
  return {
    id,
    name,
    defaultEnabled,
    server: { type: "stdio", enabled, command: "node", args: ["x.mjs"] } as McpServer,
  } as BuiltinMcpEntry;
}

const BUILTIN: BuiltinMcpEntry[] = [
  entry("browser", "vas-browser", true),
  entry("browser-playwright", "vas-browser-playwright", false),
  entry("computer", "vas-computer", true),
  entry("computer-linux", "vas-computer-linux", false, true),
];

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "vas-res-ud-"));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vas-res-cwd-"));
  fs.mkdirSync(path.join(cwd, ".vca"), { recursive: true });
});

afterEach(() => {
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

const rules = (raw: unknown) => saveGlobalResourceGrants(userData, raw).rules;

describe("builtin 层", () => {
  it("只授予 defaultEnabled 且 server.enabled 的内置 MCP", () => {
    const layer = builtinResourceGrants(BUILTIN);
    expect(layer.tier).toBe("builtin");
    expect(layer.rules?.mcp?.allow).toEqual(["mcp://local/vas-browser", "mcp://local/vas-computer"]);
  });

  it("URI 生成把非法字符替换掉，不产生不可解析句柄", () => {
    expect(builtinMcpResourceUri("we ird/name")).toBe("mcp://local/we-ird-name");
    expect(builtinMcpResourceUri("vas-browser")).toBe("mcp://local/vas-browser");
  });

  it("用户禁用内置 MCP 后 builtin 层不再授予，资源清单也不再列出", () => {
    const layer = builtinResourceGrants(BUILTIN, {
      mcpServers: { "vas-browser": { enabled: false } },
    });
    expect(layer.rules?.mcp?.allow).toEqual(["mcp://local/vas-computer"]);
    const settings = { mcpServers: { "vas-browser": { enabled: false } } } as unknown as Settings;
    const desc = builtinResourceDescriptors({
      appRoot: "/repo",
      isPackaged: false,
      resourcesPath: "/repo/resources",
      settings: () => settings,
    });
    expect(desc.map((d) => d.uri)).not.toContain("mcp://local/vas-browser");
  });

  it("无内置 MCP 时该层无意见而非全禁", () => {
    const layer = builtinResourceGrants([]);
    expect(layer.rules).toBeUndefined();
  });

  it("builtin 授权可被项目层 deny 否决（跨层不可上抬的端到端验证）", () => {
    saveProjectResourceGrants(cwd, { mcp: { deny: ["mcp://local/vas-browser"] } });
    const layers = buildResourceGrantLayers({ userData, cwd, builtinMcp: BUILTIN });
    expect(evaluateResourceGrant("mcp://local/vas-browser", layers).allowed).toBe(false);
    expect(evaluateResourceGrant("mcp://local/vas-computer", layers).allowed).toBe(true);
  });
});

describe("global 层", () => {
  it("写入后读回归一化结果", () => {
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://local/*"], denyAll: false } });
    expect(loadGlobalResourceGrants(userData).rules?.mcp?.allow).toEqual(["mcp://local/*"]);
  });

  it("落盘带 version 字段", () => {
    saveGlobalResourceGrants(userData, { tool: { allow: ["tool://local/kb.search"] } });
    const doc = JSON.parse(fs.readFileSync(globalResourceGrantsPath(userData), "utf8"));
    expect(doc.version).toBe(1);
    expect(doc.rules.tool.allow).toEqual(["tool://local/kb.search"]);
  });

  it("空规则删文件（回到无意见，不是全禁）", () => {
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://local/fs"] } });
    expect(fs.existsSync(globalResourceGrantsPath(userData))).toBe(true);
    const cleared = saveGlobalResourceGrants(userData, {});
    expect(cleared.rules).toBeUndefined();
    expect(fs.existsSync(globalResourceGrantsPath(userData))).toBe(false);
    expect(loadGlobalResourceGrants(userData).rules).toBeUndefined();
  });

  it("reset 等价于删文件", () => {
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://local/fs"] } });
    expect(resetGlobalResourceGrants(userData).rules).toBeUndefined();
    expect(loadGlobalResourceGrants(userData).rules).toBeUndefined();
  });

  it("版本不符的文件读作无意见，不做尽力解析", () => {
    fs.writeFileSync(globalResourceGrantsPath(userData), JSON.stringify({ version: 999, rules: { mcp: { allow: ["mcp://local/fs"] } } }));
    expect(loadGlobalResourceGrants(userData).rules).toBeUndefined();
  });

  it("坏 JSON 读作无意见", () => {
    fs.writeFileSync(globalResourceGrantsPath(userData), "{ not json");
    expect(loadGlobalResourceGrants(userData).rules).toBeUndefined();
  });

  it("数组 / 标量根读作无意见", () => {
    fs.writeFileSync(globalResourceGrantsPath(userData), "[1,2,3]");
    expect(loadGlobalResourceGrants(userData).rules).toBeUndefined();
    fs.writeFileSync(globalResourceGrantsPath(userData), "42");
    expect(loadGlobalResourceGrants(userData).rules).toBeUndefined();
  });

  it("写入非法模式被剔除，合法项保留", () => {
    const out = rules({ mcp: { allow: ["mcp://local/fs", "*", "mcp://*", "", "  ", 123, "shell://local/x"] } });
    expect(out?.mcp?.allow).toEqual(["mcp://local/fs"]);
  });

  it("原子写：不留 tmp 残留", () => {
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://local/fs"] } });
    const leftovers = fs.readdirSync(userData).filter((f) => f.includes(".tmp"));
    expect(leftovers).toEqual([]);
  });
});

describe("project 层", () => {
  it("写入 .vca/resources.json 并读回", () => {
    saveProjectResourceGrants(cwd, { agent: { allow: ["agent://local/reviewer"] } });
    expect(projectResourceGrantsPath(cwd)).toBe(path.join(cwd, ".vca", "resources.json"));
    expect(loadProjectResourceGrants(cwd).rules?.agent?.allow).toEqual(["agent://local/reviewer"]);
  });

  it("不创建 .vca 之外的路径", () => {
    saveProjectResourceGrants(cwd, { tool: { allow: ["tool://local/x"] } });
    expect(fs.readdirSync(path.join(cwd, ".vca"))).toContain("resources.json");
    expect(fs.existsSync(path.join(cwd, "resources.json"))).toBe(false);
  });

  it("cwd 不存在时该层无意见，不静默当成全禁", () => {
    const gone = path.join(os.tmpdir(), `vas-res-gone-${Date.now()}`);
    expect(loadProjectResourceGrants(gone).rules).toBeUndefined();
    expect(loadProjectResourceGrants(gone).tier).toBe("project");
  });

  it("reset 删文件回到无意见", () => {
    saveProjectResourceGrants(cwd, { mcp: { allow: ["mcp://local/fs"] } });
    expect(resetProjectResourceGrants(cwd).rules).toBeUndefined();
    expect(fs.existsSync(projectResourceGrantsPath(cwd))).toBe(false);
  });

  it("global 与 project 同名条目并存，allow 取并集", () => {
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://local/fs"] } });
    saveProjectResourceGrants(cwd, { mcp: { allow: ["mcp://peer-a/postgres"] } });
    const layers = buildResourceGrantLayers({ userData, cwd, builtinMcp: BUILTIN });
    expect(evaluateResourceGrant("mcp://local/fs", layers).grantedBy).toBe("global");
    expect(evaluateResourceGrant("mcp://peer-a/postgres", layers).grantedBy).toBe("project");
  });

  it("同 URI 被 project 重复授予时归因到更具体的层", () => {
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://peer-a/db"] } });
    saveProjectResourceGrants(cwd, { mcp: { allow: ["mcp://peer-a/db"] } });
    const layers = buildResourceGrantLayers({ userData, cwd, builtinMcp: BUILTIN });
    expect(evaluateResourceGrant("mcp://peer-a/db", layers).grantedBy).toBe("project");
  });
});

describe("managed 层", () => {
  const managedFile = () => path.join(userData, "managed-settings.json");

  it("文件不存在 → null（无策略，不额外限制）", () => {
    expect(loadManagedResourceGrants(userData)).toBeNull();
  });

  it("有 resources 规则 → 返回归一后的天花板", () => {
    fs.writeFileSync(managedFile(), JSON.stringify({ resources: { mcp: { allow: ["mcp://local/*"] } } }));
    expect(loadManagedResourceGrants(userData)?.rules?.mcp?.allow).toEqual(["mcp://local/*"]);
  });

  it("JSON 坏 → readFailed（fail-closed）", () => {
    fs.writeFileSync(managedFile(), "{ broken");
    expect(loadManagedResourceGrants(userData)?.readFailed).toBe(true);
  });

  it("根不是对象 → readFailed", () => {
    fs.writeFileSync(managedFile(), "[1,2]");
    expect(loadManagedResourceGrants(userData)?.readFailed).toBe(true);
  });

  it("存在但无 resources 字段 → null（不是 fail-closed）", () => {
    fs.writeFileSync(managedFile(), JSON.stringify({ hooks: [] }));
    expect(loadManagedResourceGrants(userData)).toBeNull();
  });

  it("端到端：managed 天花板压过所有层", () => {
    fs.writeFileSync(managedFile(), JSON.stringify({ resources: { mcp: { allow: ["mcp://local/vas-computer"] } } }));
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://peer-a/*"] } });
    const layers = buildResourceGrantLayers({ userData, cwd, builtinMcp: BUILTIN });
    const managed = loadManagedResourceGrants(userData);
    expect(evaluateResourceGrant("mcp://peer-a/postgres", layers, managed).allowed).toBe(false);
    expect(evaluateResourceGrant("mcp://local/vas-computer", layers, managed).allowed).toBe(true);
  });
});

describe("session 层", () => {
  it("缺 sessionId → 无意见", () => {
    const settings = { sessionCaps: { s1: { resources: { mcp: { allow: ["mcp://local/fs"] } } } } };
    expect(sessionResourceGrantsFrom(settings, "s1").rules?.mcp?.allow).toEqual(["mcp://local/fs"]);
    expect(sessionResourceGrantsFrom(settings, "s2").rules).toBeUndefined();
    expect(sessionResourceGrantsFrom(undefined, "s1").rules).toBeUndefined();
  });

  it("补丁保留同会话的 mcp/skills，不整对象抹掉", () => {
    const current = { s1: { mcp: ["a"], skills: ["/x"] }, s2: { mcp: ["b"] } };
    const next = buildSessionCapsPatch(current, "s1", { tool: { allow: ["tool://local/kb.search"] } });
    expect(next.s1).toEqual({ mcp: ["a"], skills: ["/x"], resources: { tool: { allow: ["tool://local/kb.search"] } } });
    expect(next.s2).toEqual({ mcp: ["b"] });
  });

  it("空规则移除 resources 字段；整个 caps 空则移除会话条目", () => {
    const withOnlyResources = { s1: { resources: { mcp: { allow: ["mcp://local/fs"] } } } };
    expect(buildSessionCapsPatch(withOnlyResources, "s1", {})).toEqual({});
    const withMcp = { s1: { mcp: ["a"], resources: { mcp: { allow: ["mcp://local/fs"] } } } };
    expect(buildSessionCapsPatch(withMcp, "s1", {})).toEqual({ s1: { mcp: ["a"] } });
  });

  it("非法模式在补丁里被剔除", () => {
    const next = buildSessionCapsPatch({}, "s1", { mcp: { allow: ["*", "mcp://peer-a/*"] } });
    expect((next.s1 as { resources: { mcp: { allow: string[] } } }).resources.mcp.allow).toEqual(["mcp://peer-a/*"]);
  });

  it("session 层授权生效且可被 session 自己 deny", () => {
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://local/fs"] } });
    const settings = { sessionCaps: { s1: { resources: { mcp: { deny: ["mcp://local/fs"] } } } } };
    const layers = buildResourceGrantLayers({ userData, cwd, sessionId: "s1", builtinMcp: BUILTIN, settings });
    expect(evaluateResourceGrant("mcp://local/fs", layers).allowed).toBe(false);
    const layers2 = buildResourceGrantLayers({ userData, cwd, sessionId: "s2", builtinMcp: BUILTIN, settings });
    expect(evaluateResourceGrant("mcp://local/fs", layers2).allowed).toBe(true);
  });
});

describe("buildResourceGrantLayers 装配", () => {
  it("五层恒定存在，层序固定", () => {
    const layers = buildResourceGrantLayers({ userData, builtinMcp: BUILTIN });
    expect(layers.map((l) => l.tier)).toEqual(["builtin", "global", "project", "session", "run"]);
  });

  it("无 cwd / 无 sessionId 时对应层为空意见但仍在链上", () => {
    const layers = buildResourceGrantLayers({ userData, builtinMcp: BUILTIN });
    expect(layers.find((l) => l.tier === "project")?.rules).toBeUndefined();
    expect(layers.find((l) => l.tier === "session")?.rules).toBeUndefined();
  });

  it("run 层只能收窄不能扩张：run 的 allow 单独授予不了任何东西", () => {
    saveGlobalResourceGrants(userData, { mcp: { allow: ["mcp://local/fs"] } });
    const narrowing = buildResourceGrantLayers({
      userData,
      builtinMcp: BUILTIN,
      runRules: { mcp: { allow: ["mcp://local/fs"] } },
    });
    expect(evaluateResourceGrant("mcp://local/fs", narrowing).allowed).toBe(true);

    // 安全硬约束：工作流 YAML 的 spec.grants 是「声明需要」，不是「授予自己」。
    // 若 run 的 allow 参与并集，任何一份工作流都能绕过 global/session 拿到任意资源。
    const selfGrant = buildResourceGrantLayers({
      userData,
      builtinMcp: BUILTIN,
      runRules: { mcp: { allow: ["mcp://peer-a/secret"] } },
    });
    const d = evaluateResourceGrant("mcp://peer-a/secret", selfGrant);
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("not-granted");
  });

  it("run 的 allow 不能把 global 没收过的 URI 变可用（并集里没有它）", () => {
    const layers = buildResourceGrantLayers({
      userData,
      builtinMcp: BUILTIN,
      runRules: { mcp: { allow: ["mcp://local/vas-browser"] } },
    });
    // 这条本来就被 builtin 授予，run 只是「声明了我要用」—— 仍可用，归因仍是 builtin
    expect(evaluateResourceGrant("mcp://local/vas-browser", layers).grantedBy).toBe("builtin");
  });

  it("run 层 denyAll 封禁跨层不可上抬", () => {
    const layers = buildResourceGrantLayers({
      userData,
      builtinMcp: BUILTIN,
      runRules: { mcp: { denyAll: true } },
    });
    expect(evaluateResourceGrant("mcp://local/vas-browser", layers).allowed).toBe(false);
  });
});

describe("落盘层的 tier 常量", () => {
  it("只暴露 global / project / session（managed 只读、builtin 内置）", () => {
    const tiers: PersistedResourceTier[] = ["global", "project", "session"];
    expect(tiers).toHaveLength(3);
  });
});