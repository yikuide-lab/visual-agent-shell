/**
 * 研读批注撤销栈（纯函数）。
 *
 * 批注全部落在 KB 文档正文里，因此以「正文快照」为单位撤销：
 * 每次已保存的变更记录 { before, after }；撤销时若当前正文与栈顶 after 不一致
 * （被其他窗口/来源改动），判定冲突，拒绝覆盖并清空该文档历史。
 * 对齐 NeoRead：最近 100 步、总量 16 MiB；失败或无实际变化的操作不入栈；历史仅存本次运行。
 */

export const STUDY_UNDO_MAX_ENTRIES = 100;
export const STUDY_UNDO_MAX_BYTES = 16 * 1024 * 1024;

export type StudyUndoEntry = {
  /** 变更前的完整正文 */
  before: string;
  /** 变更后的完整正文（用于冲突检测） */
  after: string;
};

export type StudyUndoStack = readonly StudyUndoEntry[];

export const EMPTY_STUDY_UNDO_STACK: StudyUndoStack = [];

function entryBytes(e: StudyUndoEntry): number {
  // JS 字符串按 UTF-16 估算
  return (e.before.length + e.after.length) * 2;
}

/** 入栈；before===after（无实际变化）忽略；超出条数/字节上限时丢弃最旧记录。 */
export function pushStudyUndo(
  stack: StudyUndoStack,
  entry: StudyUndoEntry,
  limits: { maxEntries?: number; maxBytes?: number } = {},
): StudyUndoStack {
  if (entry.before === entry.after) return stack;
  const maxEntries = limits.maxEntries ?? STUDY_UNDO_MAX_ENTRIES;
  const maxBytes = limits.maxBytes ?? STUDY_UNDO_MAX_BYTES;
  const next = [...stack, entry];
  let bytes = next.reduce((n, e) => n + entryBytes(e), 0);
  // 至少保留最新一条（即使它单条超限，也允许撤销一步）
  while (next.length > 1 && (next.length > maxEntries || bytes > maxBytes)) {
    const dropped = next.shift()!;
    bytes -= entryBytes(dropped);
  }
  return next;
}

export type StudyUndoPlan =
  | { kind: "empty" }
  | { kind: "conflict" }
  | { kind: "ok"; restoreBody: string; rest: StudyUndoStack };

/** 规划撤销：当前正文必须等于栈顶 after，否则冲突。 */
export function planStudyUndo(stack: StudyUndoStack, currentBody: string): StudyUndoPlan {
  const top = stack[stack.length - 1];
  if (!top) return { kind: "empty" };
  if (currentBody !== top.after) return { kind: "conflict" };
  return { kind: "ok", restoreBody: top.before, rest: stack.slice(0, -1) };
}

/** 是否应由阅读区接管 Cmd/Ctrl+Z（输入框/可编辑区域保留原生撤销；Shift+Z 为重做不处理）。 */
export function shouldHandleStudyUndoKey(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  targetTag?: string;
  targetEditable?: boolean;
}): boolean {
  if (e.isComposing) return false;
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return false;
  if (e.key.toLowerCase() !== "z") return false;
  const tag = (e.targetTag ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.targetEditable) return false;
  return true;
}
