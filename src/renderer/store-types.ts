/** 渲染端 store 共享类型与轻量工厂（无 zustand）。 */
import type {
  AgentEvent,
  KernelAvailability,
  KernelId,
  ModelInfo,
  PermissionRequest,
  PlanEntry,
  SessionSnapshot,
  ToolCallState,
  WorkflowGateRequest,
  WorkflowRunStatus,
  WorkflowStepStatus,
  TurnPhase,
  TurnTiming,
} from "../shared/protocol";
import type {
  ArchivedSessionSummary,
  AuditEntry,
  AutomationRuleView,
  AutomationRunRecord,
  AwfAuthResult,
  CheckpointTurnInfo,
  McpCatalogItem,
  McpImportSource,
  McpInjectResult,
  McpProbeResult,
  NoteInfo,
  PluginInfo,
  ProjectIssuesResult,
  SessionMeta,
  SkillListItem,
  SystemMetricsSnapshot,
  UsageLedgerEntry,
} from "../shared/ipc";
import type { DesktopBridge } from "../shared/bridge";
import type { CapabilityToolCatalogSnapshot } from "../shared/capability-tool-catalog";
import type { McpServer, Settings } from "../shared/settings";
import type { GitStatusSnapshot, PromptDispatchMode, WorkspaceUiState } from "../shared/shell";
import type { MorphCommand, MorphPatch, PolicyPatch, ShellMorphState, VasModule } from "../shared/shell-morph";
import type { WorkflowScope } from "../shared/workflow-scope";
import { computeAttention } from "../shared/shell";
import type { WorkflowCapabilityBinding, WorkflowModelRoute } from "../shared/workflow-settings";
import type { FreeFlowPreflightReport } from "../shared/workflow-free-flow-preflight";
import type { FreeFlowThrottleKind } from "../shared/workflow-free-flow-throttle";
import type { UpdateCheckResult } from "../shared/update-check";
import type { WorkflowPreflightReport } from "./workflow-preflight";
import type { WorkflowResumeSeed } from "../shared/workflow-breakpoint-resume";
import type { WorkflowDocSlot } from "../shared/workflow-attachments";
import type { WorkflowPatchLogEntry } from "../shared/workflow-supervisor-config";
import type { RouteSuggestion } from "../shared/route-suggest";
import type { ShellSurfaceRegion } from "./surface-region";
import type { BackgroundTaskItem } from "./store-session";

export type CapabilityBindResult =
  | { kind: "confirmed"; bindings: WorkflowCapabilityBinding[] }
  | { kind: "cancelled" }
  | { kind: "empty-routes" };

export type CapabilityBindPromptState = {
  capabilities: string[];
  routes: WorkflowModelRoute[];
  defaults: Record<string, string>;
  /**
   * 路由建议（建议态，不是自动）。
   * 没有本机 dogfood 数据就自动换模型是在赌用户信任，所以只给建议 + 理由。
   */
  suggestions: Record<string, RouteSuggestion>;
};


export type FreeFlowLaunchResult =
  | {
      kind: "confirmed";
      domainId: string;
      defaultRole: string;
      /** 勾选的推荐绑定 keys；null = 全选提案 */
      selectedCapKeys: string[] | null;
      classifier?: {
        enabled: boolean;
        model: string;
        fallbackKeywords?: boolean;
      };
    }
  | { kind: "cancelled" };

export type FreeFlowLaunchPromptState = {
  report: FreeFlowPreflightReport;
  openaiRoutes: WorkflowModelRoute[];
};

/** 自由流节流弹窗：turn.completed 启发式命中后挂起。 */
export type FreeFlowThrottlePromptState = {
  sessionId: string;
  kind: FreeFlowThrottleKind;
  excerpt: string;
  fingerprint: string;
  /** Host LLM 审核结果（可选） */
  reviewText?: string;
  reviewRoute?: string;
  reviewError?: string;
  reviewing?: boolean;
};

export interface SessionState {
  meta: SessionMeta;
  items: SessionSnapshot["items"];
  tools: Record<string, ToolCallState>;
  toolOrder: string[];
  plan: PlanEntry[];
  models: ModelInfo[];
  currentModel?: string;
  modes: { id: string; name?: string }[];
  currentMode?: string;
  busy: boolean;
  /** 回合是否进行中：回合外的迟到 chunk 一律丢弃 */
  turnActive: boolean;
  /** 回合阶段：deep 思考时显示分段耗时而非单一 spinner */
  phase?: TurnPhase;
  /** 本回合计时分段；缺省字段 = 该段尚未发生（不补 0） */
  timing?: Partial<TurnTiming>;
  /** 待处理权限请求队列（FIFO；内核可能连续发起多个授权） */
  permissions: PermissionRequest[];
  /**
   * 已自动放行的只读请求：实时响应档下自动放行不再逐条弹窗，
   * 但必须**可见可展开**——自动不等于不可见（本项目的隐私透明度定位）。
   * 环形缓冲，只保留最近若干条。
   */
  autoAllowed: PermissionRequest[];
  notices: { id: string; level: "info" | "warning" | "error"; message: string; code?: string; ts: number }[];
  closed: boolean;
  /** 工作流 Run 状态（仅工作流内核产生事件；其余内核恒为空态） */
  workflow: WorkflowState;
  /** 文件检查点（写前快照；回合结束后从主进程拉取，见 refreshCheckpoints） */
  checkpoints: CheckpointTurnInfo[];
  /** 上下文用量（内核 usage_update → 壳层指示） */
  usage?: { usedTokens: number; contextWindow?: number };
  /** 消息反馈（赞/踩），键为 items 下标；仅本地会话态 */
  messageFeedback?: Record<number, "up" | "down">;
}

/** 工作流步骤视图（由 dispatched/settled/run.updated 三类事件合并）。 */
export interface WorkflowStepView {
  stepId: string;
  stepType?: string;
  status: WorkflowStepStatus;
  dispatchId?: string;
  error?: string;
  /** 步骤产出文本（workflow.step.settled 携带；截断到 8000 字符） */
  output?: string;
  settledAt?: number;
  /** 拓扑依赖（run.started topology / run.updated / spec.patched） */
  deps?: string[];
  /** 子工作流引用（type=sub_workflow） */
  ref?: string;
  title?: string;
  role?: string;
  capability?: string;
  model?: string;
  /** 运行时物理路由（dispatch/settle 或拓扑快照） */
  modelRoute?: string;
  /** 本步要求去掉多模型署名 */
  unifyOutput?: boolean;
}

