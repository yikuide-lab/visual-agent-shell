// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeMcpServer, sanitizeSettingsPatch, SettingsStore } from "../src/main/settings";
import { createTestCrypto, resetDeviceIdCacheForTests } from "../src/main/secret-box";

describe("sanitizeMcpServer", () => {
  it("stdio 合法条目通过", () => {
    const s = sanitizeMcpServer({ type: "stdio", enabled: true, command: "npx", args: ["x"] });
    expect(s?.type).toBe("stdio");
    expect(s?.command).toBe("npx");
    expect(s?.args).toEqual(["x"]);
  });

  it("stdio 缺 command 拒绝", () => {
    expect(sanitizeMcpServer({ type: "stdio", enabled: true })).toBeNull();
  });

  it("stdio command 须在白名单 basename", () => {
    expect(sanitizeMcpServer({ type: "stdio", command: "npx" })?.command).toBe("npx");
    expect(sanitizeMcpServer({ type: "stdio", command: "/usr/bin/node" })?.command).toBe(
      "/usr/bin/node",
    );
    expect(sanitizeMcpServer({ type: "stdio", command: "/tmp/evil" })).toBeNull();
    expect(sanitizeMcpServer({ type: "stdio", command: "bash" })).toBeNull();
    expect(sanitizeMcpServer({ type: "stdio", command: "npx;id" })).toBeNull();
  });

  it("remote 仅允许 http/https", () => {
    expect(sanitizeMcpServer({ type: "remote", url: "https://a.com/mcp" })?.url).toBe("https://a.com/mcp");
    expect(sanitizeMcpServer({ type: "remote", url: "ftp://a.com" })).toBeNull();
    expect(sanitizeMcpServer({ type: "remote", url: "not-a-url" })).toBeNull();
  });

  it("非法 type 拒绝", () => {
    expect(sanitizeMcpServer({ type: "weird", command: "x" })).toBeNull();
  });

  it("remote transport 白名单：v2/compat 保留，其余丢弃", () => {
    expect(sanitizeMcpServer({ type: "remote", url: "https://a.com/mcp", transport: "compat" })?.transport).toBe("compat");
    expect(sanitizeMcpServer({ type: "remote", url: "https://a.com/mcp", transport: "v2" })?.transport).toBe("v2");
    expect(sanitizeMcpServer({ type: "remote", url: "https://a.com/mcp", transport: "bogus" })?.transport).toBeUndefined();
  });

  it("timeoutMs 校验：正数保留取整，非法丢弃", () => {
    expect(sanitizeMcpServer({ type: "stdio", command: "npx", timeoutMs: 15000.7 })?.timeoutMs).toBe(15000);
    expect(sanitizeMcpServer({ type: "stdio", command: "npx", timeoutMs: -5 })?.timeoutMs).toBeUndefined();
    expect(sanitizeMcpServer({ type: "stdio", command: "npx", timeoutMs: "30" })?.timeoutMs).toBeUndefined();
  });
});

