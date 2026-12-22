/**
 * 模型能力标签：规则建议 + AI 上送载荷构造（禁传密钥）。
 */
import { CAPABILITY_PRESETS } from "./workflow-settings";
import type { ProviderEntry, ProviderModelInfo } from "./providers";
import { resolveModelClass } from "./providers";

export const MODEL_CAPABILITY_SUGGEST_FORBIDDEN_KEYS = [
  "apiKey",
  "apiKeys",
  "activeApiKeyId",
  "options",
  "baseURL",
  "Authorization",
  "authorization",
] as const;

export type ModelCapabilityRow = {
  providerId: string;
  providerName: string;
  modelId: string;
  route: string;
  cls: string;
  capabilities: string[];
  capabilitiesSource?: ProviderModelInfo["capabilitiesSource"];
};

/** 从启用的 providers 展开模型行。 */
export function listModelCapabilityRows(
  providers: Record<string, ProviderEntry> | undefined,
): ModelCapabilityRow[] {
  const out: ModelCapabilityRow[] = [];
  if (!providers) return out;
  for (const entry of Object.values(providers)) {
    if (!entry?.enabled) continue;
    const modelIds = Object.keys(entry.models ?? {});
    if (entry.defaultModelId && !modelIds.includes(entry.defaultModelId)) {
      modelIds.unshift(entry.defaultModelId);
    }
    for (const modelId of modelIds) {
      const info = entry.models[modelId] ?? {};
      const resolved = resolveModelClass(modelId, info);
      out.push({
        providerId: entry.id,
        providerName: entry.name,
        modelId,
        route: `${entry.id}/${modelId}`,
        cls: resolved.cls,
        capabilities: [...(info.capabilities ?? [])],
        capabilitiesSource: info.capabilitiesSource,
      });
    }
  }
  return out.sort((a, b) => a.route.localeCompare(b.route));
}

/** 启发式打标（离线 / AI 不可用时）。 */
export function suggestCapabilitiesForModel(modelId: string, cls: string): string[] {
  const id = modelId.toLowerCase();
  const tags = new Set<string>();
  if (/code|coder|codex|devstral|qwen.*coder|deepseek-coder|codestral/.test(id)) {
    tags.add("coding");
  }
  if (/reason|r1|thinking|opus|o1|o3|o4/.test(id) || cls === "deliberative") {
    tags.add("analysis");
    tags.add("review");
  }
  if (/write|chat|sonnet|gpt-4o|glm-4|flash|haiku|mini/.test(id) || cls === "realtime") {
    tags.add("writing");
    tags.add("general");
  }
  if (tags.size === 0) {
    for (const p of CAPABILITY_PRESETS) tags.add(p);
  }
  if (!tags.has("general")) tags.add("general");
  return [...tags];
}

export function suggestAllModelCapabilities(
  providers: Record<string, ProviderEntry> | undefined,
): ModelCapabilityRow[] {
  return listModelCapabilityRows(providers).map((row) => {
    if (row.capabilities.length > 0 && row.capabilitiesSource === "user") return row;
    return {
      ...row,
      capabilities: suggestCapabilitiesForModel(row.modelId, row.cls),
      capabilitiesSource: "ai",
    };
  });
}

/** AI assist 上送上下文：仅安全字段。 */
export function buildModelCapabilityAssistPayload(
  rows: ModelCapabilityRow[],
): {
  kind: "model_capability_tag";
  models: Array<{ route: string; modelId: string; cls: string; current?: string[] }>;
  allowedTags: readonly string[];
} {
  return {
    kind: "model_capability_tag",
    allowedTags: CAPABILITY_PRESETS,
    models: rows.map((r) => ({
      route: r.route,
      modelId: r.modelId,
      cls: r.cls,
      ...(r.capabilities.length ? { current: r.capabilities } : {}),
    })),
  };
}

/** 将建议写回 providers（不可变更新）。 */
export function applyCapabilitySuggestions(
  providers: Record<string, ProviderEntry>,
  rows: ModelCapabilityRow[],
  source: "user" | "ai" = "ai",
): Record<string, ProviderEntry> {
  const next: Record<string, ProviderEntry> = { ...providers };
  for (const row of rows) {
    const entry = next[row.providerId];
    if (!entry) continue;
    const models = { ...entry.models };
    const prev = models[row.modelId] ?? {};
    models[row.modelId] = {
      ...prev,
      capabilities: [...row.capabilities],
      capabilitiesSource: source,
    };
    next[row.providerId] = { ...entry, models };
  }
  return next;
}

/** 守卫：载荷不得含禁传键（递归浅检）。 */
export function assertNoForbiddenKeys(value: unknown, path = ""): string[] {
  const hits: string[] = [];
  if (!value || typeof value !== "object") return hits;
  if (Array.isArray(value)) {
    value.forEach((v, i) => hits.push(...assertNoForbiddenKeys(v, `${path}[${i}]`)));
    return hits;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if ((MODEL_CAPABILITY_SUGGEST_FORBIDDEN_KEYS as readonly string[]).includes(k)) {
      hits.push(path ? `${path}.${k}` : k);
    }
    hits.push(...assertNoForbiddenKeys(v, path ? `${path}.${k}` : k));
  }
  return hits;
}
