/**
 * 统一内核协议 (Unified Kernel Protocol)
 *
 * 所有内核 (pi / dsh / Kimi CLI / OpenCode CLI /
 * workflow / llm / 用户自定义 ACP) 的能力都归一化到这套类型上。渲染端只认这套
 * 协议；每个 KernelAdapter 负责把内核各自的线协议 (ACP v1 JSON-RPC、
 * pi RPC JSONL) 双向映射过来。
 *
 * 工作流 ACP 扩展方法命名（见 docs/workflow-kernel-spec.md）：
 *   workflow/start | workflow/abort | workflow/resolve_gate | workflow/capabilities
 */

/** 内置内核 id（不含用户自定义）。 */
import type { WorkflowAgentEvent } from "./workflow-events";

/**
 * 工作流线协议类型（WorkflowRunStatus / WorkflowStepStatus / WorkflowStepInfo /
 * WorkflowGateRequest / WorkflowAgentEvent）由 resources/workflow-events.mjs 注册表生成
 * （src/shared/workflow-events.d.ts），此处再导出保持既有 import 路径不变。
 * 改动请改注册表后跑 npm run gen:workflow-events。
 */
export type {
  WorkflowRunStatus,
  WorkflowStepStatus,
  WorkflowStepInfo,
  WorkflowGateRequest,
} from "./workflow-events";

export type BuiltinKernelId =
  | "pi"
  | "dsh"
  | "kimi"
  | "opencode"
  | "workflow"
  | "llm"
  | "claude"
  | "codex"
  | "gemini"
  | "qwen"
  | "agy"
  | "cursor";

/** 内核 id：内置 ∪ `custom:<slug>`（设置里登记的 ACP 别名）。 */
export type KernelId = BuiltinKernelId | `custom:${string}`;

/** spawn 程序白名单字面量（与 launch-kernel.ts switch 一一对应）。 */
export type AllowedProgram =
  | "pi"
  | "dsh"
  | "kimi"
  | "opencode"
  | "node"
  | "claude"
  | "codex"
  | "gemini"
  | "qwen"
  | "agy"
  | "agy-acp"
  | "cursor-agent"
  | "agent";

export const ALLOWED_PROGRAMS: readonly AllowedProgram[] = [
  "pi",
  "dsh",
  "kimi",
  "opencode",
  "node",
  "claude",
  "codex",
  "gemini",
  "qwen",
  "agy",
  "agy-acp",
  "cursor-agent",
  "agent",
] as const;

export function isAllowedProgram(v: unknown): v is AllowedProgram {
  return typeof v === "string" && (ALLOWED_PROGRAMS as readonly string[]).includes(v);
}

export function isBuiltinKernelId(v: unknown): v is BuiltinKernelId {
  return (
    v === "pi" ||
    v === "dsh" ||
    v === "kimi" ||
    v === "opencode" ||
    v === "workflow" ||
    v === "llm" ||
    v === "claude" ||
    v === "codex" ||
    v === "gemini" ||
    v === "qwen" ||
    v === "agy" ||
    v === "cursor"
  );
}