describe("sanitizeSettingsPatch 新字段", () => {
  it("支持并校验界面语言", () => {
    expect(sanitizeSettingsPatch({ ui: { language: "ja" } }).ui?.language).toBe("ja");
    expect(sanitizeSettingsPatch({ ui: { language: "xx" } }).ui).toBeUndefined();
  });

  it("mcpServers 按名称过滤非法键", () => {
    const out = sanitizeSettingsPatch({
      mcpServers: {
        good: { type: "stdio", command: "npx" },
        "bad name!": { type: "stdio", command: "npx" },
        broken: { type: "stdio" },
        evil: { type: "stdio", command: "/tmp/evil" },
      },
    });
    expect(Object.keys(out.mcpServers ?? {})).toEqual(["good"]);
  });

  it("skills/plugins/awf 校验", () => {
    const out = sanitizeSettingsPatch({
      skills: { disabled: ["/a", 1], extraRoots: ["/r"] },
      plugins: { enabled: { p1: true, p2: "yes" }, sources: ["/s"] },
      awf: { baseUrl: "ftp://bad", token: "t" },
    });
    expect(out.skills).toEqual({ disabled: ["/a"], extraRoots: ["/r"] });
    expect(out.plugins?.enabled).toEqual({ p1: true });
    expect(out.plugins?.sources).toEqual(["/s"]);
    expect(out.awf?.baseUrl).toBe("https://awf.seedwill.com"); // 非法 scheme 回退默认
    expect(out.awf?.token).toBe("t");
  });

  it("awf baseUrl 合法并去尾斜杠", () => {
    const out = sanitizeSettingsPatch({ awf: { baseUrl: "https://awf.seedwill.com/" } });
    expect(out.awf?.baseUrl).toBe("https://awf.seedwill.com");
  });

  it("networkProxy 与 awf.useProxy 裁剪", () => {
    const out = sanitizeSettingsPatch({
      networkProxy: { enabled: true, type: "socks5", host: "p.example", port: 1080, username: "u" },
      awf: { baseUrl: "https://awf.seedwill.com", useProxy: true, token: "t" },
    });
    expect(out.networkProxy).toMatchObject({
      enabled: true,
      type: "socks5",
      host: "p.example",
      port: 1080,
      username: "u",
    });
    expect(out.awf?.useProxy).toBe(true);
  });

  it("ui.cockpitCollapsed 透传字符串数组（驾驶舱面板卷起持久化）", () => {
    // 回归：此前 ui 白名单未含该键，卷起操作被 sanitize 丢弃、界面毫无反应
    const out = sanitizeSettingsPatch({ ui: { cockpitCollapsed: ["sessions", 1, "trash", ""] } });
    expect(out.ui?.cockpitCollapsed).toEqual(["sessions", "trash"]);
    // 空数组合法（全部展开）；非数组归零
    expect(sanitizeSettingsPatch({ ui: { cockpitCollapsed: [] } }).ui?.cockpitCollapsed).toEqual([]);
  });
});

