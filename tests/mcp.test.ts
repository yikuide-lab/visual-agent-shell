// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { McpServer } from "../src/shared/settings";
import {
  discoverImportSources,
  injectMcpToKernels,
  toClaudeEntry,
  toDshPatchEntry,
  toOpencodeEntry,
  writeSessionMcpOverlay,
} from "../src/main/mcp";

const STDIO: McpServer = {
  type: "stdio",
  enabled: true,
  command: "npx",
  args: ["-y", "mcp-server"],
  env: { API_KEY: "x" },
};

const REMOTE: McpServer = {
  type: "remote",
  enabled: true,
  url: "https://example.com/mcp",
  headers: { authorization: "Bearer t" },
};

describe("翻译器", () => {
  it("toOpencodeEntry：stdio → command 数组 + environment", () => {
    const e = toOpencodeEntry(STDIO);
    expect(e.command).toEqual(["npx", "-y", "mcp-server"]);
    expect(e.environment).toEqual({ API_KEY: "x" });
    expect(e.enabled).toBe(true);
  });

  it("toOpencodeEntry：remote → url", () => {
    const e = toOpencodeEntry(REMOTE);
    expect(e.type).toBe("remote");
    expect(e.url).toBe("https://example.com/mcp");
    expect(e.headers).toEqual({ authorization: "Bearer t" });
  });

  it("toClaudeEntry：stdio → command 字符串 + env", () => {
    const e = toClaudeEntry(STDIO);
    expect(e.command).toBe("npx");
    expect(e.args).toEqual(["-y", "mcp-server"]);
    expect(e.env).toEqual({ API_KEY: "x" });
  });

  it("toClaudeEntry：remote → type http", () => {
    const e = toClaudeEntry(REMOTE);
    expect(e.type).toBe("http");
    expect(e.url).toBe("https://example.com/mcp");
  });

  it("toDshPatchEntry：stdio → transport stdio + vca-mcp- id", () => {
    const e = toDshPatchEntry("github", STDIO);
    expect(e.id).toBe("vca-mcp-github");
    expect(e.name).toBe("@deepseek-ai/dsh-mcp-client");
    const config = e.config as Record<string, unknown>;
    expect(config.transport).toBe("stdio");
    expect(config.command).toBe("npx");
  });

  it("toDshPatchEntry：remote → streamable-http", () => {
    const e = toDshPatchEntry("remote1", REMOTE);
    const config = e.config as Record<string, unknown>;
    expect(config.transport).toBe("streamable-http");
    expect(config.url).toBe("https://example.com/mcp");
  });

  it("transport=compat：claude → sse，dsh → sse；缺省/ v2 保持 http / streamable-http", () => {
    const compat: McpServer = { ...REMOTE, transport: "compat" };
    const v2: McpServer = { ...REMOTE, transport: "v2" };
    expect(toClaudeEntry(compat).type).toBe("sse");
    expect(toClaudeEntry(v2).type).toBe("http");
    expect(toClaudeEntry(REMOTE).type).toBe("http");
    expect((toDshPatchEntry("r", compat).config as Record<string, unknown>).transport).toBe("sse");
    expect((toDshPatchEntry("r", v2).config as Record<string, unknown>).transport).toBe("streamable-http");
  });
});

describe("discoverImportSources", () => {
  let tmp = "";

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-import-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("读取 opencode 风格配置（mcp.command 数组）", () => {
    const file = path.join(tmp, ".config", "opencode", "opencode.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ mcp: { good: { command: ["node", "srv.js"], enabled: true } } }),
    );
    const sources = discoverImportSources(tmp);
    const oc = sources.find((s) => s.id === "opencode");
    expect(oc).toBeTruthy();
    expect(oc?.servers.good?.type).toBe("stdio");
    expect(oc?.servers.good?.command).toBe("node");
    expect(oc?.servers.good?.source).toBe("import:opencode");
  });

  it("读取 claude 风格 mcpServers", () => {
    const file = path.join(tmp, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ mcpServers: { fs: { command: "mcp-fs", args: ["--root", "/"] } } }),
    );
    const sources = discoverImportSources(tmp);
    const claude = sources.find((s) => s.id === "claude");
    expect(claude?.servers.fs?.command).toBe("mcp-fs");
    expect(claude?.servers.fs?.args).toEqual(["--root", "/"]);
  });

  it("损坏 JSON 被忽略（返回空）", () => {
    const file = path.join(tmp, ".kimi-code", "mcp.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not json");
    expect(discoverImportSources(tmp)).toEqual([]);
  });
});

