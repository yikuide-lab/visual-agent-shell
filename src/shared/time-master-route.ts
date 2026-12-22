/**
 * 套餐额度路由：按有效期 + 额度估算给出发送/编排优先序。
 * 纯函数，供 createSession 闸门、AI 编排默认选路、驾驶舱展示与单测共用。
 *
 * 最大化策略：可用套餐中优先「临期且仍有余量」（用掉否则浪费），
 * 其次余量更多者；已过期 / 未开始 / 额度耗尽者不可用。
 *
 * 文件名保留 time-master-route 以兼容既有 import；产品面已去品牌为「套餐与额度」。
 */
import type { UsageLedgerEntry } from "./ipc";
import type { ProviderEntry, ProviderKind } from "./providers";
import { hasDeliberativeModel } from "./providers";
import { quotaStatuses } from "./quota";
import type { Settings } from "./settings";

/** 新建会话硬闸门 / 编排选路：缺省开启（与驾驶舱面板开关解绑）。 */
export function isQuotaRoutingEnabled(ui?: Settings["ui"]): boolean {
  return ui?.quotaRouting !== false;
}

/** 驾驶舱「套餐与额度」面板：缺省展示（旧 timeMaster=false 仍可关掉）。 */
export function isQuotaPanelEnabled(ui?: Settings["ui"]): boolean {
  return ui?.timeMaster !== false;
}

/** 套餐临期阈值：≤3 天 */
export const TM_EXPIRING_SOON_MS = 3 * 86_400_000;
/** 额度告急：≥90% */
export const TM_QUOTA_CRITICAL = 0.9;
/** 额度耗尽：≥100%（硬闸门） */
export const TM_QUOTA_EXHAUSTED = 1;
/**
 * 深度思考档的临期加成折扣。
 *
 * 原策略「临期优先用」对均衡档是对的：额度快过期，用掉不浪费。
 * 但深度思考档的成本主要在 reasoning token 与 wall-clock——把昂贵推理
 * 算进快到期的套餐，等于用最贵的一档去消耗最不该浪费的额度，
 * 临期反而更容易被打爆，省钱承诺在深度模型上**方向是反的**。
 * 故：含深度模型的套餐只拿折扣后的加成，并在 reason 里说明。
 */
export const TM_DELIBERATIVE_EXPIRING_FACTOR = 0.1;

export type PlanHealth =
  | "ok"
  | "expiring"
  | "critical_quota"
  | "exhausted"
  | "expired"
  | "not_started"
  | "no_plan"
  | "disabled";

export interface RankedProvider {
  providerId: string;
  name: string;
  kind: ProviderKind | string;
  health: PlanHealth;
  /** 越高越优先使用 */
  score: number;
  maxQuotaRatio: number;
  msToExpiry: number | null;
  usable: boolean;
  reason: string;
  defaultModelId?: string;
}

export interface LaunchSuggestion {
  kernel: string;
  model?: string;
  providerId?: string;
  swapped: boolean;
  blocked: boolean;
  notice?: string;
}

function maxRatio(
  entry: ProviderEntry,
  ledger: readonly UsageLedgerEntry[],
  now: Date,
): number {
  const statuses = quotaStatuses(ledger, entry.id, entry.plan?.quota ?? [], now, {
    sinceMs: entry.plan?.startedAt,
  });
  if (statuses.length === 0) return 0;
  return Math.max(...statuses.map((s) => s.ratio));
}

