import { describe, expect, it } from "vitest";
import { applyEvent, emptySession, emptyWorkflow, type SessionState } from "../src/renderer/store";
import { buildTimeline } from "../src/renderer/timeline";

function withRun(
  s: SessionState,
  runId: string,
  opts: { startedAt: number; prompt?: string; name?: string },
): SessionState {
  const wf = s.workflow ?? emptyWorkflow();
  return {
    ...s,
    workflow: {
      ...wf,
      runOrder: [...wf.runOrder, runId],
      runs: {
        ...wf.runs,
        [runId]: {
          runId,
          workflowName: opts.name ?? runId,
          status: "completed",
          steps: {},
          order: [],
          shared: {},
          sharedUpdates: 0,
          startedAt: opts.startedAt,
          ...(opts.prompt ? { params: { prompt: opts.prompt, problem: opts.prompt } } : {}),
        },
      },
    },
  };
}

describe("buildTimeline · 工作流时间序", () => {
  it("问题气泡在对应 Run 卡片之上", () => {
    let s = emptySession("s1");
    s = applyEvent(s, { type: "user.message", text: "分析茅台估值" });
    // 人为固定时间：提问 ts 已是 Date.now()；Run 稍晚
    const qTs = s.items[0]!.ts;
    s = withRun(s, "r1", { startedAt: qTs + 50, name: "financial" });

    const line = buildTimeline(s, true);
    const kinds = line.map((e) =>
      e.type === "item" ? e.item.kind : e.type === "workflow-run" ? "workflow-run" : e.type,
    );
    expect(kinds).toEqual(["user", "workflow-run"]);
    expect(line[0]).toMatchObject({ type: "item", item: { text: "分析茅台估值" } });
    expect(line[1]).toMatchObject({ type: "workflow-run", run: { runId: "r1" } });
  });

  it("多轮：Q1→Run1→Q2→Run2", () => {
    let s = emptySession("s1");
    s = {
      ...s,
      items: [
        { kind: "user", text: "问题一", ts: 100 },
        { kind: "user", text: "问题二", ts: 300 },
      ],
    };
    s = withRun(s, "r1", { startedAt: 150, name: "wf-a" });
    s = withRun(s, "r2", { startedAt: 350, name: "wf-b" });

    const kinds = buildTimeline(s, true).map((e) =>
      e.type === "item" ? `user:${e.item.text}` : e.type === "workflow-run" ? `run:${e.run.runId}` : e.type,
    );
    expect(kinds).toEqual(["user:问题一", "run:r1", "user:问题二", "run:r2"]);
  });

  it("旧会话仅有 params 时补提问气泡", () => {
    let s = emptySession("s1");
    s = withRun(s, "r9", { startedAt: 500, prompt: "仅参数里的问题" });
    const line = buildTimeline(s, true);
    expect(line).toHaveLength(2);
    expect(line[0]).toMatchObject({ type: "item", item: { kind: "user", text: "仅参数里的问题" } });
    expect(line[1]).toMatchObject({ type: "workflow-run", run: { runId: "r9" } });
  });
});
