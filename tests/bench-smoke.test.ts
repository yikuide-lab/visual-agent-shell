import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveArchive, loadArchive, deleteArchive } from "../src/main/session-archive";
import { listTrash } from "../src/main/trash";
import { slowOpStats, traceSync } from "../src/main/perf-trace";
import { writeWithinCwd } from "../src/main/kernels/acp/fs-guard";
import { beginTurn, listCheckpoints, noteWrite, resetForTest } from "../src/main/checkpoints";
import { rehydrateFromList } from "../src/renderer/store";
import type { AgentEvent } from "../src/shared/protocol";

/** 性能改动的行为回归 + bench 机制冒烟（阈值门在 docs，不在测试里）。 */

function archive(id: string, text: string) {
  return {
    version: 1 as const,
    meta: {
      sessionId: id,
      kernel: "llm" as const,
      cwd: "/tmp/proj",
      title: id,
      createdAt: 1,
      lastActiveAt: 1,
      running: false,
    },
    items: [{ kind: "user" as const, text, ts: 1 }],
    tools: {},
    toolOrder: [],
    plan: [],
    models: [],
    modes: [],
    currentMode: undefined,
    archivedAt: 0,
  };
}

describe("perf-trace 打点", () => {
  it("traceSync 超阈值计数（供 Rust 决策门收集运行时数据）", () => {
    const before = slowOpStats.count;
    traceSync("test.slow-op", () => {
      const t = Date.now() + 60;
      while (Date.now() < t) { /* 空转 60ms */ }
      return 1;
    });
    expect(slowOpStats.count).toBe(before + 1);
    expect(slowOpStats.last).toBe("test.slow-op");
    expect(slowOpStats.lastMs).toBeGreaterThan(50);
  });
});

describe("bench 机制冒烟（归档合成→落盘→读回）", () => {
  let userData: string;
  beforeEach(() => { userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-smoke-")); });
  afterEach(() => { fs.rmSync(userData, { recursive: true, force: true }); });

  it("7MB 量级一轮 save/load/delete（trash）可用", async () => {
    const big = archive("s-big", "D".repeat(7 * 1024 * 1024));
    expect(await saveArchive(userData, big)).toEqual({ ok: true });
    const back = await loadArchive(userData, "s-big");
    expect(back?.items[0]?.text).toHaveLength(7 * 1024 * 1024);
    expect(await saveArchive(userData, big)).toEqual({ ok: true }); // 覆盖写（tmp+rename 原子）
    expect(await loadArchive(userData, "s-big")).not.toBeNull();
    expect(deleteArchive(userData, "s-big")).toEqual({ ok: true });
    expect(listTrash(userData)).toHaveLength(1);
  });
});

describe("检查点：noteWrite 返回已校验路径 + manifest 防抖", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "vca-cp-"));
    resetForTest();
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    resetForTest();
    vi.useRealTimers();
  });

  it("noteWrite 返回绝对路径，writeWithinCwd 复用不再二次校验", () => {
    fs.writeFileSync(path.join(root, "a.txt"), "old");
    beginTurn("s-dedup", root, 1);
    const resolved = noteWrite("s-dedup", root, "a.txt");
    expect(resolved).toBe(path.resolve(root, "a.txt"));
    // resolved 直写成功（省一次 assertInsideCwd）
    writeWithinCwd("a.txt", root, "new content", resolved ?? undefined);
    expect(fs.readFileSync(path.join(root, "a.txt"), "utf8")).toBe("new content");
  });

  it("无 resolved 时 writeWithinCwd 仍然拒绝越界路径（安全边界不变）", () => {
    expect(() => writeWithinCwd("../evil.txt", root, "x")).toThrow(/会话目录之外/);
  });

  it("越界路径 noteWrite 返回 null，写仍被 fs-guard 拒绝", () => {
    beginTurn("s-guard", root, 1);
    expect(noteWrite("s-guard", root, "../evil.txt")).toBeNull();
    expect(() => writeWithinCwd("../evil.txt", root, "x")).toThrow(/会话目录之外/);
  });

  it("manifest 落盘 250ms 防抖：内存即时可见，磁盘延迟合并", () => {
    vi.useFakeTimers();
    fs.writeFileSync(path.join(root, "f1.txt"), "one");
    fs.writeFileSync(path.join(root, "f2.txt"), "two");
    beginTurn("s-debounce", root, 1);
    noteWrite("s-debounce", root, "f1.txt");
    noteWrite("s-debounce", root, "f2.txt");
    // 内存登记即时可见（列表/回滚不受防抖影响）
    expect(listCheckpoints("s-debounce", root)[0]?.files).toHaveLength(2);
    // 磁盘 manifest 尚未落（防抖窗口内）
    const manifestFile = path.join(root, ".vca", "checkpoints", "s-debounce", "manifest.json");
    expect(fs.existsSync(manifestFile)).toBe(false);
    vi.advanceTimersByTime(300);
    expect(fs.existsSync(manifestFile)).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as { turns: { files: Record<string, string> }[] };
    expect(Object.keys(onDisk.turns[0]?.files ?? {})).toHaveLength(2);
  });
});

describe("rehydrate 回放：连续 chunk 预合并（语义等价）", () => {
  it("合并后最终文本一致、条目数一致", () => {
    const events: AgentEvent[] = [
      { type: "user.message", text: "hi", ts: 1 },
      { type: "turn.started" },
      { type: "assistant.chunk", text: "a" },
      { type: "assistant.chunk", text: "b" },
      { type: "assistant.chunk", text: "c" },
      { type: "thought.chunk", text: "t1" },
      { type: "thought.chunk", text: "t2" },
      { type: "assistant.chunk", text: "d" },
      { type: "turn.completed" },
    ];
    const r = rehydrateFromList({}, [], null, [
      { sessionId: "s-r", events, kernel: "llm", cwd: "/tmp", title: "r", createdAt: 1, lastActiveAt: 2, running: false },
    ]);
    const s = r.sessions["s-r"];
    const texts = s.items.filter((i) => i.kind === "assistant").map((i) => i.text);
    expect(texts).toEqual(["abcd"]);
    const thoughts = s.items.filter((i) => i.kind === "thought").map((i) => i.text);
    expect(thoughts).toEqual(["t1t2"]);
    expect(s.items.map((i) => i.kind)).toEqual(["user", "thought", "assistant"]);
  });
});


describe("pruneWorkspace 异步化", () => {
  it("检查点超限时异步走查并删除（不阻塞主进程事件循环）", async () => {
    const { pruneWorkspace, resetStatsCache } = await import("../src/main/workspace-stats");
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), "vca-prune-ud-"));
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), "vca-prune-"));
    const cpDir = path.join(proj, ".vca", "checkpoints", "s1", "turn-1");
    fs.mkdirSync(cpDir, { recursive: true });
    fs.writeFileSync(path.join(cpDir, "f.txt"), "x".repeat(4096));
    resetStatsCache();
    const r = await pruneWorkspace(
      ud,
      {
        workspace: {
          maxArchives: 200,
          maxArchiveTotalMB: 500,
          maxCheckpointsPerSession: 50,
          maxCheckpointTotalMB: 0, // 直接调用不经 sanitize：0 = 任何检查点都超限
          autoPrune: true,
          trashRetentionDays: 30,
          remindIntervalHours: 24,
        },
      },
      [{ path: proj }],
    );
    expect(r.prunedCheckpoints).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(path.join(proj, ".vca", "checkpoints", "s1"))).toBe(false);
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(ud, { recursive: true, force: true });
  });
});
