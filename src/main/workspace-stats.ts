import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Settings } from "../shared/settings";
import type { StorageCategory, WorkspaceStats } from "../shared/ipc";
import { listArchives, deleteArchive, archiveDir } from "./session-archive";
import { listTrash, getTrashSize } from "./trash";
import { traceAsync, traceSync } from "./perf-trace";

/**
 * 工作区环形管理：存储资源统计 + 环形淘汰。
 *
 * 四类存储：归档（userData/archived-sessions/）、检查点（各项目 .vca/checkpoints/）、
 * 审计日志（userData/audit-log.jsonl）、回收站（userData/trash/）。
 * 统计结果缓存 30s，不进 3s 轮询。
 */

export type { StorageCategory, WorkspaceStats };

// —— 缓存 ——
let cachedStats: WorkspaceStats | null = null;
let cachedAt = 0;
const CACHE_MS = 30_000;

/** 递归目录大小（bytes）。 */
function dirSize(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else {
      try { total += fs.statSync(p).size; } catch { /* 忽略 */ }
    }
  }
  return total;
}

function fileCount(dir: string): number {
  let count = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    if (e.isDirectory()) count += fileCount(path.join(dir, e.name));
    else count++;
  }
  return count;
}

/** 异步递归目录大小（prune 路径专用：autoPrune 已被激活且由
 * 自动归档/关会话周期触发，走查绝不能压主进程事件循环）。 */
async function dirSizeAsync(dir: string): Promise<number> {
  let total = 0;
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSizeAsync(p);
    else {
      try { total += (await fsp.stat(p)).size; } catch { /* 忽略 */ }
    }
  }
  return total;
}

export function getWorkspaceStats(
  userData: string,
  recentProjects: { path: string }[],
  settings?: Pick<Settings, "workspace">,
): WorkspaceStats {
  const now = Date.now();
  if (cachedStats && now - cachedAt < CACHE_MS) return cachedStats;
  return traceSync("workspace-stats.getWorkspaceStats", () => computeWorkspaceStats(userData, recentProjects, settings, now));
}

function computeWorkspaceStats(
  userData: string,
  recentProjects: { path: string }[],
  settings: Pick<Settings, "workspace"> | undefined,
  now: number,
): WorkspaceStats {

  const maxArchBytes = (settings?.workspace?.maxArchiveTotalMB ?? 500) * 1024 * 1024;
  const maxCpBytes = (settings?.workspace?.maxCheckpointTotalMB ?? 200) * 1024 * 1024;

  // 归档
  const archDir = archiveDir(userData);
  const archives = listArchives(userData);
  const archOldest = archives.length > 0 ? archives[archives.length - 1].archivedAt : null;
  const archNewest = archives.length > 0 ? archives[0].archivedAt : null;

  // 检查点（遍历各项目 .vca/checkpoints/）
  let cpBytes = 0;
  let cpCount = 0;
  let cpOldest: number | null = null;
  for (const proj of recentProjects) {
    const cpDir = path.join(proj.path, ".vca", "checkpoints");
    if (!fs.existsSync(cpDir)) continue;
    cpBytes += dirSize(cpDir);
    cpCount += fileCount(cpDir);
    try {
      const st = fs.statSync(cpDir);
      if (cpOldest === null || st.birthtimeMs < cpOldest) cpOldest = st.birthtimeMs;
    } catch { /* 忽略 */ }
  }

  // 审计日志
  const auditPath = path.join(userData, "audit-log.jsonl");
  let auditBytes = 0;
  let auditCount = 0;
  try {
    const st = fs.statSync(auditPath);
    auditBytes = st.size;
    auditCount = Math.max(1, Math.floor(st.size / 200)); // 估算条数（每条约 200B）
  } catch { /* 不存在 */ }

  // 归档目录只走查一次（原先 archives 卡与 totalBytes 各走一遍）
  const archBytes = dirSize(archDir);

  // 回收站（不设硬上限，超期只提醒）
  const trashEntries = listTrash(userData);
  const trashOldest = trashEntries.length > 0 ? trashEntries[trashEntries.length - 1].trashedAt : null;
  const trashNewest = trashEntries.length > 0 ? trashEntries[0].trashedAt : null;

  const stats: WorkspaceStats = {
    archives: {
      label: "会话归档",
      fileCount: archives.length,
      totalBytes: archBytes,
      limitBytes: maxArchBytes,
      oldestTs: archOldest,
      newestTs: archNewest,
    },
    checkpoints: {
      label: "检查点",
      fileCount: cpCount,
      totalBytes: cpBytes,
      limitBytes: maxCpBytes,
      oldestTs: cpOldest,
      newestTs: null,
    },
    auditLog: {
      label: "审计日志",
      fileCount: auditCount,
      totalBytes: auditBytes,
      limitBytes: null,
      oldestTs: null,
      newestTs: null,
    },
    trash: {
      label: "回收站",
      fileCount: trashEntries.length,
      totalBytes: getTrashSize(userData),
      limitBytes: null,
      oldestTs: trashOldest,
      newestTs: trashNewest,
    },
    totalBytes: archBytes + cpBytes + auditBytes,
    sampledAt: now,
  };
  cachedStats = stats;
  cachedAt = now;
  return stats;
}