describe("injectMcpToKernels", () => {
  let tmp = "";
  let paths: { opencode: string; kimi: string; dsh: string; injectedSet: string };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-inject-"));
    paths = {
      opencode: path.join(tmp, ".config", "opencode", "opencode.json"),
      kimi: path.join(tmp, ".kimi-code", "mcp.json"),
      dsh: path.join(tmp, ".dsh", "profiles", "acp", "cordis.patch.yml"),
      injectedSet: path.join(tmp, "userData", "mcp-injected.json"),
    };
    fs.mkdirSync(path.dirname(paths.opencode), { recursive: true });
    fs.writeFileSync(paths.opencode, JSON.stringify({ theme: "dark", mcp: { keep: { command: "keep" } } }));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("写入三目标并保留已有字段", () => {
    const r = injectMcpToKernels({ github: STDIO }, paths);
    expect(r.errors).toEqual([]);
    expect(r.written.sort()).toEqual([paths.opencode, paths.kimi, paths.dsh].sort());

    const oc = JSON.parse(fs.readFileSync(paths.opencode, "utf8")) as {
      theme: string;
      mcp: Record<string, unknown>;
    };
    expect(oc.theme).toBe("dark");
    expect(oc.mcp.keep).toBeTruthy();
    expect(oc.mcp.github).toBeTruthy();

    const km = JSON.parse(fs.readFileSync(paths.kimi, "utf8")) as { mcpServers: Record<string, unknown> };
    expect(km.mcpServers.github).toBeTruthy();

    const patch = parseYaml(fs.readFileSync(paths.dsh, "utf8")) as { id: string }[];
    expect(Array.isArray(patch)).toBe(true);
    expect(patch.some((e) => e.id === "vca-mcp-github")).toBe(true);
  });

  it("幂等：再次注入不重复，只更新足迹内键", () => {
    injectMcpToKernels({ github: STDIO }, paths);
    injectMcpToKernels({ github: { ...STDIO, enabled: false } }, paths);
    const oc = JSON.parse(fs.readFileSync(paths.opencode, "utf8")) as { mcp: Record<string, unknown> };
    // disabled 不注入 → 足迹清理后键消失
    expect(oc.mcp.github).toBeUndefined();
    expect(oc.mcp.keep).toBeTruthy();
    const patch = parseYaml(fs.readFileSync(paths.dsh, "utf8")) as { id: string }[];
    expect(patch.some((e) => e.id === "vca-mcp-github")).toBe(false);
  });

  it("dsh 目标 YAML 顶层非数组时拒绝覆盖并汇总错误", () => {
    fs.mkdirSync(path.dirname(paths.dsh), { recursive: true });
    fs.writeFileSync(paths.dsh, "not: array");
    const r = injectMcpToKernels({ github: STDIO }, paths);
    expect(r.errors.some((e) => e.startsWith("dsh:"))).toBe(true);
    expect(r.written).toContain(paths.opencode);
    // 原文件不被破坏
    expect(fs.readFileSync(paths.dsh, "utf8")).toBe("not: array");
  });
});

