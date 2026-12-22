/**
 * 双端点网关（OpenCode Go / Command Code）按 model id 纠正 kind + baseURL。
 *
 * Host LLM（completeWorkflowLlm / completeWithRoute）与路由组装、CLI 套餐注入共用，
 * 避免 google/* 等 chat 模型误打 Anthropic /messages（或 Claude 误打 /chat/completions）。
 *
 * 引擎侧同构副本：resources/gateway-route-coerce.mjs（workflow-llm-client 引用）。
 * 文档：https://opencode.ai/docs/go/ 、https://commandcode.ai/docs/provider
 */
import type { ProviderKind } from "./providers";

export const OPENCODE_GO_ANTHROPIC_BASE = "https://opencode.ai/zen/go";
export const OPENCODE_GO_OPENAI_BASE = "https://opencode.ai/zen/go/v1";
export const COMMAND_CODE_ANTHROPIC_BASE = "https://api.commandcode.ai/provider";
export const COMMAND_CODE_OPENAI_BASE = "https://api.commandcode.ai/provider/v1";

/** 最小路由形状：仅协议纠偏所需字段。 */
export interface GatewayRouteLike {
  kind: ProviderKind;
  baseURL: string;
  model: string;
}

export function isOpenCodeGoBaseUrl(baseURL: string): boolean {
  try {
    const host = new URL(baseURL).hostname.toLowerCase();
    return host === "opencode.ai" || host.endsWith(".opencode.ai");
  } catch {
    return /opencode\.ai/i.test(baseURL);
  }
}

export function isCommandCodeBaseUrl(baseURL: string): boolean {
  try {
    const host = new URL(baseURL).hostname.toLowerCase();
    return host === "commandcode.ai" || host.endsWith(".commandcode.ai");
  } catch {
    return /commandcode\.ai/i.test(baseURL);
  }
}

export type OpenCodeGoProtocol = "anthropic" | "openai-compatible" | "responses" | "unknown";

/** OpenCode Go 按模型分流（docs Endpoints 表）。 */
export function openCodeGoProtocolForModel(modelId: string): OpenCodeGoProtocol {
  const id = modelId.trim().toLowerCase().replace(/^.*\//, "");
  if (!id) return "unknown";
  if (
    id.startsWith("grok-") ||
    id.includes("luna") ||
    id.startsWith("muse-") ||
    id.endsWith("-contributor")
  ) {
    return "responses";
  }
  if (
    id === "minimax-m2.7" ||
    id === "minimax-m3" ||
    id.startsWith("minimax-m2.7") ||
    id.startsWith("minimax-m3") ||
    id.startsWith("qwen3.8-") ||
    id.startsWith("qwen3.7-") ||
    id === "qwen3.6-plus" ||
    id.startsWith("qwen3.6-")
  ) {
    return "anthropic";
  }
  if (
    id.startsWith("glm-") ||
    id.startsWith("kimi-") ||
    id.startsWith("deepseek-v4") ||
    id.startsWith("mimo-") ||
    id.startsWith("hy") ||
    id.startsWith("longcat") ||
    id === "space-bunny" ||
    id.startsWith("space-bunny")
  ) {
    return "openai-compatible";
  }
  return "unknown";
}

/**
 * Command Code：Claude → /messages；OpenAI/OSS/Google → /chat/completions。
 * typesafe/jev 走独立 /systemone → unknown（Host LLM 不接入）。
 */
export type CommandCodeProtocol = "anthropic" | "openai-compatible" | "unknown";

export function commandCodeProtocolForModel(modelId: string): CommandCodeProtocol {
  const raw = modelId.trim().toLowerCase();
  if (!raw) return "unknown";
  if (raw === "typesafe/jev" || raw.endsWith("/jev")) return "unknown";
  const bare = raw.includes("/") ? raw.slice(raw.indexOf("/") + 1) : raw;
  if (bare.startsWith("claude") || raw.startsWith("anthropic/")) {
    return "anthropic";
  }
  return "openai-compatible";
}

function sameBase(a: string, b: string): boolean {
  return a.replace(/\/+$/, "") === b;
}

/** 纠正 OpenCode Go 路由的 kind/baseURL。 */
export function coerceOpenCodeGoRoute<T extends GatewayRouteLike>(route: T): T {
  if (!isOpenCodeGoBaseUrl(route.baseURL)) return route;
  const proto = openCodeGoProtocolForModel(route.model);
  if (proto === "anthropic") {
    if (route.kind === "anthropic" && sameBase(route.baseURL, OPENCODE_GO_ANTHROPIC_BASE)) {
      return route;
    }
    return { ...route, kind: "anthropic", baseURL: OPENCODE_GO_ANTHROPIC_BASE };
  }
  if (proto === "openai-compatible") {
    if (route.kind === "openai-compatible" && sameBase(route.baseURL, OPENCODE_GO_OPENAI_BASE)) {
      return route;
    }
    return { ...route, kind: "openai-compatible", baseURL: OPENCODE_GO_OPENAI_BASE };
  }
  return route;
}

/** 纠正 Command Code 路由的 kind/baseURL。 */
export function coerceCommandCodeRoute<T extends GatewayRouteLike>(route: T): T {
  if (!isCommandCodeBaseUrl(route.baseURL)) return route;
  const proto = commandCodeProtocolForModel(route.model);
  if (proto === "anthropic") {
    if (route.kind === "anthropic" && sameBase(route.baseURL, COMMAND_CODE_ANTHROPIC_BASE)) {
      return route;
    }
    return { ...route, kind: "anthropic", baseURL: COMMAND_CODE_ANTHROPIC_BASE };
  }
  if (proto === "openai-compatible") {
    if (
      route.kind === "openai-compatible" &&
      sameBase(route.baseURL, COMMAND_CODE_OPENAI_BASE)
    ) {
      return route;
    }
    return { ...route, kind: "openai-compatible", baseURL: COMMAND_CODE_OPENAI_BASE };
  }
  return route;
}

/** 网关侧协议纠偏：OpenCode Go → Command Code（互不重叠）。 */
export function coerceGatewayRoute<T extends GatewayRouteLike>(route: T): T {
  return coerceCommandCodeRoute(coerceOpenCodeGoRoute(route));
}
