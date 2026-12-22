import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createUsageLedger,
  describeResetCountdown,
  isQuotaWasteRisk,
  providerModelBill,
  quotaStatuses,
  quotaWindowResetAt,
  quotaWindowStart,
  remainingTokens,
  windowUsage,
} from "../src/main/usage-ledger";
import type { UsageLedgerEntry } from "../src/shared/ipc";

/** 时间大师用量账本：窗口数学 / 幂等记录 / 持久化与淘汰。 */

let userData = "";
beforeEach(() => { userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-usage-")); });
afterEach(() => { fs.rmSync(userData, { recursive: true, force: true }); });

function entry(over: Partial<UsageLedgerEntry> = {}): UsageLedgerEntry {
  return {
    sessionId: "s1",
    providerId: "p1",
    kernel: "claude",
    usedTokens: 1000,
    updatedAt: Date.parse("2026-10-01T12:00:00"), // 周四
    ...over,
  };
}

describe("quotaWindowStart 窗口数学", () => {
  it("weekly：自然周从周一开始", () => {
    // 2026-10-01 是周四 → 起点为 2026-09-28（周一）0 点
    const start = quotaWindowStart("weekly", new Date("2026-10-01T12:00:00"));
    expect(new Date(start).getDay()).toBe(1);
    expect(new Date(start).getHours()).toBe(0);
    expect(start).toBeLessThanOrEqual(Date.parse("2026-10-01T00:00:00"));
    // 周日归属本周（起点仍是同一周一）
    expect(quotaWindowStart("weekly", new Date("2026-10-04T12:00:00"))).toBe(start);
    // 周一 0 点整进入新的一周
    expect(quotaWindowStart("weekly", new Date("2026-10-05T00:00:00"))).toBeGreaterThan(start);
  });

  it("monthly：自然月从 1 号开始", () => {
    const d = new Date(quotaWindowStart("monthly", new Date("2026-10-15T12:00:00")));
    expect(d.getDate()).toBe(1);
    expect(d.getMonth()).toBe(9); // 0 基 = 10 月
    expect(d.getHours()).toBe(0);
  });

  it("rolling5h：固定回推 5 小时", () => {
    const now = new Date("2026-10-01T12:00:00");
    expect(quotaWindowStart("rolling5h", now)).toBe(now.getTime() - 5 * 3_600_000);
    expect(quotaWindowResetAt("rolling5h", now)).toBeNull();
  });

  it("lifetime：自 sinceMs 累计，无周期重置", () => {
    const now = new Date("2026-10-01T12:00:00");
    const since = Date.parse("2026-09-01T00:00:00");
    expect(quotaWindowStart("lifetime", now)).toBe(0);
    expect(quotaWindowStart("lifetime", now, { sinceMs: since })).toBe(since);
    expect(quotaWindowResetAt("lifetime", now)).toBeNull();
  });

  it("weekly/monthly 有重置时刻", () => {
    const now = new Date("2026-10-01T12:00:00");
    expect(quotaWindowResetAt("weekly", now)).toBe(quotaWindowStart("weekly", now) + 7 * 86_400_000);
    const m = new Date(quotaWindowResetAt("monthly", now)!);
    expect(m.getDate()).toBe(1);
    expect(m.getMonth()).toBe(10); // 11 月
  });
});

describe("windowUsage 窗口求和", () => {
  const rules = [
    { kind: "weekly" as const, limitTokens: 100_000 },
    { kind: "rolling5h" as const, limitTokens: 10_000 },
  ];

  it("只统计窗口内 + 同 provider 的条目", () => {
    const entries: UsageLedgerEntry[] = [
      entry({ sessionId: "a", usedTokens: 1000, updatedAt: Date.parse("2026-10-01T10:00:00") }),
      entry({ sessionId: "b", usedTokens: 2000, updatedAt: Date.parse("2026-10-01T11:00:00") }),
      // 上周的：weekly 不计入
      entry({ sessionId: "c", usedTokens: 5000, updatedAt: Date.parse("2026-09-27T23:00:00") }),
      // 其它 provider：不计入
      entry({ sessionId: "d", providerId: "p2", usedTokens: 9000, updatedAt: Date.parse("2026-10-01T11:30:00") }),
      // 4 小时前：rolling5h 计入；6 小时前不计
      entry({ sessionId: "e", usedTokens: 100, updatedAt: Date.parse("2026-10-01T08:00:00") }),
      entry({ sessionId: "f", usedTokens: 7000, updatedAt: Date.parse("2026-10-01T06:00:00") }),
    ];
    const now = new Date("2026-10-01T12:00:00");
    expect(windowUsage(entries, "p1", rules[0], now)).toBe(1000 + 2000 + 100 + 7000);
    expect(windowUsage(entries, "p1", rules[1], now)).toBe(1000 + 2000 + 100);
  });

  it("quotaStatuses：ratio 可超 1，附重置时刻", () => {
    const entries = [entry({ usedTokens: 150_000 })];
    const [s] = quotaStatuses(entries, "p1", [rules[0]], new Date("2026-10-01T12:00:00"));
    expect(s.usedTokens).toBe(150_000);
    expect(s.ratio).toBeCloseTo(1.5);
    expect(s.resetAt).not.toBeNull();
  });

  it("lifetime：自订阅开始累计，更早账本不计", () => {
    const since = Date.parse("2026-09-15T00:00:00");
    const now = new Date("2026-10-01T12:00:00");
    const entries: UsageLedgerEntry[] = [
      entry({ sessionId: "old", usedTokens: 9_000, updatedAt: Date.parse("2026-09-10T12:00:00") }),
      entry({ sessionId: "new", usedTokens: 3_000, updatedAt: Date.parse("2026-09-20T12:00:00") }),
    ];
    const used = windowUsage(
      entries,
      "p1",
      { kind: "lifetime", limitTokens: 100_000 },
      now,
      { sinceMs: since },
    );
    expect(used).toBe(3_000);
    const [s] = quotaStatuses(
      entries,
      "p1",
      [{ kind: "lifetime", limitTokens: 100_000 }],
      now,
      { sinceMs: since },
    );
    expect(s.usedTokens).toBe(3_000);
    expect(s.resetAt).toBeNull();
  });
});

describe("额度剩余 / 浪费 / 重置倒计时 / 按模型账单", () => {
  it("remainingTokens 不低于 0", () => {
    expect(remainingTokens({ usedTokens: 30, limitTokens: 100 })).toBe(70);
    expect(remainingTokens({ usedTokens: 150, limitTokens: 100 })).toBe(0);
  });

  it("isQuotaWasteRisk：周期窗口即将重置且用量偏低", () => {
    const now = new Date("2026-10-04T12:00:00"); // 周日；周重置约 12h 后（下周一 0 点）
    const resetAt = quotaWindowResetAt("weekly", now)!;
    expect(isQuotaWasteRisk({ kind: "weekly", ratio: 0.2, resetAt }, now)).toBe(true);
    expect(isQuotaWasteRisk({ kind: "weekly", ratio: 0.8, resetAt }, now)).toBe(false);
    expect(isQuotaWasteRisk({ kind: "rolling5h", ratio: 0.1, resetAt: null }, now)).toBe(false);
    expect(isQuotaWasteRisk({ kind: "lifetime", ratio: 0.1, resetAt: null }, now)).toBe(false);
  });

  it("describeResetCountdown：按天/小时/分钟分级", () => {
    const now = new Date("2026-10-01T12:00:00");
    expect(describeResetCountdown(now.getTime() + 48 * 3_600_000, now)).toEqual({
      unit: "day",
      value: 2,
    });
    expect(describeResetCountdown(now.getTime() + 5 * 3_600_000, now)?.unit).toBe("hour");
    expect(describeResetCountdown(now.getTime() + 20 * 60_000, now)).toEqual({
      unit: "minute",
      value: 20,
    });
    expect(describeResetCountdown(null, now)).toBeNull();
  });

  it("providerModelBill：按模型汇总会话数与用量", () => {
    const now = Date.parse("2026-10-01T12:00:00");
    const start = quotaWindowStart("weekly", new Date(now));
    const entries: UsageLedgerEntry[] = [
      entry({ sessionId: "a", model: "glm-4.6", usedTokens: 1000, updatedAt: now }),
      entry({ sessionId: "b", model: "glm-4.6", usedTokens: 500, updatedAt: now }),
      entry({ sessionId: "c", model: "glm-4.5", usedTokens: 2000, updatedAt: now }),
      entry({ sessionId: "d", model: "glm-4.5", usedTokens: 100, updatedAt: Date.parse("2026-09-20T12:00:00") }),
      entry({ sessionId: "e", providerId: "p2", model: "other", usedTokens: 9999, updatedAt: now }),
    ];
    const bill = providerModelBill(entries, "p1", start);
    expect(bill).toEqual([
      { model: "glm-4.5", usedTokens: 2000, sessions: 1 },
      { model: "glm-4.6", usedTokens: 1500, sessions: 2 },
    ]);
  });
});

describe("createUsageLedger 记录与持久化", () => {
  it("按 sessionId 幂等覆盖（context.usage 为累计语义）", () => {
    const ledger = createUsageLedger(userData);
    ledger.record(entry({ usedTokens: 1000 }));
    ledger.record(entry({ usedTokens: 2500 }));
    ledger.record(entry({ sessionId: "s2", usedTokens: 500 }));
    expect(ledger.list()).toHaveLength(2);
    expect(ledger.list().find((e) => e.sessionId === "s1")?.usedTokens).toBe(2500);
  });

  it("持久化后重建可读回", () => {
    createUsageLedger(userData).record(entry({ usedTokens: 1234 }));
    expect(createUsageLedger(userData).list()[0]?.usedTokens).toBe(1234);
  });

  it("损坏文件从空开始，不抛错", () => {
    fs.writeFileSync(path.join(userData, "usage-ledger.json"), "{oops");
    expect(createUsageLedger(userData).list()).toEqual([]);
  });

  it("淘汰 90 天前的条目", () => {
    const old = entry({ sessionId: "old", updatedAt: Date.now() - 100 * 86_400_000 });
    fs.writeFileSync(
      path.join(userData, "usage-ledger.json"),
      JSON.stringify({ version: 1, entries: [old] }),
    );
    const ledger = createUsageLedger(userData);
    ledger.record(entry({ sessionId: "new" })); // 触发一次 persist（含淘汰）
    expect(ledger.list().map((e) => e.sessionId)).toEqual(["new"]);
  });

  it("remove 清理指定会话", () => {
    const ledger = createUsageLedger(userData);
    ledger.record(entry({ sessionId: "s1" }));
    ledger.record(entry({ sessionId: "s2" }));
    ledger.remove("s1");
    expect(ledger.list().map((e) => e.sessionId)).toEqual(["s2"]);
  });
});