/** 工作流 Run 视图（时间线 + Shared Vision 黑板）。 */
export interface WorkflowRunView {
  runId: string;
  workflowName?: string;
  status: WorkflowRunStatus;
  maxConcurrency?: number;
  error?: string;
  /** stepId → 视图（合并 upsert） */
  steps: Record<string, WorkflowStepView>;
  /** 首次出现顺序（dispatch / run.updated 声明序） */
  order: string[];
  shared: Record<string, unknown>;
  sharedUpdates: number;
  startedAt: number;
  /** 启动参数（同参重跑 / 诊断报告用；由壳层在 start 成功后回写） */
  params?: Record<string, unknown>;
  /** 监督者动态改图日志 */
  patchLog?: WorkflowPatchLogEntry[];
  /** 分析类交付 Markdown：相对 cwd 路径（如 `.vca/notes/wf-….md`） */
  reportPath?: string;
  /** 启动时动态模式快照（常规 / 无种子）；设计器中途改不影响本 Run */
  dynamicMode?: "conventional" | "seedless";
}

export interface WorkflowState {
  runs: Record<string, WorkflowRunView>;
  runOrder: string[];
  /** 待决议门禁队列（FIFO，WorkflowGateModal 队首展示） */
  gates: WorkflowGateRequest[];
  capabilities?: { stepTypes: string[]; features?: string[] };
  /** runId → 启动参数（run.started 迟到时仍能钉到 Run 视图） */
  launchParams?: Record<string, Record<string, unknown>>;
}

export function emptyWorkflow(): WorkflowState {
  return { runs: {}, runOrder: [], gates: [] };
}

/**
 * 会话是否值得写入历史归档。
 * 纯对话：至少有一条用户消息；工作流：至少有过 Run / 门禁（无 user 气泡也会归档）。
 * 空会话（新建未用）关闭时直接丢弃，不占历史列表。
 */
export function sessionWorthArchiving(
  s: Pick<SessionState, "items" | "workflow" | "meta">,
): boolean {
  if (s.items.some((it) => it.kind === "user")) return true;
  const k = s.meta.kernel;
  if (k === "workflow") {
    return s.workflow.runOrder.length > 0 || s.workflow.gates.length > 0;
  }
  return false;
}

export interface AppNotice {
  id: string;
  level: "info" | "warning" | "error";
  message: string;
  ts: number;
}

/** 通知条自动淡出时长：按级别分级；日志永久保留在 TopBar 通知中心 */
export const NOTICE_TTL_MS: Record<AppNotice["level"], number> = {
  info: 6_000,
  warning: 9_000,
  error: 12_000,
};

/** 内置终端：每会话一个控制台（cwd 跟随 cd，行数封顶防膨胀）。 */
export interface TerminalLine {
  kind: "cmd" | "stdout" | "stderr" | "exit" | "error" | "cwd";
  text: string;
  ts: number;
}

export interface TerminalConsoleState {
  cwd: string;
  lines: TerminalLine[];
  running: boolean;
}

export type ConnectionState = "connecting" | "ready" | "no-bridge" | "bootstrap-failed";

/** 工作流主视图分页（单一工作室壳）。 */
export type WorkflowStudioPage = "studio" | "design" | "run" | "market" | "machine" | "collab";

/** 内核中心页签（多内核管理壳；非工作流工作室 tab）。 */
export type KernelHubPage =
  | "overview"
  | "install"
  | "providers"
  | "capabilities"
  | "comparison"
  | "ab"
  | "diagnostics";

/** 启动前校验弹窗暂存：armed=按名读盘；inline=用 yaml 再调 startWorkflow */
export type WorkflowPreflightPending = {
  workflowName: string;
  cwd: string;
  prompt?: string;
  params?: Record<string, unknown>;
  report: WorkflowPreflightReport;
  resumeMode: "armed" | "inline";
  yaml?: string;
  sessionId?: string;
};

/** 启动前问题/附件输入弹窗暂存（库/全局/executor 等路径共用） */
export type WorkflowProblemPromptPending = {
  workflowName: string;
  cwd: string;
  yaml?: string;
  params?: Record<string, unknown>;
  resume?: WorkflowResumeSeed;
  needsProblem: boolean;
  slots: WorkflowDocSlot[];
  /** 确认后无头启动（不切换活动会话） */
  headless?: boolean;
};

export function sessionAttention(s: SessionState): {
  needsAttention: boolean;
  kind: "permission" | "error" | "finished" | null;
} {
  return computeAttention({
    permissionCount: s.permissions.length,
    hasErrorNotice: s.notices.some((n) => n.level === "error"),
    hasFailedTool: s.toolOrder.some((id) => s.tools[id]?.status === "failed"),
  });
}

export type SessionPanelTab = "context" | "history" | "mcp" | "skills";
export type SessionCapKind = "mcp" | "skills";

