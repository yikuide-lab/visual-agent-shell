/**
 * VasTaskRef 本机附着存储（issue ↔ loop ↔ run）。
 * 落盘：userData/workflow/taskrefs.json；与 beads 描述中的 <!-- vas.taskref --> 互为补充。
 */

import fs from "node:fs";
import path from "node:path";
import {
  mergeVasTaskRef,
  parseVasTaskRef,
  type VasTaskRef,
} from "../shared/collab-scope";

export type StoredTaskRef = VasTaskRef & {
  id: string;
  updatedAt: string;
  note?: string;
};

type StoreFile = { version: 1; refs: StoredTaskRef[] };

function storePath(userData: string): string {
  return path.join(userData, "workflow", "taskrefs.json");
}

function loadFile(userData: string): StoreFile {
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(userData), "utf8")) as StoreFile;
    if (raw?.version === 1 && Array.isArray(raw.refs)) return raw;
  } catch {
    /* empty */
  }
  return { version: 1, refs: [] };
}

function saveFile(userData: string, data: StoreFile): void {
  const file = storePath(userData);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function refKey(ref: VasTaskRef): string | null {
  if (ref.issueId?.trim()) return `issue:${ref.issueId.trim()}`;
  if (ref.loopId?.trim() && ref.runId?.trim()) {
    return `loop-run:${ref.loopId.trim()}:${ref.runId.trim()}`;
  }
  if (ref.loopId?.trim()) return `loop:${ref.loopId.trim()}`;
  if (ref.runId?.trim()) return `run:${ref.runId.trim()}`;
  return null;
}

export function listTaskRefs(userData: string): StoredTaskRef[] {
  return loadFile(userData).refs.slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export function upsertTaskRef(
  userData: string,
  raw: unknown,
  opts?: { note?: string },
): { ok: true; ref: StoredTaskRef } | { ok: false; error: string } {
  const parsed = parseVasTaskRef(raw);
  if (!parsed) return { ok: false, error: "VasTaskRef 无效（至少需要 issueId / loopId / runId 之一）" };
  const id = refKey(parsed);
  if (!id) return { ok: false, error: "无法生成附着键" };
  const data = loadFile(userData);
  const now = new Date().toISOString();
  const idx = data.refs.findIndex((r) => r.id === id);
  const prev = idx >= 0 ? data.refs[idx] : null;
  const merged = mergeVasTaskRef(prev ?? undefined, parsed);
  const next: StoredTaskRef = {
    ...merged,
    id,
    updatedAt: now,
    ...(opts?.note !== undefined
      ? { note: opts.note.trim().slice(0, 200) || undefined }
      : prev?.note
        ? { note: prev.note }
        : {}),
  };
  if (idx >= 0) data.refs[idx] = next;
  else data.refs.push(next);
  saveFile(userData, data);
  return { ok: true, ref: next };
}

export function removeTaskRef(
  userData: string,
  id: string,
): { ok: true } | { ok: false; error: string } {
  const key = typeof id === "string" ? id.trim() : "";
  if (!key) return { ok: false, error: "id 必填" };
  const data = loadFile(userData);
  const next = data.refs.filter((r) => r.id !== key);
  if (next.length === data.refs.length) return { ok: false, error: "附着不存在" };
  data.refs = next;
  saveFile(userData, data);
  return { ok: true };
}

/** 按 issue / loop / run 查找最近一条附着（用于续跑提示）。 */
export function findTaskRef(
  userData: string,
  query: { issueId?: string; loopId?: string; runId?: string },
): StoredTaskRef | null {
  const refs = listTaskRefs(userData);
  if (query.issueId?.trim()) {
    const hit = refs.find((r) => r.issueId === query.issueId!.trim());
    if (hit) return hit;
  }
  if (query.runId?.trim()) {
    const hit = refs.find((r) => r.runId === query.runId!.trim());
    if (hit) return hit;
  }
  if (query.loopId?.trim()) {
    const hit = refs.find((r) => r.loopId === query.loopId!.trim());
    if (hit) return hit;
  }
  return null;
}