/** 评估单个套餐健康度与得分。 */
export function assessProvider(
  entry: ProviderEntry,
  ledger: readonly UsageLedgerEntry[],
  now: Date,
): RankedProvider {
  const base = {
    providerId: entry.id,
    name: entry.name,
    kind: entry.kind,
    defaultModelId:
      (entry.defaultModelId && entry.models?.[entry.defaultModelId]?.enabled !== false
        ? entry.defaultModelId
        : undefined) ??
      Object.keys(entry.models ?? {}).find((id) => entry.models?.[id]?.enabled !== false) ??
      entry.defaultModelId ??
      Object.keys(entry.models ?? {})[0],
  };
  if (!entry.enabled) {
    return {
      ...base,
      health: "disabled",
      score: -1e9,
      maxQuotaRatio: 0,
      msToExpiry: null,
      usable: false,
      reason: "套餐已禁用",
    };
  }
  const plan = entry.plan;
  if (!plan) {
    return {
      ...base,
      health: "no_plan",
      score: 0,
      maxQuotaRatio: 0,
      msToExpiry: null,
      usable: true, // 未配额度：不挡路，但优先级低
      reason: "未配置套餐额度（不参与额度排序）",
    };
  }
  const t = now.getTime();
  if (plan.startedAt && plan.startedAt > t) {
    return {
      ...base,
      health: "not_started",
      score: -1e8,
      maxQuotaRatio: 0,
      msToExpiry: plan.expiresAt ? plan.expiresAt - t : null,
      usable: false,
      reason: "订阅尚未开始",
    };
  }
  if (plan.expiresAt && plan.expiresAt < t) {
    return {
      ...base,
      health: "expired",
      score: -1e8,
      maxQuotaRatio: maxRatio(entry, ledger, now),
      msToExpiry: plan.expiresAt - t,
      usable: false,
      reason: "订阅已过期",
    };
  }
  const ratio = maxRatio(entry, ledger, now);
  const msToExpiry = plan.expiresAt ? plan.expiresAt - t : null;
  if (ratio >= TM_QUOTA_EXHAUSTED) {
    return {
      ...base,
      health: "exhausted",
      score: -1e7,
      maxQuotaRatio: ratio,
      msToExpiry,
      usable: false,
      reason: "额度已耗尽（本地估算）",
    };
  }
  const expiring = msToExpiry !== null && msToExpiry <= TM_EXPIRING_SOON_MS;
  const critical = ratio >= TM_QUOTA_CRITICAL;
  const deliberate = hasDeliberativeModel(entry);
  // 最大化：临期且有余量 → 高分；否则余量越多越好
  let score = 1_000 + (1 - ratio) * 500;
  if (expiring) {
    const days = (TM_EXPIRING_SOON_MS - (msToExpiry ?? 0)) / 86_400_000;
    score += (5_000 + days * 200) * (deliberate ? TM_DELIBERATIVE_EXPIRING_FACTOR : 1);
  }
  if (critical) score -= 800;
  const health: PlanHealth = expiring ? "expiring" : critical ? "critical_quota" : "ok";
  const reason = expiring
    ? deliberate
      ? `临期且含深度思考档（加成已折扣，避免昂贵推理打爆额度）`
      : `临期优先使用（剩余约 ${Math.max(1, Math.ceil((msToExpiry ?? 0) / 86_400_000))} 天）`
    : critical
      ? `额度告急（${Math.round(ratio * 100)}%），尽量改用其它套餐`
      : `健康（用量 ${Math.round(ratio * 100)}%）`;
  return {
    ...base,
    health,
    score,
    maxQuotaRatio: ratio,
    msToExpiry,
    usable: true,
    reason,
  };
}

