import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deleteArchive,
  listArchives,
  loadArchive,
  patchArchiveTitle,
  saveArchive,
} from "../src/main/session-archive";
import type { ArchivedSession } from "../src/shared/ipc";

function sample(id: string): ArchivedSession {
  return {
    version: 1,
    meta: {
      sessionId: id,
      kernel: "llm",
      cwd: "/tmp/proj",
      title: "mock · proj",
      createdAt: 1,
      lastActiveAt: 1,
      running: false,
      kernelSessionId: "k-1",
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

describe("session-archive", () => {
  let userData: string;

  beforeEach(() => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-arch-"));
  });

  afterEach(() => {
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it("save → list → load 往返一致", async () => {
    const r = await saveArchive(userData, sample("s-abc-123"));
    expect(r).toEqual({ ok: true });
    const list = listArchives(userData);
    expect(list).toHaveLength(1);
    expect(list[0]?.sessionId).toBe("s-abc-123");
    expect(list[0]?.itemCount).toBe(1);
    expect(list[0]?.kernelSessionId).toBe("k-1");

    const loaded = await loadArchive(userData, "s-abc-123");
    expect(loaded?.items[0]?.text).toBe("hi");
    expect(loaded?.meta.kernel).toBe("llm");
  });

  it("archiveReason：显式 manual 往返保留；缺省/非法值归一为 auto（老文件兼容）", async () => {
    await saveArchive(userData, { ...sample("s-manual"), archiveReason: "manual" });
    expect((await loadArchive(userData, "s-manual"))?.archiveReason).toBe("manual");
    expect(listArchives(userData).find((s) => s.sessionId === "s-manual")?.archiveReason).toBe("manual");

    // 缺省（老文件形态）→ auto
    await saveArchive(userData, sample("s-old"));
    expect((await loadArchive(userData, "s-old"))?.archiveReason).toBe("auto");
    expect(listArchives(userData).find((s) => s.sessionId === "s-old")?.archiveReason).toBe("auto");

    // 非法值 → auto
    await saveArchive(userData, { ...sample("s-bad"), archiveReason: "weird" as never });
    expect((await loadArchive(userData, "s-bad"))?.archiveReason).toBe("auto");

    // 手写老文件（无字段）→ load 缺省补 auto
    fs.mkdirSync(path.join(userData, "archived-sessions"), { recursive: true });
    fs.writeFileSync(
      path.join(userData, "archived-sessions", "s-legacy.json"),
      JSON.stringify({ ...sample("s-legacy"), archiveReason: undefined }),
    );
    expect((await loadArchive(userData, "s-legacy"))?.archiveReason).toBe("auto");
  });

  it("拒绝路径穿越形态的 sessionId", async () => {
    expect(await saveArchive(userData, sample("../evil"))).toMatchObject({ ok: false });
    expect(await saveArchive(userData, sample("a/b"))).toMatchObject({ ok: false });
    expect(await loadArchive(userData, "../evil")).toBeNull();
    expect(deleteArchive(userData, "..\\evil")).toMatchObject({ ok: false });
  });

  it("delete 移除归档（入回收站）且 list 为空", async () => {
    await saveArchive(userData, sample("s-del"));
    expect(deleteArchive(userData, "s-del")).toEqual({ ok: true });
    expect(listArchives(userData)).toHaveLength(0);
    expect(await loadArchive(userData, "s-del")).toBeNull();
  });

  it("同 id 覆盖写入", async () => {
    await saveArchive(userData, sample("s-over"));
    const next = sample("s-over");
    next.items = [
      { kind: "user", text: "hi", ts: 1 },
      { kind: "assistant", text: "yo", ts: 2 },
    ];
    await saveArchive(userData, next);
    expect((await loadArchive(userData, "s-over"))?.items).toHaveLength(2);
  });

  it("工作流归档：itemCount 可用 runOrder 计数，workflow 往返保留", async () => {
    const wf = {
      ...sample("s-wf"),
      meta: { ...sample("s-wf").meta, kernel: "workflow" as const, title: "工作流 · proj" },
      items: [] as ArchivedSession["items"],
      workflow: {
        runs: { r1: { runId: "r1", status: "completed" } },
        runOrder: ["r1"],
        gates: [],
      },
    };
    expect(await saveArchive(userData, wf)).toEqual({ ok: true });
    const list = listArchives(userData);
    expect(list.find((s) => s.sessionId === "s-wf")?.itemCount).toBe(1);
    const loaded = await loadArchive(userData, "s-wf");
    expect(loaded?.workflow?.runOrder).toEqual(["r1"]);
  });

  it("permissionMode 往返保留；非法值丢弃", async () => {
    await saveArchive(userData, { ...sample("s-ro"), permissionMode: "readonly" });
    expect((await loadArchive(userData, "s-ro"))?.permissionMode).toBe("readonly");
    await saveArchive(userData, { ...sample("s-bad-perm"), permissionMode: "yolo" as never });
    expect((await loadArchive(userData, "s-bad-perm"))?.permissionMode).toBeUndefined();
  });

  it("patchArchiveTitle：重命名后 load/list 仍为新标题且 titlePinned", async () => {
    await saveArchive(userData, sample("s-rename-disk"));
    const patched = await patchArchiveTitle(userData, "s-rename-disk", "持久化新名");
    expect(patched).toEqual({ ok: true, title: "持久化新名" });

    const loaded = await loadArchive(userData, "s-rename-disk");
    expect(loaded?.meta.title).toBe("持久化新名");
    expect(loaded?.meta.titlePinned).toBe(true);
    expect(listArchives(userData).find((s) => s.sessionId === "s-rename-disk")?.title).toBe(
      "持久化新名",
    );
  });

  it("saveArchive 不应用陈旧快照覆盖已钉住的标题（重命名竞态）", async () => {
    await saveArchive(userData, sample("s-pin-race"));
    await patchArchiveTitle(userData, "s-pin-race", "手动钉住名");
    const pinnedAt = (await loadArchive(userData, "s-pin-race"))!.meta.lastActiveAt;

    // 模拟更早发起的整包刷盘：旧标题、无 pin、更旧的 lastActiveAt
    const stale = sample("s-pin-race");
    stale.meta = {
      ...stale.meta,
      title: "旧自动标题",
      lastActiveAt: pinnedAt - 10_000,
    };
    stale.items = [
      { kind: "user", text: "hi", ts: 1 },
      { kind: "assistant", text: "extra", ts: 2 },
    ];
    expect(await saveArchive(userData, stale)).toEqual({ ok: true });

    const loaded = await loadArchive(userData, "s-pin-race");
    expect(loaded?.meta.title).toBe("手动钉住名");
    expect(loaded?.meta.titlePinned).toBe(true);
    // 正文仍接受较新整包内容
    expect(loaded?.items).toHaveLength(2);
    expect(listArchives(userData).find((s) => s.sessionId === "s-pin-race")?.title).toBe(
      "手动钉住名",
    );
  });
});
