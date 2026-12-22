import type { AgentEvent, ContentBlock, KernelAvailability, KernelId } from "./protocol";
import type {
  AppInfo,
  ArchivedSession,
  ArchivedSessionSummary,
  AuditEntry,
  AwfProxyResult,
  CheckpointTurnInfo,
  McpCatalogItem,
  McpImportSource,
  McpInjectResult,
  McpProbeResult,
  NoteInfo,
  PluginInfo,
  ProjectIssuesResult,
  SessionListItem,
  SkillListItem,
  SystemMetricsSnapshot,
  WorkflowTemplate,
} from "./ipc";
import type { McpServer, Settings } from "./settings";
import type { ScopedWorkflow } from "./workflow-scope";

/** preload 暴露给渲染端的类型化 API（window.vca）。 */
export interface DesktopBridge {
  appInfo(): Promise<AppInfo>;
  settingsGet(): Promise<Settings>;
  /** 当前生效的资源授权层（只读快照；判定仍在主进程）。 */
  resourceGrantLayers(args: { sessionId?: string; cwd?: string }): Promise<{
    layers: import("./resource-grants").ResourceGrantLayer[];
    managed: import("./resource-grants").ManagedGrantPolicy | null;
    discovered: import("./resource-registry").ResourceDescriptor[];
  }>;
  /** 显式授予一条资源（项目/全局层）；不自动授权，必须由用户动作触发。 */
  resourceGrantEnsure?(args: {
    scope: "project" | "global";
    cwd?: string;
    uri: string;
  }): Promise<{
    ok: boolean;
    error?: string;
    rules?: import("./resource-registry").ResourceKindRules;
  }>;
  settingsSet(patch: Partial<Settings>): Promise<Settings>;
  kernelList(): Promise<KernelAvailability[]>;

