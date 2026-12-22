/**
 * dogfood 指标集——纯函数。
 *
 * 为什么需要它：项目内的综合判断缺少公开数据，仅靠叙述难以核对。
 * 本模块把「自评」换成「本机真实使用数据」。
 *
 * 它同时是自动路由「先建议、不自动」的开关依据——没有数据就自动换模型，
 * 是在赌用户的信任。
 *
 * 隐私边界（不可妥协）：全程本地、无遥测、**不外发**；导出只能由用户显式触发。
 */
import { aggregateByClass, aggregateTurns, percentile, type TurnUsageAggregate, type TurnUsageRecord } from "./usage-turns";

/** 会话级收尾统计：返工与崩溃是会话粒度的，挂在回合账本上会串味。 */
export interface DogfoodSessionRecord {
  sessionId: string;
  kernel: string;
  model?: string;
  latencyClass?: string;
  /** 会话内发生的回滚次数（返工率分子） */
  rewinds: number;
  /** 内核进程异常退出（崩溃率分子）；正常关闭不计 */
  crashed: boolean;
  endedAt: number;
}

export interface LatencyStats {
  turns: number;
  tools: number;
  ttftP50?: number;
  ttftP90?: number;
  totalP50?: number;
  totalP90?: number;
  thinkingP50?: number;
  /** 无任何 timing 数据的回合数（内核未上报 / 崩溃） */
  incomplete: number;
}

export interface DogfoodReport {
  generatedAt: number;
  totals: {
    sessions: number;
    turns: number;
    tools: number;
    /** 回滚次数合计 */
    rewinds: number;
    crashedSessions: number;
    /** 返工率 = 回滚次数 / 回合数；分母为 0 时 undefined（不谎报 0%） */
    reworkRate?: number;
    /** 崩溃率 = 崩溃会话数 / 会话数 */
    crashRate?: number;
  };
  /** 按模型类别分组的延迟剖面（自动路由与权限分叉的输入） */
  byClass: Record<string, LatencyStats>;
  /** 样本过少时的提醒（p90 在小样本下不稳定，不能当结论用） */
  caveat?: string;
}

const SMALL_SAMPLE = 20;

function toStats(agg: TurnUsageAggregate): LatencyStats {
  return {
    turns: agg.turns,
    tools: agg.tools,
    ttftP50: agg.timing.ttftP50,
    ttftP90: agg.timing.ttftP90,
    totalP50: agg.timing.totalP50,
    totalP90: agg.timing.totalP90,
    thinkingP50: agg.timing.thinkingP50,
    incomplete: agg.incomplete,
  };
}

export function computeDogfood(
  turns: readonly TurnUsageRecord[],
  sessions: readonly DogfoodSessionRecord[],
): DogfoodReport {
  const agg = aggregateTurns(turns);
  const byClass: Record<string, LatencyStats> = {};
  for (const [cls, group] of Object.entries(aggregateByClass(turns))) byClass[cls] = toStats(group);

  const rewinds = sessions.reduce((n, s) => n + (s.rewinds > 0 ? s.rewinds : 0), 0);
  const crashed = sessions.filter((s) => s.crashed).length;

  const report: DogfoodReport = {
    generatedAt: Date.now(),
    totals: {
      sessions: sessions.length,
      turns: agg.turns,
      tools: agg.tools,
      rewinds,
      crashedSessions: crashed,
      ...(agg.turns > 0 ? { reworkRate: rewinds / agg.turns } : {}),
      ...(sessions.length > 0 ? { crashRate: crashed / sessions.length } : {}),
    },
    byClass,
  };
  if (agg.turns < SMALL_SAMPLE) {
    report.caveat = `样本仅 ${agg.turns} 个回合，p90 统计不稳定，只作趋势不作结论`;
  }
  return report;
}

/**
 * 回合明细导出为 CSV（用户在设置页显式导出到本地文件）。
 * 缺失字段写空串而非 0 —— 与账本口径一致：没测到不等于零。
 */
export function turnsToCsv(turns: readonly TurnUsageRecord[]): string {
  const cols = [
    "recordedAt",
    "sessionId",
    "turnNo",
    "providerId",
    "kernel",
    "model",
    "latencyClass",
    "classSource",
    "contextTokens",
    "tokensInput",
    "tokensOutput",
    "tokensReasoning",
    "tokensCached",
    "ttftMs",
    "thinkingMs",
    "totalMs",
    "tools",
    "phaseAware",
  ] as const;
  const esc = (v: unknown): string => {
    if (v == null) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = turns.map((t) =>
    [
      t.recordedAt,
      t.sessionId,
      t.turnNo,
      t.providerId,
      t.kernel,
      t.model,
      t.latencyClass,
      t.classSource,
      t.contextTokens,
      t.tokens?.input,
      t.tokens?.output,
      t.tokens?.reasoning,
      t.tokens?.cached,
      t.timing?.ttftMs,
      t.timing?.thinkingMs,
      t.timing?.totalMs,
      t.tools,
      t.phaseAware,
    ]
      .map(esc)
      .join(","),
  );
  return [cols.join(","), ...rows].join("\n");
}

export { percentile };