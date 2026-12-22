/**
 * 回合级用量记录与聚合——纯函数，持久化见 ../main/usage-turns.ts。
 *
 * 为什么需要第二本账（会话级 usage-ledger.json 语义不变）：
 * - 会话级记的是 context.usage 的「当前上下文占用」，回答不了
 *   「这一回合花了多少、慢在哪、贵在哪」；
 * - 深度思考型模型的成本主要在 reasoning token 与 wall-clock，
 *   实时响应型模型的价值在 TTFT 与吞吐——两者都需要**回合级**口径。
 *
 * 诚实边界（UI 必须遵守，不得把缺省当成 0）：
 * 当前内核协议只有 `context.usage`（used + window），**没有** input/output/reasoning
 * 分项。因此 tokens 分项在内核上报前恒为 undefined；壳层能权威测的是 timing。
 * 要拿到分项，需要内核协议扩展——schema 先留好，届时无需迁移。
 */
import type { LatencyClass, ModelClassSource } from "./providers";

/** 回合计时分段（毫秒）；与 AgentEvent 的 timing 同源，落盘后独立可查。 */
export interface TurnTimingRecord {
  ttftMs?: number;
  thinkingMs?: number;
  totalMs?: number;
}

/** token 分项：仅在内核协议扩展后可得，当前多为 undefined。 */
export interface TurnTokensRecord {
  input?: number;
  output?: number;
  /** 深度思考型模型的主成本项。 */
  reasoning?: number;
  /** 命中提示词缓存的部分，通常显著便宜。 */
  cached?: number;
}

export interface TurnUsageRecord {
  sessionId: string;
  /** 回合序号（会话内从 1 递增） */
  turnNo: number;
  providerId: string;
  kernel: string;
  model?: string;
  /** 会话绑定的模型类别（记账时快照，日后模型改了也不改写历史） */
  latencyClass?: LatencyClass;
  classSource?: ModelClassSource;
  /** 本回合结束时的上下文占用（内核上报口径；会话级快照的对应值） */
  contextTokens?: number;
  tokens?: TurnTokensRecord;
  timing?: TurnTimingRecord;
  /** 本回合的工具调用次数（壳层实测：tool.started 计数） */
  tools?: number;
  /** 是否有任何思考事件；false = 该内核无独立思考通道，thinkingMs 无意义 */
  phaseAware?: boolean;
  recordedAt: number;
}

export interface TurnUsageAggregate {
  turns: number;
  /** 工具调用合计（各回合计计） */
  tools: number;
  tokens: TurnTokensRecord;
  timing: {
    /** 有首字等待的回合数（分母比 turns 小，未上报的不计入） */
    ttftSamples: number;
    ttftP50?: number;
    ttftP90?: number;
    totalP50?: number;
    totalP90?: number;
    thinkingP50?: number;
  };
  /** 缺失 timing 的回合数（内核未完成回合 / 崩溃） */
  incomplete: number;
}

function emptyAggregate(): TurnUsageAggregate {
  return {
    turns: 0,
    tools: 0,
    tokens: {},
    timing: { ttftSamples: 0 },
    incomplete: 0,
  };
}

/** 线性插值分位数（样本少时 p90 不稳定，仅作趋势，不作断言依据）。 */
export function percentile(sorted: readonly number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
}

/**
 * 聚合回合记录。missing 为「不计入」而非「按 0 计」：
 * 未上报的分项不进 tokens，未完成的回合不进分位数但计入 incomplete。
 */
export function aggregateTurns(records: readonly TurnUsageRecord[]): TurnUsageAggregate {
  const out = emptyAggregate();
  const ttft: number[] = [];
  const total: number[] = [];
  const thinking: number[] = [];
  for (const r of records) {
    out.turns += 1;
    if (typeof r.tools === "number") out.tools += r.tools;
    if (r.tokens) {
      for (const k of ["input", "output", "reasoning", "cached"] as const) {
        const v = r.tokens[k];
        if (typeof v === "number" && Number.isFinite(v)) {
          out.tokens[k] = (out.tokens[k] ?? 0) + v;
        }
      }
    }
    if (r.timing) {
      if (typeof r.timing.ttftMs === "number") ttft.push(r.timing.ttftMs);
      if (typeof r.timing.totalMs === "number") total.push(r.timing.totalMs);
      if (r.phaseAware && typeof r.timing.thinkingMs === "number") thinking.push(r.timing.thinkingMs);
    } else {
      out.incomplete += 1;
    }
  }
  ttft.sort((a, b) => a - b);
  total.sort((a, b) => a - b);
  thinking.sort((a, b) => a - b);
  out.timing.ttftSamples = ttft.length;
  out.timing.ttftP50 = percentile(ttft, 0.5);
  out.timing.ttftP90 = percentile(ttft, 0.9);
  out.timing.totalP50 = percentile(total, 0.5);
  out.timing.totalP90 = percentile(total, 0.9);
  out.timing.thinkingP50 = percentile(thinking, 0.5);
  return out;
}

/** 按模型类别分组聚合（自动路由与权限分叉的输入）。 */
export function aggregateByClass(records: readonly TurnUsageRecord[]): Record<string, TurnUsageAggregate> {
  const groups = new Map<string, TurnUsageRecord[]>();
  for (const r of records) {
    const key = r.latencyClass ?? "unknown";
    const arr = groups.get(key);
    if (arr) arr.push(r);
    else groups.set(key, [r]);
  }
  const out: Record<string, TurnUsageAggregate> = {};
  for (const [k, v] of groups) out[k] = aggregateTurns(v);
  return out;
}