describe("SettingsStore 持久化新字段", () => {
  let tmp = "";
  let file = "";

  const crypto = createTestCrypto();
  beforeEach(() => {
    resetDeviceIdCacheForTests();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-settings-"));
    file = path.join(tmp, "settings.json");
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    resetDeviceIdCacheForTests();
  });

  const store = () => new SettingsStore(file, undefined, crypto);

  it("update 合并 mcpServers/skills 并落盘", () => {
    const s = store();
    s.update({
      mcpServers: { github: { type: "stdio", enabled: true, command: "npx" } },
      skills: { disabled: ["/s1"], extraRoots: [] },
    });
    s.flush();
    const reloaded = store();
    expect(reloaded.get().mcpServers.github?.command).toBe("npx");
    expect(reloaded.get().skills.disabled).toEqual(["/s1"]);
    expect(reloaded.get().awf.baseUrl).toBe("https://awf.seedwill.com");
  });

  it("界面语言设置重启后保留", () => {
    const s = store();
    s.update({ ui: { language: "fr" } });
    s.flush();

    const reloaded = store();
    expect(reloaded.get().ui.language).toBe("fr");
  });

  it("损坏设置文件回退默认", () => {
    fs.writeFileSync(file, "{bad json");
    const s = store();
    expect(s.get().mcpServers).toEqual({});
    expect(s.get().skills).toEqual({ disabled: [], extraRoots: [] });
    expect(s.get().defaultKernel).toBeUndefined();
  });

  it("新装不预选；已落盘 mock 在有可用套餐时改为 llm，否则卸下；显式 pi 保留", () => {
    expect(store().get().defaultKernel).toBeUndefined();

    fs.writeFileSync(file, JSON.stringify({ defaultKernel: "mock" }));
    expect(store().get().defaultKernel).toBeUndefined();

    fs.writeFileSync(
      file,
      JSON.stringify({
        defaultKernel: "mock",
        providers: {
          p1: {
            id: "p1",
            name: "P1",
            kind: "openai-compatible",
            enabled: true,
            source: "custom",
            options: { apiKey: "k", baseURL: "https://example.test" },
            models: {},
          },
        },
      }),
    );
    expect(store().get().defaultKernel).toBe("llm");

    fs.writeFileSync(file, JSON.stringify({ defaultKernel: "pi" }));
    expect(store().get().defaultKernel).toBe("pi");
  });

  it("activeProjectPath / pinnedSessions 落盘并随重载保留（重启不回落第一个项目）", () => {
    const s = store();
    s.update({ activeProjectPath: "/tmp/proj-b" });
    s.update({ pinnedSessions: ["s2", "s2", "s1"] });
    s.flush();
    const reloaded = store();
    expect(reloaded.get().activeProjectPath).toBe("/tmp/proj-b");
    expect(reloaded.get().pinnedSessions).toEqual(["s2", "s1"]); // 去重保序
  });

  it("activeProjectPath 空串 = 显式清除指针（失效目录自愈），重载后不复活", () => {
    const s = store();
    s.update({ activeProjectPath: "/tmp/proj-b" });
    expect(s.get().activeProjectPath).toBe("/tmp/proj-b");
    s.update({ activeProjectPath: "" });
    expect(s.get().activeProjectPath).toBeUndefined();
    s.flush();
    const reloaded = store();
    expect(reloaded.get().activeProjectPath).toBeUndefined();
  });

  it("局部 ui patch 只改出现字段：既有偏好不被默认值覆盖（patch 级 sanitize 回归）", () => {
    const s = store();
    s.update({ ui: { showThoughts: false, autoExpandTools: true, injectProjectContext: true } });
    // 只改主题的局部 patch：showThoughts 保持用户值 false
    s.update({ ui: { theme: "forest" } as never });
    expect(s.get().ui.theme).toBe("forest");
    expect(s.get().ui.showThoughts).toBe(false);
  });

  it("AWF token 落盘加密，内存为明文；换 deviceId 后失效", () => {
    const s = store();
    s.update({ awf: { baseUrl: "https://awf.seedwill.com", token: "access-secret-token" } });
    s.flush();
    const disk = JSON.parse(fs.readFileSync(file, "utf8")) as { awf: { token: string } };
    expect(disk.awf.token).toContain("safeStorage");
    expect(disk.awf.token).not.toContain("access-secret-token");
    expect(s.get().awf.token).toBe("access-secret-token");

    const same = store();
    expect(same.get().awf.token).toBe("access-secret-token");

    // 伪造另一台设备：改 device-id 后重载
    fs.writeFileSync(path.join(tmp, "device-id"), "ffffffffffffffffffffffffffffffff\n");
    resetDeviceIdCacheForTests();
    const other = store();
    expect(other.get().awf.token).toBeUndefined();
    expect(other.get().awf.authInvalidReason).toBe("device_mismatch");
    other.flush();
    const cleared = JSON.parse(fs.readFileSync(file, "utf8")) as { awf: { token?: string; authInvalidReason?: string } };
    expect(cleared.awf.token).toBeUndefined();
    expect(cleared.awf.authInvalidReason).toBeUndefined();
  });

  it("旧明文 AWF token 加载后迁移为信封", () => {
    fs.writeFileSync(
      file,
      JSON.stringify({ awf: { baseUrl: "https://awf.seedwill.com", token: "legacy-plain-token" } }, null, 2),
    );
    const s = store();
    expect(s.get().awf.token).toBe("legacy-plain-token");
    s.flush();
    const disk = JSON.parse(fs.readFileSync(file, "utf8")) as { awf: { token: string } };
    expect(disk.awf.token).toContain("safeStorage");
    expect(disk.awf.token).not.toContain("legacy-plain-token");
  });
});
