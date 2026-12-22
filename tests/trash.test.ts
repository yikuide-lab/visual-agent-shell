import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteArchive, listArchives, loadArchive, saveArchive } from "../src/main/session-archive";
import { listTrash, moveToTrash, purgeTrash, restoreFromTrash, getTrashSize, trashDir } from "../src/main/trash";
import { getWorkspaceStats, resetStatsCache } from "../src/main/workspace-stats";
import type { ArchivedSession } from "../src/shared/ipc";

function sample(id: string): ArchivedSession {
  return {
    version: 1,
    meta: {
      sessionId: id,
      kernel: "llm",
      cwd: "/tmp/proj",
      title: `mock · ${id}`,
      createdAt: 1,
      lastActiveAt: 1,
      running: false,
    },
    items: [{ kind: "user", text: "hi", ts: 1 }],
    tools: {},
    toolOrder: [],
    plan: [],
    models: [],
    modes: [],
    currentMode: undefined,
    archivedAt: 0,
  };
}

describe("trash 回收站", () => {
  let userData: string;

  beforeEach(() => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-trash-"));
  });

  afterEach(() => {
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it("完整闭环：deleteArchive → listTrash → restore → purge", async () => {
    await saveArchive(userData, sample("s-cycle"));
    expect(deleteArchive(userData, "s-cycle")).toEqual({ ok: true });

    // 归档区已无此条，回收站有
    expect(listArchives(userData)).toHaveLength(0);
    const trashed = listTrash(userData);
    expect(trashed).toHaveLength(1);
    expect(trashed[0]?.summary.sessionId).toBe("s-cycle");
    expect(trashed[0]?.trashedAt).toBeGreaterThan(0);
    // 文件实体移入 trash/（不自动永久删除）
    expect(fs.existsSync(path.join(trashDir(userData), "s-cycle.json"))).toBe(true);
    expect(getTrashSize(userData)).toBeGreaterThan(0);

    // 恢复 → 回到归档区（listArchives 自动回填索引），回收站清空
    expect(restoreFromTrash(userData, "s-cycle")).toBe(true);
    expect(listTrash(userData)).toHaveLength(0);
    expect(listArchives(userData).map((a) => a.sessionId)).toEqual(["s-cycle"]);
    expect((await loadArchive(userData, "s-cycle"))?.items[0]?.text).toBe("hi");

    // 再删一次后永久删除（单条）
    deleteArchive(userData, "s-cycle");
    expect(purgeTrash(userData, "s-cycle")).toBe(1);
    expect(listTrash(userData)).toHaveLength(0);
    expect(listArchives(userData)).toHaveLength(0);
    expect(fs.existsSync(path.join(trashDir(userData), "s-cycle.json"))).toBe(false);
  });

  it("moveToTrash 对不存在的归档返回 false", () => {
    expect(moveToTrash(userData, "s-none", {
      sessionId: "s-none",
      kernel: "llm",
      cwd: "/tmp",
      title: "x",
      createdAt: 1,
      lastActiveAt: 1,
      archivedAt: 1,
      itemCount: 0,
    })).toBe(false);
  });

  it("purgeTrash 全量清空", async () => {
    for (const id of ["s-a", "s-b", "s-c"]) {
      await saveArchive(userData, sample(id));
      deleteArchive(userData, id);
    }
    expect(listTrash(userData)).toHaveLength(3);
    expect(purgeTrash(userData)).toBe(3);
    expect(listTrash(userData)).toHaveLength(0);
    expect(getTrashSize(userData)).toBe(0);
  });

  it("restore 对不存在的条目返回 false", () => {
    expect(restoreFromTrash(userData, "s-gone")).toBe(false);
  });

  it("环形淘汰（超 200 条）移入回收站而非永久删除", async () => {
    for (let i = 0; i < 202; i++) {
      const r = await saveArchive(userData, sample(`s-${String(i).padStart(3, "0")}`));
      expect(r).toEqual({ ok: true });
    }
    // 淘汰触发：归档区 ≤ 200，回收站承接被淘汰的条目
    expect(listArchives(userData).length).toBeLessThanOrEqual(200);
    expect(listTrash(userData).length).toBeGreaterThanOrEqual(2);
    // 最早的两条在回收站里可恢复
    const ids = listTrash(userData).map((e) => e.summary.sessionId);
    expect(ids).toContain("s-000");
    expect(ids).toContain("s-001");
    expect(restoreFromTrash(userData, "s-000")).toBe(true);
    expect(listArchives(userData).map((a) => a.sessionId)).toContain("s-000");
  });

  it("getWorkspaceStats 含回收站分类", async () => {
    await saveArchive(userData, sample("s-stat"));
    deleteArchive(userData, "s-stat");
    resetStatsCache();
    const stats = getWorkspaceStats(userData, []);
    expect(stats.trash.fileCount).toBe(1);
    expect(stats.trash.totalBytes).toBeGreaterThan(0);
    expect(stats.trash.label).toBe("回收站");
  });
});
