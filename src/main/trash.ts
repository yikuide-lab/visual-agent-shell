import fs from "node:fs";
import path from "node:path";
import type { ArchivedSessionSummary, TrashEntry } from "../shared/ipc";

/**
 * 归档回收站：超限/删除的归档移入 `userData/trash/`，不自动删除——
 * 定期提示用户决定恢复或永久删除。
 *
 * 索引：`trash/index.json`（tmp+rename 原子写，同 session-archive 模式）。
 */

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

type TrashIndex = Record<string, TrashEntry>;

export function trashDir(userData: string): string {
  return path.join(userData, "trash");
}

function fileOf(userData: string, sessionId: string): string {
  if (!SAFE_ID.test(sessionId)) throw new Error("非法会话 id");
  return path.join(trashDir(userData), `${sessionId}.json`);
}

function indexPath(userData: string): string {
  return path.join(trashDir(userData), "index.json");
}

function readIndex(userData: string): TrashIndex {
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath(userData), "utf8")) as TrashIndex;
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeIndex(userData: string, index: TrashIndex): void {
  try {
    fs.mkdirSync(trashDir(userData), { recursive: true });
    const file = indexPath(userData);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(index));
    fs.renameSync(`${file}.tmp`, file);
  } catch { /* 索引失败不阻断 */ }
}

/** 移入回收站：rename 归档文件 + 更新 trash 索引。 */
export function moveToTrash(
  userData: string,
  sessionId: string,
  summary: ArchivedSessionSummary,
): boolean {
  const src = path.join(userData, "archived-sessions", `${sessionId}.json`);
  if (!SAFE_ID.test(sessionId) || !fs.existsSync(src)) return false;
  try {
    fs.mkdirSync(trashDir(userData), { recursive: true });
    fs.renameSync(src, fileOf(userData, sessionId));
    const index = readIndex(userData);
    index[sessionId] = { summary, trashedAt: Date.now() };
    writeIndex(userData, index);
    return true;
  } catch {
    return false;
  }
}

/** 列出回收站内容（按 trashedAt 降序）。 */
export function listTrash(userData: string): TrashEntry[] {
  return Object.values(readIndex(userData)).sort((a, b) => b.trashedAt - a.trashedAt);
}

/** 从回收站恢复到归档目录。 */
export function restoreFromTrash(userData: string, sessionId: string): boolean {
  const src = fileOf(userData, sessionId);
  if (!fs.existsSync(src)) return false;
  try {
    const dest = path.join(userData, "archived-sessions", `${sessionId}.json`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(src, dest);
    const index = readIndex(userData);
    delete index[sessionId];
    writeIndex(userData, index);
    return true;
  } catch {
    return false;
  }
}

/** 永久删除（单条或全部）。返回删除数量。 */
export function purgeTrash(userData: string, sessionId?: string): number {
  const index = readIndex(userData);
  const ids = sessionId ? [sessionId] : Object.keys(index);
  let count = 0;
  for (const id of ids) {
    try {
      const file = fileOf(userData, id);
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
      delete index[id];
      count++;
    } catch { /* 忽略 */ }
  }
  writeIndex(userData, index);
  return count;
}

/** 回收站总大小（bytes，索引文件不计入）。 */
export function getTrashSize(userData: string): number {
  let total = 0;
  try {
    const entries = fs.readdirSync(trashDir(userData));
    for (const name of entries) {
      if (!name.endsWith(".json") || name === "index.json") continue;
      try { total += fs.statSync(path.join(trashDir(userData), name)).size; } catch { /* 忽略 */ }
    }
  } catch { /* 目录不存在 */ }
  return total;
}
