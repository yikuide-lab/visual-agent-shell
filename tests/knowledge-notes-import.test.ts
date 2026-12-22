import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  importNotesIntoKnowledge,
  noteKnowledgeDocId,
  noteKnowledgeTitle,
} from "../src/main/knowledge-notes-import";
import { KnowledgeStore, knowledgeRoots } from "../src/main/knowledge-store";

function setup(): {
  root: string;
  cwd: string;
  notesDir: string;
  store: KnowledgeStore;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-notes-"));
  const cwd = path.join(root, "proj");
  const notesDir = path.join(cwd, ".vca", "notes");
  fs.mkdirSync(notesDir, { recursive: true });
  return { root, cwd, notesDir, store: new KnowledgeStore(knowledgeRoots(root, cwd)) };
}

const T0 = new Date("2026-01-01T00:00:00Z");

function writeNote(dir: string, name: string, body: string, mtime = T0): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body, "utf8");
  fs.utimesSync(file, mtime, mtime);
  return file;
}

describe("notes → knowledge import", () => {
  it("imports Markdown notes with deterministic ids and titles", () => {
    const { cwd, notesDir, store } = setup();
    writeNote(
      notesDir,
      "auth.md",
      "# Auth flow\n\nJWT refresh.\n\n## Rotation\n\nRotate keys every 90 days.",
    );
    writeNote(notesDir, "billing note.md", "Invoice settlement without a heading.");
    writeNote(notesDir, "empty.md", "   \n");
    writeNote(notesDir, "big.md", "x".repeat(1024 * 1024 + 1));
    writeNote(notesDir, "ignored.txt", "not markdown");

    const result = importNotesIntoKnowledge({
      store,
      scope: "project",
      notesDir,
      projectPath: cwd,
    });
    expect(result).toMatchObject({
      ok: true,
      total: 4,
      imported: 2,
      updated: 0,
      skipped: 2,
      failed: 0,
    });

    const docs = store.listDocuments("project");
    expect(docs).toHaveLength(2);
    const auth = docs.find((doc) => doc.sourcePath === "notes/auth.md");
    expect(auth?.id).toBe(noteKnowledgeDocId("auth.md"));
    expect(auth?.title).toBe("Auth flow");
    expect(auth?.tags).toEqual(["notes"]);
    expect(auth?.projectPath).toBe(cwd);
    expect(store.getDocumentText("project", auth!.id)).toContain("Rotate keys");

    const billing = docs.find((doc) => doc.sourcePath === "notes/billing note.md");
    expect(billing?.title).toBe("billing note");

    // 标题切分沿用 chunkMarkdownText：H1 + H2 至少两块
    expect(store.retrieve({ query: "rotation", scope: "project" }).hits.length).toBeGreaterThan(0);
  });

  it("is idempotent by mtime and updates changed notes", () => {
    const { cwd, notesDir, store } = setup();
    const file = writeNote(notesDir, "deploy.md", "# Deploy\n\nrollout v1");
    const input = { store, scope: "project" as const, notesDir, projectPath: cwd };

    expect(importNotesIntoKnowledge(input)).toMatchObject({ imported: 1, updated: 0, skipped: 0 });
    expect(importNotesIntoKnowledge(input)).toMatchObject({ imported: 0, updated: 0, skipped: 1 });
    expect(store.listDocuments("project")).toHaveLength(1);

    fs.writeFileSync(file, "# Deploy\n\nrollout v2 with canary", "utf8");
    const later = new Date(T0.getTime() + 5_000);
    fs.utimesSync(file, later, later);
    expect(importNotesIntoKnowledge(input)).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    expect(store.listDocuments("project")).toHaveLength(1);
    expect(store.retrieve({ query: "canary", scope: "project" }).hits).toHaveLength(1);

    // force 重写：计数为 updated，不产生重复文档
    expect(importNotesIntoKnowledge({ ...input, force: true })).toMatchObject({ updated: 1 });
    expect(store.listDocuments("project")).toHaveLength(1);
  });

  it("supports a global notes directory and returns zero for a missing one", () => {
    const { root, store } = setup();
    const globalDir = path.join(root, "global-notes");
    fs.mkdirSync(globalDir);
    writeNote(globalDir, "personal.md", "# Personal\n\nwidgets");

    expect(
      importNotesIntoKnowledge({ store, scope: "global", notesDir: globalDir }),
    ).toMatchObject({ ok: true, imported: 1, total: 1 });
    const doc = store.listDocuments("global")[0]!;
    expect(doc.scope).toBe("global");
    expect(doc.projectPath).toBeUndefined();

    expect(
      importNotesIntoKnowledge({
        store,
        scope: "global",
        notesDir: path.join(root, "missing"),
      }),
    ).toMatchObject({ ok: true, total: 0, imported: 0, skipped: 0 });
  });

  it("derives stable ids and titles", () => {
    expect(noteKnowledgeDocId("auth.md")).toBe(noteKnowledgeDocId("auth.md"));
    expect(noteKnowledgeDocId("auth.md")).not.toBe(noteKnowledgeDocId("auth notes.md"));
    expect(noteKnowledgeDocId("认证 说明.md")).toMatch(/^note_/);
    expect(noteKnowledgeTitle("fallback.md", "# Real title\n\nbody")).toBe("Real title");
    expect(noteKnowledgeTitle("fallback.md", "no heading")).toBe("fallback");
  });
});