/** 全部套餐按优先使用序排序（高分在前）。 */
export function rankProviders(
  providers: Record<string, ProviderEntry>,
  ledger: readonly UsageLedgerEntry[],
  now: Date,
): RankedProvider[] {
  return Object.values(providers)
    .map((p) => assessProvider(p, ledger, now))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

/** 选出当前最该使用的可用套餐（可选按 kind 过滤）。 */
export function pickBestProvider(
  providers: Record<string, ProviderEntry>,
  ledger: readonly UsageLedgerEntry[],
  now: Date,
  kind?: string,
): RankedProvider | null {
  const ranked = rankProviders(providers, ledger, now).filter((r) => r.usable && r.health !== "no_plan");
  const pool = kind ? ranked.filter((r) => r.kind === kind) : ranked;
  return pool[0] ?? null;
}

/**
 * 会话启动建议：套餐额度选路开启时，避开耗尽/过期套餐，必要时换内核或模型。
 * hardGate：无可用同 kind 套餐时 blocked（默认 true）。
 */
export function suggestLaunchRoute(input: {
  kernel: string;
  model?: string;
  providers: Record<string, ProviderEntry>;
  kernels: Record<string, { provider?: string; enabled?: boolean }>;
  ledger: readonly UsageLedgerEntry[];
  now: Date;
  hardGate?: boolean;
}): LaunchSuggestion {
  const hardGate = input.hardGate !== false;
  const { kernel, model, providers, kernels, ledger, now } = input;

  // llm 直连：model 形如 providerId/modelId
  if (kernel === "llm" && model?.includes("/")) {
    const providerId = model.slice(0, model.indexOf("/"));
    const entry = providers[providerId];
    if (entry) {
      const cur = assessProvider(entry, ledger, now);
      if (cur.usable) {
        return { kernel, model, providerId, swapped: false, blocked: false };
      }
      const best = pickBestProvider(providers, ledger, now, entry.kind);
      if (best?.defaultModelId) {
        return {
          kernel: "llm",
          model: `${best.providerId}/${best.defaultModelId}`,
          providerId: best.providerId,
          swapped: true,
          blocked: false,
          notice: `套餐路由：套餐「${cur.name}」${cur.reason}，已改用「${best.name}」`,
        };
      }
      if (hardGate) {
        return {
          kernel,
          model,
          providerId,
          swapped: false,
          blocked: true,
          notice: `套餐路由：套餐「${cur.name}」${cur.reason}，且无可用同类型套餐，已阻止启动`,
        };
      }
    }
    return { kernel, model, swapped: false, blocked: false };
  }

  const boundProviderId = kernels[kernel]?.provider;
  if (!boundProviderId || !providers[boundProviderId]) {
    return { kernel, model, swapped: false, blocked: false };
  }
  const current = assessProvider(providers[boundProviderId]!, ledger, now);
  if (current.usable && current.health !== "critical_quota") {
    return { kernel, model, providerId: boundProviderId, swapped: false, blocked: false };
  }
  if (current.usable && current.health === "critical_quota") {
    // 告急但仍可用：尝试更健康的同 kind；没有则放行并提示
    const better = rankProviders(providers, ledger, now).find(
      (r) => r.usable && r.kind === current.kind && r.providerId !== boundProviderId && r.health === "ok",
    );
    if (better) {
      const altKernel = Object.entries(kernels).find(
        ([id, k]) => k.provider === better.providerId && k.enabled !== false && id !== kernel,
      )?.[0];
      if (altKernel) {
        return {
          kernel: altKernel,
          model: better.defaultModelId,
          providerId: better.providerId,
          swapped: true,
          blocked: false,
          notice: `套餐路由：套餐「${current.name}」额度告急，已改用「${better.name}」（内核 ${altKernel}）`,
        };
      }
    }
    return {
      kernel,
      model,
      providerId: boundProviderId,
      swapped: false,
      blocked: false,
      notice: `套餐路由：套餐「${current.name}」${current.reason}`,
    };
  }

  // 当前不可用：找同 kind 的可用套餐，及其已绑定内核
  const best = pickBestProvider(providers, ledger, now, current.kind);
  if (best) {
    const altKernel =
      Object.entries(kernels).find(
        ([, k]) => k.provider === best.providerId && k.enabled !== false,
      )?.[0] ?? kernel;
    const swapped = altKernel !== kernel || best.providerId !== boundProviderId;
    return {
      kernel: altKernel,
      model: model ?? best.defaultModelId,
      providerId: best.providerId,
      swapped,
      blocked: false,
      notice: `套餐路由：套餐「${current.name}」${current.reason}，已改用「${best.name}」`,
    };
  }

  if (hardGate) {
    return {
      kernel,
      model,
      providerId: boundProviderId,
      swapped: false,
      blocked: true,
      notice: `套餐路由：套餐「${current.name}」${current.reason}，且无可用同类型套餐，已阻止启动`,
    };
  }
  return {
    kernel,
    model,
    providerId: boundProviderId,
    swapped: false,
    blocked: false,
    notice: `套餐路由：套餐「${current.name}」${current.reason}`,
  };
}

/** 编排默认选路：优先可用套餐的 providerId/modelId。 */
export function pickBestModelRoute(
  providers: Record<string, ProviderEntry>,
  ledger: readonly UsageLedgerEntry[],
  now: Date,
): string | null {
  const best = pickBestProvider(providers, ledger, now);
  if (!best?.defaultModelId) return null;
  return `${best.providerId}/${best.defaultModelId}`;
}
