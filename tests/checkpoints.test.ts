// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  beginTurn,
  listCheckpoints,
  notePlan,
  noteWrite,
  resetForTest,
  rewind,
  MAX_FILES_PER_TURN,
  MAX_FILE_BYTES,
  MAX_TURNS,
} from "../src/main/checkpoints";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import type { AgentEvent } from "../src/shared/protocol";
import { fixtureAcpStart } from "./acp-fixture";

const tmpDirs: string[] = [];
function mkProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-ckpt-"));
  tmpDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

beforeEach(() => {
  resetForTest();
});

describe("checkpoints 模块（写前快照 / 回滚）", () => {
  it("存在文件 → snapshot；新建文件 → created；超大文件 → touched", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "a.ts"), "old-a");
    const big = path.join(cwd, "big.bin");
    fs.writeFileSync(big, "x".repeat(MAX_FILE_BYTES + 1));

    beginTurn("sess-1", cwd, 1);
    noteWrite("sess-1", cwd, "a.ts");
    noteWrite("sess-1", cwd, "new.ts");
    noteWrite("sess-1", cwd, "big.bin");

    const turns = listCheckpoints("sess-1", cwd);
    expect(turns).toHaveLength(1);
    const kinds = Object.fromEntries(turns[0].files.map((f) => [f.path, f.kind]));
    expect(kinds["a.ts"]).toBe("snapshot");
    expect(kinds["new.ts"]).toBe("created");
    expect(kinds["big.bin"]).toBe("touched");

    // 快照保留写前内容
    expect(fs.readFileSync(path.join(cwd, ".vca/checkpoints/sess-1/1/a.ts"), "utf8")).toBe("old-a");
  });

  it("同回合重复写同一文件只保留首次（写前）快照", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "a.ts"), "v1");
    beginTurn("sess-2", cwd, 1);
    noteWrite("sess-2", cwd, "a.ts");
    fs.writeFileSync(path.join(cwd, "a.ts"), "v2");
    noteWrite("sess-2", cwd, "a.ts"); // 第二次写：不应覆盖快照
    expect(fs.readFileSync(path.join(cwd, ".vca/checkpoints/sess-2/1/a.ts"), "utf8")).toBe("v1");
  });

  it("回滚：恢复快照文件、删除新建文件、报告不可恢复文件", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "a.ts"), "before");
    beginTurn("sess-3", cwd, 1);
    noteWrite("sess-3", cwd, "a.ts");
    noteWrite("sess-3", cwd, "made-up.ts");

    // 模拟内核写入
    fs.writeFileSync(path.join(cwd, "a.ts"), "after");
    fs.writeFileSync(path.join(cwd, "made-up.ts"), "new file");

    const r = rewind("sess-3", cwd, 1);
    expect(r.restored).toEqual(["a.ts"]);
    expect(r.deleted).toEqual(["made-up.ts"]);
    expect(r.unrestorable).toEqual([]);
    expect(fs.readFileSync(path.join(cwd, "a.ts"), "utf8")).toBe("before");
    expect(fs.existsSync(path.join(cwd, "made-up.ts"))).toBe(false);
    // 回滚后检查点清空（不可再次回滚）
    expect(listCheckpoints("sess-3", cwd)).toHaveLength(0);
    expect(() => rewind("sess-3", cwd, 1)).toThrow(/没有可回滚/);
  });

  it("多回合回滚：以最早受影响回合的记录为准", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "a.ts"), "v0");
    beginTurn("sess-4", cwd, 1);
    noteWrite("sess-4", cwd, "a.ts"); // 快照 v0
    fs.writeFileSync(path.join(cwd, "a.ts"), "v1");

    beginTurn("sess-4", cwd, 2);
    noteWrite("sess-4", cwd, "a.ts"); // 快照 v1
    fs.writeFileSync(path.join(cwd, "a.ts"), "v2");

    // 回滚到第 2 回合前 → 恢复 v1；回滚到第 1 回合前 → 恢复 v0
    const r2 = rewind("sess-4", cwd, 2);
    expect(r2.restored).toEqual(["a.ts"]);
    expect(fs.readFileSync(path.join(cwd, "a.ts"), "utf8")).toBe("v1");
    expect(listCheckpoints("sess-4", cwd).map((t) => t.turnNo)).toEqual([1]);

    const r1 = rewind("sess-4", cwd, 1);
    expect(r1.restored).toEqual(["a.ts"]);
    expect(fs.readFileSync(path.join(cwd, "a.ts"), "utf8")).toBe("v0");
  });

  it("单回合文件数超限 → 超出部分记 touched", () => {
    const cwd = mkProject();
    beginTurn("sess-5", cwd, 1);
    for (let i = 0; i < MAX_FILES_PER_TURN + 5; i++) {
      noteWrite("sess-5", cwd, `f${i}.ts`);
    }
    const turn = listCheckpoints("sess-5", cwd)[0];
    const touched = turn.files.filter((f) => f.kind === "touched");
    const snap = turn.files.filter((f) => f.kind === "created");
    expect(snap.length).toBeLessThanOrEqual(MAX_FILES_PER_TURN);
    expect(touched.length).toBe(5);
  });

  it("回合数超限 → 只保留最近 MAX_TURNS 个回合", () => {
    const cwd = mkProject();
    for (let t = 1; t <= MAX_TURNS + 3; t++) {
      beginTurn("sess-6", cwd, t);
      noteWrite("sess-6", cwd, `t${t}.ts`);
    }
    const turns = listCheckpoints("sess-6", cwd);
    expect(turns.length).toBeLessThanOrEqual(MAX_TURNS);
    expect(turns[0].turnNo).toBeGreaterThanOrEqual(4); // 最旧的被淘汰
  });

  it("越界路径不快照、不留空回合（fail-open，不抛错）", () => {
    const cwd = mkProject();
    beginTurn("sess-7", cwd, 1);
    expect(() => noteWrite("sess-7", cwd, "../outside.ts")).not.toThrow();
    expect(listCheckpoints("sess-7", cwd)).toHaveLength(0);
  });
});

