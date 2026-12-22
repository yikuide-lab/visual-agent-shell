import type {
  AgentEvent,
  ChatItem,
  ContentBlock,
  KernelAvailability,
  KernelId,
  ModelInfo,
  PlanEntry,
  ToolCallState,
} from "./protocol";
import type {
  GitStatusSnapshot,
  KernelCaps,
  PromptDispatchMode,
  SessionRole,
  TimelinePage,
} from "./shell";
import type { HookConfig, KernelSettings, McpServer, Settings } from "./settings";
import type { ShellMorphState } from "./shell-morph";
import type { PluginCommand } from "./plugin-commands";
import type {
  WorkspaceIssue,
  WorkspaceMergeResult,
  WorkspaceSessionInfo,
  WorkspaceStatus,
} from "./workspace";

/** 渲染端 → 主进程 的全部 RPC 通道。 */
export const IPC = {
  /** 元信息 */
  appInfo: "app:info",
  settingsGet: "settings:get",
  resourceGrantLayers: "resource:grant-layers",
  resourceGrantEnsure: "resource:grant-ensure",
  settingsSet: "settings:set",
  kernelList: "kernel:list",

  /** 会话生命周期 */
  sessionCreate: "session:create",
  sessionClose: "session:close",
  sessionList: "session:list",

  /** 会话归档（跨应用重启恢复） */
  sessionArchive: "session:archive",
  sessionArchives: "session:archives",
  sessionArchiveLoad: "session:archive-load",
  sessionArchiveDelete: "session:archive-delete",
  /** 退出前渲染端刷盘归档（main → renderer 事件 / renderer → main 应答） */
  appFlushSessions: "app:flush-sessions",
  appFlushDone: "app:flush-done",
  /**
   * 优雅退出：main → renderer 询问是否可退出（有进行中任务时弹确认）；
   * renderer → main 应答 proceed / cancel。
   */
  appQuitRequest: "app:quit-request",
  appQuitDecision: "app:quit-decision",

  /** 会话交互 */
  sessionPrompt: "session:prompt",
  sessionTimelineFetch: "session:timeline-fetch",
  sessionDetach: "session:detach",
  gitStatus: "git:status",
  gitDiff: "git:diff",
  gitRevertFile: "git:revert-file",
  sessionCancel: "session:cancel",
  sessionSetModel: "session:set-model",
  sessionSetMode: "session:set-mode",
  sessionSetEffort: "session:set-effort",
  /** 手动重命名会话标题（同步主进程 meta，供窗口重载 / session:list） */
  sessionRename: "session:rename",
  sessionPermissionRespond: "session:permission-respond",
  /** 工作流门禁决议（workflow/resolve_gate 透传） */
  sessionResolveGate: "session:resolve-gate",
  sessionRawLog: "session:raw-log",

  /** 文件检查点（写前快照 / 回滚；主进程实现 src/main/checkpoints.ts） */
  sessionCheckpoints: "session:checkpoints",
  sessionRewind: "session:rewind",

  /** 会话级工作区后端 */
  workspaceStatus: "workspace:status",
  workspaceMerge: "workspace:merge",
  workspaceCommit: "workspace:commit",
  /** LayerFS：冲突列表 / 显式决议 / 发布到 LayerStack */
  workspaceConflicts: "workspace:conflicts",
  workspaceResolveConflict: "workspace:resolve-conflict",
  workspacePublish: "workspace:publish",
  /** 已登记隔离工作区：列表 / 清理（仅无改动） */
  workspaceList: "workspace:list",
  workspaceRemove: "workspace:remove",
  /** LayerFS 只读可视化（query 输出为 preview 文本，原样透传） */
  layerfsStatus: "layerfs:status",
  layerfsBranches: "layerfs:list-branches",
  layerfsCommits: "layerfs:list-commits",

  /** 文件面板（根目录由主进程按 sessionId 派生，渲染端不可指定任意 root） */
  fsList: "fs:list",
  fsReadFile: "fs:read-file",

  /** MCP 连接中心 */
  mcpDiscover: "mcp:discover",
  mcpCatalog: "mcp:catalog",
  mcpProbe: "mcp:probe",
  /** 列出某个 MCP 服务器的 tools（设计器操作选择器） */
  mcpToolsList: "mcp:tools-list",
  mcpInject: "mcp:inject",
  /** 通知器测试发送（设置页） */
  notifierTest: "notifier:test",

  /** Skills */
  skillsList: "skills:list",
  /** 会话蒸馏为 Skill（写入 .agents/skills/<name>/SKILL.md） */
  skillsCreate: "skills:create",

  /** 插件 */
  pluginsList: "plugins:list",
  pluginsInstall: "plugins:install",
  pluginsInstallZip: "plugins:install-zip",
  pluginsCatalogFetch: "plugins:catalog-fetch",
  pluginsCatalogInstall: "plugins:catalog-install",
  pluginsUninstall: "plugins:uninstall",

  /** AWF 市场（主进程代理本地平台 API） */
  awfProxy: "awf:proxy",
  /** 能力市场提交前端点连通性探测 */
  awfProbeEndpoint: "awf:probe-endpoint",
  awfImportTemplate: "awf:import-template",
  /** 公开模板写入 userData/workflow-global（无项目目录时） */
  awfImportGlobal: "awf:import-global",
  /** AWF 账号：登录/注册/退出（自动写入 Bearer token，密码不落盘） */
  awfAuth: "awf:auth",
  /** VAS 本机注册为 AWF 桌面执行节点 */
  awfNode: "awf:node",
  /** VAS 配对为 AWF 团队离线 Agent 执行器 */
  awfVasAgent: "awf:vas-agent",
  /** VAS 资源发现策略（advertise / ACL；userData/vas-discovery.json） */
  vasDiscovery: "vas:discovery",
  /** AWF 平台远程试运行：createRun + 轮询终态 */
  awfRemoteRun: "awf:remote-run",

  /** 权限审计日志（本地 userData/audit-log.jsonl） */
  auditRecent: "audit:recent",

  /** 项目笔记（<cwd>/.vca/notes/*.md，跨会话共享） */
  notesList: "notes:list",
  notesRead: "notes:read",
  notesWrite: "notes:write",
  notesDelete: "notes:delete",

  /** 知识库（project=.vca/kb；global=userData/kb；见 docs/knowledge-base.md） */
  knowledgeList: "knowledge:list",
  knowledgeGet: "knowledge:get",
  knowledgeUpsert: "knowledge:upsert",
  knowledgeDelete: "knowledge:delete",
  knowledgeRetrieve: "knowledge:retrieve",
  knowledgeGetContext: "knowledge:get-context",
  /** 只读拉取团队知识包到 userData/kb-team（etag 缓存） */
  knowledgeTeamRefresh: "knowledge:team-refresh",
  /** 导出 vas.knowledge-pack.v1（默认研读相关文档） */
  knowledgeExportPack: "knowledge:export-pack",
  /** 导出并发布到 AWF knowledge-packs */
  knowledgePublishAwf: "knowledge:publish-awf",
  /** 购买/授权后写入 teamPack 并刷新缓存 */
  knowledgeInstallAwfPack: "knowledge:install-awf-pack",
  /** 从 .vca/notes 一键导入 Markdown */
  knowledgeImportNotes: "knowledge:import-notes",
  /** 只读图谱快照（侧栏邻接可视化） */
  knowledgeGraph: "knowledge:graph",
  /** 图谱编辑（实体/边 upsert/delete；team/remote 拒绝） */
  knowledgeGraphWrite: "knowledge:graph-write",
  /** 本地 embedding 推荐目录 + 安装状态 */
  knowledgeEmbeddingModelList: "knowledge:embedding-model-list",
  /** 开始下载推荐模型（返回 jobId；进度见 embeddingModelProgress） */
  knowledgeEmbeddingModelDownload: "knowledge:embedding-model-download",
  /** 取消下载 */
  knowledgeEmbeddingModelCancel: "knowledge:embedding-model-cancel",
  /** 可用性探针（嵌入固定句） */
  knowledgeEmbeddingModelProbe: "knowledge:embedding-model-probe",
  /** 下载进度推送（主→渲染） */
  knowledgeEmbeddingModelProgress: "knowledge:embedding-model-progress",

  /** 学习 Job（资料入库 / 会话沉淀；见 docs/learning.md） */
  learningList: "learning:list",
  learningEnqueue: "learning:enqueue",
  learningPause: "learning:pause",
  learningRetry: "learning:retry",
  learningCancel: "learning:cancel",
  learningConfirm: "learning:confirm",
  /** 知识文档锚定批注 */
  learningAnnotate: "learning:annotate",
  /** 主→渲染：学习 Job 列表变更 */
  learningChanged: "learning:changed",

  /** 驾驶舱：系统/内核进程指标（3s 轮询）与项目任务（bd）查询 */
  systemMetrics: "system:metrics",
  projectIssues: "project:issues",
  /** 多项目任务（recentProjects 巡检） */
  projectIssuesBatch: "project:issues-batch",

  /** 壳层 VAS Agent（侧栏多轮，不进会话列表） */
  vasAgentChat: "vas-agent:chat",
  vasAgentReset: "vas-agent:reset",
  vasAgentHistory: "vas-agent:history",
  /** 全部历史线程（跨 mode + 子代理，供全局搜索） */
  vasAgentHistoryAll: "vas-agent:history-all",

  /** 会话级权限模式（三档；readonly 在主进程拦截壳层文件写入） */
  sessionPermissionMode: "session:permission-mode",
  /** 工作流启动（透传 adapter.startWorkflow → ACP workflow/start） */
  sessionWorkflowStart: "session:workflow-start",
  /** 工作流中止（透传 adapter.abortRun → ACP workflow/abort） */
  sessionWorkflowAbort: "session:workflow-abort",

  /** 自动化中心（定时工作流/prompt） */
  automationList: "automation:list",
  automationSave: "automation:save",
  automationDelete: "automation:delete",
  automationRunNow: "automation:run-now",
  automationWorkflows: "automation:workflows",

  /** 用量账本（时间大师：本地 token 估算源） */
  usageLedger: "usage:ledger",
  usageTurns: "usage:turns",
  dogfoodReport: "dogfood:report",
  dogfoodExport: "dogfood:export",

  /** 内置 MCP 能力（browser use / computer use）条目解析 */
  builtinMcp: "builtin:mcp",

  /** 内置工作流模板（list / apply 拷贝进 .vca/workflows） */
  workflowTemplatesList: "workflow:templates-list",
  workflowTemplateApply: "workflow:templates-apply",
  workflowTemplateSave: "workflow:templates-save",
  workflowTemplateDelete: "workflow:templates-delete",
  /** 工作流 YAML 读写/删除（限制在 cwd 的 .vca/workflows/ 下） */
  workflowFileRead: "workflow:file-read",
  workflowFileSave: "workflow:file-save",
  workflowFileDelete: "workflow:file-delete",
  /** 项目库工作流重命名（改文件名 + metadata.name，保留 uid） */
  workflowFileRename: "workflow:file-rename",
  /** 合并工作流列表（项目库 + 全局库，带来源标注） */
  workflowScopedList: "workflow:scoped-list",
  /** 全局库 YAML 读写/删除（限制在 userData/workflow-global/ 下） */
  workflowGlobalRead: "workflow:global-read",
  workflowGlobalSave: "workflow:global-save",
  workflowGlobalDelete: "workflow:global-delete",
  /** 全局库工作流重命名 */
  workflowGlobalRename: "workflow:global-rename",
  /** 把全局工作流复制进目标项目（global → <cwd>/.vca/workflows） */
  workflowGlobalCopyToProject: "workflow:global-copy-to-project",

  /** 机器级工作流设置（userData/workflow/settings.json） */
  workflowSettingsGet: "workflow:settings-get",
  workflowSettingsSet: "workflow:settings-set",
  workflowModelRoutes: "workflow:model-routes",
  /** JEV 难度分类（OpenAI 兼容小模型） */
  intentClassifyDifficulty: "intent:classify-difficulty",
  /** 自由流节流：关键节点 Host LLM 一次性审核（无工具） */
  freeFlowThrottleReview: "free-flow:throttle-review",
  /** AWF 领域目录本地缓存（userData/awf/domains-cache.json） */
  domainCatalogGet: "domain-catalog:get",
  /** 从 AWF 刷新领域目录；失败回落缓存/内置 */
  domainCatalogRefresh: "domain-catalog:refresh",
  /** 合并目录（领域+难度+角色） */
  workflowCatalogGet: "workflow-catalog:get",
  /** 从 AWF 刷新 catalog export */
  workflowCatalogRefresh: "workflow-catalog:refresh",
  /** 写入本机目录覆盖 */
  workflowCatalogLocalSet: "workflow-catalog:local-set",
  /** 读取本机目录覆盖（合并前） */
  workflowCatalogLocalGet: "workflow-catalog:local-get",
  /** 设计器「能力工具」目录：模型 / MCP / 技能 / 工具 / 通知（只读快照） */
  workflowCapabilityToolCatalog: "workflow:capability-tool-catalog",
  /** 本机步骤模型固定（step pin）读取/写入；不进入项目 YAML */
  workflowStepPinsGet: "workflow:step-pins-get",
  workflowStepPinsSet: "workflow:step-pins-set",
  workflowDesign: "workflow:design",
  /** 可选本机 OpenAI 兼容 HTTP 出口（默认关闭） */
  workflowOpenAiHttp: "workflow:openai-http",
  /** 协作 Loop：名册、邀请/踢人、LLM 规划、ASP/TLS 总线 */
  workflowCollab: "workflow:collab",
  /** VasTaskRef：issue ↔ loopId/runId 本机附着 */
  workflowTaskref: "workflow:taskref",
  /** Loop 摘要导出/导入 JSON（跨机器只读兜底） */
  workflowLoopSummaryExport: "workflow:loop-summary-export",
  workflowLoopSummaryImport: "workflow:loop-summary-import",
  workflowLoopSummaryGet: "workflow:loop-summary-get",

  /** 多形态 ControlPlane（武装/还原/形态自管理） */
  controlPlane: "control-plane",
  /** 主进程 → 渲染端：形态命令推送 */
  controlPlaneEvent: "control-plane:event",

  /** Provider 模型列表探活（GET /models） */
  providersDiscoverModels: "providers:discover-models",
  /** 探测本机 Magpie 网关（/api/hello + settings port） */
  providersMagpieProbe: "providers:magpie-probe",
  /** 从公开价表 URL 同步模型单价（不落盘；渲染端合并后 settingsSet） */
  providersSyncPricing: "providers:sync-pricing",

  /** 工作流 Run transcript（JSONL 尾部） */
  workflowTranscriptGet: "workflow:transcript-get",
  /** 按工作流聚合的 Run 用量（由 transcript 派生） */
  workflowUsageStats: "workflow:usage-stats",

  /** 工作区环形管理 */
  workspaceStats: "workspace:stats",
  workspacePrune: "workspace:prune",
  workspaceClear: "workspace:clear",

  /** 归档回收站（不自动删除，定期提示） */
  trashList: "trash:list",
  trashRestore: "trash:restore",
  trashPurge: "trash:purge",

  /** 工作目录 shell 入口（外部终端 + 内置控制台） */
  shellOpenExternal: "shell:open-external",
  shellOpenPath: "shell:open-path",
  /** 系统默认应用打开文件（工具卡片文件输出；仅已存在的常规文件） */
  shellOpenFile: "shell:open-file",
  /** 系统浏览器打开 URL（会话结果面板；仅 http/https/file scheme） */
  shellOpenUrl: "shell:open-url",
  shellExec: "shell:exec",
  shellKill: "shell:kill",
  shellEvent: "shell:event",

  /** 项目信息（git 分支等，纯 fs 解析不 exec） */
  projectGitInfo: "project:git-info",

  /** 主进程 → 渲染端事件 */
  agentEvent: "agent:event",
  /** 主进程 → 渲染端全局通知（如回收站定期提醒） */
  appNotice: "app:notice",
  /** 窗口状态推送（最大化/还原，TopBar） */
  windowEvent: "window:event",

  /** 窗口控制（最大化/还原切换） */
  windowToggleMaximize: "window:toggle-maximize",
  windowState: "window:state",

  /** 工作流产出导出：保存文本 / HTML→PDF / HTML→PNG / 读文件供内部预览 */
  exportSaveText: "export:save-text",
  exportHtmlToPdf: "export:html-to-pdf",
  exportHtmlToPng: "export:html-to-png",
  exportReadPreview: "export:read-preview",
  /** 研读：把批注写成真 PDF 批注的原文副本（pdf-lib） */
  studyExportAnnotatedPdf: "study:export-annotated-pdf",
  /** 研读本地状态（取代 localStorage）：全量读取 / 单键写（带修订号） */
  studyReadPdf: "study:read-pdf",
  studyStateGetAll: "study:state-get-all",
  studyStateSet: "study:state-set",
  studyTranslate: "study:translate",
  studySaveCrop: "study:save-crop",
  studyTranslateEvent: "study:translate-event",
  studyVisual: "study:visual",
} as const;

