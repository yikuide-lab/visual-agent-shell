/**
 * Magpie 风格 LLM 出口中间件：在本机网关把请求改写后再走工作流路由。
 * MVP：model-map / param-override / word-guard。
 */

export type LlmGatewayProtocol = "openai" | "anthropic";

export interface ModelMapMiddleware {
  kind: "model-map";
  enabled?: boolean;
  /** 入站 model → 路由键（capability / group:id / providerId/modelId） */
  map: Record<string, string>;
}

export interface ParamOverrideMiddleware {
  kind: "param-override";
  enabled?: boolean;
  /** 覆盖/钳制发给上游的 max_tokens */
  maxTokens?: number;
}

export interface WordGuardMiddleware {
  kind: "word-guard";
  enabled?: boolean;
  /** 大小写不敏感子串；命中则拒绝 */
  blocklist: string[];
}

export type LlmGatewayMiddleware =
  | ModelMapMiddleware
  | ParamOverrideMiddleware
  | WordGuardMiddleware;

export interface LlmGatewayRequest {
  model?: string;
  prompt: string;
  maxTokens?: number;
  protocol: LlmGatewayProtocol;
}

export type LlmGatewayMiddlewareResult =
  | { ok: true; request: LlmGatewayRequest }
  | { ok: false; error: string; status: number };

const MAX_MAP = 64;
const MAX_BLOCK = 64;
const MAX_MW = 16;

export function sanitizeLlmGatewayMiddleware(v: unknown): LlmGatewayMiddleware | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  if (raw.kind === "model-map") {
    const map: Record<string, string> = {};
    const src = raw.map && typeof raw.map === "object" && !Array.isArray(raw.map) ? raw.map : {};
    for (const [k, val] of Object.entries(src as Record<string, unknown>)) {
      if (typeof k !== "string" || typeof val !== "string") continue;
      const from = k.trim().slice(0, 120);
      const to = val.trim().slice(0, 120);
      if (!from || !to) continue;
      map[from] = to;
      if (Object.keys(map).length >= MAX_MAP) break;
    }
    const out: ModelMapMiddleware = { kind: "model-map", map };
    if (raw.enabled === false) out.enabled = false;
    return out;
  }
  if (raw.kind === "param-override") {
    const out: ParamOverrideMiddleware = { kind: "param-override" };
    if (raw.enabled === false) out.enabled = false;
    if (typeof raw.maxTokens === "number" && Number.isFinite(raw.maxTokens)) {
      const n = Math.floor(raw.maxTokens);
      if (n >= 1 && n <= 128_000) out.maxTokens = n;
    }
    return out;
  }
  if (raw.kind === "word-guard") {
    const blocklist: string[] = [];
    const seen = new Set<string>();
    for (const item of Array.isArray(raw.blocklist) ? raw.blocklist : []) {
      if (typeof item !== "string") continue;
      const w = item.trim().slice(0, 80);
      if (!w || seen.has(w.toLowerCase())) continue;
      seen.add(w.toLowerCase());
      blocklist.push(w);
      if (blocklist.length >= MAX_BLOCK) break;
    }
    const out: WordGuardMiddleware = { kind: "word-guard", blocklist };
    if (raw.enabled === false) out.enabled = false;
    return out;
  }
  return null;
}

export function sanitizeLlmGatewayMiddlewares(v: unknown): LlmGatewayMiddleware[] {
  if (!Array.isArray(v)) return [];
  const out: LlmGatewayMiddleware[] = [];
  for (const item of v) {
    const mw = sanitizeLlmGatewayMiddleware(item);
    if (!mw) continue;
    out.push(mw);
    if (out.length >= MAX_MW) break;
  }
  return out;
}

/** 按配置顺序跑中间件；任一 deny 则短路。 */
export function applyLlmGatewayMiddleware(
  middlewares: readonly LlmGatewayMiddleware[] | undefined,
  request: LlmGatewayRequest,
): LlmGatewayMiddlewareResult {
  let cur: LlmGatewayRequest = { ...request };
  for (const mw of middlewares ?? []) {
    if (mw.enabled === false) continue;
    if (mw.kind === "word-guard") {
      const hay = cur.prompt.toLowerCase();
      for (const word of mw.blocklist) {
        if (word && hay.includes(word.toLowerCase())) {
          return {
            ok: false,
            status: 400,
            error: `word-guard: blocked by "${word}"`,
          };
        }
      }
      continue;
    }
    if (mw.kind === "model-map") {
      const key = cur.model?.trim();
      if (key && mw.map[key]) {
        cur = { ...cur, model: mw.map[key] };
      }
      continue;
    }
    if (mw.kind === "param-override") {
      if (typeof mw.maxTokens === "number") {
        cur = { ...cur, maxTokens: mw.maxTokens };
      }
    }
  }
  return { ok: true, request: cur };
}
