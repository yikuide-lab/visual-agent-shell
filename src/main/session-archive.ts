import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ArchivedSession, ArchivedSessionSummary } from "../shared/ipc";
import { moveToTrash } from "./trash";
import { traceAsync } from "./perf-trace";

/** 归档文件名白名单：防路径穿越（sessionId 仅允许 generateId 形态）。 */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** 单会话归档上限（防异常超大文件拖垮启动）。 */
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
/** 归档数量上限：超出按 mtime 淘汰最旧。 */
const MAX_ARCHIVES = 200;
/** 摘要索引文件名（listArchives 不再全量读 200×8MB）。 */
const INDEX_FILE = "index.json";

export function archiveDir(userData: string): string {
  return path.join(userData, "archived-sessions");
}

function fileOf(userData: string, sessionId: string): string {
  if (!SAFE_ID.test(sessionId)) throw new Error("非法会话 id");
  return path.join(archiveDir(userData), `${sessionId}.json`);
}

// ---------- 摘要索引 ----------

type SummaryIndex = Record<string, ArchivedSessionSummary>;

function indexPath(userData: string): string {
  return path.join(archiveDir(userData), INDEX_FILE);
}

function readIndex(userData: string): SummaryIndex {
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath(userData), "utf8")) as SummaryIndex;
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeIndex(userData: string, index: SummaryIndex): void {
  try {
    fs.mkdirSync(archiveDir(userData), { recursive: true });
    const file = indexPath(userData);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(index));
    fs.renameSync(tmp, file);
  } catch {
    // 索引失败不阻断归档；listArchives 增量补齐兜底
  }
}

/** 归档来源归一：仅 auto/manual 合法；老文件缺省按 auto（历史条目绝大多数为自动存档）。 */
function normalizeReason(v: unknown): "auto" | "manual" {
  return v === "manual" ? "manual" : "auto";
}

/** 从完整归档提取摘要。 */
function summaryOf(raw: ArchivedSession, fallbackArchivedAt: number): ArchivedSessionSummary {
  return {
    sessionId: raw.meta.sessionId,
    kernel: raw.meta.kernel,
    cwd: raw.meta.cwd,
    ...(raw.meta.workspace?.requestedCwd ? { projectCwd: raw.meta.workspace.requestedCwd } : {}),
    title: raw.meta.title,
    createdAt: raw.meta.createdAt,
    lastActiveAt: raw.meta.lastActiveAt,
    kernelSessionId: raw.meta.kernelSessionId,
    archivedAt: raw.archivedAt ?? fallbackArchivedAt,
    itemCount: Math.max(
      Array.isArray(raw.items) ? raw.items.length : 0,
      Array.isArray(raw.workflow?.runOrder) ? raw.workflow.runOrder.length : 0,
    ),
    archiveReason: normalizeReason((raw as { archiveReason?: unknown }).archiveReason),
  };
}

/**
 * 手动重命名落盘：只改归档 meta.title / titlePinned（及索引），不依赖渲染端整包刷盘。
 * 会话未归档时返回 ok:false（由调用方决定是否仍算成功——活跃会话可仅改内存）。
 */
export async function patchArchiveTitle(
  userData: string,
  sessionId: string,
  title: string,
): Promise<{ ok: true; title: string } | { ok: false; error: string }> {
  const clean = title.trim().slice(0, 80);
  if (!clean) return { ok: false, error: "无效的标题" };
  if (!SAFE_ID.test(sessionId)) return { ok: false, error: "非法会话 id" };
  try {
    const file = fileOf(userData, sessionId);
    const st = await fsp.stat(file);
    if (!st.isFile() || st.size > MAX_ARCHIVE_BYTES) return { ok: false, error: "归档不存在" };
    const raw = JSON.parse(await fsp.readFile(file, "utf8")) as ArchivedSession;
    if (raw?.version !== 1 || raw.meta?.sessionId !== sessionId) {
      return { ok: false, error: "归档数据损坏" };
    }
    const now = Date.now();
    const next: ArchivedSession = {
      ...raw,
      archiveReason: normalizeReason(raw.archiveReason),
      meta: {
        ...raw.meta,
        title: clean,
        titlePinned: true,
        lastActiveAt: now,
      },
    };
    const payload = JSON.stringify(next);
    if (Buffer.byteLength(payload, "utf8") > MAX_ARCHIVE_BYTES) {
      return { ok: false, error: "会话过大，无法归档" };
    }
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, payload);
    await fsp.rename(tmp, file);
    const index = readIndex(userData);
    index[sessionId] = summaryOf(next, next.archivedAt ?? now);
    writeIndex(userData, index);
    return { ok: true, title: clean };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { ok: false, error: "归档不存在" };
    return { ok: false, error: String(err) };
  }
}

