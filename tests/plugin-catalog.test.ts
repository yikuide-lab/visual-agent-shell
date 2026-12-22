// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  emptyPluginCatalog,
  parsePluginCatalog,
  sanitizePluginCatalogEntry,
} from "../src/shared/plugin-catalog";
import { fetchPluginCatalog, installFromCatalogEntry } from "../src/main/plugin-catalog";
import { readPlugin } from "../src/main/plugins";

function writePlugin(dir: string, manifest: unknown): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "vca-plugin.json"), JSON.stringify(manifest));
  const skillDir = path.join(dir, "skills", "hello");
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: hello\ndescription: \"d\"\n---\n");
}

describe("parsePluginCatalog", () => {
  it("解析合法条目并剔除非法项", () => {
    const cat = parsePluginCatalog({
      schemaVersion: 1,
      plugins: [
        {
          name: "demo",
          version: "1.0.0",
          downloadUrl: "https://example.com/demo.zip",
          sha256: "a".repeat(64),
          publisher: "vas",
        },
        { name: "bad", version: "1", downloadUrl: "ftp://x", sha256: "a".repeat(64) },
        { name: "nohash", version: "1.0.0", downloadUrl: "https://example.com/x.zip" },
      ],
    });
    expect(cat?.plugins).toHaveLength(1);
    expect(cat?.plugins[0]?.publisher).toBe("vas");
  });

  it("高 schemaVersion fail-closed", () => {
    expect(parsePluginCatalog({ schemaVersion: 99, plugins: [] })).toBeNull();
  });

  it("emptyPluginCatalog", () => {
    expect(emptyPluginCatalog().plugins).toEqual([]);
  });

  it("sanitize 拒绝坏 name", () => {
    expect(
      sanitizePluginCatalogEntry({
        name: "bad name",
        version: "1.0.0",
        downloadUrl: "https://x/y.zip",
        sha256: "b".repeat(64),
      }),
    ).toBeNull();
  });
});

describe("fetch + install from catalog (file URL)", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-cat-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("file catalog → 下载 zip → 安装", async () => {
    const src = path.join(tmp, "pkg");
    writePlugin(src, { name: "cat-demo", version: "1.0.0", skills: ["skills/hello"] });
    const zipPath = path.join(tmp, "cat-demo.zip");
    execFileSync("zip", ["-qr", zipPath, "."], { cwd: src });
    const sha = createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");

    const catalogPath = path.join(tmp, "catalog.json");
    fs.writeFileSync(
      catalogPath,
      JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            name: "cat-demo",
            version: "1.0.0",
            description: "from catalog",
            publisher: "tester",
            downloadUrl: pathToFileURL(zipPath).href,
            sha256: sha,
          },
        ],
      }),
    );

    const fetched = await fetchPluginCatalog(pathToFileURL(catalogPath).href);
    expect(fetched.ok).toBe(true);
    if (!fetched.ok) return;
    expect(fetched.catalog.plugins[0]?.publisher).toBe("tester");

    const ud = path.join(tmp, "ud");
    const r = await installFromCatalogEntry(fetched.catalog.plugins[0]!, ud);
    expect(r).toMatchObject({ ok: true, name: "cat-demo", publisher: "tester" });
    expect(readPlugin(path.join(ud, "plugins", "cat-demo"), true)?.version).toBe("1.0.0");
  });

  it("sha256 错误拒绝安装", async () => {
    const src = path.join(tmp, "pkg2");
    writePlugin(src, { name: "bad-hash", version: "1.0.0", skills: ["skills/hello"] });
    const zipPath = path.join(tmp, "bad.zip");
    execFileSync("zip", ["-qr", zipPath, "."], { cwd: src });
    const r = await installFromCatalogEntry(
      {
        name: "bad-hash",
        version: "1.0.0",
        downloadUrl: pathToFileURL(zipPath).href,
        sha256: "c".repeat(64),
      },
      path.join(tmp, "ud2"),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/zip 字节完整性/);
  });
});
