// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 计划摘录提前结束时的归档缺陷回归。
 *
 * `advanceTurn` 对 turn.completed **不发阶段事件**，而 notePlan 只在阶段切换时调用，
 * 于是「思考 → 直接结束」的回合（模型想完没输出 / 撞 token 上限 / 被中止）
 * 计划会被整段丢掉 —— 而这恰恰是最需要留计划以便回滚的场景。
 *
 * 这里用假适配器驱动**真实的 SessionManager 事件回路**，锁住该路径必须落档。
 */

const emitted: { text: string }[] = [];
let fakeEmit: ((e: import("../src/shared/protocol").AgentEvent) => void) | null = null;

vi.mock("../src/main/kernels/registry", () => ({
  createAdapter: () => ({
    kernel: "llm",
    sessionId: "s-plan-b50c",
    start: async () => {},
    prompt: async () => {},
    cancel: async () => {},
    dispose: async () => {},
    rawLog: () => [],
    capabilities: () => ({ phaseAware: true }),
    onEvent: (listener: (e: import("../src/shared/protocol").AgentEvent) => void) => {
      fakeEmit = listener;
      return () => {
        fakeEmit = null;
      };
    },
  }),
}));

import { SessionManager } from "../src/main/session-manager";
import { beginTurn, listCheckpoints, resetForTest } from "../src/main/checkpoints";
import type { AgentEvent } from "../src/shared/protocol";

let cwd: string;
const tmp: string[] = [];

beforeEach(() => {
  emitted.length = 0;
  fakeEmit = null;
  resetForTest();
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vas-plan-b50c-"));
  tmp.push(cwd);
});

afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function emit(ev: AgentEvent): void {
  emitted.push(ev as { text?: string });
  fakeEmit?.(ev);
}

async function newSession(): Promise<string> {
  const mgr = new SessionManager(() => {});
  const created = await mgr.create({
    kernel: "llm",
    cwd,
    startOptions: { cwd, args: [], program: "node" },
  });
  return created.sessionId;
}

describe("计划落档：以 deliberating 结束的回合也必须留计划", () => {
  it("thought → turn.completed（无阶段切换）仍归档计划", async () => {
    const sid = await newSession();
    beginTurn(sid, cwd, 1);

    emit({ type: "turn.started" });
    emit({ type: "thought.chunk", text: "先看 a.ts 的导出，再决定改哪里" });
    // 注意：没有 assistant.chunk / tool.started / assistant.done —— 直接结束
    emit({ type: "turn.completed", usage: { inputTokens: 10, outputTokens: 0 } });

    const listed = listCheckpoints(sid, cwd);
    expect(listed).toHaveLength(1);
    expect(listed[0].plan?.excerpt).toContain("a.ts 的导出");
  }, 20_000);

  it("对照组：thought → assistant.chunk（正常路径）同样留计划", async () => {
    const sid = await newSession();
    beginTurn(sid, cwd, 1);

    emit({ type: "turn.started" });
    emit({ type: "thought.chunk", text: "先看 b.ts 再动手" });
    emit({ type: "assistant.chunk", text: "好的" });
    emit({ type: "turn.completed", usage: { inputTokens: 10, outputTokens: 5 } });

    const listed = listCheckpoints(sid, cwd);
    expect(listed[0].plan?.excerpt).toContain("b.ts");
  }, 20_000);

  it("全程无思考的回合不产生空计划（不写垃圾数据）", async () => {
    const sid = await newSession();
    beginTurn(sid, cwd, 1);

    emit({ type: "turn.started" });
    emit({ type: "assistant.chunk", text: "直接回答" });
    emit({ type: "turn.completed", usage: { inputTokens: 1, outputTokens: 1 } });

    // 无文件无计划的回合本就不该进列表；若因别的原因被列出，也绝不能带空 plan
    for (const entry of listCheckpoints(sid, cwd)) {
      expect(entry.plan).toBeUndefined();
    }
  }, 20_000);
});