export interface AppStore {
  bridge: DesktopBridge | null;
  connection: ConnectionState;
  bootstrapError?: string;
  appVersion: string;
  /** 最近一次桌面版本检查结果（启动静默检查与手动检查共享） */
  updateCheck: UpdateCheckResult | null;
  /** 最近一次检查更新完成时间戳（ms） */
  updateLastCheckedAt: number | null;
  /** 用户已在「关于」页看过的版本号（用于消除非强制更新红点） */
  updateSeenVersion: string | null;
  settings: Settings | null;
  kernels: KernelAvailability[];
  sessions: Record<string, SessionState>;
  sessionOrder: string[];
  activeSessionId: string | null;
  /** 应用级通知（会话创建失败等不属于单个会话的错误） */
  appNotices: AppNotice[];
  /** 通知中心日志（TopBar 铃铛）：最近 20 条含已读标记 */
  noticeLog: (AppNotice & { read: boolean })[];
  rawLogOpen: boolean;
  /** AWF 市场曾为独立主列；现并入工作流主视图（兼容测试种子字段） */
  marketOpen: boolean;
  /** AWF 平台登录态（所有 AWF 组件共享单一数据源） */
  awfAuth: AwfAuthResult | null;
  /** 打开市场页并强制展开登录区（节点注册遇无效令牌时） */
  awfMarketForceAuth: boolean;
  /** 打开市场社区页时高亮/选中的分享 id（状态栏动态点击） */
  marketFocusShareId: string | null;
  /** 武装 ASP 对话时预填对端社区 JID */
  aspChatPeerHint: string | null;
  /** 全局驾驶舱（侧栏「驾驶舱」开关，⌘D） */
  dashboardOpen: boolean;
  /** 内核中心（多内核管理壳；与驾驶舱/工作流互斥） */
  kernelHubOpen: boolean;
  /** 内核中心页签 */
  kernelHubPage: KernelHubPage;
  /** 「下一会话」草稿内核（Welcome / SessionStarter 共享；null = 跟随默认/活动会话） */
  draftKernel: KernelId | null;
  /** 「下一会话」草稿直连模型（providerId/modelId） */
  draftLlmModel: string;
  /** 工作流设置管理主视图（侧栏「工作流」：项目库 / 市场 / 节点配置 / 协作） */
  workflowOpen: boolean;
  /**
   * 兼容旗标：旧 overlay 设计窗。主路径已改为工作室「设计」页，保持字段以免测试/IPC 断裂，
   * 新代码不再将其设为 true。
   */
  workflowDesignerOpen: boolean;
  /** 左侧边栏卷起，以最大化右侧主内容 */
  sidebarCollapsed: boolean;
  /** 工作流工作室页签：库 / 设计 / 运行 / 市场 / 本机 / 协作 */
  workflowStudioPage: WorkflowStudioPage;
  /** 设计页 YAML/画布是否有未保存改动（供切页离开提示） */
  workflowDesignDirty: boolean;
  /** 设计页离开时保存/放弃钩子；由 WorkflowDesignControl 注册 */
  workflowDesignLeaveHandler: null | {
    save: () => Promise<boolean>;
    discard: () => void;
  };
  /** 节点配置（机器设置）是否有未保存草稿 */
  workflowMachineDirty: boolean;
  /** 节点配置离开时保存/放弃钩子；由 WorkflowSettingsSection 注册 */
  workflowMachineLeaveHandler: null | {
    save: () => Promise<boolean>;
    discard: () => void;
  };
  /** 工作流库（模板应用）变更计数：设计器列表监听刷新 */
  workflowLibraryTick: number;
  /** 本机能力→模型绑定变更计数：设计器重拉 settings 以刷新物理 PWF */
  workflowSettingsTick: number;
  /** 设计器子面板最大化：manual=手工设计；库面板据此可卷起 */
  workflowDesignFocus: null | "manual";
  capabilityBindPrompt: CapabilityBindPromptState | null;
  /** 自由流（workflow 内核新建会话）前置确认 */
  freeFlowLaunchPrompt: FreeFlowLaunchPromptState | null;
  /** 自由流节流：计划/阶段成果确认弹窗 */
  freeFlowThrottlePrompt: FreeFlowThrottlePromptState | null;
  /** 启动前校验（CWF→PWF）未通过的报告与暂存的启动参数；非空时弹窗引导修复 */
  workflowPreflight: WorkflowPreflightPending | null;
  /** 启动前需填写 $PROBLEM / 文档槽时暂存；非空则弹 WorkflowProblemPromptModal */
  workflowProblemPrompt: WorkflowProblemPromptPending | null;
  /** 设计器 deep-link：打开工作流主视图时自动载入该工作流（消费后清空） */
  workflowDesignTarget: string | null;
  /** 设计器 deep-link：载入后选中该步骤（消费后清空） */
  workflowDesignStepTarget: string | null;
  /** 设计器 deep-link：优先切换到概念/物理视图（消费后清空） */
  workflowDesignLayerTarget: "cdm" | "pdm" | null;
  /**
   * 设计器正在编辑的作用域：project 走 cwd/.vca/workflows，
   * global 走 userData/workflow-global。缺省 project（存量行为不变）。
   */
  workflowDesignScopeTarget: WorkflowScope;
  /** 设计器 deep-link：无磁盘文件时用内联 YAML 种子（消费后清空） */
  workflowDesignInlineYaml: string | null;
  /** 鸟瞰图 ↔ 执行解释的当前焦点步骤（点图滚动解释、点解释高亮图） */
  workflowStepFocus: {
    sessionId: string;
    runId: string;
    stepId: string | null;
    /** pinned：用户点选后停住；缺省或 auto：随当前 running 步骤移动 */
    follow?: "auto" | "pinned";
  } | null;
  setWorkflowStepFocus: (
    focus: {
      sessionId: string;
      runId: string;
      stepId: string | null;
      follow?: "auto" | "pinned";
    } | null,
  ) => void;
  /**
   * 用户选中某次 Run / 节点：写入焦点、打开右侧拓扑 dock，并让出互斥侧栏
   *（VAS Agent / 笔记 / 会话能力 / 结果），避免被 vasAgentOpen 等挡住。
   */
  focusWorkflowRun: (focus: {
    sessionId: string;
    runId: string;
    stepId?: string | null;
    follow?: "auto" | "pinned";
  }) => void;
  /** 状态栏任务列表：切到会话；有 runId 时打开拓扑详情 */
  revealBackgroundTask: (task: Pick<BackgroundTaskItem, "sessionId" | "runId">) => void;
  /** 驾驶舱数据：系统/内核进程指标（3s 轮询）与项目任务（bd） */
  systemMetrics: SystemMetricsSnapshot | null;
  projectIssues: ProjectIssuesResult | null;
  issuesLoading: boolean;
  settingsOpen: boolean;
  /** 四个壳级面板共用展示区域；切换入口时保留用户选择。 */
  surfaceRegion: ShellSurfaceRegion;
  setSurfaceRegion: (region: ShellSurfaceRegion) => void;
  creating: boolean;
  /** 文件面板（右侧）开关与定位目标（工具卡路径点击） */
  filePanelOpen: boolean;
  /** 内置终端面板 */
  terminalOpen: boolean;
  terminals: Record<string, TerminalConsoleState>;
  /** 窗口最大化状态（主进程推送，TopBar 图标切换） */
  windowMaximized: boolean;
  /** 全局命令面板（从 App 局部状态提升，侧栏搜索按钮与 ⌘K 共用） */
  paletteOpen: boolean;
  /**
   * 会话级用户提问历史（供 Composer ↑↓ 回溯）。
   * 与 items 并行：不依赖内核是否立刻回 user.message；换核/重启时随 id 迁移。
   */
  promptHistoryBySession: Record<string, string[]>;
  rememberSessionPrompt: (sessionId: string, text: string) => void;
  /** 输入框回填请求（编辑已发送消息 / 分支草稿；Composer 按 seq 消费） */
  composerPrefill: {
    text: string;
    attachments?: Array<{ path: string; content: string }>;
    seq: number;
  };
  /**
   * 武装工作流请求（再次提问 / 编辑后启动；Composer 按 seq 消费）。
   * paramsJson 为去掉 prompt 别名后的其余启动参数。
   */
  composerWorkflowArm: { workflowName: string; paramsJson: string; seq: number };
  /**
   * NL review 意图确认弹窗：用户选 kernel+model 后注入 tool-capable task。
   * null = 未挂起。
   */
  reviewTaskConfirm: { prompt: string; sessionId: string } | null;
  openReviewTaskConfirm: (args: { prompt: string; sessionId: string }) => void;
  closeReviewTaskConfirm: () => void;
  /** 确认后启动 seedless + params.reviewTask；成功关闭弹窗。 */
  confirmReviewTaskAndRun: (args: {
    kernel: KernelId | string;
    model?: string;
  }) => Promise<boolean>;
  /** 工作流选择器打开请求（递增计数器，Composer 监听后打开自身弹层） */
  workflowPickerRequest: number;
  /** 自动化中心（驾驶舱挂载时拉取） */
  automations: { rules: AutomationRuleView[]; history: AutomationRunRecord[] } | null;
  /** 用量账本（套餐与额度：驾驶舱面板挂载时拉取；context.usage 本地估算源） */
  usageLedger: UsageLedgerEntry[] | null;
  fileTarget: { sessionId: string; path: string; nonce: number } | null;
  /** MCP 导入来源（懒加载）与探测结果 */
  mcpSources: McpImportSource[] | null;
  mcpCatalog: McpCatalogItem[];
  /** 设计器「能力工具」目录快照（模型 / MCP / 技能 / 工具 / 通知） */
  capabilityToolCatalog: CapabilityToolCatalogSnapshot | null;
  capabilityToolCatalogLoading: boolean;
  mcpProbeResults: Record<string, McpProbeResult>;
  mcpBusy: boolean;
  /** Skills 列表（懒加载） */
  skillItems: SkillListItem[];
  skillsLoading: boolean;
  /** 插件列表（懒加载） */
  plugins: PluginInfo[];
  pluginsLoading: boolean;
  /** 插件目录（catalog）最近一次拉取结果 */
  pluginCatalog: import("../shared/plugin-catalog").PluginCatalog | null;
  pluginCatalogLoading: boolean;
  /** 历史会话归档（跨应用重启） */
  archives: ArchivedSessionSummary[];
  archivesLoading: boolean;
  /** 权限审计日志（设置页「安全与数据」） */
  auditEntries: AuditEntry[];
  /** 项目笔记面板（.vca/notes/，跨会话共享） */
  notesOpen: boolean;
  notesItems: NoteInfo[];
  /** 知识库侧栏 */
  knowledgeOpen: boolean;
  /**
   * 研读主区：无聊天会话时离开欢迎对话框，主栏显示研读阅读器（选文件/DOI 入队后置 true）。
   */
  studyHomeOpen: boolean;
  /** 当前研读阅读器上下文（路径 / job / 当前文件） */
  studyReader: import("../shared/study-reader").StudyReaderState;
  knowledgeDocs: import("../shared/knowledge").KnowledgeDocument[];
  /** 学习 Job 列表（资料入库 / 会话沉淀） */
  learningJobs: import("../shared/learning").LearningJob[];
  /** 待确认的学习草稿（教训 / 读后卡 / 综述 / 假设等） */
  lessonConfirm: {
    jobId: string;
    title: string;
    draft: string;
    kind?: string;
  } | null;
  /** 壳层 VAS Agent 侧栏 */
  vasAgentOpen: boolean;
  /** 打开侧栏时希望切入的模式（面板消费后可忽略） */
  vasAgentModeHint: "chat" | "bind" | "scan" | "tune" | "agents" | null;
  /** 会话级权限模式（内存态，default 不入表） */
  permissionModes: Record<string, "default" | "auto-accept" | "readonly">;
  /** 会话能力面板（右侧 Context/MCP/Skills 三 tab） */
  sessionPanelOpen: boolean;
  sessionPanelTab: SessionPanelTab;
  /** 会话结果面板（产出文件 / 预览地址 / 总结为 Skill） */
  resultPanelOpen: boolean;
  /** 会话右侧流程拓扑鸟瞰（有 Run 时默认打开；可手动关） */
  workflowTopologyOpen: boolean;
  /** Skill 蒸馏草稿（待编辑/保存；null = 尚未生成） */
  skillDraft: { name: string; content: string } | null;
  /** 会话启动时生效的能力快照（sessionId → JSON；用于「待重启生效」提示） */
  capsApplied: Record<string, string>;
  /** 会话形态（界面形态）：按 sessionId 附着；localStorage + ControlPlane 镜像 */
  sessionMorph: Record<string, ShellMorphState>;
  /** 待确认的对话形态 patch */
  pendingMorphPatch: MorphPatch | null;
  /** applyPatch 入队后待用户确认；确认/拒绝后再 ack（勿提前 ack） */
  pendingMorphCommandId: string | null;
  pendingPolicyPatch: PolicyPatch | null;
  /** setPolicy 入队后待用户确认；确认/拒绝后再 ack（勿提前 ack） */
  pendingPolicyCommandId: string | null;
  /** 退出应用确认（有进行中任务时由主进程 app:quit-request 触发） */
  quitConfirm: null | { labels: string[] };
  /** 正在终止任务并刷盘 */
  quitConfirmBusy: boolean;