  sessionList(): Promise<{ sessions: SessionListItem[] }>;
  sessionCreate(args: {
    kernel: KernelId;
    cwd: string;
    /** cwd 已不存在时的回落目录（隔离树被清理后重开） */
    cwdFallback?: string;
    /** 重开会话时接管旧隔离树（仅 restart/归档恢复传 true） */
    reuseWorkspace?: boolean;
    model?: string;
    mode?: string;
    title?: string;
    titlePinned?: boolean;
    resumeKernelSession?: string;
    mcpAllow?: string[];
    skillAllow?: string[];
    permissionMode?: "default" | "auto-accept" | "readonly";
    workspaceId?: string;
    parentSessionId?: string;
    role?: import("./ipc").SessionMeta["role"];
  }): Promise<{ sessionId: string; kernelSessionId?: string; resumeSkipped?: boolean; workspaceId?: string; cwd?: string; workspace?: import("./workspace").WorkspaceSessionInfo; kernelCaps?: import("./shell").KernelCaps }>;
  sessionClose(sessionId: string, opts?: { force?: boolean }): Promise<{ ok: boolean; error?: string; children?: string[] }>;
  sessionPrompt(args: {
    sessionId: string;
    blocks: ContentBlock[];
    turnNo?: number;
    mode?: import("./shell").PromptDispatchMode;
  }): Promise<{ ok: boolean; error?: string; queued?: boolean }>;
  sessionTimelineFetch(args: {
    sessionId: string;
    afterSeq?: number;
    epoch?: number;
    limit?: number;
  }): Promise<import("./shell").TimelinePage>;
  sessionDetach(sessionId: string): Promise<{ ok: boolean }>;
  gitStatus(args: { sessionId: string }): Promise<import("./shell").GitStatusSnapshot>;
  gitDiff(args: { sessionId: string; path?: string }): Promise<{ ok: boolean; diff: string; error?: string }>;
  gitRevertFile?(args: { sessionId: string; path: string }): Promise<{ ok: boolean; action?: "restored" | "removed"; error?: string }>;
  sessionCancel(sessionId: string): Promise<{ ok: boolean }>;
  sessionSetModel(args: { sessionId: string; modelId: string }): Promise<{ ok: boolean; error?: string }>;
  sessionSetMode(args: { sessionId: string; modeId: string }): Promise<{ ok: boolean; error?: string }>;
  sessionSetEffort(args: { sessionId: string; effort: string }): Promise<{ ok: boolean; error?: string }>;
  sessionRename(args: { sessionId: string; title: string }): Promise<{ ok: boolean; error?: string }>;
  sessionPermissionRespond(args: {
    sessionId: string;
    requestId: string;
    optionId: string | null;
  }): Promise<{ ok: boolean }>;
  sessionResolveGate(args: {
    sessionId: string;
    runId: string;
    gateId: string;
    decision: string;
    token?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  sessionCheckpoints(sessionId: string): Promise<{ turns: CheckpointTurnInfo[] }>;
  sessionRewind(args: { sessionId: string; turnNo: number }): Promise<{
    ok: boolean;
    error?: string;
    restored?: string[];
    deleted?: string[];
    unrestorable?: string[];
    /**
     * 随本次回滚一并退回的计划。
     * 此前主进程已返回该字段但类型未声明，渲染端只能从 notify 文案看个数。
     */
    plansDropped?: import("./ipc").RewoundPlanDto[];
  }>;
  sessionRawLog(sessionId: string): Promise<{ lines: string[] }>;
  fsList(args: { sessionId: string; path?: string }): Promise<{
    entries: { name: string; type: "file" | "dir" }[];
  }>;
  fsReadFile(args: { sessionId: string; path: string }): Promise<{ content: string }>;

  mcpDiscover(): Promise<{ sources: McpImportSource[] }>;
  mcpCatalog(): Promise<{ items: McpCatalogItem[] }>;
  mcpProbe(args: { server: McpServer }): Promise<McpProbeResult>;
  /** 列出某个 MCP 服务器的工具（设计器选择 operation）。 */
  mcpToolsList?(args: { name: string }): Promise<{
    ok: boolean;
    error?: string;
    tools?: { name: string; title?: string; description?: string }[];
  }>;
  mcpInject(): Promise<McpInjectResult>;
  /** 通知器测试发送（不经过工作流）。 */
  notifierTest?(args: { id: string }): Promise<{ ok: boolean; error?: string }>;
  skillsList(args: { cwd?: string }): Promise<{ skills: SkillListItem[] }>;
  /** 会话蒸馏为 Skill（写入 <cwd|home>/.agents/skills/<name>/SKILL.md） */
  skillsCreate(args: {
    scope: "project" | "global";
    cwd?: string;
    name: string;
    content: string;
  }): Promise<{ ok: boolean; path?: string; error?: string }>;
  pluginsList(): Promise<{ plugins: PluginInfo[] }>;
  pluginsInstall(): Promise<{
    ok: boolean;
    name?: string;
    error?: string;
    upgraded?: boolean;
    upgradeBlocked?: boolean;
  }>;
  pluginsInstallZip(): Promise<{
    ok: boolean;
    name?: string;
    error?: string;
    upgraded?: boolean;
    upgradeBlocked?: boolean;
  }>;
  pluginsCatalogFetch(): Promise<{
    ok: boolean;
    catalog: import("./plugin-catalog").PluginCatalog;
    source?: "url" | "empty";
    error?: string;
  }>;
  pluginsCatalogInstall(args: {
    name: string;
    version: string;
    force?: boolean;
  }): Promise<{
    ok: boolean;
    name?: string;
    error?: string;
    upgraded?: boolean;
    upgradeBlocked?: boolean;
    publisher?: string;
  }>;
  pluginsUninstall(name: string): Promise<{ ok: boolean; error?: string }>;
  awfProxy(args: { path: string; method?: string; body?: unknown }): Promise<AwfProxyResult>;
  awfProbeEndpoint?(args: {
    url: string;
    method?: string;
    authToken?: string;
    body?: unknown;
  }): Promise<import("./ipc").AwfEndpointProbeResult>;
  awfImportGlobal(args: {
    templateId?: string;
    id?: string;
    kind?: "template" | "catalog" | "share";
    authorHint?: { email?: string; name?: string; userId?: number };
  }): Promise<{ ok: boolean; name?: string; file?: string; error?: string }>;
  awfImportTemplate(args: {
    templateId?: string;
    id?: string;
    kind?: "template" | "catalog" | "share";
    projectCwd: string;
    authorHint?: { email?: string; name?: string; userId?: number };
  }): Promise<{
    ok: boolean;
    file?: string;
    error?: string;
  }>;
  awfAuth(args: {
    action: import("./ipc").AwfAuthAction;
    email?: string;
    password?: string;
    displayName?: string;
  }): Promise<import("./ipc").AwfAuthResult>;
  awfNode?(args: {
    action: import("./ipc").AwfNodeAction;
    name?: string;
    capabilities?: string[];
    concurrency?: number;
    advertisePalette?: boolean;
  }): Promise<import("./ipc").AwfNodeStatus>;
  awfVasAgent?(args: {
    action: import("./ipc").AwfVasAgentAction;
    code?: string;
  }): Promise<import("./ipc").AwfVasAgentStatus>;
  vasDiscovery?(args: {
    action: import("./ipc").VasDiscoveryAction;
    policy?: import("./discovery-policy").DiscoveryPolicy;
  }): Promise<import("./ipc").VasDiscoveryStatus>;
  awfRemoteRun?(args: {
    workflowId: number | string;
    params?: Record<string, string>;
    timeoutMs?: number;
    pollIntervalMs?: number;
  }): Promise<import("./ipc").AwfRemoteRunResult>;
  auditRecent(limit?: number): Promise<{ entries: AuditEntry[] }>;
  notesList(sessionId: string): Promise<{ notes: NoteInfo[] }>;
  notesRead(args: { sessionId: string; name: string }): Promise<{ content: string }>;
  notesWrite(args: {
    sessionId: string;
    name: string;
    content: string;
    cwd?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  notesDelete(args: { sessionId: string; name: string }): Promise<{ ok: boolean; error?: string }>;
  knowledgeList?(args?: {
    scope?: import("./knowledge").KnowledgeScope | "all";
  }): Promise<{ documents: import("./knowledge").KnowledgeDocument[] }>;
  knowledgeGet?(args: {
    scope: import("./knowledge").KnowledgeScope;
    id: string;
  }): Promise<{
    ok: boolean;
    document?: import("./knowledge").KnowledgeDocument;
    body?: string;
    error?: string;
  }>;
  knowledgeUpsert?(args: {
    scope: import("./knowledge").KnowledgeScope;
    title: string;
    body: string;
    tags?: string[];
    id?: string;
    enabled?: boolean;
    priority?: number;
    category?: string;
    domain?: string;
  }): Promise<{
    ok: boolean;
    document?: import("./knowledge").KnowledgeDocument;
    error?: string;
  }>;
  knowledgeDelete?(args: {
    scope: import("./knowledge").KnowledgeScope;
    id: string;
  }): Promise<{ ok: boolean; error?: string }>;
  knowledgeRetrieve?(
    args: import("./knowledge").KnowledgeRetrieveQuery,
  ): Promise<import("./knowledge").KnowledgeRetrieveResult>;
  knowledgeGetContext?(args: {
    query: string;
    scope?: import("./knowledge").KnowledgeScope | "all" | import("./knowledge").KnowledgeScope[];
    tags?: string[];
    category?: string;
    domain?: string;
  }): Promise<{
    context: string;
    embedding?: import("./knowledge").KnowledgeEmbeddingStatus;
  }>;
  knowledgeTeamRefresh?(): Promise<import("./knowledge").KnowledgeTeamRefreshResult>;
  knowledgeExportPack?(args?: {
    scope?: "project" | "global" | "all";
    docIds?: string[];
    studyOnly?: boolean;
    title?: string;
    summary?: string;
    license?: string;
    tags?: string[];
    priceCredits?: number;
    redistributableSources?: boolean;
  }): Promise<
    | { ok: true; pack: import("./knowledge-pack").KnowledgePackV1 }
    | { ok: false; error: string }
  >;
  knowledgePublishAwf?(args?: {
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
  }): Promise<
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
    | { ok: false; error: string; needsLogin?: boolean }
  >;
  knowledgeInstallAwfPack?(args: {
    packId: number;
    priceCredits?: number;
    entitled?: boolean;
    shareToken?: string;
    teamId?: string | number;
    skipPurchase?: boolean;
  }): Promise<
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
      }
  >;
  knowledgeImportNotes?(args?: {
    scope?: "project" | "global";
  }): Promise<import("./knowledge").KnowledgeNotesImportResult>;
  knowledgeGraph?(args?: {
    scope?: import("./knowledge").KnowledgeScope | "all";
  }): Promise<import("./knowledge").KnowledgeGraphSnapshot>;
  knowledgeGraphWrite?(
    args: import("./knowledge").KnowledgeGraphWriteArgs,
  ): Promise<import("./knowledge").KnowledgeGraphWriteResult>;
  knowledgeEmbeddingModelList?(): Promise<{
    models: import("./embedding-catalog").EmbeddingModelStatus[];
    /** 本机模型根目录（默认 ~/.vas/kb-models） */
    rootDir?: string;
  }>;
  knowledgeEmbeddingModelDownload?(args: {
    catalogId: string;
  }): Promise<{ ok: boolean; jobId?: string; error?: string }>;
  knowledgeEmbeddingModelCancel?(args: {
    jobId: string;
  }): Promise<{ ok: boolean }>;
  knowledgeEmbeddingModelProbe?(args: {
    catalogId: string;
  }): Promise<
    | { ok: true; dim: number; ms: number; modelPath: string }
    | { ok: false; error: string; ms?: number }
  >;
  onKnowledgeEmbeddingModelProgress?(
    handler: (progress: import("./embedding-catalog").EmbeddingDownloadProgress) => void,
  ): () => void;
  learningList?(args?: {
    projectPath?: string;
  }): Promise<{ jobs: import("./learning").LearningJob[] }>;
  learningEnqueue?(
    args: import("./learning").LearningEnqueueArgs,
  ): Promise<
    | { ok: true; job: import("./learning").LearningJob }
    | { ok: false; error: string }
  >;
  learningPause?(args: {
    id: string;
  }): Promise<
    | { ok: true; job: import("./learning").LearningJob }
    | { ok: false; error: string }
  >;
  learningRetry?(args: {
    id: string;
  }): Promise<
    | { ok: true; job: import("./learning").LearningJob }
    | { ok: false; error: string }
  >;
  learningCancel?(args: {
    id: string;
  }): Promise<
    | { ok: true; job: import("./learning").LearningJob }
    | { ok: false; error: string }
  >;
  learningConfirm?(args: {
    id: string;
    draft: string;
    title?: string;
    target: "knowledge" | "skill-pending";
    createBeadsIssue?: boolean;
  }): Promise<
    | {
        ok: true;
        job: import("./learning").LearningJob;
        knowledgeDocId?: string;
        beadsCreateHint?: string;
      }
    | { ok: false; error: string }
  >;
  learningAnnotate?(args: {
    scope: import("./knowledge").KnowledgeScope;
    projectPath?: string;
    docId: string;
    anchor: string;
    note: string;
  }): Promise<
    | { ok: true; document: import("./knowledge").KnowledgeDocument }
    | { ok: false; error: string }
  >;
  onLearningChanged?(
    handler: (payload: { jobs: import("./learning").LearningJob[] }) => void,
  ): () => void;
  systemMetrics(): Promise<SystemMetricsSnapshot>;
  projectIssues(args: { cwd?: string }): Promise<ProjectIssuesResult>;
  projectIssuesBatch?(args: {
    cwds: string[];
  }): Promise<{
    results: Array<{ cwd: string; name: string; result: ProjectIssuesResult }>;
  }>;
  vasAgentChat?(args: {
    mode: import("./vas-agent-skills").VasAgentSkillId;
    text: string;
    context?: string;
    model?: string;
    reset?: boolean;
    subAgentId?: string;
    collabKnowledge?: import("./collab-scope").CollabScope["knowledge"];
    loopId?: string;
    runId?: string;
  }): Promise<
    | {
        ok: true;
        reply: string;
        model: string;
        messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
      }
    | { ok: false; error: string; messages?: Array<{ role: "user" | "assistant" | "system"; content: string }> }
  >;
  vasAgentReset?(args?: {
    mode?: import("./vas-agent-skills").VasAgentSkillId;
    subAgentId?: string;
  }): Promise<{ ok: true }>;
  vasAgentHistory?(args: {
    mode: import("./vas-agent-skills").VasAgentSkillId;
    subAgentId?: string;
  }): Promise<{ messages: Array<{ role: "user" | "assistant" | "system"; content: string }> }>;
  vasAgentHistoryAll?(): Promise<{
    threads: Array<{
      threadKey: string;
      mode: string;
      subAgentId?: string;
      messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
    }>;
  }>;
  sessionPermissionMode(args: {
    sessionId: string;
    mode: "default" | "auto-accept" | "readonly";
  }): Promise<{ ok: boolean }>;
  sessionWorkflowStart(args: {
    sessionId: string;
    yaml?: string;
    workflowName?: string;
    params?: Record<string, unknown>;
    resume?: import("./workflow-breakpoint-resume").WorkflowResumeSeed;
  }): Promise<{ ok: boolean; runId?: string; error?: string }>;
  sessionWorkflowAbort(args: {
    sessionId: string;
    runId: string;
  }): Promise<{ ok: boolean; error?: string }>;
  workspaceStats(): Promise<import("./ipc").WorkspaceStats>;
  workspacePrune(): Promise<{ prunedArchives: number; prunedCheckpoints: number; freedBytes: number }>;
  workspaceClear(args: { category: "archives" | "checkpoints" | "auditLog" }): Promise<{ ok: boolean; cleared: number }>;
  /** 会话级工作区后端：探测 / 合并 / 提交 */
  workspaceStatus(args?: { sessionId?: string; cwd?: string }): Promise<import("./workspace").WorkspaceStatus>;
  workspaceMerge(sessionId: string): Promise<import("./workspace").WorkspaceMergeResult>;
  workspaceCommit(sessionId: string): Promise<{
    ok: boolean;
    error?: import("./workspace").WorkspaceIssue;
  }>;
  workspaceConflicts(sessionId: string): Promise<{
    ok: boolean;
    text?: string;
    error?: import("./workspace").WorkspaceIssue;
  }>;
  workspaceResolveConflict(args: {
    sessionId: string;
    conflictId: string;
    choice: "branch" | "layer" | "working-tree";
  }): Promise<{ ok: boolean; error?: import("./workspace").WorkspaceIssue }>;
  workspacePublish(sessionId: string): Promise<{
    ok: boolean;
    text?: string;
    error?: import("./workspace").WorkspaceIssue;
  }>;
  workspaceList(): Promise<{ workspaces: import("./workspace").WorkspaceSessionInfo[] }>;
  workspaceRemove(sessionId: string): Promise<import("./workspace").WorkspaceReleaseResult>;
  /** LayerFS 只读查询（官方 CLI 输出为 preview 文本，原样透传） */
  layerfsStatus(): Promise<{ ok: boolean; text?: string; error?: import("./workspace").WorkspaceIssue }>;
  layerfsBranches(): Promise<{ ok: boolean; text?: string; error?: import("./workspace").WorkspaceIssue }>;
  layerfsCommits(): Promise<{ ok: boolean; text?: string; error?: import("./workspace").WorkspaceIssue }>;
  trashList(): Promise<{ entries: import("./ipc").TrashEntry[] }>;
  trashRestore(sessionId: string): Promise<{ ok: boolean; error?: string }>;
  trashPurge(sessionId?: string): Promise<{ ok: boolean; purged: number; error?: string }>;
  shellOpenExternal(args: { cwd: string }): Promise<{ ok: boolean; error?: string }>;
  shellOpenPath(args: { path: string }): Promise<{ ok: boolean; error?: string }>;
  /** 系统默认应用打开文件（绝对路径、已存在的常规文件） */
  shellOpenFile(args: { path: string }): Promise<{ ok: boolean; error?: string }>;
  /** 系统浏览器打开 URL（仅 http/https/file） */
  shellOpenUrl(args: { url: string }): Promise<{ ok: boolean; error?: string }>;
  projectGitInfo(args: { cwd: string }): Promise<{ ok: boolean; branch?: string; root?: string; error?: string }>;
  windowToggleMaximize(): Promise<{ maximized: boolean }>;
  windowState(): Promise<{ maximized: boolean }>;
  /** 工作流产出：保存文本文件（对话框） */
  exportSaveText(args: {
    content: string;
    defaultPath: string;
    filters?: import("./ipc").ExportSaveFilter[];
  }): Promise<import("./ipc").ExportSaveResult>;
  /** HTML → PDF（隐藏窗口 printToPDF + 保存对话框） */
  exportHtmlToPdf(args: {
    html: string;
    defaultPath?: string;
  }): Promise<import("./ipc").ExportSaveResult>;
  /** HTML → PNG（隐藏窗口 capturePage + 保存对话框） */
  exportHtmlToPng(args: {
    html: string;
    defaultPath?: string;
  }): Promise<import("./ipc").ExportSaveResult>;
  /** 研读：读取 PDF 原始字节（上限 300 MB，不经 base64） */
  studyReadPdf(args: { path: string }): Promise<import("./ipc").StudyReadPdfResult>;
  /** 研读本地状态（取代 localStorage）：全量读取 */
  studyStateGetAll(): Promise<
    { ok: true; entries: Record<string, { value: string; rev: number }> } | { ok: false; error?: string }
  >;
  /** 研读本地状态：单键写（value=null 删除；baseRev 防并发覆盖） */
  studyStateSet(args: {
    key: string;
    value: string | null;
    baseRev?: number;
  }): Promise<import("./study-kv").StudyKvSetResult>;
  /** 研读：保存图表/公式原图裁切（PNG data URL → 本地文件路径，供点击解释时送给助读） */
  studySaveCrop(args: {
    docKey: string;
    id: string;
    dataUrl: string;
  }): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  /** 研读：论文翻译后台任务（开始/暂停/恢复/查询/删除） */
  studyTranslate(
    args: import("./study-translate").StudyTranslateRequest,
  ): Promise<import("./study-translate").StudyTranslateResult>;
  /** 研读：图解的只读一次性生成与取消；不创建会话，不离开阅读器 */
  studyVisual?(
    args: import("./study-visual").StudyVisualRequest,
  ): Promise<import("./study-visual").StudyVisualGenerateResult>;
  /** 研读：翻译任务进度事件（按批流式；含新增译文） */
  onStudyTranslateEvent(
    handler: (ev: import("./study-translate").TranslateProgressEvent) => void,
  ): () => void;
  /** 研读：把批注写成真 PDF 批注的原文副本（原文件不变；保存对话框） */
  studyExportAnnotatedPdf(args: {
    path: string;
    annotations: import("./study-pdf-annotate").StudyPdfExportAnnotation[];
    /** 编辑后的目录/书签树（写入标准 Outline + Info.ReaderNavigation） */
    navigation?: import("./study-nav-tree").NavExportItem[];
    defaultPath?: string;
  }): Promise<import("./ipc").StudyAnnotatedPdfResult>;
  /** 读本地文件供内部预览（md/html/pdf/image） */
  exportReadPreview(args: { path: string }): Promise<import("./ipc").ExportPreviewReadResult>;
  automationList(): Promise<{
    rules: import("./ipc").AutomationRuleView[];
    history: import("./ipc").AutomationRunRecord[];
  }>;
  automationSave(rule: unknown): Promise<{ ok: boolean; rule?: import("./ipc").AutomationRuleView; error?: string }>;
  automationDelete(ruleId: string): Promise<{ ok: boolean }>;
  automationRunNow(ruleId: string): Promise<{ ok: boolean; error?: string }>;
  automationWorkflows(cwd: string): Promise<{ names: string[] }>;
  /** 用量账本（时间大师：本地 token 估算源） */
  usageLedger(): Promise<{ entries: import("./ipc").UsageLedgerEntry[] }>;
  usageTurns(limit?: number): Promise<{ entries: import("./usage-turns").TurnUsageRecord[] }>;
  dogfoodReport(): Promise<{ report: import("./dogfood").DogfoodReport }>;
  dogfoodExport(args: { format: "csv" | "json" }): Promise<{ ok: boolean; path?: string; error?: string }>;
  /** 内置 MCP 能力（browser use / computer use）条目 */
  builtinMcp(): Promise<{ entries: import("./ipc").BuiltinMcpInfo[] }>;
  workflowTemplatesList(): Promise<{ templates: WorkflowTemplate[] }>;
  workflowTemplateApply(args: { id: string; cwd: string }): Promise<{ ok: boolean; path?: string; error?: string }>;
  workflowTemplateSave?(args: {
    yaml: string;
    name?: string;
    id?: string;
    description?: string;
    sourceWorkflowName?: string;
  }): Promise<{ ok: boolean; template?: WorkflowTemplate; error?: string }>;
  workflowTemplateDelete?(args: { id: string }): Promise<{ ok: boolean; error?: string }>;
  workflowFileRead(args: { cwd: string; name: string }): Promise<{ ok: boolean; content?: string; error?: string }>;
  workflowFileSave(args: { cwd: string; name: string; content: string }): Promise<{ ok: boolean; path?: string; error?: string }>;
  workflowFileDelete(args: { cwd: string; name: string }): Promise<{ ok: boolean; error?: string }>;
  workflowFileRename?(args: {
    cwd: string;
    from: string;
    to: string;
    content?: string;
  }): Promise<{ ok: boolean; path?: string; error?: string }>;
  /** 合并工作流列表（项目库 + 全局库，项目优先 + 分区标注） */
  workflowScopedList(args: { cwd: string }): Promise<{ workflows: ScopedWorkflow[] }>;
  /** 全局库读写删（限制在 userData/workflow-global/） */
  workflowGlobalRead(args: { name: string }): Promise<{ ok: boolean; content?: string; error?: string }>;
  workflowGlobalSave(args: { name: string; content: string }): Promise<{ ok: boolean; error?: string }>;
  workflowGlobalDelete(args: { name: string }): Promise<{ ok: boolean; error?: string }>;
  workflowGlobalRename?(args: {
    from: string;
    to: string;
    content?: string;
  }): Promise<{ ok: boolean; path?: string; error?: string }>;
  /** 把全局工作流复制进目标项目（global → <cwd>/.vca/workflows） */
  workflowGlobalCopyToProject(args: { name: string; cwd: string }): Promise<{ ok: boolean; error?: string }>;
  workflowSettingsGet(): Promise<import("./workflow-settings").WorkflowSettings>;
  workflowSettingsSet(
    settings: import("./workflow-settings").WorkflowSettings,
  ): Promise<import("./workflow-settings").WorkflowSettings>;
  workflowModelRoutes(): Promise<{ routes: import("./workflow-settings").WorkflowModelRoute[] }>;
  /** JEV OpenAI 兼容难度分类 */
  intentClassifyDifficulty?(args: {
    text: string;
    model?: string;
  }): Promise<
    | { ok: true; difficulty: "easy" | "standard" | "hard"; source: "jev" | "fallback" }
    | { ok: false; error: string }
  >;
  /** 自由流节流关键节点：review 路由 Host LLM 一次性审核 */
  freeFlowThrottleReview?(args: {
    kind: "plan" | "stage";
    excerpt: string;
    model?: string;
  }): Promise<
    | { ok: true; text: string; route: string }
    | { ok: false; error: string }
  >;
  /** 读取本地领域目录缓存（无则写内置种子） */
  domainCatalogGet?(): Promise<import("./ipc").DomainCatalogResult>;
  /** 从 AWF 刷新领域目录；失败回落缓存/内置 */
  domainCatalogRefresh?(): Promise<import("./ipc").DomainCatalogResult>;
  workflowCatalogGet?(): Promise<import("./ipc").WorkflowCatalogResult>;
  workflowCatalogRefresh?(): Promise<import("./ipc").WorkflowCatalogResult>;
  workflowCatalogLocalSet?(
    local: import("./workflow-catalog").WorkflowCatalogLocal,
  ): Promise<import("./ipc").WorkflowCatalogResult>;
  workflowCatalogLocalGet?(): Promise<import("./ipc").WorkflowCatalogLocalResult>;
  /** 设计器「能力工具」目录快照（模型 / MCP / 技能 / 工具 / 通知）。 */
  workflowCapabilityToolCatalog?(args: {
    cwd?: string;
    domains?: { id: string; title: string }[];
  }): Promise<import("./capability-tool-catalog").CapabilityToolCatalogSnapshot>;
  /** 本机步骤模型固定（step pin）：只落 userData，不写项目 YAML。 */
  workflowStepPinsGet?(args: {
    uid?: string | null;
    name?: string | null;
    scope?: string | null;
  }): Promise<{ ok: boolean; key: string | null; pins: Record<string, string> }>;
  workflowStepPinsSet?(args: {
    uid?: string | null;
    name?: string | null;
    scope?: string | null;
    pins: Record<string, string>;
  }): Promise<{
    ok: boolean;
    key: string | null;
    pins?: Record<string, string>;
    error?: string;
  }>;
  workflowDesign(args: {
    prompt: string;
    yaml?: string;
    mode?: "create" | "modify";
    capability?: string;
    model?: string;
    costBias?: import("./model-pricing").DesignCostBias;
  }): Promise<{
    ok: boolean;
    yaml?: string;
    error?: string;
    model?: string;
    validation?: { ok: boolean; errors: { path: string; message: string }[] };
  }>;
  workflowOpenAiHttp?(args: {
    action: import("./ipc").WorkflowOpenAiHttpAction;
    enabled?: boolean;
    port?: number;
    token?: string;
    middleware?: import("./llm-gateway-middleware").LlmGatewayMiddleware[];
  }): Promise<
    | import("./ipc").WorkflowOpenAiHttpStatus
    | { calls: import("./workflow-openai-calls").WorkflowOpenAiCallRecord[] }
  >;
  workflowCollab?(args: import("./workflow-collab").WorkflowCollabRequest): Promise<
    import("./workflow-collab").WorkflowCollabResult
  >;
  workflowTaskref?(args: {
    action: "list" | "upsert" | "remove" | "find";
    ref?: import("./collab-scope").VasTaskRef;
    id?: string;
    note?: string;
    issueId?: string;
    loopId?: string;
    runId?: string;
  }): Promise<{
    ok: boolean;
    error?: string;
    refs?: Array<import("./collab-scope").VasTaskRef & { id: string; updatedAt: string; note?: string }>;
    ref?: (import("./collab-scope").VasTaskRef & { id: string; updatedAt: string; note?: string }) | null;
    marker?: string;
  }>;
  workflowLoopSummaryExport?(args: {
    loopId: string;
  }): Promise<import("./loop-summary").LoopSummaryExportResult>;
  workflowLoopSummaryImport?(): Promise<import("./loop-summary").LoopSummaryImportOutcome>;
  workflowLoopSummaryGet?(args: {
    loopId: string;
  }): Promise<import("./loop-summary").LoopSummaryGetResult>;
  controlPlane?(args: {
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
  }): Promise<unknown>;
  onControlPlaneEvent?(handler: (envelope: unknown) => void): () => void;
  providersDiscoverModels(args: {
    kind: import("./providers").ProviderKind;
    baseURL: string;
    apiKey?: string;
    /** 该套餐是否经 settings.networkProxy */
    useProxy?: boolean;
  }): Promise<
    | { ok: true; models: { id: string; name: string; contextWindow?: number; maxTokens?: number }[]; url: string }
    | { ok: false; error: string }
  >;
  /** 探测本机 Magpie 统一网关是否在线 */
  providersMagpieProbe?(): Promise<
    | {
        ok: true;
        version?: string;
        openaiBaseURL: string;
        anthropicBaseURL: string;
        suggestedApiKey: string;
        settingsPath?: string;
      }
    | {
        ok: false;
        error: string;
        openaiBaseURL: string;
        anthropicBaseURL: string;
        suggestedApiKey: string;
        settingsPath?: string;
      }
  >;
  /** 同步公开模型单价（返回 models；由渲染端 settingsSet 落盘） */
  providersSyncPricing?(args: {
    providerId: string;
    catalogUrl?: string;
    useLlmAssist?: boolean;
    forceLlmAssist?: boolean;
    assistModel?: string;
  }): Promise<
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
  workflowTranscriptGet(args: {
    cwd: string;
    runId: string;
    limit?: number;
  }): Promise<
    | { ok: true; lines: { raw: string; parsed?: unknown }[]; path: string }
    | { ok: false; error: string }
  >;
  workflowUsageStats?(args: {
    cwd: string;
  }): Promise<{ ok: true; rows: import("./workflow-usage-stats").WorkflowUsageRow[] } | { ok: false; error: string }>;
  shellExec(args: { consoleId: string; cwd: string; command: string }): Promise<{ ok: boolean; error?: string }>;
  shellKill(consoleId: string): Promise<{ ok: boolean }>;

  /** 会话归档（跨应用重启恢复） */
  sessionArchive(archive: ArchivedSession): Promise<{ ok: boolean; error?: string }>;
  sessionArchives(): Promise<{ archives: ArchivedSessionSummary[] }>;
  sessionArchiveLoad(sessionId: string): Promise<{ archive?: ArchivedSession; error?: string }>;
  sessionArchiveDelete(sessionId: string): Promise<{ ok: boolean; error?: string }>;
  appFlushDone(): Promise<{ ok: true }>;
  /** 退出确认结果：proceed=true 表示已终止任务并刷盘，可销毁窗口/退出 */
  appQuitDecision(args: { proceed: boolean }): Promise<{ ok: true }>;

  pickFolder(): Promise<string | null>;
  /**
   * Electron ≥32：从 `<input type="file">` 的 File 取本机绝对路径。
   * 渲染进程不再有 File.path，须经 preload webUtils.getPathForFile。
   */
  getPathForFile?(file: import("./local-file-paths").LocalFileLike): string;
  onAgentEvent(handler: (envelope: { sessionId: string; event: AgentEvent }) => void): () => void;
  /** 主进程退出前请求渲染端刷盘归档 */
  onAppFlushSessions(handler: () => void): () => void;
  /** 主进程请求优雅退出（渲染端检查进行中任务并弹确认） */
  onAppQuitRequest(handler: () => void): () => void;
  /** 主进程全局通知（如回收站定期提醒） */
  onAppNotice(handler: (notice: { level: "info" | "warning" | "error"; message: string }) => void): () => void;
  /** 内置控制台流（输出/退出码/cd 事件） */
  onShellEvent(handler: (event: import("./ipc").ShellConsoleEvent) => void): () => void;
  /** 窗口状态推送（最大化/还原） */
  onWindowEvent(handler: (state: { maximized: boolean }) => void): () => void;
}
