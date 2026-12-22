import type { AgentEvent, KernelId, ToolKind } from "./protocol";

/** 工具输出进入时间线 / 广播前的上限（字节按 UTF-16 码元近似）。 */
export const TOOL_OUTPUT_MAX_CHARS = 64 * 1024;

/** 壳 / 内核能力旗标：UI 只展示 session.supports 的控件。 */
export interface KernelCaps {
  /** 运行中向当前 turn 插入（真 steer）；多数内核为 false，壳改为排队。 */
  steer: boolean;
  rewind: boolean;
  nativeTools: boolean;
  timelineFetch: boolean;
  /**
   * 内核有独立思考通道（会发 thought.chunk）。
   * false = 回合阶段在「思考」这一段不可区分，UI 需显式说明，
   * 不得把「没有 deliberating」当成「模型没思考」。
   */
  phaseAware: boolean;
}

export const DEFAULT_KERNEL_CAPS: KernelCaps = {
  steer: false,
  rewind: true,
  nativeTools: false,
  timelineFetch: true,
  phaseAware: false,
};

export function defaultKernelCaps(kernel?: KernelId): KernelCaps {
  // phaseAware：把内核 thinking 通道映射为 thought.chunk 的这几族有独立思考通道；
  // 其余（claude/codex/gemini/llm/mock）无独立通道，UI 需按「阶段不可区分」说明。
  const phaseAware =
    kernel === "kimi" || kernel === "opencode" || kernel === "dsh" || kernel === "pi" ||
    kernel === "qwen" || kernel === "agy" || kernel === "cursor" ||
    kernel === "workflow";
  return { ...DEFAULT_KERNEL_CAPS, phaseAware };
}

export type SessionRole = "root" | "subagent";

export type AttentionKind = "permission" | "error" | "finished";

export type PromptDispatchMode = "prompt" | "steer" | "queue";

/** 按规范化 cwd 派生 workspace id（同一目录共享 Files/Changes）。 */
export function workspaceIdFromCwd(cwd: string): string {
  const n = cwd.replace(/\\/g, "/").replace(/\/+$/, "") || cwd;
  return `ws:${n}`;
}

export function normalizeCwd(cwd: string): string {
  return cwd.replace(/\\/g, "/").replace(/\/+$/, "") || cwd;
}

const KIND_ALIASES: Record<string, ToolKind> = {
  read: "read",
  view: "read",
  cat: "read",
  edit: "edit",
  write: "edit",
  patch: "edit",
  strreplace: "edit",
  delete: "delete",
  move: "move",
  search: "search",
  grep: "search",
  glob: "search",
  execute: "execute",
  bash: "execute",
  shell: "execute",
  exec: "execute",
  terminal: "execute",
  command: "execute",
  think: "think",
  fetch: "fetch",
  web: "fetch",
  http: "fetch",
  other: "other",
};

/** 把各内核/别名收口到统一 ToolKind。 */
export function normalizeToolKind(kind: string | undefined): ToolKind {
  if (!kind) return "other";
  const key = kind.trim().toLowerCase().replace(/[\s_-]+/g, "");
  return KIND_ALIASES[key] ?? "other";
}

export interface SequencedAgentEvent {
  seq: number;
  epoch: number;
  event: AgentEvent;
}

export interface TimelinePage {
  epoch: number;
  fromSeq: number;
  toSeq: number;
  hasNewer: boolean;
  events: SequencedAgentEvent[];
}

export interface GitChangeFile {
  path: string;
  /** porcelain XY 状态，如 M / A / D / ?? */
  status: string;
  insertions?: number;
  deletions?: number;
}

export interface GitStatusSnapshot {
  cwd: string;
  ok: boolean;
  branch?: string;
  ahead?: number;
  behind?: number;
  dirty: boolean;
  files: GitChangeFile[];
  insertions: number;
  deletions: number;
  error?: string;
  sampledAt: number;
}

export interface WorkspaceUiState {
  fileTab: "files" | "changes";
  explorerExpanded: string[];
  composerDraft?: string;
}

export function emptyWorkspaceUi(): WorkspaceUiState {
  return { fileTab: "files", explorerExpanded: [] };
}

export function computeAttention(input: {
  permissionCount: number;
  hasErrorNotice: boolean;
  hasFailedTool: boolean;
}): { needsAttention: boolean; kind: AttentionKind | null } {
  if (input.permissionCount > 0) return { needsAttention: true, kind: "permission" };
  if (input.hasErrorNotice || input.hasFailedTool) return { needsAttention: true, kind: "error" };
  return { needsAttention: false, kind: null };
}

export function truncateToolText(text: string | undefined, max = TOOL_OUTPUT_MAX_CHARS): string | undefined {
  if (text === undefined) return undefined;
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]`;
}

/** 原地替换 tool 输出，供时间线投影与广播共用。 */
export function boundAgentEvent(event: AgentEvent): AgentEvent {
  if (event.type === "tool.started") {
    const rawOutput = truncateToolText(event.tool.rawOutput);
    const content = event.tool.content?.map((c) =>
      c.type === "text" ? { ...c, text: truncateToolText(c.text) ?? "" } : c,
    );
    return { ...event, tool: { ...event.tool, kind: normalizeToolKind(event.tool.kind), rawOutput, content } };
  }
  if (event.type === "tool.updated") {
    const patch = { ...event.patch };
    if (patch.kind) patch.kind = normalizeToolKind(patch.kind);
    if (typeof patch.rawOutput === "string") patch.rawOutput = truncateToolText(patch.rawOutput);
    if (patch.content) {
      patch.content = patch.content.map((c) =>
        c.type === "text" ? { ...c, text: truncateToolText(c.text) ?? "" } : c,
      );
    }
    return { ...event, patch };
  }
  return event;
}