  bootstrap: (bridge: DesktopBridge | null) => Promise<void>;
  handleEvent: (sessionId: string, event: AgentEvent) => void;
  /** 批量归约事件（合帧与流式防抖优化，单次 set 减少多余重绘） */
  handleEventsBatch: (events: { sessionId: string; event: AgentEvent }[]) => void;
  setActive: (sessionId: string | null) => void;
  createSession: (args: {
    kernel: KernelId;
    cwd: string;
    model?: string;
    parentSessionId?: string;
    role?: "root" | "subagent";
    /** 可选附带形态模板：记忆 templateId 并武装 executor，focus 保持 chat（不自动 Run） */
    templateId?: string;
    /** 来自研读助读：保留 studyReader 上下文并将该会话登记到研读会话列表 */
    studyAssist?: boolean;
    /** 可选自定义会话标题（如「研读 · paper.pdf」） */
    title?: string;
  }) => Promise<void>;
  /** 确保会话有 morph（从存储恢复或默认） */
  ensureSessionMorph: (sessionId: string, templateId?: string) => ShellMorphState;
  /** 武装模块并执行侧效（设计器/工作室/市场等） */
  armSessionModule: (
    sessionId: string,
    module: VasModule,
    opts?: { templateId?: string },
  ) => Promise<void>;
  /**
   * 还原为聊天或卸下指定模块。
   * 还原到 chat 时默认中止该会话活动中的 workflow Run（abortActiveRuns，默认 true）。
   */
  reduceSessionMorph: (
    sessionId: string,
    to?: "chat" | VasModule,
    opts?: { abortActiveRuns?: boolean },
  ) => void;
  setSessionMorphFocus: (sessionId: string, focus: VasModule) => void;
  /** 对话提出可审计 morph patch（需确认） */
  proposeMorphPatch: (
    sessionId: string,
    proposed: Pick<ShellMorphState, "modules" | "focus" | "templateId">,
    reason?: string,
  ) => void;
  resolveMorphPatch: (accept: boolean) => void;
  /** 对话提出可审计策略 patch（permissionMode 等，需确认） */
  proposePolicyPatch: (
    sessionId: string,
    proposed: PolicyPatch["proposed"],
    reason?: string,
  ) => void;
  resolvePolicyPatch: (accept: boolean) => void;
  /** 处理 ControlPlane 推送的形态命令 */
  applyMorphCommand: (cmd: MorphCommand) => void;
  closeSession: (sessionId: string, opts?: { force?: boolean }) => Promise<void>;
  restartSession: (
    sessionId: string,
    opts?: { kernel?: KernelId; fresh?: boolean; model?: string },
  ) => Promise<boolean>;
  sendText: (
    text: string,
    opts?: { skipReviewConfirm?: boolean },
  ) => Promise<boolean>;
  cancelActive: () => Promise<void>;
  /** 终止所有会话的进行中回合与工作流 Run（退出确认「终止并退出」） */
  stopAllLiveWork: () => Promise<void>;
  /** 主进程 app:quit-request 入口（无任务直接 flush+proceed；有任务弹确认） */
  handleAppQuitRequest: () => Promise<void>;
  /** 取消退出应用（关闭确认框并应答主进程） */
  cancelQuitConfirm: () => void;
  /** 终止任务、刷盘归档后允许退出 */
  confirmQuitAndExit: () => Promise<void>;
  respondPermission: (sessionId: string, requestId: string, optionId: string | null) => Promise<void>;
  /** Composer 内联授权条为默认决策面，PermissionModal 仅在点「查看详情」时展开 */
  permissionDetailOpen: boolean;
  setPermissionDetailOpen: (open: boolean) => void;
  /** 记入「自动放行」清单：自动不等于不可见，清单可展开逐条查看 */
  pushAutoAllowed: (sessionId: string, request: PermissionRequest) => void;
  /** 工作流门禁决议（乐观移除 + workflow/resolve_gate 透传；失败回滚队列） */
  resolveGate: (sessionId: string, gateId: string, decision: string) => Promise<void>;
  /** 拉取会话的文件检查点列表（回合结束后刷新） */
  refreshCheckpoints: (sessionId: string) => Promise<void>;
  /** 回滚到第 turnNo 回合前：恢复快照文件 + 截断转写 + 全新重启内核会话 */
  rewindTo: (sessionId: string, turnNo: number) => Promise<void>;
  setModel: (modelId: string) => Promise<void>;
  setMode: (modeId: string) => Promise<void>;
  pickFolder: () => Promise<string | null>;
  newSessionQuick: () => Promise<void>;
  exportActiveSession: () => void;
  /** 导出会话为自包含 HTML（含主题变量快照 + KaTeX 渲染）。 */
  exportActiveSessionHtml: () => Promise<void>;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  refreshAwfAuth: () => Promise<AwfAuthResult | null>;
  submitAwfAuth: (args: {
    action: "login" | "register";
    email: string;
    password: string;
    displayName?: string;
  }) => Promise<AwfAuthResult>;
  logoutAwfAuth: () => Promise<void>;
  toggleRawLog: () => void;
  toggleMarket: () => void;
  /** 打开 AWF 市场「社区」页；可选定位到某条分享 */
  openMarketCommunity: (shareId?: string) => void;
  /** 武装 ASP 对话并可选预填社区对端 JID（需活动会话） */
  openAspCommunityChat: (peerJid?: string) => void;
  /** 驾驶舱 */
  toggleDashboard: () => void;
  /** 内核中心 */
  toggleKernelHub: (page?: KernelHubPage) => void;
  openKernelHub: (page?: KernelHubPage) => void;
  setKernelHubPage: (page: KernelHubPage) => void;
  /** 在设置弹层内打开工作流中心（保留设置左栏；默认由 UI 折叠侧栏） */
  openSettingsWorkflowCenter: () => void;
  /** 在设置弹层内打开内核中心（保留设置左栏，不改折叠态） */
  openSettingsKernelCenter: (page?: KernelHubPage) => void;
  /** 退出设置内嵌中心，回到设置「中心」区；不关闭 Settings */
  setDraftKernel: (kernel: KernelId | null) => void;
  setDraftLlmModel: (model: string) => void;
  toggleWorkflow: () => void;
  /** 打开独立设计窗口；可 deep-link 到工作流/步骤。不打开设置管理页。 */
  openWorkflowDesigner: (opts?: {
    name?: string | null;
    stepId?: string | null;
    layer?: "cdm" | "pdm" | null;
    inlineYaml?: string | null;
    /** 编辑作用域；缺省 project（存量行为不变） */
    scope?: WorkflowScope;
  }) => void;
  closeWorkflowDesigner: () => void;
  toggleSidebarCollapsed: () => void;
  setWorkflowStudioPage: (page: WorkflowStudioPage) => void;
  setWorkflowDesignDirty: (dirty: boolean) => void;
  setWorkflowDesignLeaveHandler: (
    handler: null | { save: () => Promise<boolean>; discard: () => void },
  ) => void;
  setWorkflowMachineDirty: (dirty: boolean) => void;
  setWorkflowMachineLeaveHandler: (
    handler: null | { save: () => Promise<boolean>; discard: () => void },
  ) => void;
  /** 模板应用成功后递增，驱动设计器刷新 */
  bumpWorkflowLibrary: () => void;
  /** 能力绑定等机器设置变更后递增，驱动物理 PWF 重解析 */
  bumpWorkflowSettings: () => void;
  setWorkflowDesignFocus: (focus: null | "manual") => void;
  resolveCapabilityBind: (result: CapabilityBindResult) => void;
  /** 自由流启动确认 / 取消 */
  resolveFreeFlowLaunch: (result: FreeFlowLaunchResult) => void;
  /** 关闭自由流节流弹窗（跳过 / 同意继续） */
  dismissFreeFlowThrottle: () => void;
  /** 同意继续（不审核） */
  agreeFreeFlowThrottle: () => void;
  /** 先跑 Host LLM 审核 */
  runFreeFlowThrottleReview: () => Promise<void>;
  /** 审核后需要修改：写 notice 并关闭 */
  reviseFreeFlowThrottle: () => void;
  /** turn.completed 后尝试打开节流弹窗（测试可直接调用） */
  maybeOpenFreeFlowThrottle: (sessionId: string) => void;
  /** 弹窗内改领域/角色时重算 checklist 与推荐绑定 */
  refreshFreeFlowLaunchPrompt: (opts: {
    domainId: string;
    defaultRole: string;
  }) => Promise<void>;
  /** workflow 内核新建会话前五项闸门；取消返回 false */
  ensureFreeFlowLaunchReady: () => Promise<boolean>;
  /** 打开工作流节点配置（绑定/意图权威面）；可选关闭自由流弹窗不确认 */
  openWorkflowMachineSettings: () => void;
  /** 启动前确保 YAML 所需概念能力已有物理绑定；取消则返回 false */
  ensureWorkflowPhysicalBindings: (yaml: string) => Promise<boolean>;
  /**
   * 统一启动前闸门：CWF→PWF preflight，失败则写入 workflowPreflight；
   * 通过后再走 ensureWorkflowPhysicalBindings。所有 sessionWorkflowStart 入口应先调用。
   */
  assertWorkflowLaunchReady: (
    yaml: string,
    pending: Omit<WorkflowPreflightPending, "report">,
  ) => Promise<boolean>;
  /** 关闭启动前校验弹窗（放弃启动） */
  dismissWorkflowPreflight: () => void;
  /** 关闭启动前问题输入弹窗（放弃启动） */
  dismissWorkflowProblemPrompt: () => void;
  /** 问题输入确认后带着 prompt/params 继续 startArmedWorkflow */
  confirmWorkflowProblemPrompt: (
    problem: string,
    params?: Record<string, string>,
  ) => Promise<{ ok: boolean; runId?: string; sessionId?: string; error?: string; needsInput?: boolean }>;
  /** 以暂存参数重新跑启动前校验，通过则直接启动 */
  retryArmedWorkflow: () => void;
  /**
   * 导航到工作流设计器并打开未通过校验的工作流（修复/重新设计）。
   * @param stepId 可选：定位到问题步骤（弹窗问题行点击时传入）
   */
  openWorkflowPreflightTarget: (stepId?: string) => void;
  setWorkflowDesignTarget: (name: string | null) => void;
  setWorkflowDesignStepTarget: (stepId: string | null) => void;
  setWorkflowDesignLayerTarget: (layer: "cdm" | "pdm" | null) => void;
  setWorkflowDesignInlineYaml: (yaml: string | null) => void;
  /** 全局轻提示（顶栏通知条 + 通知中心） */
  notify: (level: AppNotice["level"], message: string) => void;
  refreshSystemMetrics: () => Promise<void>;
  refreshProjectIssues: () => Promise<void>;
  /** AI 巡检：编译全局快照 → 新建管理主理人会话并发送 */
  runStewardScan: () => Promise<void>;
  setPermissionMode: (sessionId: string, mode: "default" | "auto-accept" | "readonly") => Promise<void>;
  sendMessage: (
    text: string,
    attachments?: { path: string; content: string }[],
    opts?: { mode?: PromptDispatchMode; skipReviewConfirm?: boolean },
  ) => Promise<boolean>;
  spawnSubagent: (parentSessionId: string, kernel?: KernelId) => Promise<void>;
  detachSubagent: (sessionId: string) => Promise<void>;
  refreshGit: (sessionId?: string) => Promise<void>;
  setWorkspaceFileTab: (workspaceId: string, tab: "files" | "changes") => void;
  gitByCwd: Record<string, GitStatusSnapshot>;
  workspaceUi: Record<string, WorkspaceUiState>;
  startWorkflow: (args: {
    yaml?: string;
    workflowName?: string;
    params?: Record<string, unknown>;
    resume?: WorkflowResumeSeed;
  }) => Promise<{ ok: boolean; runId?: string; error?: string }>;
  /**
   * 武装发送：任意会话可触发。当前已是 workflow 核则直接 start；
   * 否则在同 cwd 复用/新建 workflow 会话后再 start。
   */
  startArmedWorkflow: (args: {
    workflowName: string;
    /**
     * 直接指定 YAML 正文并内联启动（全局工作流：定义不在 cwd 的 .vca/workflows，
     * 无法按名寻址）。给了 yaml 就不再读项目文件；不给则按 workflowName 读项目库。
     */
    yaml?: string;
    params?: Record<string, unknown>;
    /** 作曲器草稿，注入 params.prompt / problem（若未显式提供） */
    prompt?: string;
    cwd?: string;
    resume?: WorkflowResumeSeed;
    /**
     * 已通过问题/附件弹窗（或调用方已自收集）时跳过统一输入闸门。
     * 缺省 false：YAML 含 $PROBLEM 等且无 prompt 时写入 workflowProblemPrompt。
     */
    skipProblemGate?: boolean;
    /** 工作流定义所在库；用于 step pin 作用域解析（缺省 project）。 */
    scope?: "project" | "global";
    /**
     * 无头/后台：有活动会话时不切换焦点、不关遮罩；
     * 配合 handleEvent：非活动会话的 run.started 不自动打开拓扑。
     */
    headless?: boolean;
  }) => Promise<{
    ok: boolean;
    runId?: string;
    sessionId?: string;
    error?: string;
    /** true=已弹问题输入框、尚未真正启动（非失败） */
    needsInput?: boolean;
  }>;
  /** 启动全局库工作流（读取 userData/workflow-global 正文并内联运行）。 */
  startArmedGlobalWorkflow: (args: {
    name: string;
    params?: Record<string, unknown>;
    prompt?: string;
    cwd?: string;
    skipProblemGate?: boolean;
    headless?: boolean;
  }) => Promise<{
    ok: boolean;
    runId?: string;
    sessionId?: string;
    error?: string;
    needsInput?: boolean;
  }>;
  /**
   * 从自然语言任务生成概念 YAML 并启动 Run（自反馈动态图入口）。
   * 生成 YAML 默认带 vas-supervisor=on，运行期可改 pending 拓扑。
   */
  designAndRunWorkflow: (args: {
    prompt: string;
    cwd?: string;
    enableSupervisor?: boolean;
  }) => Promise<{ ok: boolean; runId?: string; sessionId?: string; error?: string }>;
  /**
   * 工作流交付「接下来可以问」：按能力→模型绑定启动单步跟进 Run（非裸 sessionPrompt）。
   */
  runWorkflowFollowUp: (
    sessionId: string,
    runId: string,
    question: string,
  ) => Promise<{ ok: boolean; runId?: string; sessionId?: string; error?: string; capability?: string }>;
  /** 中止工作流 Run（ACP workflow/abort） */
  abortWorkflow: (sessionId: string, runId: string) => Promise<{ ok: boolean; error?: string }>;
  /** 分析类工作流结束后写出 Markdown 报告（幂等） */
  maybeExportWorkflowReport: (sessionId: string, runId: string) => Promise<void>;
  compactContext: () => Promise<void>;
  /** AI 管家常驻巡检（定时触发 + 巡检历史 + 结论写 notes） */
  stewardHistory: { ts: number; summary: string; sessionId: string }[];
  startStewardTimer: () => void;
  stopStewardTimer: () => void;
  autoStewardScan: () => Promise<void>;
  /** 多内核并行对照 A/B——同 prompt 派发双内核 + 对照视图 */
  runAbComparison: (prompt: string, kernelA: KernelId, kernelB: KernelId) => Promise<void>;
  abComparison: { prompt: string; aSessionId: string; bSessionId: string; startedAt: number } | null;
  toggleAbView: () => void;
  abViewOpen: boolean;
  toggleSettings: () => void;
  /** 打开设置并切到指定分类（如 "providers"） */
  settingsRequestedSection?: string | null;
  openSettingsSection: (section: string) => void;
  clearSettingsRequestedSection: () => void;
  /** 检查 AWF 桌面端新版本（silent=true 时失败静默、仅新版本写状态并弹提示） */
  checkForUpdates: (opts?: { silent?: boolean }) => Promise<UpdateCheckResult | null>;
  /** 标记指定版本号已在「关于」页看过（消除非强制红点） */
  markUpdateSeen: (version: string) => void;
  toggleFilePanel: () => void;
  toggleTerminal: () => void;
  /** 会话能力面板：开合 + tab 切换 */
  toggleSessionPanel: () => void;
  setSessionPanelTab: (tab: SessionPanelTab) => void;
  /** 会话结果面板：开合 */
  toggleResultPanel: () => void;
  /** 会话右侧流程拓扑鸟瞰：开合 */
  toggleWorkflowTopology: () => void;
  /** 系统浏览器打开 URL（经主进程 scheme 白名单） */
  openUrl: (url: string) => void;
  /**
   * 生成 Skill 蒸馏草稿：会话活跃且空闲 → 发送蒸馏 prompt（面板在回合结束后
   * 从末条 assistant 消息提取）；会话已关闭/归档 → 本地兜底模板直接入草稿。
   * 返回值：sent=已发送待提取；local=已写入本地草稿；null=无活动会话/发送失败。
   */
  requestSkillDraft: (name: string) => Promise<"sent" | "local" | null>;
  setSkillDraft: (draft: { name: string; content: string } | null) => void;
  /** 保存 Skill 到项目级（.agents/skills）或全局级（~/.agents/skills） */
  saveSkill: (
    scope: "project" | "global",
    name: string,
    content: string,
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  /** 勾选本会话可用的 MCP / Skills（首次勾选时从「跟随全局」物化为显式名单） */
  toggleSessionMcp: (sessionId: string, name: string) => Promise<void>;
  toggleSessionSkill: (sessionId: string, id: string) => Promise<void>;
  /** 该维度回到「跟随全局」（删掉会话级白名单） */
  resetSessionCap: (sessionId: string, kind: SessionCapKind) => Promise<void>;
  /** 以当前选择重启内核，使 MCP / Skills 选择真正生效 */
  applySessionCaps: (sessionId: string) => Promise<void>;
  setPaletteOpen: (open: boolean) => void;
  refreshAutomations: () => Promise<void>;
  saveAutomation: (rule: unknown) => Promise<{ ok: boolean; error?: string }>;
  deleteAutomation: (ruleId: string) => Promise<void>;
  runAutomationNow: (
    ruleId: string,
    opts?: { fallbackOnFail?: boolean },
  ) => Promise<void>;
  automationWorkflows: (cwd: string) => Promise<string[]>;
  /** 用量账本（套餐与额度） */
  refreshUsageLedger: () => Promise<void>;
  /**
   * AI 工作计划编排（套餐与额度）：route 形如 "providerId/modelId"（来自 ModelRouteSelect），
   * 空串 = 按额度选最优套餐路由，再回落默认内核。内核按 settings.kernels[k].provider === providerId 解析。
   */
  runTimeMasterPlan: (args: { route: string }) => Promise<void>;
  /** 打开当前会话的工作流选择器（无活动会话时提示） */
  requestWorkflowPicker: () => void;
  /** 在活动会话控制台执行命令（无活动会话时用默认项目 cwd） */
  termExec: (command: string) => void;
  termKill: () => void;
  clearTerminal: () => void;
  /** 外部终端打开目录（默认活动会话 cwd / 最近项目） */
  openExternalTerminal: (cwd?: string) => void;
  /** 在系统文件浏览器中打开目录 */
  openInFileManager: (cwd: string) => void;
  /** 窗口最大化/还原切换（TopBar） */
  toggleWindowMaximize: () => void;
  /** 把文本回填到输入框（编辑已发送消息 / 分支草稿；seq 递增去重） */
  prefillComposer: (
    text: string,
    attachments?: Array<{ path: string; content: string }>,
  ) => void;
  /** 武装 Composer 工作流（再次提问；seq 递增去重） */
  armComposerWorkflow: (workflowName: string, params?: Record<string, unknown>) => void;
  /**
   * 工作流再次提问：必要时恢复/重启会话 → 回填问题 → 武装原工作流。
   * 提交后走 startArmedWorkflow，产生新 run（不改旧 run）。
   */
  prepareWorkflowReask: (args: {
    sessionId: string;
    prompt: string;
    runId?: string;
  }) => Promise<{ ok: boolean; error?: string; sessionId?: string }>;
  /** 从某条助手回复分支：同内核同目录新建会话，携带截至该回复的上下文草稿 */
  forkFromReply: (sessionId: string, itemIndex: number) => Promise<void>;
  /** 消息赞/踩：再点同一项则清除 */
  setMessageFeedback: (sessionId: string, itemIndex: number, value: "up" | "down") => void;
  /** 手动重命名会话（置 titlePinned，自动摘要不再覆盖） */
  renameSession: (sessionId: string, title: string) => void;
  /** 置顶/取消置顶会话（settings.pinnedSessions） */
  toggleSessionPin: (sessionId: string) => void;
  openFileAt: (sessionId: string, path: string) => void;
  /** 工作流产出内部预览（md/html/pdf/image） */
  outputPreview: import("../shared/output-preview").OutputPreviewState | null;
  openOutputPreview: (preview: import("../shared/output-preview").OutputPreviewState) => void;
  /** 从绝对路径读文件并打开内部预览 */
  openOutputPreviewPath: (filePath: string, title?: string) => Promise<void>;
  closeOutputPreview: () => void;
  dismissAppNotice: (id: string) => void;
  /** 通知中心：全部标记已读（打开面板时调用） */
  markAllNoticesRead: () => void;
  /** 通知中心：清空日志 */
  clearNoticeLog: () => void;
  /** 会话归档与恢复 */
  refreshArchives: () => Promise<void>;
  openArchive: (sessionId: string) => Promise<void>;
  deleteArchiveEntry: (sessionId: string) => Promise<void>;
  flushArchives: () => Promise<void>;
  /** 权限审计日志 */
  refreshAudit: () => Promise<void>;
  /** 项目笔记 */
  toggleNotes: () => void;
  refreshNotes: () => Promise<void>;
  readNote: (name: string) => Promise<string>;
  saveNote: (name: string, content: string) => Promise<{ ok: boolean; error?: string }>;
  removeNote: (name: string) => Promise<void>;
  /** 知识库 */
  toggleKnowledge: () => void;
  refreshKnowledge: () => Promise<void>;
  /** 学习 Job */
  refreshLearningJobs: () => Promise<void>;
  subscribeLearningJobs: () => () => void;
  enqueueLearningIngest: (args: {
    scope: "project" | "global";
    paths: string[];
  }) => Promise<{ ok: boolean; error?: string }>;
  enqueueLessonDistill: (args: {
    title?: string;
    excerpt?: string;
    draft?: string;
  }) => Promise<{ ok: boolean; error?: string; jobId?: string }>;
  enqueueStudyPaper: (args: {
    scope: "project" | "global";
    paths?: string[];
    identifier?: string;
    title?: string;
  }) => Promise<{ ok: boolean; error?: string; jobId?: string }>;
  enqueueSurveyDistill: (args: {
    documentIds: string[];
    title?: string;
  }) => Promise<{ ok: boolean; error?: string; jobId?: string }>;
  enqueueResearchDistill: (args: {
    kind: "distill-hypothesis" | "distill-experiment";
    title?: string;
    excerpt?: string;
    createBeadsIssue?: boolean;
  }) => Promise<{ ok: boolean; error?: string; jobId?: string }>;
  annotateKnowledgeDoc: (args: {
    scope: "project" | "global";
    docId: string;
    anchor: string;
    note: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  retryLearningJob: (id: string) => Promise<void>;
  cancelLearningJob: (id: string) => Promise<void>;
  setLessonConfirm: (value: AppStore["lessonConfirm"]) => void;
  /** 打开研读阅读器并写入上下文（欢迎席 / 知识库共用） */
  openStudyReader: (args: {
    paths?: string[];
    jobId?: string;
    identifier?: string;
  }) => void;
  setStudyReader: (patch: Partial<import("../shared/study-reader").StudyReaderState>) => void;
  closeStudyReader: () => void;
  /** 助读回答里的原文引用被点击：切回研读主形态并跳到该页/块（临时高亮，可用 Cmd/Ctrl+[ 返回） */
  requestStudyJump: (c: { page: number; blockId?: string }) => void;
  /** 从研读会话形态或常规模式一键切回研读主形态（保留 studyReader 与当前助读会话） */
  returnToStudyReader: () => void;
  /** 暂离研读切到常规模式（保留 studyReader 上下文以便随时通过顶栏返回研读） */
  leaveStudyToRegular: () => void;
  confirmLessonDraft: (args: {
    jobId: string;
    draft: string;
    title: string;
    createBeadsIssue?: boolean;
  }) => Promise<{ ok: boolean; error?: string; beadsCreateHint?: string }>;
  readKnowledgeDoc: (
    scope: import("../shared/knowledge").KnowledgeScope,
    id: string,
  ) => Promise<{
    title: string;
    body: string;
    tags: string[];
    document: import("../shared/knowledge").KnowledgeDocument;
  } | null>;
  upsertKnowledgeDoc: (args: {
    scope: import("../shared/knowledge").KnowledgeScope;
    title: string;
    body: string;
    tags?: string[];
    id?: string;
    enabled?: boolean;
    priority?: number;
    category?: string;
    domain?: string;
  }) => Promise<{
    ok: boolean;
    document?: import("../shared/knowledge").KnowledgeDocument;
    error?: string;
  }>;
  removeKnowledgeDoc: (
    scope: import("../shared/knowledge").KnowledgeScope,
    id: string,
  ) => Promise<void>;
  retrieveKnowledgePreview: (
    query: string,
    scope?: import("../shared/knowledge").KnowledgeScope | "all",
  ) => Promise<{
    context: string;
    embedding?: import("../shared/knowledge").KnowledgeEmbeddingStatus;
  }>;
  /** 壳层 VAS Agent */
  toggleVasAgent: () => void;
  openVasAgent: (mode?: "chat" | "bind" | "scan" | "tune" | "agents") => void;
  /** MCP 中心 */
  refreshMcpSources: () => Promise<void>;
  refreshMcpCatalog: () => Promise<void>;
  /** 设计器能力工具目录（主进程采集；渲染端只缓存快照） */
  refreshCapabilityToolCatalog: (args?: {
    cwd?: string;
    domains?: { id: string; title: string }[];
  }) => Promise<void>;
  importMcpServers: (servers: Record<string, McpServer>) => Promise<void>;
  upsertMcpServer: (name: string, server: McpServer) => void;
  removeMcpServer: (name: string) => void;
  toggleMcpServer: (name: string) => void;
  probeMcpServer: (name: string) => Promise<void>;
  injectMcp: () => Promise<McpInjectResult>;
  /** Skills 面板 */
  refreshSkills: (cwd?: string) => Promise<void>;
  toggleSkill: (id: string) => void;
  addSkillRoot: (root: string) => void;
  removeSkillRoot: (root: string) => void;
  /** 插件 */
  refreshPlugins: () => Promise<void>;
  togglePlugin: (name: string) => void;
  installPlugin: () => Promise<void>;
  installPluginFromZip: () => Promise<void>;
  refreshPluginCatalog: () => Promise<void>;
  installPluginFromCatalog: (name: string, version: string) => Promise<void>;
  uninstallPlugin: (name: string) => Promise<void>;
  addPluginSource: (root: string) => void;
  removePluginSource: (root: string) => void;
}
