import fs from "node:fs";
import path from "node:path";
import type { UsageLedgerEntry } from "../shared/ipc";

// 窗口数学为纯函数，与渲染端共用：见 ../shared/quota.ts
export {
  describeResetCountdown,
  isQuotaWasteRisk,
  msUntilReset,
  providerModelBill,
  quotaStatuses,
  quotaWindowResetAt,
  quotaWindowStart,
  remainingTokens,
  windowUsage,
} from "../shared/quota";
export type { ProviderBillRow, QuotaStatus } from "../shared/quota";

/**
 * 用量账本（时间大师）：把内核 context.usage 事件（每会话累计 token 语义）
 * 按会话幂等落盘，供驾驶舱按套餐额度规则做窗口估算。
 *
 * 估算口径（与真实账单存在系统性偏差，UI 必须标注「本地估算」）：
 * - context.usage 是「当前上下文占用 token」，按会话保留最新值；
 * - 窗口用量 = 该 provider 下 updatedAt 落在窗口内的各会话最新值之和；
 * - 跨窗口延续的会话会把全部占用计入当前窗口（高估），被压缩的上下文
 *   会回落（低估）。方向不一致，只作趋势与额度预警，不作计费依据。
 *
 * 持久化：userData/usage-ledger.json（tmp+rename 原子写，同 automations 模式）。
 */

interface UsageLedgerStoreData {
  version: 1;
  entries: UsageLedgerEntry[];
}

const RETENTION_MS = 90 * 86_400_000; // 90 天
const MAX_ENTRIES = 2000;

// ---------- 持久化 ----------

function storePath(userData: string): string {
  return path.join(userData, "usage-ledger.json");
}

function loadStore(userData: string): UsageLedgerStoreData {
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(userData), "utf8")) as UsageLedgerStoreData;
    if (raw?.version === 1 && Array.isArray(raw.entries)) {
      return {
        version: 1,
        entries: raw.entries.filter(
          (e): e is UsageLedgerEntry =>
            typeof e === "object" && e !== null &&
            typeof e.sessionId === "string" &&
            typeof e.providerId === "string" &&
            typeof e.usedTokens === "number" && Number.isFinite(e.usedTokens) &&
            typeof e.updatedAt === "number" && Number.isFinite(e.updatedAt),
        ),
      };
    }
  } catch { /* 无文件/损坏：从空开始 */ }
  return { version: 1, entries: [] };
}

function saveStore(userData: string, data: UsageLedgerStoreData): void {
  try {
    const file = storePath(userData);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  } catch { /* 持久化失败不阻断事件流 */ }
}

// ---------- 账本 ----------

export interface UsageLedger {
  /** 记录一条 context.usage（按 sessionId 幂等覆盖，保留最新累计值） */
  record(entry: UsageLedgerEntry): void;
  list(): UsageLedgerEntry[];
  /** 会话关闭时清理（可选；条目也会按保留期自然淘汰） */
  remove(sessionId: string): void;
}

export function createUsageLedger(userData: string, now: () => number = Date.now): UsageLedger {
  const data = loadStore(userData);

  const persist = (): void => {
    // 淘汰过期 + 限量（淘汰后仍超限则按 updatedAt 从旧到新截断）
    const cutoff = now() - RETENTION_MS;
    data.entries = data.entries.filter((e) => e.updatedAt >= cutoff);
    if (data.entries.length > MAX_ENTRIES) {
      data.entries.sort((a, b) => a.updatedAt - b.updatedAt);
      data.entries.splice(0, data.entries.length - MAX_ENTRIES);
    }
    saveStore(userData, data);
  };

  return {
    record(entry) {
      const idx = data.entries.findIndex((e) => e.sessionId === entry.sessionId);
      if (idx >= 0) data.entries[idx] = entry;
      else data.entries.push(entry);
      persist();
    },
    list() {
      return [...data.entries];
    },
    remove(sessionId) {
      const before = data.entries.length;
      data.entries = data.entries.filter((e) => e.sessionId !== sessionId);
      if (data.entries.length !== before) persist();
    },
  };
}
