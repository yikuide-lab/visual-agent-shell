/**
 * 助读侧栏多会话（纯函数）：
 *  - 同一文档可开多个助读会话，会话间问题/上下文/输出相互独立（每个都是独立内核会话）；
 *  - 最多 4 个助读会话同时运行；同一会话一次只处理一个问题（后到的由主进程排队）；
 *  - 退出后在途请求**不会自动重发**：未得到回答的最后一问显示「未完成」并可手动重试。
 */
import type { StudyReaderState } from "./study-reader";

export const STUDY_ASSIST_MAX_RUNNING = 4;

type SessionLike = { busy: boolean };

/** 当前正在运行的助读会话数（排除 exceptId）。 */
export function countRunningAssistSessions(
  sr: Pick<StudyReaderState, "assistSessionIds"> | null | undefined,
  sessions: Readonly<Record<string, SessionLike | undefined>>,
  exceptId?: string | null,
): number {
  let n = 0;
  for (const id of sr?.assistSessionIds ?? []) {
    if (id === exceptId) continue;
    if (sessions[id]?.busy) n += 1;
  }
  return n;
}

/**
 * 某助读会话现在能否发起新一轮：
 *  - 自己已在运行 → 允许（消息进主进程队列，同会话串行，不占新的并发名额）；
 *  - 否则其他会话运行数 < 上限。
 */
export function canStartAssistRun(
  sr: Pick<StudyReaderState, "assistSessionIds"> | null | undefined,
  sessions: Readonly<Record<string, SessionLike | undefined>>,
  sessionId: string,
  max = STUDY_ASSIST_MAX_RUNNING,
): boolean {
  if (sessions[sessionId]?.busy) return true;
  return countRunningAssistSessions(sr, sessions, sessionId) < max;
}

type ItemLike = { kind: "user" | "assistant" | "thought"; text: string };

/**
 * 最后一个未得到回答的问题：最后一条 user 之后没有非空 assistant 文本，且会话当前不在运行。
 * 用于重启后（在途请求已中断）提示「未完成，可重试」——绝不自动重发。
 */
export function lastUnansweredQuestion(session: { busy: boolean; items: readonly ItemLike[] }): string | null {
  if (session.busy) return null;
  const items = session.items;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i]!;
    if (it.kind === "assistant" && it.text.trim()) return null;
    if (it.kind === "user") {
      const q = it.text.trim();
      return q ? q : null;
    }
  }
  return null;
}

/** 新建助读会话标题：`研读 · 文档`，重名自动加 (2)(3)…。 */
export function nextStudyAssistTitle(docTitle: string, existingTitles: readonly string[]): string {
  const base = `研读 · ${docTitle.trim() || "文献"}`;
  const taken = new Set(existingTitles);
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const t = `${base} (${n})`;
    if (!taken.has(t)) return t;
  }
  return `${base} (${existingTitles.length + 1})`;
}

/** 选择助读使用的内核：优先用户默认且可用 → 第一个可用非 workflow → 任一可用 → 默认/llm。 */
export function pickStudyAssistKernel(
  defaultKernel: string | undefined,
  kernels: ReadonlyArray<{ kernel: string; available: boolean }>,
): string {
  const prefAvail =
    defaultKernel && defaultKernel !== "workflow"
      ? kernels.find((k) => k.kernel === defaultKernel && k.available)?.kernel
      : undefined;
  return (
    prefAvail ??
    kernels.find((k) => k.available && k.kernel !== "workflow")?.kernel ??
    kernels.find((k) => k.available)?.kernel ??
    defaultKernel ??
    "llm"
  );
}
