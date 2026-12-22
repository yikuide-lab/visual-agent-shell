import type { QuotaRule } from "./providers";
import type { UsageLedgerEntry } from "./ipc";

/**
 * 额度窗口数学（时间大师，纯函数）：主进程账本与渲染端 prompt/面板共用。
 *
 * 估算口径：windowUsage = 该 provider 下 updatedAt 落在窗口内的各会话
 * 最新 context.usage 之和；跨窗口延续的会话把全部占用计入当前窗口（高估），
 * 被压缩的上下文会回落（低估）。只作趋势与额度预警，不作计费依据。
 *
 * lifetime（长期/充值）：自 `sinceMs`（通常为 plan.startedAt）起累计，无周期重置。
 */

const ROLLING_5H_MS = 5 * 3_600_000;

/** 窗口起点可选参数：lifetime 用 sinceMs（订阅开始）；缺省为 0（账本全量）。 */
export type QuotaWindowOpts = {
  sinceMs?: number;
};

/** 额度窗口起点（ms，本地时区）。 */
export function quotaWindowStart(
  kind: QuotaRule["kind"],
  now: Date,
  opts?: QuotaWindowOpts,
): number {
  switch (kind) {
    case "weekly": {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      // Date.getDay：0=周日 … 6=周六；周一为一周起点
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      return d.getTime();
    }
    case "monthly": {
      const d = new Date(now);
      d.setDate(1);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    }
    case "rolling5h":
      return now.getTime() - ROLLING_5H_MS;
    case "lifetime": {
      const since = opts?.sinceMs;
      return typeof since === "number" && Number.isFinite(since) && since > 0
        ? Math.round(since)
        : 0;
    }
  }
}

/** 窗口重置时刻（ms）；rolling5h / lifetime 无周期重置，返回 null。 */
export function quotaWindowResetAt(kind: QuotaRule["kind"], now: Date): number | null {
  switch (kind) {
    case "weekly":
      return quotaWindowStart("weekly", now) + 7 * 86_400_000;
    case "monthly": {
      const d = new Date(quotaWindowStart("monthly", now));
      d.setMonth(d.getMonth() + 1);
      return d.getTime();
    }
    case "rolling5h":
    case "lifetime":
      return null;
  }
}

/** 单条额度规则的窗口用量（本地估算）。 */
export function windowUsage(
  entries: readonly UsageLedgerEntry[],
  providerId: string,
  rule: QuotaRule,
  now: Date,
  opts?: QuotaWindowOpts,
): number {
  const start = quotaWindowStart(rule.kind, now, opts);
  let sum = 0;
  for (const e of entries) {
    if (e.providerId === providerId && e.updatedAt >= start) sum += e.usedTokens;
  }
  return sum;
}

/** 套餐下所有额度规则的用量快照（驾驶舱面板直显 / AI 编排 prompt 数据源）。 */
export interface QuotaStatus extends QuotaRule {
  usedTokens: number;
  /** 0–1+，可超 1（超支） */
  ratio: number;
  resetAt: number | null;
}

export function quotaStatuses(
  entries: readonly UsageLedgerEntry[],
  providerId: string,
  rules: readonly QuotaRule[],
  now: Date,
  opts?: QuotaWindowOpts,
): QuotaStatus[] {
  return rules.map((rule) => {
    const used = windowUsage(entries, providerId, rule, now, opts);
    return {
      ...rule,
      usedTokens: used,
      ratio: rule.limitTokens > 0 ? used / rule.limitTokens : 0,
      resetAt: quotaWindowResetAt(rule.kind, now),
    };
  });
}

/** 本地自然日 0 点（ms）。 */
export function calendarDayStart(now: Date): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * 自然日累计 token 估算：usage-ledger 中 updatedAt 落在当日的各会话最新 context.usage 之和。
 * 与 windowUsage 相同偏差口径，只作成本预警。
 */
export function dailyTokenUsage(entries: readonly UsageLedgerEntry[], now: Date): number {
  const start = calendarDayStart(now);
  let sum = 0;
  for (const e of entries) {
    if (e.updatedAt >= start) sum += e.usedTokens;
  }
  return sum;
}

/** 额度窗口剩余 tokens（不低于 0）。 */
export function remainingTokens(status: Pick<QuotaStatus, "usedTokens" | "limitTokens">): number {
  return Math.max(0, Math.floor(status.limitTokens - status.usedTokens));
}

/** 距重置的毫秒；无重置点或已过期返回 null。 */
export function msUntilReset(resetAt: number | null | undefined, now: Date): number | null {
  if (typeof resetAt !== "number" || !Number.isFinite(resetAt)) return null;
  const ms = resetAt - now.getTime();
  return ms > 0 ? ms : null;
}

/**
 * Magpie 风格「浪费」预警：周期窗口即将重置且用量偏低 → 未用额度可能作废。
 * rolling5h / lifetime 无固定重置，不判浪费。
 */
export function isQuotaWasteRisk(
  status: Pick<QuotaStatus, "kind" | "ratio" | "resetAt">,
  now: Date,
  opts?: { unusedMaxRatio?: number; withinMs?: number },
): boolean {
  if (status.kind === "rolling5h" || status.kind === "lifetime") return false;
  const until = msUntilReset(status.resetAt, now);
  if (until == null) return false;
  const withinMs = opts?.withinMs ?? 24 * 3_600_000;
  const unusedMaxRatio = opts?.unusedMaxRatio ?? 0.5; // used/limit < 0.5
  return until <= withinMs && status.ratio < unusedMaxRatio;
}

/** 短时长文案键参数：优先小时，否则分钟；≥36h 用天。 */
export function describeResetCountdown(
  resetAt: number | null | undefined,
  now: Date,
): { unit: "day" | "hour" | "minute"; value: number } | null {
  const ms = msUntilReset(resetAt, now);
  if (ms == null) return null;
  const day = 86_400_000;
  const hour = 3_600_000;
  const minute = 60_000;
  if (ms >= 36 * hour) return { unit: "day", value: Math.ceil(ms / day) };
  if (ms >= hour) return { unit: "hour", value: Math.max(1, Math.round(ms / hour)) };
  return { unit: "minute", value: Math.max(1, Math.round(ms / minute)) };
}

/** 套餐在窗口内的按模型账单（会话最新 usage 汇总）。 */
export interface ProviderBillRow {
  model: string;
  usedTokens: number;
  sessions: number;
}

export function providerModelBill(
  entries: readonly UsageLedgerEntry[],
  providerId: string,
  windowStartMs: number,
): ProviderBillRow[] {
  const byModel = new Map<string, { used: number; sessions: Set<string> }>();
  for (const e of entries) {
    if (e.providerId !== providerId || e.updatedAt < windowStartMs) continue;
    const model = (e.model && e.model.trim()) || "(unknown)";
    const cur = byModel.get(model) ?? { used: 0, sessions: new Set<string>() };
    cur.used += e.usedTokens;
    cur.sessions.add(e.sessionId);
    byModel.set(model, cur);
  }
  return [...byModel.entries()]
    .map(([model, v]) => ({
      model,
      usedTokens: v.used,
      sessions: v.sessions.size,
    }))
    .sort((a, b) => b.usedTokens - a.usedTokens);
}
