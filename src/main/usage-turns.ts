import fs from "node:fs";
import path from "node:path";
import type { TurnUsageRecord } from "../shared/usage-turns";

// 纯函数与类型与渲染端共用：见 ../shared/usage-turns.ts
export { aggregateByClass, aggregateTurns, percentile } from "../shared/usage-turns";
export type { TurnTimingRecord, TurnTokensRecord, TurnUsageAggregate, TurnUsageRecord } from "../shared/usage-turns";

/**
 * 回合级用量账本：追加式 JSONL，与会话级 usage-ledger.json **分开存**。
 *
 * 分开的理由（低回归优先）：
 * - 会话级账本的格式与语义（context.usage 幂等覆盖）被配额闸门依赖，不动它；
 * - 回合记录天然 append-only、只作聚合查询，JSONL 更合适且天然抗部分损坏；
 * - 崩溃时最后几行可能写坏，读时逐行跳过坏行（fail-open）。
 *
 * 持久化：userData/usage-turns.jsonl。批量追加（默认 8 条或 5s 落盘），
 * 避免每个回合一次 fsync。
 */

const FLUSH_COUNT = 8;
const FLUSH_MS = 5_000;
const MAX_RECORDS = 20_000;
const RETENTION_MS = 90 * 86_400_000;

function storePath(userData: string): string {
  return path.join(userData, "usage-turns.jsonl");
}

function validRecord(v: unknown): v is TurnUsageRecord {
  if (!v || typeof v !== "object") return false;
  const o = v as Partial<TurnUsageRecord>;
  return (
    typeof o.sessionId === "string" &&
    typeof o.turnNo === "number" && Number.isFinite(o.turnNo) &&
    typeof o.recordedAt === "number" && Number.isFinite(o.recordedAt)
  );
}

function loadStore(userData: string): TurnUsageRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(storePath(userData), "utf8");
  } catch {
    return [];
  }
  const out: TurnUsageRecord[] = [];
  // 崩溃可能留下半行坏数据：逐行解析，坏行跳过（fail-open），不整体丢弃。
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (validRecord(parsed)) out.push(parsed);
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

export interface TurnUsageLedger {
  /** 追加一条回合记录（延迟落盘） */
  append(record: TurnUsageRecord): void;
  /** 最近 n 条（默认 200，按时间倒序裁剪后返回正序） */
  recent(limit?: number): TurnUsageRecord[];
  /** 全部仍在保留期内的记录（聚合用） */
  all(): TurnUsageRecord[];
  /** 会话结束：丢弃该会话未闭合的回合累积 */
  dropSession(sessionId: string): void;
  /** 立即落盘（应用退出 / 窗口关闭前调用） */
  flush(): void;
}

export function createTurnUsageLedger(
  userData: string,
  now: () => number = Date.now,
): TurnUsageLedger {
  let records = loadStore(userData);
  let pending = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const write = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    pending = 0;
    try {
      const cutoff = now() - RETENTION_MS;
      const keep = records.filter((r) => r.recordedAt >= cutoff);
      if (keep.length > MAX_RECORDS) keep.splice(0, keep.length - MAX_RECORDS);
      records = keep;
      const body = records.map((r) => JSON.stringify(r)).join("\n");
      fs.writeFileSync(storePath(userData), body ? `${body}\n` : "");
    } catch { /* 持久化失败不阻断事件流 */ }
  };

  const schedule = (): void => {
    if (timer) return;
    timer = setTimeout(write, FLUSH_MS);
    timer.unref?.();
  };

  return {
    append(record) {
      records.push(record);
      pending += 1;
      if (pending >= FLUSH_COUNT) write();
      else schedule();
    },
    recent(limit = 200) {
      const n = Math.max(1, Math.min(limit, MAX_RECORDS));
      return records.slice(Math.max(0, records.length - n));
    },
    all() {
      return [...records];
    },
    dropSession(sessionId) {
      const before = records.length;
      records = records.filter((r) => r.sessionId !== sessionId);
      if (records.length !== before) write();
    },
    flush() {
      if (pending > 0) write();
    },
  };
}