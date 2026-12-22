import type { SessionState } from "./store";
import { resolveWorkflowUserPrompt } from "./store";

/**
 * 收集本会话可回溯的用户提问（时间正序）。
 * - session.items 中的 user 气泡
 * - 发送成功但尚未回显的 localSent
 * - 工作流 Run 注入的 prompt/problem（仅 timeline 可见、未写入 items 时）
 */
export function collectSessionPromptHistory(
  session: Pick<SessionState, "items" | "workflow">,
  localSent: readonly string[] = [],
  stored: readonly string[] = [],
): string[] {
  const out: string[] = [];
  const push = (raw: string): void => {
    if (!raw.trim()) return;
    if (out[out.length - 1] === raw) return;
    out.push(raw);
  };
  // stored 与 items 同源时只取一边，避免 [一,二,三,一,二,三] 导致 ↑ 到顶又跳回
  if (stored.length > 0) {
    for (const p of stored) push(p);
  } else {
    for (const it of session.items) {
      if (it.kind === "user") push(it.text);
    }
  }
  for (const p of localSent) push(p);
  const order = session.workflow?.runOrder ?? [];
  for (const id of order) {
    const run = session.workflow?.runs?.[id];
    if (!run) continue;
    const q = resolveWorkflowUserPrompt(undefined, run.params);
    if (q && !out.some((t) => t.trim() === q.trim())) push(q);
  }
  return out;
}