/** 保存对话框过滤器条目（与 Electron FileFilter 对齐）。 */
export type ExportSaveFilter = { name: string; extensions: string[] };

/** 研读读取 PDF 原始字节（不经 base64，容许更大文件）。 */
export type StudyReadPdfResult =
  | { ok: true; bytes: Uint8Array; size: number }
  | { ok: false; error: string };

/** 研读批注 PDF 导出结果：written=写入条数，skipped=无法定位而整条跳过的条数。 */
export type StudyAnnotatedPdfResult =
  | { ok: true; path: string; written: number; skipped: number; navWritten?: number }
  | { ok: false; canceled?: boolean; error?: string };

export type ExportSaveResult =
  | { ok: true; path: string }
  | { ok: false; canceled?: boolean; error?: string };

export type ExportPreviewReadResult =
  | {
      ok: true;
      kind: import("./output-preview").OutputPreviewKind;
      /** markdown / html 文本 */
      text?: string;
      /** pdf / image data URL */
      dataUrl?: string;
    }
  | { ok: false; error: string };

/** 可导入的 MCP 来源（发现结果）。 */
export interface McpImportSource {
  id: string;
  label: string;
  file: string;
  servers: Record<string, McpServer>;
}

export interface McpProbeResult {
  ok: boolean;
  detail: string;
  ms: number;
}

