import type { ToolCallState } from "../shared/protocol";
import type { SessionState, WorkflowRunView } from "./store";
import { resolveWorkflowUserPrompt } from "./store";

export type TimelineEntry =
  | { type: "item"; key: string; item: SessionState["items"][number] }
  | { type: "tool"; key: string; tool: ToolCallState }
  | { type: "workflow-run"; key: string; run: WorkflowRunView };

type Timed = { ts: number; tie: number; entry: TimelineEntry };

/**
 * 把消息、工具卡片、工作流 Run 按时间合并为渲染时间线。
 * - 工具相对消息：startedAt 早于消息 ts 的插在前面（5ms 容差吸收乱序）
 * - Run 按 startedAt 插入；同刻时顺序：消息 → Run → 工具（问题在执行记录之上）
 * - 若 Run 有 prompt/problem 且会话里尚无对应 user 气泡，则补一条提问（兼容旧会话）
 */
export function buildTimeline(
  session: Pick<SessionState, "items" | "tools" | "toolOrder" | "workflow">,
  showThoughts: boolean,
): TimelineEntry[] {
  const items = showThoughts ? session.items : session.items.filter((i) => i.kind !== "thought");
  const base: Timed[] = [];
  let toolCursor = 0;
  let tie = 0;

  const push = (ts: number, entry: TimelineEntry): void => {
    base.push({ ts, tie: tie++, entry });
  };

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    while (toolCursor < session.toolOrder.length) {
      const tool = session.tools[session.toolOrder[toolCursor]];
      if (tool && tool.startedAt <= item.ts + 5) {
        push(tool.startedAt, { type: "tool", key: `t-${tool.id}`, tool });
        toolCursor++;
      } else break;
    }
    push(item.ts, { type: "item", key: `i-${i}-${item.ts}`, item });
  }
  for (; toolCursor < session.toolOrder.length; toolCursor++) {
    const tool = session.tools[session.toolOrder[toolCursor]];
    if (tool) push(tool.startedAt, { type: "tool", key: `t-${tool.id}`, tool });
  }

  const runs =
    session.workflow?.runOrder
      ?.map((id) => session.workflow.runs[id])
      .filter((r): r is WorkflowRunView => !!r) ?? [];
  for (const run of runs) {
    const startedAt = run.startedAt || 0;
    const q = resolveWorkflowUserPrompt(undefined, run.params);
    if (q) {
      const covered = items.some(
        (it) => it.kind === "user" && it.text.trim() === q && it.ts <= startedAt + 2000,
      );
      if (!covered) {
        const qTs = Math.max(0, startedAt - 1);
        push(qTs, {
          type: "item",
          key: `wf-q-${run.runId}`,
          item: { kind: "user", text: q, ts: qTs },
        });
      }
    }
    push(startedAt, {
      type: "workflow-run",
      key: `wf-${run.runId}`,
      run,
    });
  }

  base.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    const rank = (e: TimelineEntry): number =>
      e.type === "item" ? 0 : e.type === "workflow-run" ? 1 : 2;
    const dr = rank(a.entry) - rank(b.entry);
    if (dr !== 0) return dr;
    return a.tie - b.tie;
  });

  return base.map((x) => x.entry);
}