describe("AcpKernelAdapter ↔ mock-agent（fs/write 触发写前快照，端到端）", () => {
  let adapter: AcpKernelAdapter;
  let cwd: string;
  const events: AgentEvent[] = [];

  beforeAll(async () => {
    cwd = mkProject();
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "demo.ts"), "const x = 1;\n");

    adapter = new AcpKernelAdapter("opencode");
    adapter.onEvent((e) => {
      events.push(e);
      if (e.type === "permission.requested") {
        void adapter.respondPermission(e.request.id, "allow_once");
      }
    });
    await adapter.start(fixtureAcpStart(cwd));
  }, 20_000);

  afterAll(async () => {
    await adapter?.dispose();
  });

  it("prompt 经壳写文件 → 快照记录写前内容；rewind 恢复", async () => {
    beginTurn(adapter.sessionId, cwd, 1);
    await adapter.prompt([{ type: "text", text: "改成 42" }]);

    // mock 经 fs/write_text_file 真实写入
    expect(fs.readFileSync(path.join(cwd, "src", "demo.ts"), "utf8")).toContain("42");

    const turns = listCheckpoints(adapter.sessionId, cwd);
    expect(turns.map((t) => t.turnNo)).toEqual([1]);
    const kinds = Object.fromEntries(turns[0].files.map((f) => [f.path, f.kind]));
    expect(kinds["src/demo.ts"]).toBe("snapshot");
    // ACP fs/write 无 toolCallId：恰有一个工具在跑时归因到它（mock 的 edit 工具）
    expect(turns[0].steps?.map((s) => s.id)).toContain("mock-tool-2");

    const r = rewind(adapter.sessionId, cwd, 1);
    expect(r.restored).toEqual(["src/demo.ts"]);
    expect(fs.readFileSync(path.join(cwd, "src", "demo.ts"), "utf8")).toBe("const x = 1;\n");
  }, 30_000);
});

// ---------- plan 级 checkpoint ----------

describe("plan 级 checkpoint", () => {
  beforeEach(() => {
    resetForTest();
  });

  it("回合离开思考阶段时登记计划，回滚时随之一并丢弃", () => {
    const cwd = mkProject();
    const f = path.join(cwd, "a.ts");
    fs.writeFileSync(f, "v1");
    beginTurn("s-plan", cwd, 1);
    noteWrite("s-plan", cwd, "a.ts");
    notePlan("s-plan", cwd, "先看 a.ts 的导出，再决定改哪里");
    fs.writeFileSync(f, "v2");

    const listed = listCheckpoints("s-plan", cwd);
    expect(listed[0].plan?.excerpt).toContain("a.ts 的导出");
    expect(listed[0].plan?.chars).toBeGreaterThan(0);

    const r = rewind("s-plan", cwd, 1);
    expect(fs.readFileSync(f, "utf8")).toBe("v1");
    // 带回内容而非只有回合号，UI 才能告知「退回了哪份判断」
    expect(r.plansDropped).toHaveLength(1);
    expect(r.plansDropped[0].turnNo).toBe(1);
    expect(r.plansDropped[0].excerpt).toContain("a.ts 的导出");
    expect(r.plansDropped[0].chars).toBeGreaterThan(0);
    // 回滚后计划不留档（不可二次回滚到更晚状态）
    expect(listCheckpoints("s-plan", cwd)).toEqual([]);
  });

  it("幂等：同一回合重复定稿只保留第一次", () => {
    const cwd = mkProject();
    const f = path.join(cwd, "a.ts");
    fs.writeFileSync(f, "v1");
    beginTurn("s-plan2", cwd, 1);
    noteWrite("s-plan2", cwd, "a.ts");
    notePlan("s-plan2", cwd, "第一版计划");
    notePlan("s-plan2", cwd, "第二版计划（重试，不应覆盖）");
    expect(listCheckpoints("s-plan2", cwd)[0].plan?.excerpt).toBe("第一版计划");
  });

  it("空计划不建回合记录（无思考段就没有可退回的东西）", () => {
    const cwd = mkProject();
    beginTurn("s-plan3", cwd, 1);
    notePlan("s-plan3", cwd, "   ");
    expect(listCheckpoints("s-plan3", cwd)).toEqual([]);
  });

  it("无 beginTurn 时不落计划（不知道属于哪一回合）", () => {
    const cwd = mkProject();
    notePlan("s-plan4", cwd, "计划");
    expect(listCheckpoints("s-plan4", cwd)).toEqual([]);
  });

  it("只有计划的回合也出现在回滚列表里（哪怕没写文件）", () => {
    const cwd = mkProject();
    beginTurn("s-plan5", cwd, 1);
    notePlan("s-plan5", cwd, "只想清楚了，决定不改代码");
    expect(listCheckpoints("s-plan5", cwd)[0].files).toEqual([]);
  });

  it("非法会话 id 一律忽略（fail-open）", () => {
    const cwd = mkProject();
    expect(() => notePlan("../escape", cwd, "x")).not.toThrow();
    expect(() => notePlan("", cwd, "x")).not.toThrow();
  });
});
