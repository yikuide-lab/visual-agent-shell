import fs from "node:fs";
import path from "node:path";
import { assertInsideCwd } from "./kernels/acp/fs-guard";

/**
 * 项目笔记（跨会话共享，`<cwd>/.vca/notes/*.md`）。
 *
 * 安全：文件名白名单（无路径分隔符/`..`），路径经 assertInsideCwd 解析后再
 * 校验落在 notes 目录内；单文件 ≤1MB。
 */

const MAX_NOTE_BYTES = 1024 * 1024;
const SAFE_NOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}\.md$/;

/** 供 notes → 知识库导入复用同一文件名/大小门禁。 */
export const NOTE_MAX_BYTES = MAX_NOTE_BYTES;
export const SAFE_NOTE_FILENAME = SAFE_NOTE_NAME;

export interface NoteInfo {
  name: string;
  size: number;
  mtime: number;
}

function notesDir(cwd: string): string {
  return path.join(cwd, ".vca", "notes");
}

function resolveNote(cwd: string, name: string): string {
  if (!SAFE_NOTE_NAME.test(name)) throw new Error(`非法的笔记名: ${name}`);
  const target = assertInsideCwd(cwd, path.join(".vca", "notes", name));
  if (path.resolve(path.dirname(target)) !== path.resolve(notesDir(cwd))) {
    throw new Error(`拒绝访问笔记目录之外的路径: ${name}`);
  }
  return target;
}

export function listNotes(cwd: string): NoteInfo[] {
  const dir = notesDir(cwd);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && SAFE_NOTE_NAME.test(e.name))
    .map((e) => {
      const st = fs.statSync(path.join(dir, e.name));
      return { name: e.name, size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

export function readNote(cwd: string, name: string): string {
  const target = resolveNote(cwd, name);
  const st = fs.statSync(target);
  if (st.size > MAX_NOTE_BYTES) throw new Error("笔记超过大小上限 (1MB)");
  return fs.readFileSync(target, "utf8");
}

export function writeNote(cwd: string, name: string, content: string): void {
  if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > MAX_NOTE_BYTES) {
    throw new Error("内容必须是 ≤1MB 的字符串");
  }
  const target = resolveNote(cwd, name);
  fs.mkdirSync(notesDir(cwd), { recursive: true });
  fs.writeFileSync(target, content);
}

export function deleteNote(cwd: string, name: string): void {
  const target = resolveNote(cwd, name);
  fs.rmSync(target, { force: true });
}
