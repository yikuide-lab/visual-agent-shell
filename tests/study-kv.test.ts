import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudyStateStore } from "../src/main/study-state-store";
import {
  bootstrapStudyKv,
  configureStudyKv,
  flushStudyKv,
  isStudyKvKey,
  resetStudyKvForTests,
  studyKvGet,
  studyKvRemove,
  studyKvSet,
} from "../src/shared/study-kv";
import {
  readStudyBookmarks,
  readStudyTranslations,
  writeStudyBookmarks,
  writeStudyTranslations,
} from "../src/shared/study-reader";

function installLocalStorage(store: Map<string, string>, opts: { quota?: number } = {}): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (opts.quota !== undefined && v.length > opts.quota) throw new Error("QuotaExceededError");
        store.set(k, v);
      },
      removeItem: (k: string) => void store.delete(k),
    },
  });
}

describe("study-kv：键白名单", () => {
  it("只接受 vas.study-* 且长度合法", () => {
    expect(isStudyKvKey("vas.study-reader.progress.v1")).toBe(true);
    expect(isStudyKvKey("vas.study-reflow-tr.v1:/a.pdf")).toBe(true);
    expect(isStudyKvKey("vas.study-pdf-theme.v1")).toBe(true);
    expect(isStudyKvKey("other.key")).toBe(false);
    expect(isStudyKvKey("")).toBe(false);
    expect(isStudyKvKey("vas.study-" + "x".repeat(300))).toBe(false);
  });
});

describe("StudyStateStore（主进程文件存储）", () => {
  let dir = "";
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-study-state-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("写入后重开仍可读（持久化 + 原子写）", () => {
    const file = path.join(dir, "study-state.json");
    const s1 = new StudyStateStore(file);
    expect(s1.set("vas.study-reader.x", "v1", 0)).toEqual({ ok: true, rev: 1 });
    expect(s1.set("vas.study-reader.x", "v2", 1)).toEqual({ ok: true, rev: 2 });
    const s2 = new StudyStateStore(file);
    expect(s2.getAll()["vas.study-reader.x"]).toEqual({ value: "v2", rev: 2 });
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toHaveLength(0);
  });

  it("修订号冲突时不覆盖，返回远端值", () => {
    const s = new StudyStateStore(path.join(dir, "s.json"));
    s.set("vas.study-reader.k", "A", 0);
    s.set("vas.study-reader.k", "B", 1); // 另一窗口已改到 rev 2
    const r = s.set("vas.study-reader.k", "C", 1); // 持旧 rev 写入
    expect(r).toEqual({ ok: false, conflict: true, value: "B", rev: 2 });
    expect(s.getAll()["vas.study-reader.k"]!.value).toBe("B");
  });

  it("删除后重建不会回退修订号；非法键/值/超限被拒绝", () => {
    const s = new StudyStateStore(path.join(dir, "s.json"));
    s.set("vas.study-reader.k", "A", 0);
    s.set("vas.study-reader.k", null, 1);
    expect(s.getAll()["vas.study-reader.k"]).toBeUndefined();
    const r = s.set("vas.study-reader.k", "again", 0);
    expect(r).toEqual({ ok: true, rev: 3 });
    expect(s.set("evil", "x", 0)).toMatchObject({ ok: false });
    expect(s.set("vas.study-reader.k", 123, 0)).toMatchObject({ ok: false });
    expect(s.set("vas.study-reader.big", "x".repeat(33 * 1024 * 1024), 0)).toMatchObject({ ok: false });
  });

  it("损坏文件从空开始，不抛错", () => {
    const file = path.join(dir, "bad.json");
    fs.writeFileSync(file, "{not json");
    const s = new StudyStateStore(file);
    expect(s.getAll()).toEqual({});
    expect(s.set("vas.study-reader.k", "ok", 0)).toMatchObject({ ok: true });
  });
});

