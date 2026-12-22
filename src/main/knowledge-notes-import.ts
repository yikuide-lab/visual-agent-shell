/**
 * `.vca/notes` → 知识库一键导入。
 *
 * 幂等策略：文档 id 由文件名确定性生成；同路径且 mtime 未变 → 跳过，mtime 变化 →
 * 覆盖更新（不做「笔记删除 → KB 文档删除」的反向同步，避免误删手工编辑内容）。
 * 文件名与大小沿用 notes.ts 的白名单（≤1MB、无路径分隔符）。
 */

import fs from "node:fs";
import path from "node:path";
import type {
  KnowledgeDocument,
  KnowledgeNotesImportResult,
  KnowledgeScope,
} from "../shared/knowledge";
import { chunkMarkdownText, type KnowledgeStore } from "./knowledge-store";
import { knowledgeStableHash } from "./knowledge-search";
import { NOTE_MAX_BYTES, SAFE_NOTE_FILENAME } from "./notes";

export const NOTES_IMPORT_TAG = "notes";

/** 文件名 → 稳定文档 id（重命名会生成新 id，旧文档保留）。 */
export function noteKnowledgeDocId(name: string): string {
  const base =
    name
      .replace(/\.md$/i, "")
      .normalize("NFKC")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^[^A-Za-z0-9]+/, "")
      .slice(0, 56) || "note";
  return `note_${base}_${knowledgeStableHash(name)}`.slice(0, 80);
}

/** 标题取首个 H1，否则文件名去扩展名。 */
export function noteKnowledgeTitle(name: string, text: string): string {
  const heading = text.match(/^\s*#\s+(.+?)\s*$/m)?.[1]?.trim();
  const fallback = name.replace(/\.md$/i, "").trim();
  return (heading || fallback).slice(0, 200);
}

export type NotesImportInput = {
  store: KnowledgeStore;
  scope: Extract<KnowledgeScope, "project" | "global">;
  /** project: <cwd>/.vca/notes；global: 调用方给定的全局笔记目录 */
  notesDir: string;
  projectPath?: string;
  /** mtime 未变也强制重写 */
  force?: boolean;
};

export function importNotesIntoKnowledge(input: NotesImportInput): KnowledgeNotesImportResult {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(input.notesDir, { withFileTypes: true });
  } catch {
    return {
      ok: true,
      notesDir: input.notesDir,
      total: 0,
      imported: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
    };
  }

  const names = entries
    .filter((entry) => entry.isFile() && SAFE_NOTE_FILENAME.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  let imported = 0;
  let updated = 0;
  let skipped = 0;
  let failed = 0;
  const existingDocs = input.store.listDocuments(input.scope);
  const byId = new Map(existingDocs.map((doc) => [doc.id, doc]));
  const bySource = new Map(existingDocs.map((doc) => [doc.sourcePath, doc]));

  for (const name of names) {
    const file = path.join(input.notesDir, name);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size === 0 || stat.size > NOTE_MAX_BYTES) {
        skipped += 1;
        continue;
      }
      const body = fs.readFileSync(file, "utf8");
      if (!body.trim()) {
        skipped += 1;
        continue;
      }
      const id = noteKnowledgeDocId(name);
      const sourcePath = `notes/${name}`;
      const existing = byId.get(id) ?? bySource.get(sourcePath);
      if (existing && !input.force && Math.abs(existing.mtime - stat.mtimeMs) < 1) {
        skipped += 1;
        continue;
      }
      const tags = [NOTES_IMPORT_TAG];
      const projectPath = input.scope === "project" ? input.projectPath : undefined;
      const doc: KnowledgeDocument = {
        id,
        scope: input.scope,
        ...(projectPath ? { projectPath } : {}),
        title: noteKnowledgeTitle(name, body),
        sourcePath,
        tags,
        mtime: stat.mtimeMs,
        summary: body.trim().slice(0, 160),
      };
      const chunks = chunkMarkdownText(id, input.scope, body, {
        ...(projectPath ? { projectPath } : {}),
        tags,
      });
      input.store.upsertDocument(doc, chunks);
      byId.set(id, doc);
      bySource.set(sourcePath, doc);
      if (existing) updated += 1;
      else imported += 1;
    } catch {
      failed += 1;
    }
  }

  return {
    ok: true,
    notesDir: input.notesDir,
    total: names.length,
    imported,
    updated,
    skipped,
    failed,
  };
}
