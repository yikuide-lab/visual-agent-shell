// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  computePluginTreeSha256,
  evaluatePluginUpgrade,
  installPlugin,
  installPluginFromZip,
  isLooseSemver,
  parseSha256Hex,
  readPlugin,
  sanitizePluginManifest,
  sha256File,
} from "../src/main/plugins";
import { extractZipArchive, findPluginRootInExtract, safeZipEntryName } from "../src/main/plugin-zip";

function writePlugin(dir: string, manifest: unknown, skillName = "deploy"): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "vca-plugin.json"), JSON.stringify(manifest));
  const skillDir = path.join(dir, "skills", skillName);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: x\ndescription: \"d\"\n---\n");
}

function zipDir(srcDir: string, zipPath: string, wrapFolder?: string): void {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  if (wrapFolder) {
    const parent = path.dirname(srcDir);
    execFileSync("zip", ["-qr", zipPath, wrapFolder], { cwd: parent });
  } else {
    execFileSync("zip", ["-qr", zipPath, "."], { cwd: srcDir });
  }
}

describe("semver upgrade gate", () => {
  it("isLooseSemver 接受宽松形式", () => {
    expect(isLooseSemver("1.2.3")).toBe(true);
    expect(isLooseSemver("v1.2.3")).toBe(true);
    expect(isLooseSemver("1.2.3-beta.1")).toBe(true);
    expect(isLooseSemver("1.2")).toBe(false);
    expect(isLooseSemver("latest")).toBe(false);
    expect(isLooseSemver(undefined)).toBe(false);
  });

  it("evaluatePluginUpgrade：仅新 > 旧，或 force", () => {
    expect(evaluatePluginUpgrade("1.0.0", "1.1.0", false)).toEqual({ allow: true, upgraded: true });
    expect(evaluatePluginUpgrade("1.1.0", "1.0.0", false).allow).toBe(false);
    expect(evaluatePluginUpgrade("1.0.0", "1.0.0", false)).toMatchObject({
      allow: false,
      upgradeBlocked: true,
    });
    expect(evaluatePluginUpgrade("1.0.0", "nope", false)).toMatchObject({ upgradeBlocked: true });
    expect(evaluatePluginUpgrade("1.0.0", "1.0.0", true)).toEqual({ allow: true, upgraded: true });
  });
});

describe("integrity / tree hash", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-integ-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("parseSha256Hex 与 sanitize integrity", () => {
    const hex = "a".repeat(64);
    expect(parseSha256Hex(hex)).toBe(hex);
    expect(parseSha256Hex(`${hex}  package.zip`)).toBe(hex);
    expect(parseSha256Hex("short")).toBeNull();
    const m = sanitizePluginManifest(
      { name: "p", integrity: { sha256: hex.toUpperCase() } },
      tmp,
    );
    expect(m?.integrity?.sha256).toBe(hex);
  });

  it("声明错误哈希 → 安装拒绝", () => {
    const src = path.join(tmp, "src");
    writePlugin(src, {
      name: "hash-plugin",
      version: "1.0.0",
      skills: ["skills/deploy"],
      integrity: { sha256: "b".repeat(64) },
    });
    const r = installPlugin(src, path.join(tmp, "ud"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/完整性校验失败/);
  });

  it("正确树哈希 → 安装成功；sidecar 一致", () => {
    const src = path.join(tmp, "src");
    writePlugin(src, {
      name: "hash-ok",
      version: "1.0.0",
      skills: ["skills/deploy"],
    });
    const tree = computePluginTreeSha256(src);
    const raw = JSON.parse(fs.readFileSync(path.join(src, "vca-plugin.json"), "utf8")) as Record<
      string,
      unknown
    >;
    raw.integrity = { sha256: tree };
    fs.writeFileSync(path.join(src, "vca-plugin.json"), JSON.stringify(raw));
    // 写入 integrity 后树哈希不变（剥离 integrity 再算）
    expect(computePluginTreeSha256(src)).toBe(tree);
    fs.writeFileSync(path.join(src, "integrity.sha256"), `${tree}\n`);
    const r = installPlugin(src, path.join(tmp, "ud"));
    expect(r).toEqual({ ok: true, name: "hash-ok" });
  });
});