/**
 * 防止「重命名已落盘」后被更早发起的整包归档写回旧标题。
 * 磁盘上已钉住且更新的标题优先于陈旧快照。
 */
function mergePinnedTitleFromDisk(
  existing: ArchivedSession | null,
  incoming: ArchivedSession,
): ArchivedSession {
  if (!existing?.meta?.titlePinned) return incoming;
  const existingAt = existing.meta.lastActiveAt ?? 0;
  const incomingAt = incoming.meta.lastActiveAt ?? 0;
  const incomingPinned = !!incoming.meta.titlePinned;
  const stale =
    !incomingPinned ||
    incomingAt < existingAt ||
    (incomingAt === existingAt && incoming.meta.title !== existing.meta.title);
  if (!stale) return incoming;
  return {
    ...incoming,
    meta: {
      ...incoming.meta,
      title: existing.meta.title,
      titlePinned: true,
      lastActiveAt: Math.max(existingAt, incomingAt),
    },
  };
}

async function readArchiveFile(userData: string, sessionId: string): Promise<ArchivedSession | null> {
  try {
    const file = fileOf(userData, sessionId);
    const st = await fsp.stat(file);
    if (!st.isFile() || st.size > MAX_ARCHIVE_BYTES) return null;
    const raw = JSON.parse(await fsp.readFile(file, "utf8")) as ArchivedSession;
    if (raw?.version !== 1 || raw.meta?.sessionId !== sessionId) return null;
    return raw;
  } catch {
    return null;
  }
}

export async function saveArchive(
  userData: string,
  archive: ArchivedSession,
): Promise<{ ok: true } | { ok: false; error: string }> {
  // stringify（≤8MB）在主进程是已知最重的同步操作之一——包进打点收集 Rust 决策数据
  return traceAsync("session-archive.saveArchive", async () => {
    try {
      if (!archive || typeof archive !== "object") return { ok: false, error: "无效归档" };
      if (archive.version !== 1) return { ok: false, error: "不支持的归档版本" };
      if (!archive.meta || typeof archive.meta.sessionId !== "string" || !SAFE_ID.test(archive.meta.sessionId)) {
        return { ok: false, error: "非法会话 id" };
      }
      if (!Array.isArray(archive.items) || !Array.isArray(archive.toolOrder)) {
        return { ok: false, error: "归档结构不完整" };
      }
      // archiveReason 归一（非法值一律按 auto——自动存档是常态路径）
      const perm = archive.permissionMode;
      const permissionMode =
        perm === "auto-accept" || perm === "readonly" || perm === "default" ? perm : undefined;
      const existing = await readArchiveFile(userData, archive.meta.sessionId);
      const merged = mergePinnedTitleFromDisk(existing, archive);
      const normalized: ArchivedSession = {
        ...merged,
        archiveReason: normalizeReason(merged.archiveReason),
        permissionMode,
      };
      const dir = archiveDir(userData);
      await fsp.mkdir(dir, { recursive: true });
      const file = fileOf(userData, archive.meta.sessionId);
      const archivedAt = Date.now();
      const payload = JSON.stringify({ ...normalized, archivedAt });
      if (Buffer.byteLength(payload, "utf8") > MAX_ARCHIVE_BYTES) {
        return { ok: false, error: "会话过大，无法归档" };
      }
      // 原子写：tmp+rename，防退出超时截断出半截损坏归档（索引一直是原子写）
      const tmp = `${file}.tmp`;
      await fsp.writeFile(tmp, payload);
      await fsp.rename(tmp, file);
      // 摘要索引同步更新（listArchives 只读索引，不再全量读文件）
      const index = readIndex(userData);
      index[archive.meta.sessionId] = summaryOf({ ...normalized, archivedAt }, archivedAt);
      await pruneArchives(userData, index);
      writeIndex(userData, index);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });
}

export function listArchives(userData: string): ArchivedSessionSummary[] {
  const dir = archiveDir(userData);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const root = path.resolve(dir);
  const index = readIndex(userData);
  const jsonIds = new Set<string>();
  const out: ArchivedSessionSummary[] = [];
  let indexDirty = false;

  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const sessionId = name.replace(/\.json$/, "");
    if (!SAFE_ID.test(sessionId)) continue; // 白名单
    const file = path.resolve(root, name);
    if (!file.startsWith(root + path.sep)) continue; // 根目录边界
    jsonIds.add(sessionId);
    const indexed = index[sessionId];
    if (indexed) {
      out.push(indexed);
      continue;
    }
    // 索引缺失（旧版归档）：仅对该文件全量读并回填
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_ARCHIVE_BYTES) continue;
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as ArchivedSession;
      if (raw?.version !== 1 || !raw.meta?.sessionId) continue;
      const summary = summaryOf(raw, st.mtimeMs);
      out.push(summary);
      index[sessionId] = summary;
      indexDirty = true;
    } catch {
      // 损坏条目跳过
    }
  }
  for (const id of Object.keys(index)) {
    if (!jsonIds.has(id)) {
      delete index[id];
      indexDirty = true;
    }
  }
  if (indexDirty) writeIndex(userData, index);
  return out.sort((a, b) => b.archivedAt - a.archivedAt);
}

