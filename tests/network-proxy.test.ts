// @vitest-environment node
import { describe, expect, it, afterEach } from "vitest";
import {
  buildHttpProxyUri,
  isNetworkProxyReady,
  resolveFetch,
  setNetworkProxySettingsAccessor,
} from "../src/main/network-proxy";
import { sanitizeNetworkProxy, sanitizeProviderEntry, sanitizeSettingsPatch } from "../src/main/settings";
import type { NetworkProxySettings } from "../src/shared/settings";

describe("sanitizeNetworkProxy", () => {
  it("缺省关闭且裁剪脏字段", () => {
    expect(sanitizeNetworkProxy(null)).toEqual({
      enabled: false,
      type: "http",
      host: "",
      port: 7890,
    });
    const ok = sanitizeNetworkProxy({
      enabled: true,
      type: "socks5",
      host: " 127.0.0.1 ",
      port: 1080,
      username: "u",
      password: "p",
      junk: 1,
    });
    expect(ok).toEqual({
      enabled: true,
      type: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "u",
      password: "p",
    });
    expect(sanitizeNetworkProxy({ enabled: "yes", type: "ftp", port: 99999 }).enabled).toBe(false);
    expect(sanitizeNetworkProxy({ type: "ftp" }).type).toBe("http");
    expect(sanitizeNetworkProxy({ port: 99999 }).port).toBe(65535);
  });

  it("经 sanitizeSettingsPatch 往返", () => {
    const patch = sanitizeSettingsPatch({
      networkProxy: { enabled: true, type: "http", host: "proxy.local", port: 8080 },
      awf: { baseUrl: "https://awf.seedwill.com", useProxy: true },
    });
    expect(patch.networkProxy?.enabled).toBe(true);
    expect(patch.networkProxy?.host).toBe("proxy.local");
    expect(patch.awf?.useProxy).toBe(true);
    expect(sanitizeSettingsPatch({ awf: { baseUrl: "https://x.com" } }).awf?.useProxy).toBeUndefined();
  });
});

describe("ProviderEntry.useProxy", () => {
  it("仅 true 落盘", () => {
    const withProxy = sanitizeProviderEntry("p1", {
      name: "P",
      kind: "openai-compatible",
      enabled: true,
      source: "custom",
      options: { baseURL: "https://api.example.com" },
      models: {},
      useProxy: true,
    });
    expect(withProxy?.useProxy).toBe(true);
    const off = sanitizeProviderEntry("p1", {
      name: "P",
      kind: "openai-compatible",
      enabled: true,
      source: "custom",
      options: { baseURL: "https://api.example.com" },
      models: {},
      useProxy: false,
    });
    expect(off?.useProxy).toBeUndefined();
  });
});

describe("isNetworkProxyReady / buildHttpProxyUri", () => {
  it("需要 enabled + host + 合法端口", () => {
    expect(isNetworkProxyReady(undefined)).toBe(false);
    expect(isNetworkProxyReady({ enabled: true, type: "http", host: "", port: 7890 })).toBe(false);
    expect(isNetworkProxyReady({ enabled: false, type: "http", host: "127.0.0.1", port: 7890 })).toBe(
      false,
    );
    expect(isNetworkProxyReady({ enabled: true, type: "http", host: "127.0.0.1", port: 7890 })).toBe(
      true,
    );
  });

  it("构建带认证的 HTTP 代理 URI", () => {
    const cfg: NetworkProxySettings = {
      enabled: true,
      type: "http",
      host: "proxy.test",
      port: 8080,
      username: "a b",
      password: "c@d",
    };
    expect(buildHttpProxyUri(cfg)).toBe("http://a%20b:c%40d@proxy.test:8080");
  });
});

describe("resolveFetch opt-in", () => {
  afterEach(() => {
    setNetworkProxySettingsAccessor(() => undefined);
  });

  it("未 opt-in 或定义未就绪时返回全局 fetch", () => {
    setNetworkProxySettingsAccessor(() => ({
      enabled: true,
      type: "http",
      host: "127.0.0.1",
      port: 9,
    }));
    expect(resolveFetch({ useProxy: false })).toBe(fetch);
    expect(resolveFetch({ useProxy: true, networkProxy: { enabled: false, type: "http", host: "x", port: 1 } })).toBe(
      fetch,
    );
  });

  it("opt-in 且定义就绪时返回非全局 fetch", () => {
    const proxied = resolveFetch({
      useProxy: true,
      networkProxy: { enabled: true, type: "http", host: "127.0.0.1", port: 9 },
    });
    expect(proxied).not.toBe(fetch);
  });

  it("显式 fetchImpl 优先", () => {
    const stub = (async () => new Response("ok")) as typeof fetch;
    expect(resolveFetch({ useProxy: true, fetchImpl: stub })).toBe(stub);
  });
});
