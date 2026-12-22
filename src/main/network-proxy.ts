/**
 * 共享网络代理定义 → 按请求 opt-in 的 fetch。
 * 不调用 session.setProxy；默认流量仍直连，仅调用方显式 useProxy 时走代理。
 */
import { Agent, ProxyAgent, fetch as undiciFetch } from "undici";
import { SocksClient } from "socks";
import type { NetworkProxySettings } from "../shared/settings";

export type { NetworkProxySettings };

/** 定义是否可用于发起代理请求（enabled + host + 合法端口）。 */
export function isNetworkProxyReady(proxy: NetworkProxySettings | undefined | null): boolean {
  if (!proxy || proxy.enabled !== true) return false;
  const host = typeof proxy.host === "string" ? proxy.host.trim() : "";
  if (!host || host.length > 253) return false;
  if (typeof proxy.port !== "number" || !Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535) {
    return false;
  }
  return proxy.type === "http" || proxy.type === "socks5";
}

/** 构建 HTTP 代理 URI（含可选认证）。 */
export function buildHttpProxyUri(proxy: NetworkProxySettings): string {
  const host = proxy.host.trim();
  const user = typeof proxy.username === "string" ? proxy.username.trim() : "";
  const pass = typeof proxy.password === "string" ? proxy.password : "";
  const auth =
    user || pass
      ? `${encodeURIComponent(user)}:${encodeURIComponent(pass)}@`
      : "";
  return `http://${auth}${host}:${proxy.port}`;
}

/** 与全局 `fetch` 同形，便于直连回落与测试注入；undici 调用处再收窄。 */
export type FetchLike = typeof fetch;

let settingsAccessor: (() => NetworkProxySettings | undefined) | null = null;

/** 主进程启动时注册，供 opt-in 路径读取当前代理定义。 */
export function setNetworkProxySettingsAccessor(fn: () => NetworkProxySettings | undefined): void {
  settingsAccessor = fn;
}

function currentProxy(): NetworkProxySettings | undefined {
  return settingsAccessor?.();
}

function createSocks5Dispatcher(proxy: NetworkProxySettings): Agent {
  const host = proxy.host.trim();
  const port = proxy.port;
  const userId = typeof proxy.username === "string" ? proxy.username.trim() : "";
  const password = typeof proxy.password === "string" ? proxy.password : "";
  return new Agent({
    connect: (opts, callback) => {
      const destHost = opts.hostname || opts.host || "";
      const destPort = Number(opts.port) || (opts.protocol === "http:" ? 80 : 443);
      void SocksClient.createConnection({
        proxy: {
          host,
          port,
          type: 5,
          ...(userId || password ? { userId, password } : {}),
        },
        command: "connect",
        destination: { host: destHost, port: destPort },
      })
        .then(({ socket }) => {
          callback(null, socket);
        })
        .catch((err: unknown) => {
          callback(err instanceof Error ? err : new Error(String(err)), null as never);
        });
    },
  });
}

/**
 * 当 useProxy 且全局定义就绪时返回经代理的 fetch；否则返回全局 fetch（直连）。
 * 测试可注入 fetchImpl 绕过。
 */
export function resolveFetch(opts: {
  useProxy?: boolean;
  networkProxy?: NetworkProxySettings;
  fetchImpl?: FetchLike;
}): FetchLike {
  if (opts.fetchImpl) return opts.fetchImpl;
  if (!opts.useProxy) return fetch;
  const proxy = opts.networkProxy ?? currentProxy();
  if (!isNetworkProxyReady(proxy)) return fetch;
  const cfg = proxy!;
  if (cfg.type === "http") {
    const dispatcher = new ProxyAgent(buildHttpProxyUri(cfg));
    return ((input: Parameters<FetchLike>[0], init?: Parameters<FetchLike>[1]) =>
      undiciFetch(input as Parameters<typeof undiciFetch>[0], {
        ...(init as object),
        dispatcher,
      })) as FetchLike;
  }
  // socks5
  const dispatcher = createSocks5Dispatcher(cfg);
  return ((input: Parameters<FetchLike>[0], init?: Parameters<FetchLike>[1]) =>
    undiciFetch(input as Parameters<typeof undiciFetch>[0], {
      ...(init as object),
      dispatcher,
    })) as FetchLike;
}
