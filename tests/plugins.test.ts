// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  collectPluginMcpServers,
  collectPluginSkillRoots,
  discoverPlugins,
  formatPluginInstallConfirm,
  installPlugin,
  previewPluginInstall,
  sanitizePluginManifest,
  uninstallPlugin,
} from "../src/main/plugins";
import type { PluginInfo } from "../src/shared/ipc";

const VALID_MANIFEST = {
  name: "demo-plugin",
  version: "1.2.3",
  description: "演示插件",
  author: "tester",
  skills: ["skills/deploy"],
  mcpServers: {
    "demo-mcp": { type: "stdio", enabled: true, command: "node", args: ["srv.js"] },
    bad: { type: "stdio" }, // 缺 command，应被剔除
  },
  commands: [{ title: "部署", args: ["deploy"] }, { title: 123 }],
};

function writePlugin(dir: string, manifest: unknown): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "vca-plugin.json"), JSON.stringify(manifest));
  const skillDir = path.join(dir, "skills", "deploy");
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: deploy\ndescription: \"d\"\n---\n");
}

describe("sanitizePluginManifest", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-plg-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("合法 manifest：剔除非法 mcp 条目与非法 command", () => {
    const m = sanitizePluginManifest(VALID_MANIFEST, tmp);
    expect(m?.name).toBe("demo-plugin");
    expect(m?.schemaVersion).toBe(1);
    expect(Object.keys(m?.mcpServers ?? [])).toEqual(["demo-mcp"]);
    expect(m?.commands).toHaveLength(1);
    expect(m?.commands[0]).toMatchObject({
      title: "部署",
      args: ["deploy"],
      action: "prompt",
      submit: false,
    });
    expect(m?.commands[0].name).toMatch(/^cmd-/);
    expect(m?.skills).toEqual(["skills/deploy"]);
    expect(m?.hooks).toEqual([]);
  });

  it("缺 name / 非法 name 拒绝", () => {
    expect(sanitizePluginManifest({ version: "1" }, tmp)).toBeNull();
    expect(sanitizePluginManifest({ name: "bad name!" }, tmp)).toBeNull();
    expect(sanitizePluginManifest("not-an-object", tmp)).toBeNull();
  });

  it("schemaVersion 大于宿主支持版本 → 安装级拒绝", () => {
    expect(sanitizePluginManifest({ name: "ok", schemaVersion: 99 }, tmp)).toBeNull();
    expect(sanitizePluginManifest({ name: "ok", schemaVersion: "1" }, tmp)).toBeNull();
    writePlugin(path.join(tmp, "src"), { name: "future", schemaVersion: 99 });
    const r = installPlugin(path.join(tmp, "src"), path.join(tmp, "ud"));
    expect(r.ok).toBe(false);
  });
});

describe("install / discover / uninstall", () => {
  let tmp = "";
  let userData = "";
  let src = "";

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-plg2-"));
    userData = path.join(tmp, "userData");
    src = path.join(tmp, "src", "demo-plugin");
    writePlugin(src, VALID_MANIFEST);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("安装 → 发现 → 卸载", () => {
    const r = installPlugin(src, userData);
    expect(r).toEqual({ ok: true, name: "demo-plugin" });
    const list = discoverPlugins(userData, {});
    expect(list.length).toBe(1);
    expect(list[0].enabled).toBe(true);
    expect(list[0].mcpServers["demo-mcp"]?.command).toBe("node");

    const u = uninstallPlugin("demo-plugin", userData);
    expect(u.ok).toBe(true);
    expect(discoverPlugins(userData, {})).toEqual([]);
  });

  it("非法目录安装失败（无 manifest）", () => {
    const bad = path.join(tmp, "no-manifest");
    fs.mkdirSync(bad, { recursive: true });
    const r = installPlugin(bad, userData);
    expect(r.ok).toBe(false);
  });

  it("enabledMap 控制启停", () => {
    installPlugin(src, userData);
    const list = discoverPlugins(userData, { "demo-plugin": false });
    expect(list[0].enabled).toBe(false);
  });
});

describe("install preview / confirm copy", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-plg-prev-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("previewPluginInstall 汇总计数并检测 stdio MCP", () => {
    writePlugin(tmp, VALID_MANIFEST);
    const p = previewPluginInstall(tmp);
    expect("error" in p).toBe(false);
    if ("error" in p) return;
    expect(p.name).toBe("demo-plugin");
    expect(p.skillsCount).toBe(1);
    expect(p.mcpCount).toBe(1);
    expect(p.commandsCount).toBe(1);
    expect(p.hooksCount).toBe(0);
    expect(p.hasStdioMcp).toBe(true);
    const { message, detail } = formatPluginInstallConfirm(p);
    expect(message).toContain("demo-plugin");
    expect(detail).toMatch(/stdio MCP/);
    expect(detail).toMatch(/hooks: 0/);
    expect(detail).toMatch(/不执行/);
  });

  it("非法目录 preview 返回 error", () => {
    const r = previewPluginInstall(path.join(tmp, "missing"));
    expect(r).toMatchObject({ error: expect.any(String) });
  });
});

describe("资源聚合", () => {
  let tmp = "";

  const base = (dir: string, enabled: boolean): PluginInfo => ({
    name: "p",
    dir,
    enabled,
    skills: ["skills/deploy", "../escape"],
    mcpServers: {
      a: { type: "stdio", enabled: true, command: "x" },
      shared: { type: "stdio", enabled: true, command: "first" },
    },
    commands: [],
    hooks: [],
  });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-plg3-"));
    writePlugin(path.join(tmp, "p1"), VALID_MANIFEST);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("collectPluginMcpServers：只取启用插件，先到先得，标记 source", () => {
    const first = base(path.join(tmp, "p1"), true);
    const second: PluginInfo = {
      ...base(path.join(tmp, "p2"), true),
      name: "p2",
      mcpServers: { shared: { type: "stdio", enabled: true, command: "second" } },
    };
    const off = { ...base(path.join(tmp, "p3"), false), name: "p3" };
    const merged = collectPluginMcpServers([first, second, off]);
    expect(merged.shared?.command).toBe("first");
    expect(merged.shared?.source).toBe("plugin:p");
    expect(merged.a?.source).toBe("plugin:p");
    expect(merged.b).toBeUndefined();
    expect(Object.keys(merged)).not.toContain("x");
  });

  it("collectPluginSkillRoots：过滤不存在与目录逃逸", () => {
    const dir = path.join(tmp, "p1");
    const roots = collectPluginSkillRoots([base(dir, true)]);
    expect(roots).toEqual([path.join(dir, "skills", "deploy")]);
    expect(collectPluginSkillRoots([base(dir, false)])).toEqual([]);
  });
});
