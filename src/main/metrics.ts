import os from "node:os";
import fs from "node:fs";
import { app } from "electron";

/**
 * 系统与内核进程指标（驾驶舱「系统监控」数据源）。
 *
 * - 系统层：os.loadavg / totalmem / freemem；
 * - Electron 层：app.getAppMetrics()（Browser/GPU/Renderer 等，CPU% + workingSet）；
 * - 内核子进程：Linux 经 /proc/<pid>/stat（CPU jiffies 差分）与 statm（RSS）
 *   采样，模块内缓存上次采样；非 Linux 退化为仅 pid（无 CPU/RSS）。
 */

export interface KernelProcSnapshot {
  sessionId: string;
  kernel: string;
  pid: number;
  /** CPU%（两次采样差分；首次采样无值） */
  cpu?: number;
  /** 常驻内存 KB */
  rssKB?: number;
}

export interface SystemMetricsSnapshot {
  loadavg: [number, number, number];
  memTotal: number;
  memFree: number;
  /** Electron 自身进程（type/cpu%/workingSetBytes） */
  app: { pid: number; type: string; cpu: number; memory: number }[];
  kernels: KernelProcSnapshot[];
  sampledAt: number;
}

/** /proc CPU 采样缓存：pid → 累计 jiffies 与时间戳 */
const cpuSamples = new Map<number, { total: number; at: number }>();
const CLK_TCK = 100; // Linux 用户态默认时钟滴答（相对百分比够用）
const PAGE_SIZE = 4096;

/** /proc/<pid>/stat 的 utime+stime（处理 comm 含空格：从最后一个 ')' 后切分）。 */
function procCpuTicks(pid: number): number | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const after = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const utime = Number(after[11]); // 字段 14（1-based）
    const stime = Number(after[12]); // 字段 15
    if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
    return utime + stime;
  } catch {
    return null;
  }
}

/** /proc/<pid>/statm 第二字段（resident 页数）→ KB。 */
function procRssKB(pid: number): number | null {
  try {
    const statm = fs.readFileSync(`/proc/${pid}/statm`, "utf8").split(" ");
    const pages = Number(statm[1]);
    if (!Number.isFinite(pages)) return null;
    return Math.round((pages * PAGE_SIZE) / 1024);
  } catch {
    return null;
  }
}

export function collectSystemMetrics(
  kernels: { sessionId: string; kernel: string; pid: number }[],
): SystemMetricsSnapshot {
  const now = Date.now();
  const appPart = app.getAppMetrics().map((entry) => {
    // Electron 版本间字段名有差异：CPUUsage 为 percentCPUUsage（旧文档误写 percent），
    // MemoryInfo 为 workingSetSize（KB；旧为 workingSetBytes 字节）。两种形状都兼容，
    // 取不到时落 0——绝不让 NaN 漏进 UI。
    const m = entry as unknown as {
      pid: number;
      type: string;
      cpu?: { percentCPUUsage?: number; percent?: number };
      memory?: { workingSetBytes?: number; workingSetSize?: number };
    };
    const cpuPct = m.cpu?.percentCPUUsage ?? m.cpu?.percent;
    const memBytes =
      m.memory?.workingSetBytes ??
      (typeof m.memory?.workingSetSize === "number" ? m.memory.workingSetSize * 1024 : undefined);
    return {
      pid: m.pid,
      type: m.type,
      cpu: typeof cpuPct === "number" && Number.isFinite(cpuPct) ? Math.round(cpuPct * 10) / 10 : 0,
      memory: typeof memBytes === "number" && Number.isFinite(memBytes) ? memBytes : 0,
    };
  });

  const kernelPart: KernelProcSnapshot[] = kernels.map((k) => {
    const out: KernelProcSnapshot = { ...k };
    if (process.platform === "linux") {
      const rss = procRssKB(k.pid);
      if (rss !== null) out.rssKB = rss;
      const ticks = procCpuTicks(k.pid);
      if (ticks !== null) {
        const prev = cpuSamples.get(k.pid);
        cpuSamples.set(k.pid, { total: ticks, at: now });
        if (prev) {
          const dt = (now - prev.at) / 1000;
          if (dt > 0.2) {
            out.cpu = Math.round(((ticks - prev.total) / CLK_TCK / dt) * 1000) / 10;
          }
        }
      } else {
        cpuSamples.delete(k.pid);
      }
    }
    return out;
  });

  return {
    loadavg: os.loadavg() as [number, number, number],
    memTotal: os.totalmem(),
    memFree: os.freemem(),
    app: appPart,
    kernels: kernelPart,
    sampledAt: now,
  };
}