describe("zip install", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-zip-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("safeZipEntryName 拒绝逃逸", () => {
    expect(safeZipEntryName("../x")).toBeNull();
    expect(safeZipEntryName("a/../../x")).toBeNull();
    // 绝对路径剥离前导 / 后按相对路径处理（仍受解压根 resolve 约束）
    expect(safeZipEntryName("/skills/hello/SKILL.md")).toBe("skills/hello/SKILL.md");
    expect(safeZipEntryName("skills/hello/SKILL.md")).toBe("skills/hello/SKILL.md");
  });

  it("解压 + 定位根（包裹单目录）", () => {
    const src = path.join(tmp, "pkg", "demo-plugin");
    writePlugin(src, { name: "demo-plugin", version: "1.0.0", skills: ["skills/deploy"] });
    const zipPath = path.join(tmp, "demo.zip");
    zipDir(src, zipPath, "demo-plugin");
    const out = path.join(tmp, "out");
    const ex = extractZipArchive(zipPath, out);
    expect(ex.ok).toBe(true);
    expect(findPluginRootInExtract(out)).toBe(path.join(out, "demo-plugin"));
  });

  it("installPluginFromZip 成功；zip.sha256 错误则拒绝", () => {
    const src = path.join(tmp, "src");
    writePlugin(src, { name: "zip-demo", version: "1.0.0", skills: ["skills/deploy"] });
    const zipPath = path.join(tmp, "p.zip");
    zipDir(src, zipPath);
    const ud = path.join(tmp, "ud");
    expect(installPluginFromZip(zipPath, ud)).toEqual({ ok: true, name: "zip-demo" });
    expect(readPlugin(path.join(ud, "plugins", "zip-demo"), true)?.version).toBe("1.0.0");

    fs.writeFileSync(`${zipPath}.sha256`, `${"c".repeat(64)}\n`);
    const bad = installPluginFromZip(zipPath, ud, { force: true });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/zip 字节完整性/);

    fs.writeFileSync(`${zipPath}.sha256`, `${sha256File(zipPath)}\n`);
    expect(installPluginFromZip(zipPath, ud, { force: true })).toEqual({
      ok: true,
      name: "zip-demo",
      upgraded: true,
    });
  });

  it("同名升级：1.0.0 → 1.1.0 成功；降级/相同需 force", () => {
    const ud = path.join(tmp, "ud");
    const v1 = path.join(tmp, "v1");
    const v2 = path.join(tmp, "v2");
    writePlugin(v1, { name: "up", version: "1.0.0", skills: ["skills/deploy"] });
    writePlugin(v2, { name: "up", version: "1.1.0", skills: ["skills/deploy"] });
    expect(installPlugin(v1, ud).ok).toBe(true);
    expect(installPlugin(v2, ud)).toEqual({ ok: true, name: "up", upgraded: true });

    const same = installPlugin(v2, ud);
    expect(same.ok).toBe(false);
    if (!same.ok) expect(same.upgradeBlocked).toBe(true);

    const zipPath = path.join(tmp, "down.zip");
    const v0 = path.join(tmp, "v0");
    writePlugin(v0, { name: "up", version: "0.9.0", skills: ["skills/deploy"] });
    zipDir(v0, zipPath);
    const down = installPluginFromZip(zipPath, ud);
    expect(down.ok).toBe(false);
    expect(installPluginFromZip(zipPath, ud, { force: true })).toMatchObject({
      ok: true,
      name: "up",
      upgraded: true,
    });
  });
});

describe("zip archive roundtrip hash helper", () => {
  it("createHash 冒烟（保证测试环境 crypto 可用）", () => {
    expect(createHash("sha256").update("x").digest("hex")).toHaveLength(64);
  });
});
