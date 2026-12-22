import type { SessionState } from "./store";

const LIVE_RUN = new Set(["pending", "running", "awaiting_gate", "awaiting_input"]);

/** 会话是否仍有进行中的对话回合、授权或工作流 Run。 */
export function sessionHasLiveWork(s: SessionState): boolean {
  if (s.busy || s.turnActive) return true;
  if (s.permissions.length > 0) return true;
  const wf = s.workflow;
  if (wf.gates.length > 0) return true;
  return wf.runOrder.some((id) => LIVE_RUN.has(wf.runs[id]?.status ?? ""));
}

/** 仍有进行中任务的会话（按 sessionOrder，缺省按 Object 顺序）。 */
export function listSessionsWithLiveWork(
  sessions: Record<string, SessionState>,
  order?: string[],
): SessionState[] {
  const ids = order?.length ? order : Object.keys(sessions);
  const out: SessionState[] = [];
  for (const id of ids) {
    const s = sessions[id];
    if (s && !s.closed && sessionHasLiveWork(s)) out.push(s);
  }
  return out;
}
