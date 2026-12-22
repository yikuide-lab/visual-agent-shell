// @vitest-environment node
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  installPlugin,
  parsePluginSchemaVersion,
  readPlugin,
  sanitizePluginManifest,
  SUPPORTED_PLUGIN_SCHEMA_VERSION,
} from "../src/main/plugins";

const ROOT = path.resolve(__dirname, "..");
const SCHEMA_PATH = path.join(ROOT, "schemas", "vca-plugin.schema.json");
const DEMO_DIR = path.join(ROOT, "examples", "demo-plugin");

describe("vca-plugin JSON Schema file", () => {
  it("存在且声明 v1 契约字段", () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8")) as {
      required?: string[];
      properties?: Record<string, unknown>;
      $defs?: Record<string, unknown>;
    };
    expect(schema.required).toEqual(["name"]);
    expect(schema.properties).toMatchObject({
      name: expect.any(Object),
      schemaVersion: expect.any(Object),
      version: expect.any(Object),
      description: expect.any(Object),
      author: expect.any(Object),
      skills: expect.any(Object),
      mcpServers: expect.any(Object),
      commands: expect.any(Object),
      hooks: expect.any(Object),
      integrity: expect.any(Object),
    });
    const sv = schema.properties!.schemaVersion as { maximum?: number; default?: number };
    expect(sv.maximum).toBe(SUPPORTED_PLUGIN_SCHEMA_VERSION);
    expect(sv.default).toBe(1);
    expect(schema.$defs).toHaveProperty("mcpStdio");
    expect(schema.$defs).toHaveProperty("mcpRemote");
    expect(schema.$defs).toHaveProperty("command");
    expect(schema.$defs).toHaveProperty("hook");
  });

  it("schema 中 name 正则与 sanitize 一致", () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8")) as {
      properties: { name: { pattern: string } };
    };
    const re = new RegExp(schema.properties.name.pattern);
    expect(re.test("demo-plugin")).toBe(true);
    expect(re.test("@org-pkg")).toBe(true);
    expect(re.test("bad name!")).toBe(false);
    expect(re.test("@scope/pkg")).toBe(false); // `/` 不在 name 字符集内
  });
});

describe("examples/demo-plugin conformance", () => {
  it("manifest 通过 sanitize 且 schemaVersion=1", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(DEMO_DIR, "vca-plugin.json"), "utf8"));
    const m = sanitizePluginManifest(raw, DEMO_DIR);
    expect(m).not.toBeNull();
    expect(m!.name).toBe("demo-plugin");
    expect(m!.schemaVersion).toBe(1);
    expect(m!.skills).toEqual(["skills/hello"]);
    expect(m!.mcpServers).toEqual({});
    expect(m!.commands.map((c) => c.name)).toEqual(["demo-hello", "demo-settings"]);
    expect(m!.commands[0].action).toBe("prompt");
    expect(m!.commands[1].action).toBe("shell-ui");
  });

  it("readPlugin 发现 skill 根（SKILL.md 存在）", () => {
    const p = readPlugin(DEMO_DIR, true);
    expect(p?.enabled).toBe(true);
    expect(p?.schemaVersion).toBe(1);
    expect(fs.existsSync(path.join(DEMO_DIR, "skills", "hello", "SKILL.md"))).toBe(true);
  });

  it("可安装到临时 userData", () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-demo-inst-"));
    try {
      const r = installPlugin(DEMO_DIR, userData);
      expect(r).toEqual({ ok: true, name: "demo-plugin" });
      const installed = readPlugin(path.join(userData, "plugins", "demo-plugin"), true);
      expect(installed?.name).toBe("demo-plugin");
      expect(installed?.schemaVersion).toBe(1);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});

describe("parsePluginSchemaVersion / fail-closed", () => {
  it("缺省与 1 合法；高版本与非法值拒绝", () => {
    expect(parsePluginSchemaVersion(undefined)).toBe(1);
    expect(parsePluginSchemaVersion(null)).toBe(1);
    expect(parsePluginSchemaVersion(1)).toBe(1);
    expect(parsePluginSchemaVersion(2)).toBeNull();
    expect(parsePluginSchemaVersion(0)).toBeNull();
    expect(parsePluginSchemaVersion(1.5)).toBeNull();
    expect(parsePluginSchemaVersion("1")).toBeNull();
  });

  it("sanitize：未知高 schemaVersion 整包失败", () => {
    const dir = "/tmp/vca-schema-test";
    expect(
      sanitizePluginManifest({ name: "x", schemaVersion: SUPPORTED_PLUGIN_SCHEMA_VERSION + 1 }, dir),
    ).toBeNull();
    expect(sanitizePluginManifest({ name: "x", schemaVersion: 1 }, dir)?.schemaVersion).toBe(1);
    expect(sanitizePluginManifest({ name: "x" }, dir)?.schemaVersion).toBe(1);
  });
});

describe("examples/layerfs-plugin（静态包边界）", () => {
  const LAYERFS_DIR = path.join(ROOT, "examples", "layerfs-plugin");

  it("manifest 合法、Skill 存在、slash 命令可用", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(LAYERFS_DIR, "vca-plugin.json"), "utf8")) as Record<string, unknown>;
    const m = sanitizePluginManifest(raw, LAYERFS_DIR);
    expect(m?.name).toBe("layerfs");
    expect(m?.skills).toEqual(["skills/layerfs"]);
    expect(fs.existsSync(path.join(LAYERFS_DIR, "skills", "layerfs", "SKILL.md"))).toBe(true);
    expect(m?.commands?.map((c) => c.name)).toEqual(["layerfs-status", "layerfs-commit", "layerfs-settings"]);
    expect(m?.mcpServers).toEqual({});
  });

  it("不携带可执行载荷（无 JS / shell / binary）", () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full);
          continue;
        }
        // SKILL.md / README / manifest 之外的任何文件都需要人工审阅
        if (!/^(SKILL\.md|README\.md|vca-plugin\.json)$/.test(e.name)) offenders.push(path.relative(LAYERFS_DIR, full));
        if (/\.(js|mjs|cjs|sh|bash|exe|bin)$/i.test(e.name)) offenders.push(path.relative(LAYERFS_DIR, full));
      }
    };
    walk(LAYERFS_DIR);
    expect(offenders).toEqual([]);
  });

  it("安装后可发现 Skill（不执行包内 JS）", () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-layerfs-plugin-"));
    try {
      const r = installPlugin(LAYERFS_DIR, userData);
      expect(r.ok).toBe(true);
      const installed = readPlugin(path.join(userData, "plugins", "layerfs"), true);
      expect(installed?.skills).toEqual(["skills/layerfs"]);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});
