/**
 * 跨套餐「全部可用模型」汇总：列表投影与行内简单补丁（纯函数，供 UI / 单测）。
 */
import {
  isProviderModelEnabled,
  knownModelContextWindow,
  type PriceTier,
  type ProviderEntry,
  type ProviderModelInfo,
} from "./providers";
import { formatModelPricingBrief } from "./model-pricing";

export const CATALOG_PRICE_TIERS = ["free", "low", "mid", "high"] as const satisfies readonly PriceTier[];

export interface CatalogModelRow {
  providerId: string;
  providerName: string;
  providerEnabled: boolean;
  modelId: string;
  info: ProviderModelInfo;
  isDefault: boolean;
  /** providerId/modelId */
  route: string;
  modelEnabled: boolean;
  priceBrief?: string;
  contextTokens?: number;
}

export function listCatalogModels(
  providers: Record<string, ProviderEntry> | undefined,
): CatalogModelRow[] {
  if (!providers) return [];
  const rows: CatalogModelRow[] = [];
  for (const entry of Object.values(providers)) {
    if (!entry) continue;
    for (const [modelId, info] of Object.entries(entry.models ?? {})) {
      const brief = formatModelPricingBrief(info?.pricing);
      const ctx = info?.limit?.context ?? knownModelContextWindow(modelId);
      rows.push({
        providerId: entry.id,
        providerName: entry.name,
        providerEnabled: entry.enabled !== false,
        modelId,
        info: info ?? {},
        isDefault: entry.defaultModelId === modelId,
        route: `${entry.id}/${modelId}`,
        modelEnabled: isProviderModelEnabled(info),
        ...(brief ? { priceBrief: brief } : {}),
        ...(typeof ctx === "number" && ctx > 0 ? { contextTokens: ctx } : {}),
      });
    }
  }
  rows.sort((a, b) => {
    // 启用套餐优先 → 启用模型优先 → 优先级降序 → route
    if (a.providerEnabled !== b.providerEnabled) return a.providerEnabled ? -1 : 1;
    if (a.modelEnabled !== b.modelEnabled) return a.modelEnabled ? -1 : 1;
    const pa = a.info.usagePriority ?? 0;
    const pb = b.info.usagePriority ?? 0;
    if (pa !== pb) return pb - pa;
    return a.route.localeCompare(b.route);
  });
  return rows;
}

export function filterCatalogModels(
  rows: readonly CatalogModelRow[],
  opts: {
    query?: string;
    providerId?: string;
    /** 仅显示套餐与模型均启用 */
    availableOnly?: boolean;
  } = {},
): CatalogModelRow[] {
  const q = opts.query?.trim().toLowerCase() ?? "";
  return rows.filter((r) => {
    if (opts.providerId && r.providerId !== opts.providerId) return false;
    if (opts.availableOnly && (!r.providerEnabled || !r.modelEnabled)) return false;
    if (!q) return true;
    return (
      r.route.toLowerCase().includes(q) ||
      r.modelId.toLowerCase().includes(q) ||
      r.providerName.toLowerCase().includes(q) ||
      r.providerId.toLowerCase().includes(q)
    );
  });
}

/** 行内补丁模型信息；处理禁用默认模型时的回落。 */
export function patchCatalogModelEntry(
  entry: ProviderEntry,
  modelId: string,
  mutate: (info: ProviderModelInfo) => ProviderModelInfo,
): ProviderEntry {
  const prev = entry.models[modelId] ?? {};
  const nextInfo = mutate({ ...prev });
  const models = { ...entry.models, [modelId]: nextInfo };
  let defaultModelId = entry.defaultModelId;
  if (!isProviderModelEnabled(nextInfo) && defaultModelId === modelId) {
    defaultModelId =
      Object.keys(models).find((id) => id !== modelId && isProviderModelEnabled(models[id])) ??
      defaultModelId;
  }
  return { ...entry, models, ...(defaultModelId ? { defaultModelId } : {}) };
}