export interface McpInjectResult {
  written: string[];
  errors: string[];
}

/** 会话面板用：用户登记 + 插件聚合的 MCP 可见条目。 */
export interface McpCatalogItem {
  name: string;
  server: McpServer;
  origin: "settings" | "plugin";
  /** origin=plugin 时为 `plugin:<name>`（与 server.source 对齐） */
  pluginSource?: string;
}

export interface SkillListItem {
  /** skill 目录绝对路径（禁用键） */
  id: string;
  name: string;
  description?: string;
  root: string;
  source: "default" | "extra" | "project" | "plugin";
  enabled: boolean;
}

/** 已发现的插件（vca-plugin.json 静态资源包）。 */
export interface PluginInfo {
  name: string;
  version?: string;
  description?: string;
  author?: string;
  /**
   * Manifest schema 版本（缺省 1）。
   * 大于宿主支持版本时 sanitize 失败（安装/发现均拒绝）。
   */
  schemaVersion?: number;
  /** 插件安装目录绝对路径 */
  dir: string;
  enabled: boolean;
  /** 相对插件根的 skill 目录（含 SKILL.md） */
  skills: string[];
  mcpServers: Record<string, McpServer>;
  /**
   * v1 commands：元数据 + Composer slash（prompt / shell-ui）。
   * name 缺省由 title 派生；action 缺省 prompt；submit 缺省 false。
   */
  commands: PluginCommand[];
  /**
   * 可选静态 hooks（与壳 HookConfig 同构，经 sanitizeHooks / HOOK_PROGRAMS）。
   * 合并序：managed → plugin(启用、发现序) → user settings.hooks。
   */
  hooks: HookConfig[];
  /**
   * 可选完整性声明（文件树 SHA-256；安装时校验）。
   * 亦可由包内 sidecar `integrity.sha256` 提供。
   */
  integrity?: { sha256: string };
}

/** AWF 平台代理结果。 */
export interface AwfProxyResult {
  ok: boolean;
  status?: number;
  json?: unknown;
  error?: string;
}

/** 领域目录 IPC 结果（get / refresh）。 */
export interface DomainCatalogResult {
  ok: boolean;
  cache: import("./domain-catalog").DomainCatalogCache;
  /** awf=刚拉取；cache/builtin=本地回落；get 时为磁盘/种子来源 */
  source: "awf" | "cache" | "builtin" | "fixture";
  error?: string;
}

/** 三维目录 IPC 结果。 */
export interface WorkflowCatalogResult {
  ok: boolean;
  catalog: import("./workflow-catalog").WorkflowCatalogSnapshot;
  source: "awf" | "cache" | "builtin" | "fixture" | "merged";
  error?: string;
}

export interface WorkflowCatalogLocalResult {
  ok: boolean;
  local: import("./workflow-catalog").WorkflowCatalogLocal;
  error?: string;
}

/** AWF 账号登录结果（不含 token 明文；token 写入 settings.awf）。 */
export interface AwfAuthResult {
  ok: boolean;
  hasSession: boolean;
  userId?: number;
  email?: string;
  displayName?: string;
  tokenFingerprint?: string;
  error?: string;
}

export interface AwfEndpointProbeResult {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  error?: string;
}

export type AwfAuthAction = "login" | "register" | "logout" | "status";

export type AwfNodeAction = "status" | "start" | "stop";

export type AwfVasAgentAction = "status" | "pair" | "start" | "stop" | "logout";

export interface AwfVasAgentStatus {
  enabled: boolean;
  online: boolean;
  paired: boolean;
  agentId?: number;
  agentName?: string;
  agentRole?: string;
  model?: string;
  tokenFingerprint?: string;
  expiresAt?: string;
  lastHeartbeatAt?: string;
  lastTaskAt?: string;
  lastError?: string;
  needsRepairing?: boolean;
}

export type VasDiscoveryAction = "get" | "set" | "suggest";

export interface VasDiscoveryStatus {
  policy: import("./discovery-policy").DiscoveryPolicy;
  /** 本机稳定 node id（deviceId），便于填入对端白名单 */
  localPeerId: string;
  /** action=suggest 时附带 L0 提案（不落盘） */
  proposal?: import("./discovery-acl-suggest").DiscoveryAclProposal;
}

export interface AwfNodeStatus {
  enabled: boolean;
  online: boolean;
  name: string;
  capabilities: string[];
  concurrency: number;
  advertisePalette: boolean;
  /** 跨仓调度预留：仅透传，平台当前不消费 */
  scheduling?: import("./scheduling-policy").NodeSchedulingPolicy;
  executorId?: number;
  tokenFingerprint?: string;
  lastHeartbeatAt?: string;
  lastError?: string;
  lastTaskAt?: string;
  /** 用户 Bearer 缺失/失效，UI 应引导重新登录 */
  needsRelogin?: boolean;
}

/** AWF 平台远程试运行结果（createRun + 轮询）。 */
export interface AwfRemoteRunResult {
  ok: boolean;
  status?: string;
  runId?: number;
  runnerRunId?: string;
  resultText?: string;
  errorText?: string;
  gates?: ReadonlyArray<{ token: string; step_id?: string; resolved?: boolean }>;
  error?: string;
}

export type WorkflowOpenAiHttpAction = "status" | "apply" | "stop" | "calls";

export interface WorkflowOpenAiHttpStatus {
  enabled: boolean;
  listening: boolean;
  bindHost: string;
  port: number;
  actualPort: number | null;
  baseUrl: string | null;
  tokenSet: boolean;
  token?: string;
  lastError: string | null;
  middleware?: import("./llm-gateway-middleware").LlmGatewayMiddleware[];
}

/** 文件检查点：回合内被触碰文件的登记类别（snapshot 可恢复 / created 回滚即删 / touched 不可恢复）。 */
export type CheckpointFileKind = "snapshot" | "created" | "touched";

/**
 * 计划快照。
 *
 * 深度思考型任务的价值一半在「想清楚了再动手」那个判断里，而只还原文件的
 * 回滚会把那个判断丢掉——用户拿不回自己的决策依据。故随文件检查点一起留档。
 * 有上限：只够解释决策，不是完整思考链存档。
 */
/**
 * 被回滚丢弃的一份计划。
 * 渲染端据此告知用户「退回了哪份判断」，而非只报一个数字。
 */
export interface RewoundPlanDto {
  turnNo: number;
  excerpt: string;
  chars: number;
}

