import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, bench, describe } from "vitest";
import { saveArchive, loadArchive, listArchives } from "../../src/main/session-archive";
import { getWorkspaceStats, resetStatsCache } from "../../src/main/workspace-stats";
import type { ArchivedSession } from "../../src/shared/ipc";

/**
 * 微基准（主进程侧）：归档读写、统计走查。
 * 运行：npm run bench（不进常规 vitest run —— *.bench.ts 默认排除）。
 * 数字用途：Rust 决策门（>50ms 主线程阻塞）。
 */

/** 合成接近 targetBytes 的归档（item 数量按需填充）。 */
function synthesize(targetBytes: number): ArchivedSession {
  const itemText = "A".repeat(4096); // 4KB/条
  const base = sample("s-bench");
  base.items = [];
  let size = JSON.stringify(base).length;
  const per = JSON.stringify({ kind: "assistant", text: itemText, ts: 1 }).length;
  const n = Math.max(1, Math.floor((targetBytes - size) / per));
  for (let i = 0; i < n; i++) {
    base.items.push({ kind: i % 5 === 0 ? "user" : "assistant", text: itemText, ts: i + 1 });
  }
  size = JSON.stringify(base).length;
  // 兜底：仍不够就加一条大文本
  if (size < targetBytes - per) {
    base.items.push({ kind: "assistant", text: "B".repeat(Math.min(6 * 1024 * 1024, targetBytes - size - 64)), ts: n + 1 });
  }
  return base;
}

function sample(id: string): ArchivedSession {
  return {
    version: 1,
    meta: {
      sessionId: id,
      kernel: "llm",
      cwd: "/tmp/proj",
      title: "bench",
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

const MB = 1024 * 1024;
let userData = "";
let projRoots: string[] = [];

beforeAll(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-bench-arch-"));
  // 合成 20 项目 × 5 会话 × 10 回合 × 3 文件（4KB）的检查点树 ≈ 12MB / 3000 文件
  projRoots = [];
  for (let p = 0; p < 20; p++) {
    const root = path.join(userData, `proj-${p}`, ".vca", "checkpoints");
    for (let s = 0; s < 5; s++) {
      for (let t = 0; t < 10; t++) {
        const dir = path.join(root, `sess-${s}`, `turn-${t}`);
        fs.mkdirSync(dir, { recursive: true });
        for (let f = 0; f < 3; f++) fs.writeFileSync(path.join(dir, `f${f}.txt`), "C".repeat(4096));
      }
    }
    projRoots.push(path.join(userData, `proj-${p}`));
  }
});

afterAll(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

describe("归档读写（主进程同步路径）", () => {
  bench(
    "saveArchive 1MB（stringify+write+索引）",
    async () => {
      await saveArchive(userData, synthesize(1 * MB));
    },
    { time: 600 },
  );
  bench(
    "saveArchive 7.5MB",
    async () => {
      await saveArchive(userData, synthesize(7.5 * MB));
    },
    { time: 600 },
  );
  bench(
    "loadArchive 7.5MB（read+JSON.parse）",
    async () => {
      await loadArchive(userData, "s-bench");
    },
    { time: 600 },
  );
});

describe("工作区统计走查", () => {
  bench(
    "getWorkspaceStats 20 项目检查点树（≈12MB/3000 文件）",
    () => {
      resetStatsCache();
      getWorkspaceStats(userData, projRoots.map((p) => ({ path: p })));
    },
    { time: 800 },
  );
  bench(
    "listArchives（索引路径，≤200 条）",
    () => {
      listArchives(userData);
    },
    { time: 400 },
  );
});