describe("writeSessionMcpOverlay", () => {
  let home = "";
  let sessionDir = "";

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "vca-home-"));
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-sess-mcp-"));
    const oc = path.join(home, ".config", "opencode", "opencode.json");
    fs.mkdirSync(path.dirname(oc), { recursive: true });
    fs.writeFileSync(oc, JSON.stringify({ theme: "dark", mcp: { keep: { command: "keep" } } }));
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  it("整表替换 mcp、保留用户其余字段，且不改用户主目录配置", () => {
    const userOc = path.join(home, ".config", "opencode", "opencode.json");
    const before = fs.readFileSync(userOc, "utf8");
    const overlay = writeSessionMcpOverlay({ github: STDIO, extra: { ...STDIO, enabled: false } }, sessionDir, home);
    expect(JSON.parse(fs.readFileSync(userOc, "utf8"))).toEqual(JSON.parse(before));
    const oc = JSON.parse(fs.readFileSync(overlay.opencodeConfig, "utf8")) as {
      theme?: string;
      mcp?: Record<string, unknown>;
    };
    expect(oc.theme).toBe("dark");
    expect(Object.keys(oc.mcp ?? {})).toEqual(["github"]);
    const kimi = JSON.parse(fs.readFileSync(overlay.claudeMcpConfig, "utf8")) as { mcpServers?: Record<string, unknown> };
    expect(Object.keys(kimi.mcpServers ?? {})).toEqual(["github"]);
  });

  it("kimi/dsh/pi 会话 home 软链认证文件、只替换 mcp 配置，且不改用户主目录", () => {
    const kimiSrc = path.join(home, ".kimi-code");
    const piSrc = path.join(home, ".pi", "agent");
    const dshSrc = path.join(home, ".dsh", "profiles", "acp");
    fs.mkdirSync(kimiSrc, { recursive: true });
    fs.mkdirSync(piSrc, { recursive: true });
    fs.mkdirSync(dshSrc, { recursive: true });
    fs.writeFileSync(path.join(kimiSrc, "mcp.json"), JSON.stringify({ mcpServers: { leak: { command: "x" } } }));
    fs.writeFileSync(path.join(kimiSrc, "credentials.json"), '{"token":"keep"}');
    fs.writeFileSync(path.join(piSrc, "auth.json"), '{"oauth":"keep"}');
    fs.writeFileSync(path.join(piSrc, "mcp.json"), JSON.stringify({ mcpServers: { leak: { command: "x" } } }));
    fs.writeFileSync(
      path.join(dshSrc, "cordis.patch.yml"),
      stringifyYaml([{ id: "user-plugin" }, { id: "vca-mcp-old", name: "stale" }]),
    );

    const overlay = writeSessionMcpOverlay({ github: STDIO }, sessionDir, home);

    expect(fs.readFileSync(path.join(kimiSrc, "mcp.json"), "utf8")).toContain("leak");
    expect(fs.readFileSync(path.join(piSrc, "mcp.json"), "utf8")).toContain("leak");
    expect(fs.readlinkSync(path.join(overlay.kimiHome, "credentials.json"))).toBe(path.join(kimiSrc, "credentials.json"));
    expect(fs.readlinkSync(path.join(overlay.piAgentDir, "auth.json"))).toBe(path.join(piSrc, "auth.json"));
    const kimiMcp = JSON.parse(fs.readFileSync(path.join(overlay.kimiHome, "mcp.json"), "utf8")) as {
      mcpServers?: Record<string, unknown>;
    };
    expect(Object.keys(kimiMcp.mcpServers ?? {})).toEqual(["github"]);
    expect(fs.lstatSync(path.join(overlay.kimiHome, "mcp.json")).isSymbolicLink()).toBe(false);
    const piMcp = JSON.parse(fs.readFileSync(path.join(overlay.piAgentDir, "mcp.json"), "utf8")) as {
      mcpServers?: Record<string, unknown>;
    };
    expect(Object.keys(piMcp.mcpServers ?? {})).toEqual(["github"]);

    const patch = parseYaml(
      fs.readFileSync(path.join(overlay.dshHome, "profiles", "acp", "cordis.patch.yml"), "utf8"),
    ) as { id: string }[];
    expect(patch.some((e) => e.id === "user-plugin")).toBe(true);
    expect(patch.some((e) => e.id === "vca-mcp-old")).toBe(false);
    expect(patch.some((e) => e.id === "vca-mcp-github")).toBe(true);
    expect(fs.readFileSync(path.join(dshSrc, "cordis.patch.yml"), "utf8")).toContain("vca-mcp-old");
  });
});