/** 环形淘汰：超限时从最旧开始移入回收站（不永久删除）。返回移出数量与字节。 */
export async function pruneWorkspace(
  userData: string,
  settings: Pick<Settings, "workspace">,
  recentProjects: { path: string }[] = [],
): Promise<{ prunedArchives: number; prunedCheckpoints: number; freedBytes: number }> {
  // 全异步走查（历史积量的检查点树可能 GB 级，同步版会冻结主进程）
  return traceAsync("workspace-stats.pruneWorkspace", async () => {
    const maxArch = settings.workspace?.maxArchives ?? 200;
    const maxArchBytes = (settings.workspace?.maxArchiveTotalMB ?? 500) * 1024 * 1024;
    const maxCpBytes = (settings.workspace?.maxCheckpointTotalMB ?? 200) * 1024 * 1024;

    let prunedArchives = 0;
    let prunedCheckpoints = 0;
    let freedBytes = 0;

    // 归档淘汰
    const archives = listArchives(userData);
    const archDir = archiveDir(userData);
    const archBytes = await dirSizeAsync(archDir);
    if (archives.length > maxArch || archBytes > maxArchBytes) {
      const sorted = [...archives].sort((a, b) => a.archivedAt - b.archivedAt); // 最旧在前
      let count = archives.length;
      let size = archBytes;
      for (const a of sorted) {
        if (count <= maxArch && size <= maxArchBytes) break;
        try {
          const filePath = path.join(archDir, `${a.sessionId}.json`);
          const sz = (await fsp.stat(filePath)).size;
          deleteArchive(userData, a.sessionId);
          freedBytes += sz;
          prunedArchives++;
          count--;
          size -= sz;
        } catch { /* 忽略 */ }
      }
    }

    // 检查点淘汰（超总大小时删最旧的会话目录）
    const cpRoots = findCheckpointRoots(recentProjects);
    const rootSizes = await Promise.all(
      cpRoots.map(async (r) => ({ dir: r, size: await dirSizeAsync(r), mtime: (await fsp.stat(r)).mtimeMs })),
    );
    let totalCp = rootSizes.reduce((acc, r) => acc + r.size, 0);
    if (totalCp > maxCpBytes) {
      const sorted = [...rootSizes].sort((a, b) => a.mtime - b.mtime);
      for (const { dir, size } of sorted) {
        if (totalCp <= maxCpBytes) break;
        try {
          await fsp.rm(dir, { recursive: true, force: true });
          totalCp -= size;
          freedBytes += size;
          prunedCheckpoints++;
        } catch { /* 忽略 */ }
      }
    }

    // 使缓存失效
    cachedStats = null;
    return { prunedArchives, prunedCheckpoints, freedBytes };
  });
}

/** 清空全部归档。 */
export function clearAllArchives(userData: string): number {
  const archives = listArchives(userData);
  for (const a of archives) deleteArchive(userData, a.sessionId);
  cachedStats = null;
  return archives.length;
}

/** 清空全部检查点（检查点在各项目 cwd 下，通过 recentProjects 定位）。 */
export function clearAllCheckpoints(userData: string, recentProjects: { path: string }[] = []): number {
  let cleared = 0;
  for (const proj of recentProjects) {
    const dir = path.join(proj.path, ".vca", "checkpoints");
    try { fs.rmSync(dir, { recursive: true, force: true }); cleared++; } catch { /* 忽略 */ }
  }
  cachedStats = null;
  return cleared;
}

/** 清空审计日志。 */
export function clearAuditLog(userData: string): void {
  try { fs.rmSync(path.join(userData, "audit-log.jsonl"), { force: true }); } catch { /* 忽略 */ }
  cachedStats = null;
}

function findCheckpointRoots(recentProjects: { path: string }[]): string[] {
  return recentProjects
    .map((p) => path.join(p.path, ".vca", "checkpoints"))
    .filter((dir) => fs.existsSync(dir));
}

/** 测试用：清缓存。 */
export function resetStatsCache(): void {
  cachedStats = null;
  cachedAt = 0;
}