/** 形如 custom:my-agent 的自定义内核 id。 */
export function isCustomKernelId(v: unknown): v is `custom:${string}` {
  return typeof v === "string" && /^custom:[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(v);
}

/** 统一内容块，对齐 ACP 的 ContentBlock 子集。 */
export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type StopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled"
  | "error"
  | "unknown";

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export type ToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "other";

export interface ToolLocation {
  path: string;
  line?: number;
}

export interface ToolCallState {
  id: string;
  title: string;
  kind: ToolKind;
  status: ToolStatus;
  locations?: ToolLocation[];
  /** 结构化展示用：编辑 diff 等 */
  content?: ToolContent[];
  rawInput?: unknown;
  rawOutput?: string;
  startedAt: number;
  updatedAt: number;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "diff"; path: string; oldText?: string; newText?: string }
  | { type: "image"; data: string; mimeType: string };

export interface PlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface PermissionRequest {
  /** 统一权限请求 id（由桌面侧生成或透传内核 id） */
  id: string;
  sessionId: string;
  toolCallId?: string;
  title: string;
  detail?: string;
  options: PermissionOption[];
  /** 内核侧原始负载，调试用 */
  raw?: unknown;
}

export interface ModelInfo {
  id: string;
  name?: string;
  /** 模型上下文窗口（token 数）；内核未提供时缺省 */
  contextWindow?: number;
}

export interface AgentModeInfo {
  id: string;
  name?: string;
}

/** 会话快照：渲染端以 append-only 事件流重建，快照仅作初始状态。 */
export interface ChatItem {
  kind: "user" | "assistant" | "thought";
  text: string;
  ts: number;
  streaming?: boolean;
}

export interface SessionSnapshot {
  sessionId: string;
  kernel: KernelId;
  cwd: string;
  items: ChatItem[];
  tools: Record<string, ToolCallState>;
  toolOrder: string[];
  plan: PlanEntry[];
  models: ModelInfo[];
  currentModel?: string;
  modes: AgentModeInfo[];
  currentMode?: string;
  busy: boolean;
  /** 待处理权限请求队列（FIFO） */
  permissions: PermissionRequest[];
}

/** 工作流 Run 状态（对齐 VAS 内嵌引擎 Coordinator）。
 * 注：定义已迁至生成的 workflow-events.d.ts，见文件头再导出。 */

/**
 * 回合阶段：模型分化为深度思考型 / 实时响应型后，「这一回合现在在干什么」
 * 必须成为协议一等信号，而不是只能从渲染端的思考块折叠态反推。
 *
 * - deliberating：模型在思考（深度思考型的成本主要落在这里）；
 * - answering：模型在输出正文；
 * - acting：模型在调工具（工具卡已出现、尚未回到正文）。
 *
 * 阶段可回退（工具后再思考、思考与正文交错都是正常形态），不是单调状态机。
 * 内核若没有独立思考通道（从不发 thought.chunk），自然停在 answering/acting，
 * 即「阶段不可区分」——UI 需按 KernelCaps.phaseAware 显式说明，不静默假装。
 */
export type TurnPhase = "deliberating" | "answering" | "acting";

/** effort 努力档位（五档；映射到内核的 reasoning/thought 档位）。 */
export type EffortLevel = "minimal" | "low" | "medium" | "high" | "max";

/** 回合计时分段（毫秒）。壳层自测，权威口径；缺省字段表示该段尚未发生。 */
export interface TurnTiming {
  /** 回合开始 → 首个 token（思考或正文） */
  ttftMs?: number;
  /** deliberating 段累计时长（多次进入思考则累加） */
  thinkingMs?: number;
  /** 回合总时长（turn.completed 时给终值） */
  totalMs?: number;
}

/** 推送给渲染端的统一事件流。 */
export type AgentEvent =
  | { type: "session.started"; sessionId: string; kernel: KernelId; cwd: string }
  | {
      type: "session.config";
      models?: ModelInfo[];
      currentModel?: string;
      modes?: AgentModeInfo[];
      currentMode?: string;
      kernelCaps?: import("./shell").KernelCaps;
    }
  | { type: "turn.started" }
  /** 回合阶段切换；首次进入某阶段时发，timing 为当时的分段快照 */
  | { type: "turn.phase"; phase: TurnPhase; timing: Partial<TurnTiming> }
  | { type: "user.message"; text: string }
  /** 用户提交 prompt（决策型拦截点：prompt.submit hook 可 deny/modify）。
   * 仅在配置了对应 hooks 时发出——渲染端按需消费（user.message 仍是回显主通道）。 */
  | { type: "prompt.submit"; text: string }
  /** 回合内步骤标记（信息型；适配器可发，壳层透传） */
  | { type: "turn.step"; name: string; detail?: string }
  | { type: "assistant.chunk"; text: string }
  | { type: "assistant.done"; text: string }
  | { type: "thought.chunk"; text: string }
  | { type: "tool.started"; tool: ToolCallState }
  /** 工具执行前检查（决策型拦截点，由壳层从 tool.started 派生；
   * 仅在配置了 tool.check hooks 时发出；deny 抑制 tool.started 广播） */
  | { type: "tool.check"; toolCallId: string; tool: string; title?: string }
  /** 工具结果暴露前（决策型拦截点，由壳层从携带结果的 tool.updated 派生；
   * 仅在配置了 tool.describe hooks 时发出；modify 可改写展示标题/输出） */
  | { type: "tool.describe"; toolCallId: string; title?: string; output?: string }
  | { type: "tool.updated"; toolCallId: string; patch: Partial<ToolCallState> }
  | { type: "plan.updated"; entries: PlanEntry[] }
  | { type: "permission.requested"; request: PermissionRequest }
  | { type: "permission.resolved"; id: string; optionId: string | null }
  | { type: "turn.completed"; stopReason: StopReason; timing?: TurnTiming }
  /** 上下文用量（内核 usage_update → 壳层指示） */
  | { type: "context.usage"; usedTokens: number; contextWindow?: number }
  /** 回合预算超支：软截止触发，壳层已主动向内核 cancel。 */
  | { type: "turn.budget.exceeded"; turnMs: number; limitMs: number }
  /** 模型降级外显：因成本/预算上限换用更省模型。 */
  | { type: "model.downgraded"; from?: string; to: string; reason: string }
  /** effort 降级外显：因成本/预算上限降低努力档位。 */
  | { type: "effort.downgraded"; from: string; to: string; reason: string }
  | { type: "status"; busy: boolean }
  | { type: "session.closed"; reason?: string }
  /** —— 工作流扩展（workflow-kernel-spec）：类型由生成的 workflow-events.d.ts 提供
   *（含各内核共用的 notify 与 4.4 起纳入契约的 workflow.collab.peer.bound）—— */
  | WorkflowAgentEvent;

export type AgentEventListener = (event: AgentEvent) => void;

/** 适配器启动参数。 */
export interface SessionStartOptions {
  cwd: string;
  kernel: KernelId;
  /** 追加参数（设置中配置），如 ["--model", "xxx"] */
  args?: string[];
  env?: Record<string, string>;
  model?: string;
  mode?: string;
  /** 恢复已有会话（内核侧会话 id），不支持时忽略并通知 */
  resumeKernelSession?: string;
  /**
   * spawn 程序白名单字面量。由 registry 根据内置映射或 customKernels 填入；
   * launch-kernel 仅按此字面量 switch，不接受任意路径。
   */
  program?: AllowedProgram;
  /** CLI 无运行时模型表时，由 Host 注入的候选（claude 族 / provider.models） */
  catalogModels?: ModelInfo[];
  /** 会话权限模式（启动时注入；agy 只读会改 argv） */
  permissionMode?: "default" | "auto-accept" | "readonly";
}

/** ACP 工作流扩展方法名（内核须实现同名 JSON-RPC method）。 */
export const WORKFLOW_ACP_METHODS = {
  start: "workflow/start",
  abort: "workflow/abort",
  resolveGate: "workflow/resolve_gate",
  capabilities: "workflow/capabilities",
  patch: "workflow/patch",
} as const;

/**
 * 资源调用的反向 RPC（工作流内核 → Host）。内核只**转发**，不持有授权状态 ——
 * 判定唯一发生在主进程 `src/main/resource-invoke.ts`。
 */
export const RESOURCE_HOST_METHODS = {
  /** 按 selector 查候选资源。 */
  discover: "resource/discover",
  /** 调用一个已授权资源。 */
  invoke: "resource/invoke",
} as const;

/** 每个内核适配器必须实现的接口。 */
export interface KernelAdapter {
  readonly kernel: KernelId;
  readonly sessionId: string;
  start(opts: SessionStartOptions): Promise<void>;
  prompt(blocks: ContentBlock[]): Promise<void>;
  /** 向当前未结束的 turn 插入（内核声明 supportsSteer 时才实现）。 */
  steer?(blocks: ContentBlock[]): Promise<void>;
  /** 壳层探测：缺省按 defaultKernelCaps。 */
  capabilities?(): import("./shell").KernelCaps;
  cancel(): Promise<void>;
  setModel?(modelId: string): Promise<void>;
  setMode?(modeId: string): Promise<void>;
  /** 设置 effort 档位（内核支持时实现，如 ACP thought_level / claude --effort）。 */
  setEffort?(level: string): Promise<void>;
  /**
   * 套餐/模型目录变更后刷新适配器内目录并重发 session.config。
   * 不热换进程 Key/Base URL；换密钥仍需重启会话。
   */
  refreshProviderCatalog?(args: {
    catalogModels: ModelInfo[];
    /** llm：序列化后的 VAS_LLM_ROUTES JSON */
    routesJson?: string;
  }): void | Promise<void>;
  respondPermission?(requestId: string, optionId: string | null): Promise<void>;
  dispose(): Promise<void>;
  onEvent(listener: AgentEventListener): () => void;
  /** 最近一次内核进程的原始 stderr / 日志行（调试面板用） */
  rawLog(): string[];
  /** 内核子进程 pid（驾驶舱性能监控用；一次性进程仅在回合执行期间有值） */
  processPid?(): number | undefined;
  /** 内核侧会话 id（ACP session id 等），用于恢复；内核不支持时缺省 */
  kernelSessionId?(): string | undefined;
  /** 工作流内核可选：启动一次 Run（ACP `workflow/start`） */
  startWorkflow?(args: {
    yaml?: string;
    workflowName?: string;
    params?: Record<string, unknown>;
    resume?: import("./workflow-breakpoint-resume").WorkflowResumeSeed;
  }): Promise<{ runId: string }>;
  /** 工作流内核可选：解决 approval gate（ACP `workflow/resolve_gate`） */
  resolveGate?(args: {
    runId: string;
    gateId: string;
    decision: string;
    token?: string;
  }): Promise<void>;
  /** 工作流内核可选：中止 Run（ACP `workflow/abort`） */
  abortRun?(runId: string): Promise<void>;
}

/** 内核可用性描述（内核切换器展示）。 */
export interface KernelAvailability {
  kernel: KernelId;
  label: string;
  protocol: "acp" | "pi-rpc" | "builtin" | "workflow-acp" | "claude-stream" | "codex-json" | "gemini-cli";
  /** 二进制探测结果 */
  available: boolean;
  resolvedPath?: string;
  version?: string;
  /** 不可用时给用户的安装/配置提示 */
  hint?: string;
  /** 登录引导：终端命令/指引（createSession 认证失败时展示） */
  loginHint?: string;
  defaultCommand: string;
}
