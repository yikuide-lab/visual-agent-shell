/**
 * 主进程慢操作打点：>50ms 的阻塞操作 console.warn + 计数。
 *
 * 这是 Rust 决策门（仅当实测 >50ms 主线程阻塞才定点引入原生模块）的
 * 运行时数据来源——bench 只覆盖合成负载，这里收集真实使用中的长尾。
 * 开销可忽略（两次 performance.now + 比较），不捕获错误、不改变语义。
 */

export const SLOW_OP_MS = 50;

export interface SlowOpStats {
  /** 触发次数 */
  count: number;
  /** 最近一次 >50ms 的操作名 */
  last: string | null;
  /** 最近一次耗时 ms */
  lastMs: number;
}

export const slowOpStats: SlowOpStats = { count: 0, last: null, lastMs: 0 };

export function traceSync<T>(op: string, fn: () => T): T {
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    const ms = performance.now() - t0;
    if (ms > SLOW_OP_MS) {
      slowOpStats.count++;
      slowOpStats.last = op;
      slowOpStats.lastMs = ms;
      console.warn(`[perf] ${op} 阻塞主进程 ${ms.toFixed(1)}ms（>${SLOW_OP_MS}ms 门槛，计入 Rust 决策数据）`);
    }
  }
}

export async function traceAsync<T>(op: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    const ms = performance.now() - t0;
    if (ms > SLOW_OP_MS) {
      slowOpStats.count++;
      slowOpStats.last = op;
      slowOpStats.lastMs = ms;
      console.warn(`[perf] ${op} 耗时 ${ms.toFixed(1)}ms（>${SLOW_OP_MS}ms）`);
    }
  }
}