export interface CheckpointPlan {
  /** 计划摘录文本（已截断） */
  excerpt: string;
  /** 原始思考字符数（> excerpt.length 即表示被截断） */
  chars: number;
  /** 定稿时刻（回合离开思考阶段、动手在即的时刻） */
  ts: number;
}

export interface CheckpointTurnInfo {
  /** 回合号 = user 消息序数（1 基），与渲染端转写对齐 */
  turnNo: number;
  ts: number;
  files: { path: string; kind: CheckpointFileKind }[];
  /** 该回合定稿的计划摘录（缺省 = 无思考段或无计划） */
  plan?: CheckpointPlan;
  /**
   * 工具步簿记（期 2）：该回合里每个触碰文件的内核工具步。
   * 只有能拿到 toolCallId 的通道（ACP toolCall / claude tool_use / pi toolCallId）才有；
   * 壳外直接落盘的写入仍只进 files（并诚实标为 touched）。
   */
  steps?: CheckpointToolStep[];
}

/** 单个工具步的写集（首次触碰即记录，重复触碰去重）。 */
export interface CheckpointToolStep {
  /** 内核侧 toolCallId */
  id: string;
  /** 工具名 / 标题（不保证稳定，仅供展示） */
  name?: string;
  kind?: string;
  ts: number;
  files: { path: string; kind: CheckpointFileKind }[];
}

/** 工作区存储统计。 */
export interface StorageCategory {
  label: string;
  fileCount: number;
  totalBytes: number;
  limitBytes: number | null;
  oldestTs: number | null;
  newestTs: number | null;
}

export interface WorkspaceStats {
  archives: StorageCategory;
  checkpoints: StorageCategory;
  auditLog: StorageCategory;
  /** 回收站 */
  trash: StorageCategory;
  totalBytes: number;
  sampledAt: number;
}

/** 回收站条目（归档摘要 + 移入时间）。 */
export interface TrashEntry {
  summary: ArchivedSessionSummary;
  /** 移入回收站的时间戳 */
  trashedAt: number;
}

/** 工作流模板（内置 resources/workflow-templates + 用户 userData/workflow-user-templates）。 */
export interface WorkflowTemplate {
  id: string;
  yaml: string;
  builtin?: boolean;
  name?: string;
  description?: string;
  sourceWorkflowName?: string;
}

/** 自动化规则（渲染端视图：附计算好的下次触发时刻）。 */
export interface AutomationRuleView {
  id: string;
  name: string;
  cwd: string;
  workflowName?: string;
  /** workflowName 的作用域；缺省=project */
  workflowScope?: import("./workflow-scope").WorkflowScope;
  prompt?: string;
  schedule: import("./ipc").AutomationScheduleDto;
  scheduleText: string;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastStatus?: "ok" | "failed" | "running";
  lastSessionId?: string;
  nextRunAt: number;
}

export type AutomationScheduleDto =
  | { kind: "interval"; minutes: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekday: number; hour: number; minute: number }
  /** 仅手动运行（时间大师预定义任务） */
  | { kind: "manual" };

/** 用量账本条目（时间大师）：每会话保留最新累计值（context.usage 为累计语义，幂等）。 */
export interface UsageLedgerEntry {
  sessionId: string;
  /** 会话内核绑定的套餐（settings.kernels[kernel].provider）；未绑定记 "none" */
  providerId: string;
  kernel: string;
  model?: string;
  usedTokens: number;
  updatedAt: number;
}

/** 内置 MCP 能力条目（browser / Playwright / computer / computer-linux）。 */
export interface BuiltinMcpInfo {
  id: "browser" | "browser-playwright" | "computer" | "computer-linux" | "shell";
  /** settings.mcpServers 里的固定条目名 */
  name: string;
  server: McpServer;
  /** 建议默认是否启用（Playwright / computer-linux / shell 为 false） */
  defaultEnabled?: boolean;
}

export interface AutomationRunRecord {
  id: string;
  ruleId: string;
  ruleName: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "ok" | "failed";
  sessionId?: string;
  error?: string;
}

/** 内置控制台事件（main → 渲染端 shell:event）。 */
export type ShellConsoleEvent =
  | { consoleId: string; kind: "stdout"; data: string }
  | { consoleId: string; kind: "stderr"; data: string }
  | { consoleId: string; kind: "exit"; code: number | null }
  | { consoleId: string; kind: "cwd"; cwd: string }
  | { consoleId: string; kind: "error"; message: string };

/** 审计条目（userData/audit-log.jsonl）：权限决议 + 插件生命周期。 */
export type AuditKind =
  | "permission.requested"
  | "permission.resolved"
  | "plugin.installed"
  | "plugin.uninstalled"
  | "plugin.enabled"
  | "plugin.disabled";

export interface AuditEntry {
  ts: number;
  kind: AuditKind;
  /** 权限事件为会话 id；插件事件可用空串或 "settings" */
  sessionId: string;
  title: string;
  detail?: string;
}

/** 项目笔记条目（.vca/notes/）。 */
export interface NoteInfo {
  name: string;
  size: number;
  mtime: number;
}

/** 驾驶舱：系统与内核进程指标快照。 */
export interface KernelProcSnapshot {
  sessionId: string;
  kernel: string;
  pid: number;
  cpu?: number;
  rssKB?: number;
}

export interface SystemMetricsSnapshot {
  loadavg: [number, number, number];
  memTotal: number;
  memFree: number;
  app: { pid: number; type: string; cpu: number; memory: number }[];
  kernels: KernelProcSnapshot[];
  sampledAt: number;
}

