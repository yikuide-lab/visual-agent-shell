/**
 * 双端点网关协议纠偏（与 src/shared/gateway-route-coerce.ts 同构）。
 * workflow-llm-client.mjs 与引擎侧 fetch 共用，避免 TS/mjs 漂移。
 */
export const OPENCODE_GO_ANTHROPIC_BASE = "https://opencode.ai/zen/go";
export const OPENCODE_GO_OPENAI_BASE = "https://opencode.ai/zen/go/v1";
export const COMMAND_CODE_ANTHROPIC_BASE = "https://api.commandcode.ai/provider";
export const COMMAND_CODE_OPENAI_BASE = "https://api.commandcode.ai/provider/v1";

export function isOpenCodeGoBaseUrl(baseURL) {
  try {
    const host = new URL(baseURL).hostname.toLowerCase();
    return host === "opencode.ai" || host.endsWith(".opencode.ai");
  } catch {
    return /opencode\.ai/i.test(String(baseURL));
  }
}

export function isCommandCodeBaseUrl(baseURL) {
  try {
    const host = new URL(baseURL).hostname.toLowerCase();
    return host === "commandcode.ai" || host.endsWith(".commandcode.ai");
  } catch {
    return /commandcode\.ai/i.test(String(baseURL));
  }
}

export function openCodeGoProtocolForModel(modelId) {
  const id = String(modelId ?? "")
    .trim()
    .toLowerCase()
    .replace(/^.*\//, "");
  if (!id) return "unknown";
  if (id.startsWith("grok-") || id.includes("luna") || id.startsWith("muse-") || id.endsWith("-contributor")) {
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

export function commandCodeProtocolForModel(modelId) {
  const raw = String(modelId ?? "")
    .trim()
    .toLowerCase();
  if (!raw) return "unknown";
  if (raw === "typesafe/jev" || raw.endsWith("/jev")) return "unknown";
  const bare = raw.includes("/") ? raw.slice(raw.indexOf("/") + 1) : raw;
  if (bare.startsWith("claude") || raw.startsWith("anthropic/")) {
    return "anthropic";
  }
  return "openai-compatible";
}

function sameBase(a, b) {
  return String(a).replace(/\/+$/, "") === b;
}

export function coerceOpenCodeGoRoute(route) {
  if (!route || !isOpenCodeGoBaseUrl(route.baseURL)) return route;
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

export function coerceCommandCodeRoute(route) {
  if (!route || !isCommandCodeBaseUrl(route.baseURL)) return route;
  const proto = commandCodeProtocolForModel(route.model);
  if (proto === "anthropic") {
    if (route.kind === "anthropic" && sameBase(route.baseURL, COMMAND_CODE_ANTHROPIC_BASE)) {
      return route;
    }
    return { ...route, kind: "anthropic", baseURL: COMMAND_CODE_ANTHROPIC_BASE };
  }
  if (proto === "openai-compatible") {
    if (route.kind === "openai-compatible" && sameBase(route.baseURL, COMMAND_CODE_OPENAI_BASE)) {
      return route;
    }
    return { ...route, kind: "openai-compatible", baseURL: COMMAND_CODE_OPENAI_BASE };
  }
  return route;
}

export function coerceGatewayRoute(route) {
  return coerceCommandCodeRoute(coerceOpenCodeGoRoute(route));
}

/** @deprecated 使用 coerceGatewayRoute；保留别名兼容 workflow-llm 命名 */
export function coerceWorkflowLlmRoute(route) {
  return coerceGatewayRoute(route);
}