describe("study-kv：写穿 / 迁移 / 失败可见", () => {
  let ls: Map<string, string>;
  let dir = "";
  beforeEach(() => {
    ls = new Map();
    installLocalStorage(ls);
    resetStudyKvForTests();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-study-kv-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function apiFor(store: StudyStateStore) {
    return {
      getAll: async () => ({ ok: true as const, entries: store.getAll() }),
      set: async (key: string, value: string | null, baseRev: number) => store.set(key, value, baseRev),
    };
  }

  it("无持久化器：回落 localStorage；配额写满经 onError 可见", () => {
    const onError = vi.fn();
    installLocalStorage(ls, { quota: 10 });
    configureStudyKv({ onError });
    studyKvSet("vas.study-reader.a", "short");
    expect(studyKvGet("vas.study-reader.a")).toBe("short");
    studyKvSet("vas.study-reader.big", "x".repeat(100));
    expect(onError).toHaveBeenCalledWith("本地存储已满，研读数据可能未保存");
    // 缓存仍保留本次运行的值，不会静默丢
    expect(studyKvGet("vas.study-reader.big")).toBe("x".repeat(100));
  });

  it("大译文超出 localStorage 配额时，经主进程文件仍可保存并重启恢复", async () => {
    installLocalStorage(ls, { quota: 50 });
    const file = path.join(dir, "study-state.json");
    const store = new StudyStateStore(file);
    await bootstrapStudyKv(apiFor(store));
    const big: Record<string, string> = {};
    for (let i = 0; i < 200; i += 1) big[`b${i}`] = "译文".repeat(50);
    writeStudyTranslations("/doc.pdf", big);
    await flushStudyKv();
    expect(ls.size).toBe(0); // 不占 localStorage
    // 模拟重启：新 store 读文件 + 新进程 kv
    resetStudyKvForTests();
    const store2 = new StudyStateStore(file);
    await bootstrapStudyKv(apiFor(store2));
    expect(Object.keys(readStudyTranslations("/doc.pdf"))).toHaveLength(200);
  });

  it("旧 localStorage 键一次性迁移到主进程并清除旧副本", async () => {
    ls.set(
      "vas.study-reader.bookmarks.v1",
      JSON.stringify({ "/a.pdf": { items: [{ page: 3, label: "p3", at: 1 }], updatedAt: 1 } }),
    );
    ls.set("unrelated", "keep");
    const store = new StudyStateStore(path.join(dir, "s.json"));
    const r = await bootstrapStudyKv(apiFor(store));
    await flushStudyKv();
    expect(r.migrated).toBe(1);
    expect(store.getAll()["vas.study-reader.bookmarks.v1"]).toBeTruthy();
    expect(ls.has("vas.study-reader.bookmarks.v1")).toBe(false);
    expect(ls.get("unrelated")).toBe("keep");
    expect(readStudyBookmarks("/a.pdf")).toHaveLength(1);
  });

  it("主进程已有值优先于旧 localStorage；持久化失败 → onError", async () => {
    const store = new StudyStateStore(path.join(dir, "s.json"));
    store.set("vas.study-reader.k", "remote", 0);
    ls.set("vas.study-reader.k", "stale-local");
    const onError = vi.fn();
    await bootstrapStudyKv(apiFor(store), { onError });
    expect(studyKvGet("vas.study-reader.k")).toBe("remote");
    expect(ls.has("vas.study-reader.k")).toBe(false);

    configureStudyKv({
      persister: { set: async () => ({ ok: false as const, error: "disk full" }) },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    studyKvSet("vas.study-reader.k2", "v");
    await flushStudyKv();
    expect(onError).toHaveBeenCalledWith("研读数据保存失败，请检查磁盘空间");
    warn.mockRestore();
  });

  it("并发冲突：采用远端值并提示；删除键遮蔽旧值", async () => {
    const store = new StudyStateStore(path.join(dir, "s.json"));
    const onConflict = vi.fn();
    store.set("vas.study-reader.k", "v1", 0);
    await bootstrapStudyKv(apiFor(store), { onConflict });
    store.set("vas.study-reader.k", "from-other-window", 1); // 另一窗口写入
    studyKvSet("vas.study-reader.k", "mine");
    await flushStudyKv();
    expect(onConflict).toHaveBeenCalled();
    expect(studyKvGet("vas.study-reader.k")).toBe("from-other-window");

    studyKvRemove("vas.study-reader.k");
    await flushStudyKv();
    expect(studyKvGet("vas.study-reader.k")).toBeNull();
  });

  it("书签读写经 kv 往返", async () => {
    const store = new StudyStateStore(path.join(dir, "s.json"));
    await bootstrapStudyKv(apiFor(store));
    writeStudyBookmarks("/a.pdf", [{ page: 2, label: "L", at: 5 }]);
    await flushStudyKv();
    expect(readStudyBookmarks("/a.pdf")).toEqual([{ page: 2, label: "L", at: 5 }]);
  });
});
