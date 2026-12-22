/**
 * Magpie 本机网关（yetone/magpie）约定。
 *
 * 文档：https://usemagpie.ai/docs/integrate
 * - 默认监听 127.0.0.1:3425（或 ~/.config/magpie/settings.json 的 port）
 * - OpenAI 兼容：http://host:port/v1
 * - Anthropic：http://host:port（客户端拼 /v1/messages）
 * - 本机任意 Bearer 可用；推荐 `magpie-<app>` 以便 Usage 按应用名统计
 */

export const MAGPIE_DEFAULT_HOST = "127.0.0.1";
export const MAGPIE_DEFAULT_PORT = 3425;
/** VAS 在 Magpie Usage 中显示的应用名（Bearer magpie-vas） */
export const MAGPIE_VAS_API_KEY = "magpie-vas";
export const MAGPIE_DOCS_URL = "https://usemagpie.ai/docs/integrate";
export const MAGPIE_HOME_URL = "https://usemagpie.ai";

export type MagpieGatewayEndpoints = {
  /** 不含尾斜杠，如 http://127.0.0.1:3425 */
  root: string;
  /** OpenAI 兼容 base，含 /v1 */
  openaiBaseURL: string;
  /** Anthropic Messages base（不含 /v1） */
  anthropicBaseURL: string;
  port: number;
  host: string;
};

/** 由 host+port 拼两端点。 */
export function magpieEndpoints(
  host = MAGPIE_DEFAULT_HOST,
  port = MAGPIE_DEFAULT_PORT,
): MagpieGatewayEndpoints {
  const h = (host || MAGPIE_DEFAULT_HOST).trim() || MAGPIE_DEFAULT_HOST;
  const p =
    typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535
      ? port
      : MAGPIE_DEFAULT_PORT;
  const root = `http://${h}:${p}`;
  return {
    root,
    openaiBaseURL: `${root}/v1`,
    anthropicBaseURL: root,
    port: p,
    host: h,
  };
}

/** 是否像 Magpie 本机/局域网网关 URL（仅启发式，供 UI/纠偏提示）。 */
export function isMagpieGatewayBaseUrl(baseURL: string): boolean {
  try {
    const u = new URL(baseURL);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    if (port === MAGPIE_DEFAULT_PORT) return true;
    const host = u.hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1") {
      // 本机非默认端口也可能是用户改过的 magpie；仅当路径像网关根或 /v1
      const path = u.pathname.replace(/\/+$/, "") || "";
      return path === "" || path === "/v1";
    }
    return false;
  } catch {
    return /:3425(\/|$)/.test(baseURL);
  }
}

export type MagpieHelloPayload = {
  name?: string;
  version?: string;
};

export function isMagpieHello(json: unknown): json is MagpieHelloPayload & { name: "magpie" } {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return false;
  const name = (json as { name?: unknown }).name;
  return typeof name === "string" && name.toLowerCase() === "magpie";
}

/** settings.json 中的 port 字段（只读探测用）。 */
export function parseMagpieSettingsPort(raw: unknown): number | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const port = (raw as { port?: unknown }).port;
  if (typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535) {
    return port;
  }
  if (typeof port === "string" && /^\d{2,5}$/.test(port.trim())) {
    const n = Number(port.trim());
    if (n > 0 && n <= 65535) return n;
  }
  return undefined;
}