/** 驾驶舱：项目任务（bd）查询结果。 */
export interface BdIssueInfo {
  id: string;
  title: string;
  status: string;
  priority: number;
  owner?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface BdInteractionInfo {
  ts: string;
  actor: string;
  issueId: string;
  field: string;
  from?: string;
  to?: string;
}

export interface ProjectIssuesResult {
  ok: boolean;
  error?: string;
  projectDir?: string;
  issues: BdIssueInfo[];
  interactions: BdInteractionInfo[];
}

export interface AppInfo {
  version: string;
  platform: string;
  homeDir: string;
}

/** ipcRenderer.invoke 请求负载类型 */
export interface IpcPayloads {
  [IPC.appInfo]: () => AppInfo;
  [IPC.settingsGet]: () => Settings;
  /**
   * 当前生效的资源授权层 + managed 天花板 + 已发现清单。
   * 供渲染端 preflight 与授权编辑器使用 —— 判定逻辑仍在主进程，
   * 渲染端只拿到只读快照（渲染端自己判定会变成第二套真相）。
   */
  [IPC.resourceGrantLayers]: (args: { sessionId?: string; cwd?: string }) => {
    layers: import("../shared/resource-grants").ResourceGrantLayer[];
    managed: import("../shared/resource-grants").ManagedGrantPolicy | null;
    discovered: import("../shared/resource-registry").ResourceDescriptor[];
  };
  [IPC.resourceGrantEnsure]: (args: {
    scope: "project" | "global";
    cwd?: string;
    uri: string;
  }) => {
    ok: boolean;
    error?: string;
    rules?: import("../shared/resource-registry").ResourceKindRules;
  };
  [IPC.settingsSet]: (patch: Partial<Settings>) => Settings;
  [IPC.kernelList]: () => KernelAvailability[];
  [IPC.sessionCreate]: (args: {
    kernel: KernelId;
    cwd: string;
    /** cwd 已不存在时的回落目录（如隔离树被清理后重开会话） */
    cwdFallback?: string;
    /** 重开会话时接管旧隔离树（仅 restart/归档恢复传 true） */
    reuseWorkspace?: boolean;
    model?: string;
    mode?: string;
    title?: string;
    titlePinned?: boolean;
    resumeKernelSession?: string;
    /** 本会话允许的 MCP 名（缺省 = 跟随全局；空数组 = 全禁）。 */
    mcpAllow?: string[];
    /** 本会话允许的 skill 目录绝对路径（缺省 = 跟随全局；空数组 = 全禁）。 */
    skillAllow?: string[];
    /** 启动时权限模式（agy 只读会注入 --settings deny） */
    permissionMode?: "default" | "auto-accept" | "readonly";
    workspaceId?: string;
    parentSessionId?: string;
    role?: SessionRole;
  }) => {
    sessionId: string;
    kernelSessionId?: string;
    /** pi --session 失效时已降级为新建 */
    resumeSkipped?: boolean;
    workspaceId?: string;
    /** 后端分配的实际 cwd（worktree/layerfs 时与请求目录不同） */
    cwd?: string;
    workspace?: WorkspaceSessionInfo;
    kernelCaps?: KernelCaps;
  };
  [IPC.sessionClose]: (
    args: string | { sessionId: string; force?: boolean },
  ) => { ok: boolean; error?: string; children?: string[] };
  [IPC.sessionList]: () => { sessions: SessionListItem[] };
  [IPC.sessionPrompt]: (args: {
    sessionId: string;
    blocks: ContentBlock[];
    /** 回合号（user 消息序数，1 基）：写前快照簿记用，可选 */
    turnNo?: number;
    mode?: PromptDispatchMode;
  }) => { ok: boolean; error?: string; queued?: boolean };
  [IPC.sessionTimelineFetch]: (args: {
    sessionId: string;
    afterSeq?: number;
    epoch?: number;
    limit?: number;
  }) => TimelinePage;
  [IPC.sessionDetach]: (sessionId: string) => { ok: boolean };
  [IPC.gitStatus]: (args: { sessionId: string }) => GitStatusSnapshot;
  [IPC.gitDiff]: (args: { sessionId: string; path?: string }) => { ok: boolean; diff: string; error?: string };
  [IPC.gitRevertFile]: (args: { sessionId: string; path: string }) => { ok: boolean; action?: "restored" | "removed"; error?: string };
  [IPC.sessionCancel]: (sessionId: string) => { ok: boolean };
  [IPC.sessionSetModel]: (args: { sessionId: string; modelId: string }) => { ok: boolean; error?: string };
  [IPC.sessionSetMode]: (args: { sessionId: string; modeId: string }) => { ok: boolean; error?: string };
  [IPC.sessionSetEffort]: (args: { sessionId: string; effort: string }) => { ok: boolean; error?: string };
  [IPC.sessionRename]: (args: { sessionId: string; title: string }) => { ok: boolean; error?: string };
  [IPC.sessionPermissionRespond]: (args: {
    sessionId: string;
    requestId: string;
    optionId: string | null;
  }) => { ok: boolean };
  [IPC.sessionResolveGate]: (args: {
    sessionId: string;
    runId: string;
    gateId: string;
    decision: string;
    token?: string;
  }) => { ok: boolean; error?: string };
  [IPC.sessionCheckpoints]: (sessionId: string) => { turns: CheckpointTurnInfo[] };
  [IPC.sessionRewind]: (args: { sessionId: string; turnNo: number }) => {
    ok: boolean;
    error?: string;
    restored?: string[];
    deleted?: string[];
    unrestorable?: string[];
    /** 随本次回滚一并丢弃的计划所属回合 */
    plansDropped?: number[];
  };
  [IPC.sessionRawLog]: (sessionId: string) => { lines: string[] };
  [IPC.workspaceStatus]: (args?: { sessionId?: string; cwd?: string }) => WorkspaceStatus;
  [IPC.workspaceMerge]: (sessionId: string) => WorkspaceMergeResult;
  [IPC.workspaceCommit]: (sessionId: string) => { ok: boolean; error?: WorkspaceIssue };
  [IPC.workspaceConflicts]: (sessionId: string) => {
    ok: boolean;
    text?: string;
    error?: WorkspaceIssue;
  };
  [IPC.workspaceResolveConflict]: (args: {
    sessionId: string;
    conflictId: string;
    choice: "branch" | "layer" | "working-tree";
  }) => { ok: boolean; error?: WorkspaceIssue };
  [IPC.workspacePublish]: (sessionId: string) => {
    ok: boolean;
    text?: string;
    error?: WorkspaceIssue;
  };
  [IPC.workspaceList]: () => { workspaces: WorkspaceSessionInfo[] };
  [IPC.workspaceRemove]: (sessionId: string) => import("./workspace").WorkspaceReleaseResult;
  [IPC.layerfsStatus]: () => { ok: boolean; text?: string; error?: WorkspaceIssue };
  [IPC.layerfsBranches]: () => { ok: boolean; text?: string; error?: WorkspaceIssue };
  [IPC.layerfsCommits]: () => { ok: boolean; text?: string; error?: WorkspaceIssue };
  [IPC.fsList]: (args: { sessionId: string; path?: string }) => {
    entries: { name: string; type: "file" | "dir" }[];
  };
  [IPC.fsReadFile]: (args: { sessionId: string; path: string }) => { content: string };
  [IPC.mcpDiscover]: () => { sources: McpImportSource[] };
  [IPC.mcpCatalog]: () => { items: McpCatalogItem[] };
  [IPC.mcpProbe]: (args: { server: McpServer }) => McpProbeResult;
  [IPC.mcpToolsList]: (args: { name: string }) => {
    ok: boolean;
    error?: string;
    tools?: { name: string; title?: string; description?: string }[];
  };
  [IPC.mcpInject]: () => McpInjectResult;
  [IPC.notifierTest]: (args: { id: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.skillsList]: (args: { cwd?: string }) => { skills: SkillListItem[] };
  [IPC.skillsCreate]: (args: {
    scope: "project" | "global";
    cwd?: string;
    name: string;
    content: string;
  }) => Promise<{ ok: boolean; path?: string; error?: string }>;
  [IPC.pluginsList]: () => { plugins: PluginInfo[] };
  [IPC.pluginsInstall]: () => {
    ok: boolean;
    name?: string;
    error?: string;
    upgraded?: boolean;
    upgradeBlocked?: boolean;
  };
  [IPC.pluginsInstallZip]: () => {
    ok: boolean;
    name?: string;
    error?: string;
    upgraded?: boolean;
    upgradeBlocked?: boolean;
  };
  [IPC.pluginsCatalogFetch]: () => {
    ok: boolean;
    catalog: import("./plugin-catalog").PluginCatalog;
    source?: "url" | "empty";
    error?: string;
  };
  [IPC.pluginsCatalogInstall]: (args: {
    name: string;
    version: string;
    force?: boolean;
  }) => {
    ok: boolean;
    name?: string;
    error?: string;
    upgraded?: boolean;
    upgradeBlocked?: boolean;
    publisher?: string;
  };
  [IPC.pluginsUninstall]: (name: string) => { ok: boolean; error?: string };
  [IPC.awfProxy]: (args: { path: string; method?: string; body?: unknown }) => AwfProxyResult;
  [IPC.awfProbeEndpoint]: (args: {
    url: string;
    method?: string;
    authToken?: string;
    body?: unknown;
  }) => AwfEndpointProbeResult;
  [IPC.awfImportTemplate]: (args: {
    templateId?: string;
    id?: string;
    kind?: "template" | "catalog" | "share";
    projectCwd: string;
    authorHint?: { email?: string; name?: string; userId?: number };
  }) => {
    ok: boolean;
    file?: string;
    error?: string;
  };
  [IPC.awfImportGlobal]: (args: {
    templateId?: string;
    id?: string;
    kind?: "template" | "catalog" | "share";
    authorHint?: { email?: string; name?: string; userId?: number };
  }) => {
    ok: boolean;
    name?: string;
    file?: string;
    error?: string;
  };
  [IPC.awfAuth]: (args: {
    action: AwfAuthAction;
    email?: string;
    password?: string;
    displayName?: string;
  }) => AwfAuthResult;
  [IPC.awfNode]: (args: {
    action: AwfNodeAction;
    name?: string;
    capabilities?: string[];
    concurrency?: number;
    advertisePalette?: boolean;
    scheduling?: import("./scheduling-policy").NodeSchedulingPolicy;
  }) => Promise<AwfNodeStatus>;
  [IPC.awfVasAgent]: (args: {
    action: AwfVasAgentAction;
    code?: string;
  }) => Promise<AwfVasAgentStatus>;
  [IPC.vasDiscovery]: (args: {
    action: VasDiscoveryAction;
    policy?: import("./discovery-policy").DiscoveryPolicy;
  }) => Promise<VasDiscoveryStatus>;
  [IPC.awfRemoteRun]: (args: {
    workflowId: number | string;
    params?: Record<string, string>;
    /** 调度预留：仅透传 */
    scheduling?: import("./scheduling-policy").RunSchedulingHint;
    timeoutMs?: number;
    pollIntervalMs?: number;
  }) => Promise<AwfRemoteRunResult>;
  [IPC.auditRecent]: (limit?: number) => { entries: AuditEntry[] };
  [IPC.notesList]: (sessionId: string) => { notes: NoteInfo[] };
  [IPC.notesRead]: (args: { sessionId: string; name: string }) => { content: string };
  [IPC.notesWrite]: (args: {
    sessionId: string;
    name: string;
    content: string;
    /** 归档只读会话无活动内核时，用 cwd 落盘 */
    cwd?: string;
  }) => { ok: boolean; error?: string };
  [IPC.notesDelete]: (args: { sessionId: string; name: string }) => { ok: boolean; error?: string };
  [IPC.knowledgeList]: (args?: {
    scope?: import("./knowledge").KnowledgeScope | "all";
  }) => { documents: import("./knowledge").KnowledgeDocument[] };
  [IPC.knowledgeGet]: (args: {
    scope: import("./knowledge").KnowledgeScope;
    id: string;
  }) => {
    ok: boolean;
    document?: import("./knowledge").KnowledgeDocument;
    body?: string;
    error?: string;
  };
  [IPC.knowledgeUpsert]: (args: {
    scope: import("./knowledge").KnowledgeScope;
    title: string;
    body: string;
    tags?: string[];
    id?: string;
    enabled?: boolean;
    priority?: number;
    category?: string;
    domain?: string;
  }) => {
    ok: boolean;
    document?: import("./knowledge").KnowledgeDocument;
    error?: string;
  };
  [IPC.knowledgeDelete]: (args: {
    scope: import("./knowledge").KnowledgeScope;
    id: string;
  }) => { ok: boolean; error?: string };
  [IPC.knowledgeRetrieve]: (
    args: import("./knowledge").KnowledgeRetrieveQuery,
  ) => import("./knowledge").KnowledgeRetrieveResult;
  [IPC.knowledgeGetContext]: (args: {
    query: string;
    scope?: import("./knowledge").KnowledgeScope | "all" | import("./knowledge").KnowledgeScope[];
    tags?: string[];
  }) => { context: string; embedding?: import("./knowledge").KnowledgeEmbeddingStatus };
  [IPC.knowledgeTeamRefresh]: () => Promise<import("./knowledge").KnowledgeTeamRefreshResult>;
  [IPC.knowledgeExportPack]: (args?: {
    scope?: "project" | "global" | "all";
    docIds?: string[];
    studyOnly?: boolean;
    title?: string;
    summary?: string;
    license?: string;
    tags?: string[];
    priceCredits?: number;
    redistributableSources?: boolean;
  }) =>
    | { ok: true; pack: import("./knowledge-pack").KnowledgePackV1 }
    | { ok: false; error: string };
  [IPC.knowledgePublishAwf]: (args?: {
    scope?: "project" | "global" | "all";
    docIds?: string[];
    studyOnly?: boolean;
    title?: string;
    summary?: string;
    license?: string;
    tags?: string[];
    priceCredits?: number;
    redistributableSources?: boolean;
    visibility?: "private" | "team" | "public";
    teamId?: number;
    publish?: boolean;
  }) =>
    | {
        ok: true;
        packId: number;
        status: string;
        visibility: string;
        priceCredits: number;
        etag?: string;
        shareToken?: string;
        downloadPath: string;
        downloadUrl: string;
      }
    | { ok: false; error: string; needsLogin?: boolean };
  [IPC.knowledgeInstallAwfPack]: (args: {
    packId: number;
    priceCredits?: number;
    entitled?: boolean;
    shareToken?: string;
    teamId?: string | number;
    skipPurchase?: boolean;
  }) =>
    | {
        ok: true;
        packId: number;
        downloadUrl: string;
        teamId: string;
        purchased: boolean;
        refresh: import("./knowledge").KnowledgeTeamRefreshResult;
      }
    | {
        ok: false;
        error: string;
        needsLogin?: boolean;
        needsPurchase?: boolean;
        priceCredits?: number;
      };
  [IPC.knowledgeImportNotes]: (args?: {
    scope?: "project" | "global";
  }) => import("./knowledge").KnowledgeNotesImportResult;
  [IPC.knowledgeGraph]: (args?: {
    scope?: import("./knowledge").KnowledgeScope | "all";
  }) => Promise<import("./knowledge").KnowledgeGraphSnapshot>;
  [IPC.knowledgeGraphWrite]: (
    args: import("./knowledge").KnowledgeGraphWriteArgs,
  ) => Promise<import("./knowledge").KnowledgeGraphWriteResult>;
  [IPC.knowledgeEmbeddingModelList]: () => {
    models: import("./embedding-catalog").EmbeddingModelStatus[];
    /** 本机模型根目录（默认 ~/.vas/kb-models） */
    rootDir: string;
  };
  [IPC.knowledgeEmbeddingModelDownload]: (args: {
    catalogId: string;
  }) => { ok: boolean; jobId?: string; error?: string };
  [IPC.knowledgeEmbeddingModelCancel]: (args: {
    jobId: string;
  }) => { ok: boolean };
  [IPC.knowledgeEmbeddingModelProbe]: (args: {
    catalogId: string;
  }) =>
    | { ok: true; dim: number; ms: number; modelPath: string }
    | { ok: false; error: string; ms?: number };
  [IPC.learningList]: (args?: {
    projectPath?: string;
  }) => { jobs: import("./learning").LearningJob[] };
  [IPC.learningEnqueue]: (
    args: import("./learning").LearningEnqueueArgs,
  ) =>
    | { ok: true; job: import("./learning").LearningJob }
    | { ok: false; error: string };
  [IPC.learningPause]: (args: { id: string }) =>
    | { ok: true; job: import("./learning").LearningJob }
    | { ok: false; error: string };
  [IPC.learningRetry]: (args: { id: string }) =>
    | { ok: true; job: import("./learning").LearningJob }
    | { ok: false; error: string };
  [IPC.learningCancel]: (args: { id: string }) =>
    | { ok: true; job: import("./learning").LearningJob }
    | { ok: false; error: string };
  [IPC.learningConfirm]: (args: {
    id: string;
    draft: string;
    title?: string;
    target: "knowledge" | "skill-pending";
    createBeadsIssue?: boolean;
  }) =>
    | {
        ok: true;
        job: import("./learning").LearningJob;
        knowledgeDocId?: string;
        beadsCreateHint?: string;
      }
    | { ok: false; error: string };
  [IPC.learningAnnotate]: (args: {
    scope: import("./knowledge").KnowledgeScope;
    projectPath?: string;
    docId: string;
    anchor: string;
    note: string;
  }) =>
    | { ok: true; document: import("./knowledge").KnowledgeDocument }
    | { ok: false; error: string };
  [IPC.systemMetrics]: () => SystemMetricsSnapshot;
  [IPC.projectIssues]: (args: { cwd?: string }) => Promise<ProjectIssuesResult>;
  [IPC.projectIssuesBatch]: (args: {
    cwds: string[];
  }) => Promise<{
    results: Array<{ cwd: string; name: string; result: ProjectIssuesResult }>;
  }>;
  [IPC.vasAgentChat]: (args: {
    mode: import("./vas-agent-skills").VasAgentSkillId;
    text: string;
    context?: string;
    model?: string;
    reset?: boolean;
    subAgentId?: string;
    /** 显式 CollabScope.knowledge；优先于 loopId/runId 解析 */
    collabKnowledge?: import("./collab-scope").CollabScope["knowledge"];
    loopId?: string;
    runId?: string;
  }) => Promise<
    | {
        ok: true;
        reply: string;
        model: string;
        messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
      }
    | { ok: false; error: string; messages?: Array<{ role: "user" | "assistant" | "system"; content: string }> }
  >;
  [IPC.vasAgentReset]: (args?: {
    mode?: import("./vas-agent-skills").VasAgentSkillId;
    subAgentId?: string;
  }) => { ok: true };
  [IPC.vasAgentHistory]: (args: {
    mode: import("./vas-agent-skills").VasAgentSkillId;
    subAgentId?: string;
  }) => { messages: Array<{ role: "user" | "assistant" | "system"; content: string }> };
  [IPC.vasAgentHistoryAll]: () => {
    threads: Array<{
      threadKey: string;
      mode: string;
      subAgentId?: string;
      messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
    }>;
  };
  [IPC.sessionPermissionMode]: (args: {
    sessionId: string;
    mode: "default" | "auto-accept" | "readonly";
  }) => { ok: boolean };
  [IPC.sessionWorkflowStart]: (args: {
    sessionId: string;
    yaml?: string;
    workflowName?: string;
    params?: Record<string, unknown>;
    resume?: import("./workflow-breakpoint-resume").WorkflowResumeSeed;
  }) => { ok: boolean; runId?: string; error?: string };
  [IPC.workspaceStats]: () => Promise<WorkspaceStats>;
  [IPC.workspacePrune]: () => Promise<{ prunedArchives: number; prunedCheckpoints: number; freedBytes: number }>;
  [IPC.workspaceClear]: (args: { category: "archives" | "checkpoints" | "auditLog" }) => Promise<{ ok: boolean; cleared: number }>;
  [IPC.trashList]: () => Promise<{ entries: TrashEntry[] }>;
  [IPC.trashRestore]: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  [IPC.trashPurge]: (sessionId?: string) => Promise<{ ok: boolean; purged: number; error?: string }>;
  [IPC.shellOpenExternal]: (args: { cwd: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.shellOpenPath]: (args: { path: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.shellOpenFile]: (args: { path: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.shellOpenUrl]: (args: { url: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.projectGitInfo]: (args: { cwd: string }) => Promise<{ ok: boolean; branch?: string; root?: string; error?: string }>;
  [IPC.windowToggleMaximize]: () => Promise<{ maximized: boolean }>;
  [IPC.windowState]: () => Promise<{ maximized: boolean }>;
  [IPC.exportSaveText]: (args: {
    content: string;
    defaultPath: string;
    filters?: ExportSaveFilter[];
  }) => Promise<ExportSaveResult>;
  [IPC.exportHtmlToPdf]: (args: {
    html: string;
    defaultPath?: string;
  }) => Promise<ExportSaveResult>;
  [IPC.exportHtmlToPng]: (args: {
    html: string;
    defaultPath?: string;
  }) => Promise<ExportSaveResult>;
  [IPC.exportReadPreview]: (args: { path: string }) => Promise<ExportPreviewReadResult>;
  [IPC.studyReadPdf]: (args: { path: string }) => Promise<StudyReadPdfResult>;
  [IPC.studyStateGetAll]: () => Promise<
    { ok: true; entries: Record<string, { value: string; rev: number }> } | { ok: false; error?: string }
  >;
  [IPC.studyStateSet]: (args: {
    key: string;
    value: string | null;
    baseRev?: number;
  }) => Promise<import("./study-kv").StudyKvSetResult>;
  [IPC.studySaveCrop]: (args: {
    docKey: string;
    id: string;
    dataUrl: string;
  }) => Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  [IPC.studyTranslate]: (
    args: import("./study-translate").StudyTranslateRequest,
  ) => Promise<import("./study-translate").StudyTranslateResult>;
  [IPC.studyVisual]: (
    args: import("./study-visual").StudyVisualRequest,
  ) => Promise<import("./study-visual").StudyVisualGenerateResult>;
  [IPC.studyExportAnnotatedPdf]: (args: {
    path: string;
    annotations: import("./study-pdf-annotate").StudyPdfExportAnnotation[];
    navigation?: import("./study-nav-tree").NavExportItem[];
    defaultPath?: string;
  }) => Promise<StudyAnnotatedPdfResult>;
  [IPC.automationList]: () => Promise<{
    rules: import("./ipc").AutomationRuleView[];
    history: AutomationRunRecord[];
  }>;
  [IPC.automationSave]: (rule: unknown) => Promise<{ ok: boolean; rule?: AutomationRuleView; error?: string }>;
  [IPC.automationDelete]: (ruleId: string) => Promise<{ ok: boolean }>;
  [IPC.automationRunNow]: (ruleId: string) => Promise<{ ok: boolean; error?: string }>;
  [IPC.automationWorkflows]: (cwd: string) => Promise<{ names: string[] }>;
  [IPC.usageLedger]: () => Promise<{ entries: UsageLedgerEntry[] }>;
  /** dogfood 指标（纯本地，无遥测） */
  [IPC.dogfoodReport]: () => Promise<{ report: import("./dogfood").DogfoodReport }>;
  /** 显式导出到本地文件（用户触发；无网络外发） */
  [IPC.dogfoodExport]: (args: { format: "csv" | "json" }) => Promise<{ ok: boolean; path?: string; error?: string }>;
  [IPC.builtinMcp]: () => Promise<{ entries: BuiltinMcpInfo[] }>;
  [IPC.workflowTemplatesList]: () => Promise<{ templates: WorkflowTemplate[] }>;
  [IPC.workflowTemplateApply]: (args: { id: string; cwd: string }) => Promise<{ ok: boolean; path?: string; error?: string }>;
  [IPC.workflowTemplateSave]: (args: {
    yaml: string;
    name?: string;
    id?: string;
    description?: string;
    sourceWorkflowName?: string;
  }) => Promise<{ ok: boolean; template?: WorkflowTemplate; error?: string }>;
  [IPC.workflowTemplateDelete]: (args: { id: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.workflowFileRead]: (args: { cwd: string; name: string }) => Promise<{ ok: boolean; content?: string; error?: string }>;
  [IPC.workflowFileSave]: (args: { cwd: string; name: string; content: string }) => Promise<{ ok: boolean; path?: string; error?: string }>;
  [IPC.workflowFileDelete]: (args: { cwd: string; name: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.workflowFileRename]: (args: {
    cwd: string;
    from: string;
    to: string;
    /** 可选：用当前编辑器正文（已改 metadata.name）写入新文件 */
    content?: string;
  }) => Promise<{ ok: boolean; path?: string; error?: string }>;
  /** 合并列表（项目库 + 全局库，项目优先 + 分区标注） */
  [IPC.workflowScopedList]: (args: { cwd: string }) => Promise<{ workflows: import("./workflow-scope").ScopedWorkflow[] }>;
  /** 全局库读写删（限制在 userData/workflow-global/） */
  [IPC.workflowGlobalRead]: (args: { name: string }) => Promise<{ ok: boolean; content?: string; error?: string }>;
  [IPC.workflowGlobalSave]: (args: { name: string; content: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.workflowGlobalDelete]: (args: { name: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.workflowGlobalRename]: (args: {
    from: string;
    to: string;
    content?: string;
  }) => Promise<{ ok: boolean; path?: string; error?: string }>;
  /** 把全局工作流复制进目标项目（默认同名） */
  [IPC.workflowGlobalCopyToProject]: (args: { name: string; cwd: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.domainCatalogGet]: () => Promise<DomainCatalogResult>;
  [IPC.domainCatalogRefresh]: () => Promise<DomainCatalogResult>;
  [IPC.workflowCatalogGet]: () => Promise<WorkflowCatalogResult>;
  [IPC.workflowCatalogRefresh]: () => Promise<WorkflowCatalogResult>;
  [IPC.workflowCatalogLocalSet]: (
    local: import("./workflow-catalog").WorkflowCatalogLocal,
  ) => Promise<WorkflowCatalogResult>;
  [IPC.workflowCatalogLocalGet]: () => Promise<WorkflowCatalogLocalResult>;
  [IPC.workflowCapabilityToolCatalog]: (args: {
    cwd?: string;
    domains?: { id: string; title: string }[];
  }) => import("./capability-tool-catalog").CapabilityToolCatalogSnapshot;
  [IPC.workflowStepPinsGet]: (args: {
    uid?: string | null;
    name?: string | null;
    scope?: string | null;
  }) => { ok: boolean; key: string | null; pins: Record<string, string> };
  [IPC.workflowStepPinsSet]: (args: {
    uid?: string | null;
    name?: string | null;
    scope?: string | null;
    pins: Record<string, string>;
  }) => { ok: boolean; key: string | null; pins?: Record<string, string>; error?: string };
  [IPC.workflowDesign]: (args: {
    prompt: string;
    yaml?: string;
    mode?: "create" | "modify";
    capability?: string;
    /** 显式 provider/model；诊断/设计可选 */
    model?: string;
    /** 辅助设计成本偏向：便宜 / 中等 / 无需考虑成本 */
    costBias?: import("./model-pricing").DesignCostBias;
  }) => Promise<{
    ok: boolean;
    yaml?: string;
    error?: string;
    /** 实际调用的 provider/model */
    model?: string;
    validation?: { ok: boolean; errors: { path: string; message: string }[] };
  }>;
  [IPC.providersSyncPricing]: (args: {
    providerId: string;
    /** 覆盖条目上的价表 URL */
    catalogUrl?: string;
    /** 规则解析失败时用 Host LLM 抽价 */
    useLlmAssist?: boolean;
    /** 即使规则有结果也强制 AI 重抽 */
    forceLlmAssist?: boolean;
    /** providerId/modelId；缺省走 analysis 路由 */
    assistModel?: string;
  }) => Promise<
    | {
        ok: true;
        providerId: string;
        updated: string[];
        unmatched: string[];
        fetchedAt: number;
        source: "sync" | "seed" | "llm";
        url: string;
        models: import("./providers").ProviderEntry["models"];
        note?: string;
      }
    | { ok: false; error: string }
  >;
  [IPC.intentClassifyDifficulty]: (args: {
    text: string;
    model?: string;
  }) => Promise<
    | { ok: true; difficulty: "easy" | "standard" | "hard"; source: "jev" | "fallback" }
    | { ok: false; error: string }
  >;
  [IPC.freeFlowThrottleReview]: (args: {
    kind: "plan" | "stage";
    excerpt: string;
    model?: string;
  }) => Promise<
    | { ok: true; text: string; route: string }
    | { ok: false; error: string }
  >;
  [IPC.workflowOpenAiHttp]: (args: {
    action: WorkflowOpenAiHttpAction;
    enabled?: boolean;
    port?: number;
    token?: string;
    middleware?: import("./llm-gateway-middleware").LlmGatewayMiddleware[];
  }) => Promise<WorkflowOpenAiHttpStatus | { calls: import("./workflow-openai-calls").WorkflowOpenAiCallRecord[] }>;
  [IPC.workflowCollab]: (args: import("./workflow-collab").WorkflowCollabRequest) => Promise<
    import("./workflow-collab").WorkflowCollabResult
  >;
  [IPC.workflowTaskref]: (args: {
    action: "list" | "upsert" | "remove" | "find";
    ref?: import("./collab-scope").VasTaskRef;
    id?: string;
    note?: string;
    issueId?: string;
    loopId?: string;
    runId?: string;
  }) => Promise<{
    ok: boolean;
    error?: string;
    refs?: Array<import("./collab-scope").VasTaskRef & { id: string; updatedAt: string; note?: string }>;
    ref?: (import("./collab-scope").VasTaskRef & { id: string; updatedAt: string; note?: string }) | null;
    marker?: string;
  }>;
  [IPC.workflowLoopSummaryExport]: (args: { loopId?: string }) => Promise<
    import("./loop-summary").LoopSummaryExportResult
  >;
  [IPC.workflowLoopSummaryImport]: () => Promise<import("./loop-summary").LoopSummaryImportOutcome>;
  [IPC.workflowLoopSummaryGet]: (args: { loopId?: string }) => Promise<
    import("./loop-summary").LoopSummaryGetResult
  >;
  [IPC.controlPlane]: (args: {
    action:
      | "status"
      | "startSurface"
      | "stopSurface"
      | "applyConfig"
      | "arm"
      | "reduce"
      | "applyTemplate"
      | "setFocus"
      | "applyPatch"
      | "setPolicy"
      | "syncMorph"
      | "ackCommand"
      | "ensureApi";
    kind?: import("./shell-morph").VasSurfaceKind;
    sessionId?: string;
    module?: import("./shell-morph").VasModule;
    templateId?: string;
    focus?: import("./shell-morph").VasModule;
    to?: "chat" | import("./shell-morph").VasModule;
    patch?: Pick<
      import("./shell-morph").ShellMorphState,
      "modules" | "focus" | "templateId"
    >;
    policy?: import("./shell-morph").PolicyPatch["proposed"];
    reason?: string;
    morph?: import("./shell-morph").ShellMorphState;
    commandId?: string;
    config?: {
      api?: { enabled?: boolean; port?: number; token?: string };
      mcp?: { enabled?: boolean };
      agent?: { enabled?: boolean };
      autoRestart?: { enabled?: boolean; intervalMs?: number };
    };
  }) => Promise<unknown>;
  [IPC.shellExec]: (args: { consoleId: string; cwd: string; command: string }) => Promise<{ ok: boolean; error?: string }>;
  [IPC.shellKill]: (consoleId: string) => Promise<{ ok: boolean }>;
  [IPC.sessionArchive]: (archive: ArchivedSession) => { ok: boolean; error?: string };
  [IPC.sessionArchives]: () => { archives: ArchivedSessionSummary[] };
  [IPC.sessionArchiveLoad]: (sessionId: string) => { archive?: ArchivedSession; error?: string };
  [IPC.sessionArchiveDelete]: (sessionId: string) => { ok: boolean; error?: string };
  [IPC.appFlushDone]: () => { ok: true };
  [IPC.appQuitDecision]: (args: { proceed: boolean }) => { ok: true };
}

/** 跨应用重启的会话归档（userData/archived-sessions/<id>.json）。 */
export interface ArchivedSession {
  version: 1;
  meta: SessionMeta;
  items: ChatItem[];
  tools: Record<string, ToolCallState>;
  toolOrder: string[];
  plan: PlanEntry[];
  models: ModelInfo[];
  currentModel?: string;
  modes: { id: string; name?: string }[];
  currentMode?: string;
  archivedAt: number;
  /**
   * 归档来源（自动恢复内核连接）：
   * auto = 定时/退出自动存档（上次退出时会话仍活跃，打开时自动恢复内核）；
   * manual = 用户主动归档（打开保持只读，可手动恢复）。
   * 老文件无此字段时按 auto 处理（历史条目绝大多数为自动存档）。
   */
  archiveReason?: "auto" | "manual";
  /** 会话权限模式（重启恢复；缺省 = default） */
  permissionMode?: "default" | "auto-accept" | "readonly";
  /**
   * 工作流 Run 快照（workflow）。
   * 对话归档可缺省；老文件无此字段时打开为空态。
   */
  workflow?: {
    runs: Record<string, unknown>;
    runOrder: string[];
    gates: unknown[];
    capabilities?: { stepTypes: string[]; features?: string[] };
    launchParams?: Record<string, Record<string, unknown>>;
  };
}

/** 历史会话列表条目（侧栏，不含完整转写）。 */
export interface ArchivedSessionSummary {
  sessionId: string;
  kernel: KernelId;
  cwd: string;
  /** 原始项目目录（隔离会话 cwd 为 worktree/挂载点；老归档缺省 = cwd） */
  projectCwd?: string;
  title: string;
  createdAt: number;
  lastActiveAt: number;
  kernelSessionId?: string;
  archivedAt: number;
  itemCount: number;
  /** 同 ArchivedSession.archiveReason；老文件读回时缺省补 auto */
  archiveReason?: "auto" | "manual";
}

export interface SessionMeta {
  sessionId: string;
  kernel: KernelId;
  cwd: string;
  title: string;
  createdAt: number;
  lastActiveAt: number;
  running: boolean;
  /** 内核侧会话 id（恢复用；内核不支持时缺省） */
  kernelSessionId?: string;
  /** 从历史归档打开（只读视图，未连接内核进程） */
  archived?: boolean;
  /** 手动重命名过（自动摘要标题不再覆盖） */
  titlePinned?: boolean;
  /** 任务容器：同一 cwd 共享 Files/Changes */
  workspaceId?: string;
  parentSessionId?: string;
  role?: SessionRole;
  kernelCaps?: KernelCaps;
  queuedCount?: number;
  timelineEpoch?: number;
  timelineSeq?: number;
  /** 会话形态（武装模块 / 焦点）；刷新与归档恢复用 */
  morph?: ShellMorphState;
  /** 会话级工作区后端信息（worktree/layerfs；缺省 = passthrough） */
  workspace?: WorkspaceSessionInfo;
}

/** session:list 条目：元数据 + 回放事件（渲染端窗口重载恢复转写）。 */
export interface SessionListItem extends SessionMeta {
  /** 自会话创建以来的事件（主进程环形缓冲，已瘦身，上限见 SessionManager）。 */
  events?: AgentEvent[];
}

/** 主进程 → 渲染端推送 */
export interface AgentEventEnvelope {
  sessionId: string;
  event: AgentEvent;
}

export type KernelSettingsMap = Record<string, KernelSettings>;
