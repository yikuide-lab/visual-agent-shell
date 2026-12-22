/**
 * 价表自动同步节流：按模型 pricing.syncedAt 判断是否该再拉。
 */
import { resolvePricingCatalog } from "./model-pricing";
import type { ProviderEntry } from "./providers";
import { findProviderTemplate } from "./providers";

/** 默认最少间隔 12 小时 */
export const PRICING_AUTO_SYNC_MIN_MS = 12 * 60 * 60 * 1000;

export function latestPricingSyncedAt(entry: ProviderEntry): number {
  let max = 0;
  for (const info of Object.values(entry.models ?? {})) {
    const t = info?.pricing?.syncedAt;
    if (typeof t === "number" && Number.isFinite(t) && t > max) max = t;
  }
  return max;
}

export function providerHasPricingCatalog(entry: ProviderEntry): boolean {
  return !!resolvePricingCatalog(entry, findProviderTemplate(entry.templateId ?? ""));
}

/** 是否应对该套餐发起自动同步（启用 + 有价表 URL + 超过节流窗）。 */
export function shouldAutoSyncProviderPricing(
  entry: ProviderEntry,
  opts: { now?: number; minIntervalMs?: number; autoSyncEnabled?: boolean } = {},
): boolean {
  if (opts.autoSyncEnabled === false) return false;
  if (!entry.enabled) return false;
  if (!providerHasPricingCatalog(entry)) return false;
  const now = opts.now ?? Date.now();
  const min = opts.minIntervalMs ?? PRICING_AUTO_SYNC_MIN_MS;
  const last = latestPricingSyncedAt(entry);
  if (last <= 0) return true;
  return now - last >= min;
}

export function listProvidersNeedingPricingAutoSync(
  providers: Record<string, ProviderEntry> | undefined,
  opts?: { now?: number; minIntervalMs?: number; autoSyncEnabled?: boolean },
): ProviderEntry[] {
  if (!providers) return [];
  return Object.values(providers).filter((e) => shouldAutoSyncProviderPricing(e, opts));
}