export async function loadArchive(userData: string, sessionId: string): Promise<ArchivedSession | null> {
  // bench 实测 7.5MB 解析 ≈ 8ms（V8），远低于 50ms 门槛——Rust 无必要，
  // 但仍移出事件循环（打开历史会话时内核可能在流式输出）。
  return traceAsync("session-archive.loadArchive", async () => {
    try {
      const file = fileOf(userData, sessionId);
      const st = await fsp.stat(file);
      if (!st.isFile() || st.size > MAX_ARCHIVE_BYTES) return null;
      const raw = JSON.parse(await fsp.readFile(file, "utf8")) as ArchivedSession;
      if (raw?.version !== 1 || raw.meta?.sessionId !== sessionId) return null;
      // 老文件无 archiveReason → 缺省 auto（打开时自动恢复内核）
      return { ...raw, archiveReason: normalizeReason(raw.archiveReason) };
    } catch {
      return null;
    }
  });
}

/** 删除归档（移入回收站，不再直接永久删除）。 */
export function deleteArchive(userData: string, sessionId: string): { ok: true } | { ok: false; error: string } {
  try {
    if (!SAFE_ID.test(sessionId)) throw new Error("非法会话 id");
    const index = readIndex(userData);
    const summary = index[sessionId];
    // 有摘要 → 移入回收站；无摘要（索引缺失/残留文件）→ 直删兜底
    if (summary) {
      moveToTrash(userData, sessionId, summary);
    } else {
      fs.rmSync(fileOf(userData, sessionId), { force: true });
    }
    if (index[sessionId]) {
      delete index[sessionId];
      writeIndex(userData, index);
    }
    return { ok: true };
  } catch (err) {
      return { ok: false, error: String(err) };
  }
}

/** 超出上限时按归档时间淘汰最旧（移入回收站；文件名白名单防穿越）。 */
async function pruneArchives(userData: string, index: SummaryIndex): Promise<void> {
  const dir = archiveDir(userData);
  let names: string[];
  try {
    names = (await fsp.readdir(dir)).filter((n) => n.endsWith(".json"));
  } catch {
    return;
  }
  if (names.length <= MAX_ARCHIVES) return;
  const byArchivedAt = await Promise.all(
    names.map(async (n) => {
      // 白名单：<SAFE_ID>.json 形态之外的目录项一律跳过
      const id = n.replace(/\.json$/, "");
      if (!SAFE_ID.test(id)) return null;
      const t = index[id]?.archivedAt;
      if (t !== undefined) return { n, id, t };
      try {
        return { n, id, t: (await fsp.stat(path.join(dir, n))).mtimeMs };
      } catch {
        return null;
      }
    }),
  );
  const sorted = byArchivedAt
    .filter((x): x is { n: string; id: string; t: number } => x !== null)
    .sort((a, b) => a.t - b.t);
  for (const { n, id } of sorted.slice(0, sorted.length - MAX_ARCHIVES)) {
    try {
      const summary = index[id];
      if (summary) {
        moveToTrash(userData, id, summary); // 环形淘汰 → 回收站（不自动永久删除）
      } else {
        await fsp.rm(path.join(dir, n), { force: true });
      }
      delete index[id];
    } catch {
      // 忽略
    }
  }
}
