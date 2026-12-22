import { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } from "electron";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { SessionManager } from "./session-manager";
import { WorkspaceManager } from "./workspace-backend";
import { workspaceProjectPath } from "../shared/workspace";
import { beginTurn as checkpointBeginTurn, listCheckpoints, rewind as checkpointRewind } from "./checkpoints";
import { appendAudit, initAuditLog, readRecentAudit } from "./audit-log";
import { ensureProjectContext, injectProjectContext, planProjectContextInjection } from "./project-context";
import { deleteNote, listNotes, readNote, writeNote } from "./notes";
import {
  buildKnowledgeConsultContextAsync,
  mergeConsultContext,
  resolveChatCollabKnowledge,
} from "./knowledge-inject";
import type { CollabScope } from "../shared/collab-scope";
import {
  chunkMarkdownText,
  KnowledgeStore,
  knowledgeRoots,
  newKnowledgeDocId,
} from "./knowledge-store";
import { importNotesIntoKnowledge } from "./knowledge-notes-import";
import {
  createLearningPathsResolver,
  LearningJobService,
} from "./learning-jobs";
import type { LearningEnqueueArgs } from "../shared/learning";
import { defaultKbModelsRootDir, EmbeddingModelStore } from "./embedding-model-store";
import { findEmbeddingCatalogEntry } from "../shared/embedding-catalog";
import { clearLocalEmbedderCache, probeLocalEmbedding } from "./local-embedding-engine";
import {
  clampKnowledgePriority,
  sanitizeKnowledgeLabel,
  type KnowledgeGraphWriteArgs,
  type KnowledgeScope,
} from "../shared/knowledge";
import { buildKnowledgePackV1, selectStudyPackSources } from "../shared/knowledge-pack";
import {
  knowledgePackDownloadUrl,
  prepareKnowledgePackInstall,
  publishKnowledgePackToAwf,
} from "../shared/awf-knowledge-publish";
import { collectSystemMetrics } from "./metrics";
import { queryProjectIssues } from "./task-query";
import {
  configureVasAgentHistoryStore,
  gatherRecentProjectIssues,
  getVasAgentHistory,
  listVasAgentHistoryThreads,
  parseVasAgentMode,
  resetVasAgentHistory,
  runVasAgentChat,
} from "./vas-agent";
import { setPermissionMode, type SessionPermissionMode } from "./permission-mode";
import { getWorkspaceStats, pruneWorkspace, clearAllArchives, clearAllCheckpoints, clearAuditLog, resetStatsCache } from "./workspace-stats";
import { listTrash, restoreFromTrash, purgeTrash, getTrashSize } from "./trash";
import { createConsoleManager, type ShellConsoleEvent } from "./shell-entry";
import { registerShellIpc } from "./shell-ipc";
import { assertShellAccessiblePath } from "../shared/shell-path-policy";
import { sanitizeExportAnnotations } from "../shared/study-pdf-annotate";
import { writeAnnotatedPdf } from "./study-annotated-pdf";
import type { NavExportItem } from "../shared/study-nav-tree";
import { StudyStateStore } from "./study-state-store";
import { StudyTranslateService } from "./study-translate-service";
import { saveStudyCrop } from "./study-crop-store";
import { listWorkflowTemplates, applyWorkflowTemplate, saveUserWorkflowTemplate, deleteUserWorkflowTemplate } from "./workflow-templates";
import {
  getWorkflowSettingsPath,
  listWorkflowModelRoutes,
  loadWorkflowSettings,
  pruneStaleWorkflowBindings,
  saveWorkflowSettings,
} from "./workflow-settings";
import { pruneUnavailableModelProfileRoutes } from "../shared/model-profiles";
import { discoverProviderModels } from "./provider-models";
import { setNetworkProxySettingsAccessor } from "./network-proxy";
import { readWorkflowTranscript } from "./workflow-transcript";
import { listWorkflowUsage } from "./workflow-usage-stats";
import {
  buildWorkflowLlmRoutes,
  coerceWorkflowLlmRoute,
  completeWorkflowLlm,
  pickWorkflowLlmRoute,
} from "./workflow-llm";
import { refreshLiveSessionProviderCatalogs } from "./refresh-provider-catalogs";
import { AwfNodeService } from "./awf-node";
import { AwfVasAgentService } from "./awf-vas-agent";
import { DiscoveryPolicyStore } from "./vas-discovery";
import { getOrCreateDeviceId } from "./secret-box";
import { sanitizeDiscoveryPolicy } from "../shared/discovery-policy";
import type { VasDiscoveryStatus } from "../shared/ipc";
import { designWorkflowYaml } from "./workflow-design";
import { classifyDifficultyWithJev } from "./jev-classify";
import { runFreeFlowThrottleReview } from "./free-flow-throttle-review";
import { sanitizeWorkflowResumeSeed } from "../shared/workflow-breakpoint-resume";
import { WorkflowOpenAiHttpServer } from "./workflow-openai-http";
import { ControlPlane } from "./control-plane";
import { ControlPlaneHttpServer } from "./control-plane-http";
import {
  buildLoopSummaryForLoop,
  executeCollabOp,
  importLoopSummaryText,
  readCollabLoop,
} from "./workflow-collab";
import { serializeLoopSummary } from "../shared/loop-summary";
import { findTaskRef, listTaskRefs, removeTaskRef, upsertTaskRef } from "./taskref-store";
import { formatVasTaskRefMarker } from "../shared/collab-scope";
import {
  isPermissionModePolicy,
  isVasModule,
  type VasModule,
  type VasSurfaceKind,
} from "../shared/shell-morph";
import { readGitInfo } from "./project-info";
import { readGitDiff, readGitStatus, revertGitFile } from "./git-porcelain";
import type { PromptDispatchMode } from "../shared/shell";
import {
  createAutomationScheduler,
  describeSchedule,
  listWorkflowsOf,
  nextRunAt,
  sanitizeRule,
  type AutomationScheduler,
} from "./automations";
import { createUsageLedger, type UsageLedger } from "./usage-ledger";
import { dailyTokenUsage } from "../shared/quota";
import { createTurnUsageLedger, type TurnUsageLedger } from "./usage-turns";
import { computeDogfood, turnsToCsv } from "../shared/dogfood";
import { resolveModelClass } from "../shared/providers";
import { isMaskedSecret } from "../shared/secret-mask";
import { builtinMcpServers } from "./builtin-mcp";
import {
  buildResourceInvokeHost,
  builtinResourceDescriptors,
  createInfoInprocTools,
  currentDiscovered,
  currentManagedGrants,
  currentResourceGrantLayers,
} from "./resource-runtime";
import { INFO_TOOL_URIS, infoToolGrantUris } from "../shared/info-endpoints";
import { setWorkflowResourceHost } from "./kernels/acp/adapter";
import { setWorkflowKnowledgeHost } from "./kernels/acp/adapter";
import { setWorkflowAwfCancelHost, setWorkflowAwfTaskHost } from "./kernels/acp/adapter";
import { retrieveForWorkflowStep } from "./workflow-knowledge";
import { buildAwfExternalRef, dispatchAwfTask } from "./awf-task-dispatch";
import { setLlmInfoToolBinding } from "./kernels/llm/adapter";
import { SettingsStore, sanitizeMcpServer } from "./settings";
import type { McpServer } from "../shared/settings";
import { probeKernels, buildStartArgs, assembleStartOptions, mockAgentFile } from "./kernels/registry";
import { createQuitDecider } from "./quit-decision";
import { isMissingPiSessionError, isPiStartupExitError } from "./kernels/pi/adapter";
import { lookupPiSessionFile } from "./kernels/pi/session-storage";
import { listWithinCwd, readWithinCwd, writeWithinCwd } from "./kernels/acp/fs-guard";
import { setWorkflowEphemeralTaskHost } from "./kernels/acp/adapter";
import { runEphemeralTaskKernel } from "./workflow-ephemeral-task";
import {
  deleteGlobalWorkflow,
  listGlobalWorkflows,
  readGlobalWorkflow,
  renameGlobalWorkflow,
  writeGlobalWorkflow,
} from "./workflow-global-store";
import { isSafeWorkflowStem, mergeWorkflowLists, type ScopedWorkflow } from "../shared/workflow-scope";
import { readWorkflowEnabled, readWorkflowUid, renameWorkflowYaml } from "../shared/workflow-identity";
import {
  discoverImportSources,
  filterMcpByAllow,
  injectMcpToKernels,
  probeMcpServer,
  defaultInjectPaths,
  writeSessionMcpOverlay,
  type SessionMcpOverlay,
} from "./mcp";
import { McpClient } from "./mcp-client";
import { testNotifier } from "./notifier-tools";
import { createSkill, discoverSkills } from "./skills";
import {
  collectPluginHooks,
  collectPluginMcpServers,
  collectPluginSkillRoots,
  discoverPlugins,
  formatPluginInstallConfirm,
  installPlugin,
  installPluginFromZip,
  previewPluginInstall,
  uninstallPlugin,
  type InstallPluginResult,
  type PluginInstallPreview,
} from "./plugins";
import { extractZipArchive, findPluginRootInExtract } from "./plugin-zip";
import { fetchAndAnnotatePluginCatalog, installFromCatalogEntry } from "./plugin-catalog";
import { emptyPluginCatalog, type PluginCatalog } from "../shared/plugin-catalog";
import { signatureStatusLabel } from "../shared/plugin-sign";
import {
  awfRequest,
  createAwfAuthedRequester,
  fetchDomainCatalog,
  fetchWorkflowCatalog,
  importPublicToProject,
  importPublicToGlobal,
  awfProbeCapabilityEndpoint,
  readAwfAuthMeta,
  writeAwfAuthMeta,
} from "./awf";
import { registerAwfAuthIpc } from "./awf-auth-ipc";
import { ensureDomainCatalogCache } from "./domain-catalog-cache";
import {
  ensureMergedCatalog,
  loadCatalogLocal,
  saveCatalogLocal,
} from "./workflow-catalog-cache";
import { collectCapabilityToolCatalog } from "./capability-tool-catalog";
import { applyLaunchStepPins, injectGlobalSubWorkflowSources } from "./workflow-launch";
import { deleteStepPinsForInput, setStepPinsForInput, stepPinsForInput } from "./workflow-step-pins";
import {
  loadGlobalResourceGrants,
  loadProjectResourceGrants,
  saveGlobalResourceGrants,
  saveProjectResourceGrants,
} from "./resource-store";
import {
  matchesGrant,
  parseResourceURI,
  type ResourceKindRules,
} from "../shared/resource-registry";
import { remoteRunAndWait } from "./awf-remote-run";
import {
  deleteArchive,
  listArchives,
  loadArchive,
  patchArchiveTitle,
  saveArchive,
} from "./session-archive";
import {
  IPC,
  type AgentEventEnvelope,
  type ArchivedSession,
  type AutomationRuleView,
  type ExportPreviewReadResult,
  type ExportSaveFilter,
  type ExportSaveResult,
  type StudyAnnotatedPdfResult,
  type StudyReadPdfResult,
} from "../shared/ipc";
import { mimeForPreviewKind, previewKindFromPath } from "../shared/output-preview";
import { isKnownKernelId } from "../shared/kernels";
import type { AgentEvent, ContentBlock, KernelId } from "../shared/protocol";
import type { Settings } from "./settings";

/**
 * Visual Agent Shell — Electron 主进程。
 *
 * 职责（参考 dsh-desktop 的薄壳思路）：
 * - 拥有内核子进程的完整生命周期（会话管理器）
 * - 持有桌面壳自身设置（userData/settings.json）
 * - 通过类型化 IPC 把统一事件流推给沙箱渲染端
 * 渲染端没有 Node 能力；内核进程永远不接触页面上下文。
 */

// 配置目录固定为无空格标识（与安装路径一致），避免内核子进程/下游脚本在含空格路径上出错。
// 必须在 requestSingleInstanceLock 与任何 getPath("userData") 之前设置。
app.setPath("userData", path.join(app.getPath("appData"), "visual-agent-shell"));

let mainWindow: BrowserWindow | null = null;
let settingsStore: SettingsStore;
let awfNode: AwfNodeService | null = null;
let awfVasAgent: AwfVasAgentService | null = null;
let discoveryPolicyStore: DiscoveryPolicyStore | null = null;
let workflowOpenAiHttp: WorkflowOpenAiHttpServer | null = null;
let controlPlane: ControlPlane | null = null;
let controlPlaneHttp: ControlPlaneHttpServer | null = null;
let sessions: SessionManager;
let workspaceManager: WorkspaceManager;
let shellConsoles: ReturnType<typeof createConsoleManager> | null = null;
let automations: AutomationScheduler | null = null;
let usageLedger: UsageLedger | null = null;
/** 回合级账本：timing 为壳层实测权威值，token 分项待内核协议扩展。 */
let turnUsage: TurnUsageLedger | null = null;
/** sessionId → 未闭合回合的累积状态（context.usage 最新值）。 */
const turnAcc = new Map<string, { turnNo: number; contextTokens?: number; tools: number }>();
/** 已注入过项目上下文的会话：回滚换新会话 id 后自然重新注水。 */
const contextInjectedSessions = new Set<string>();
/** sessionId → 内核上报的当前模型（记账时快照用；session.config 是权威来源）。 */
const sessionModels = new Map<string, string>();
/** 会话级 dogfood 统计（返工次数、是否崩溃）；会话收尾时落盘 */
const dogfoodSessions = new Map<string, { kernel: string; model?: string; rewinds: number; crashed: boolean }>();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

/** 交给系统浏览器打开的 URL 协议白名单（防 file:// 等危险协议被 OS 处理）。 */
const SAFE_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function isSafeExternalUrl(raw: string): boolean {
  try {
    return SAFE_EXTERNAL_PROTOCOLS.has(new URL(raw).protocol);
  } catch {
    return false;
  }
}

function isKernelId(v: unknown): v is KernelId {
  return isKnownKernelId(v, settingsStore?.get().customKernels ?? []);
}

/** 当前启用插件列表（MCP/Skills 聚合共用）。 */
function currentPlugins() {
  const s = settingsStore.get();
  return discoverPlugins(
    app.getPath("userData"),
    s.plugins?.enabled ?? {},
    s.plugins?.sources ?? [],
  );
}

/** 用户 MCP + 启用插件 MCP 合并（用户配置优先）。 */
function mergedMcpServers() {
  const s = settingsStore.get();
  return { ...collectPluginMcpServers(currentPlugins()), ...(s.mcpServers ?? {}) };
}

/**
 * 会话级白名单入参清洗：缺省保持 undefined（「跟随全局」，与「全禁」区分），
 * 非数组一律视为跟随全局；数组去重并限长。
 */
function sanitizeNameList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return [
    ...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 1024)),
  ].slice(0, 500);
}

function createWindow(): void {
  // 任务栏/窗口图标：dev 取仓库 build/icons；打包后取 extraResources 的 icons/
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "icons", "512x512.png")
    : path.join(__dirname, "../../build/icons/512x512.png");
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: "Visual Agent Shell",
    backgroundColor: "#0b0f14",
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // 渲染端发起的导航一律拦下：外链（含 markdown 链接）转系统浏览器，
  // 生产环境禁止 file:// 导航（防 XSS 后被导向任意本地文件）。
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (devServerUrl && url.startsWith(devServerUrl)) return; // dev 下 HMR 整页刷新
    event.preventDefault();
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
  });

  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "../../dist-renderer/index.html"));
  }

  // 默认最大化：避免非最大化小窗裁切启动对话框底部 CTA；截图模式保持固定尺寸便于对比。
  if (!process.argv.some((a) => a.startsWith("--screenshot"))) {
    mainWindow.maximize();
  }

  // 关窗拦截（修「重启丢会话」）：Linux/Windows 点 X 关窗即退出，
  // 而窗口销毁后 before-quit 的刷盘请求无处可达（渲染端已死）——最近几分钟
  // 的对话只剩 5 分钟定时归档兜底，极易丢失。这里先拦下 close，等渲染端把
  // 内存会话刷进归档（2s 超时兜底）再真正销毁窗口。macOS 关窗后 Cmd+Q 同理。
  //
  // 注意：曾试验过把「刷盘」直接绑到确认 UI 上，但依赖渲染端必应答；若
  // dist-renderer 未重建 / bootstrap 未订阅 / flushArchives 挂起，会 preventDefault
  // 后卡死（60s 才放行）。这里改为**分层兜底**：先要一个有硬超时的「是否退出」
  // 决定（超时默认放行），确认要退再走 2s 刷盘（也有硬超时）。两层都不依赖
  // 渲染端必应答，因此无论渲染端处于何种状态都能在有界时间内关窗。
  let closeFlushed = false;
  mainWindow.on("close", (event) => {
    if (closeFlushed) return;
    if (!sessions || sessions.list().length === 0) return;
    if (!mainWindow || mainWindow.webContents.isDestroyed()) return;
    event.preventDefault();
    closeFlushed = true;
    // 第一层：是否退出（仅有进行中任务时渲染端才弹确认）。
    // 超时给到 30s：有确认弹窗时节奏由用户掌控（2s 太短会让用户来不及点）；
    // 仍是有界等待 —— 渲染端死/未订阅时 30s 后必放行，不会无限卡死。
    void requestQuitDecision(30000).then((proceed) => {
      if (!proceed) {
        // 用户取消：恢复可关窗状态，允许下次再关。
        closeFlushed = false;
        return;
      }
      // 第二层：把内存会话刷进归档（有界 2s），然后销毁窗口。
      void requestRendererFlush(2000).finally(() => {
        mainWindow?.destroy();
      });
    });
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // 窗口最大化状态推送（TopBar 图标切换）：系统标题栏/快捷键操作也同步
  const sendWindowState = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send(IPC.windowEvent, { maximized: mainWindow.isMaximized() });
  };
  mainWindow.on("maximize", sendWindowState);
  mainWindow.on("unmaximize", sendWindowState);
  // 渲染端订阅就绪后补发一次初始状态
  mainWindow.webContents.once("did-finish-load", () => sendWindowState());
}

import { type HookContext, type HookEvent, type EventHookGate, hookConfigured } from "./hooks";
import { runHooks } from "./hooks-exec";
import { readManagedPolicy } from "./managed-hooks";

const userDataArg = process.argv.find((a) => a.startsWith("--user-data-dir="));
if (userDataArg) {
  const customUserData = path.resolve(userDataArg.split("=")[1]);
  fs.mkdirSync(customUserData, { recursive: true });
  app.setPath("userData", customUserData);
}

/** AgentEvent.type → HookEvent 映射（只映射有对应钩子的事件）。
 * 信息型事件在此触发（fire-and-forget）；决策型事件
 * （tool.check / tool.describe / prompt.submit）不在这里——
 * 它们在 SessionManager 拦截点触发并消费决策（见 session-manager.ts）。 */
const HOOK_EVENT_MAP: Partial<Record<string, HookEvent>> = {
  "turn.started": "turn.started",
  "turn.completed": "turn.completed",
  "turn.step": "turn.step",
  "tool.started": "tool.started",
  "tool.updated": "tool.completed",
  "permission.requested": "permission.requested",
  "permission.resolved": "permission.resolved",
  "session.started": "session.created",
  "session.closed": "session.closed",
};

function broadcast(sessionId: string, event: AgentEvent): void {
  const kernel = sessions.get(sessionId)?.kernel ?? String((event as { kernel?: unknown }).kernel ?? "");
  // 时间大师：context.usage 累计值按会话幂等落盘（本地额度估算的唯一数据源）
  // 内核进程非正常退出记崩溃（正常 session.closed 不计）
  if (event.type === "session.closed" && event.reason) {
    const prev = dogfoodSessions.get(sessionId);
    dogfoodSessions.set(sessionId, {
      kernel: kernel || prev?.kernel || "unknown",
      ...(sessionModels.get(sessionId) ? { model: sessionModels.get(sessionId) } : {}),
      rewinds: prev?.rewinds ?? 0,
      crashed: true,
    });
  }
  if (usageLedger && event.type === "context.usage") {
    usageLedger.record({
      sessionId,
      providerId: (kernel && settingsStore?.get().kernels[kernel]?.provider) || "none",
      kernel: kernel || "unknown",
      usedTokens: event.usedTokens,
      updatedAt: Date.now(),
    });
  }
  // 工具调用计数（壳层实测，按回合归属）
  if (event.type === "tool.started") {
    const acc = turnAcc.get(sessionId);
    if (acc) acc.tools += 1;
  }
  if (event.type === "session.config" && event.currentModel) {
    sessionModels.set(sessionId, event.currentModel);
  }
  // 回合级记账——timing 由壳层实测（权威），token 分项只在内核上报时才有。
  // 未上报的分项保持 undefined，不填 0（把「没测到」记成「零成本」是账本最坏的失败方式）。
  if (turnUsage && (event.type === "turn.started" || event.type === "context.usage" || event.type === "turn.completed")) {
    const meta = sessions.metaOf(sessionId);
    const providerId = (kernel && settingsStore?.get().kernels[kernel]?.provider) || "none";
    if (event.type === "turn.started") {
      const prev = turnAcc.get(sessionId);
      turnAcc.set(sessionId, { turnNo: (prev?.turnNo ?? 0) + 1, tools: 0 });
    } else if (event.type === "context.usage") {
      const acc = turnAcc.get(sessionId);
      if (acc) acc.contextTokens = event.usedTokens;
    } else if (event.type === "turn.completed") {
      const acc = turnAcc.get(sessionId);
      turnAcc.delete(sessionId);
      const model = sessionModels.get(sessionId);
      const cls = resolveModelClass(model ?? "", undefined);
      turnUsage.append({
        sessionId,
        turnNo: acc?.turnNo ?? 1,
        providerId,
        kernel: kernel || "unknown",
        ...(model ? { model } : {}),
        latencyClass: cls.cls,
        classSource: cls.source,
        ...(acc?.contextTokens != null ? { contextTokens: acc.contextTokens } : {}),
        ...(event.timing ? { timing: event.timing } : {}),
        ...(acc ? { tools: acc.tools } : {}),
        ...(meta?.kernelCaps ? { phaseAware: meta.kernelCaps.phaseAware } : {}),
        recordedAt: Date.now(),
      });
    }
  }
  // 自动化运行结算（workflow 完成/失败事件回填历史与状态）
  if (automations && (event.type === "workflow.run.completed" || event.type === "workflow.run.failed")) {
    const status = event.type === "workflow.run.completed" && event.status !== "failed" ? "ok" : "failed";
    automations.settle(sessionId, status, event.type === "workflow.run.failed" ? event.error : undefined);
  }
  // 信息型 Hooks 事件触发（fail-open，fire-and-forget）。
  // 决策型事件（tool.check / tool.describe / prompt.submit）不经这里——
  // 在 SessionManager 拦截点触发并 await 决策（见 session-manager.ts）。
  const hookEvent = HOOK_EVENT_MAP[event.type];
  if (hookEvent) {
    const session = sessions.get(sessionId);
    const ctx: HookContext = {
      sessionId,
      kernel: session?.kernel ?? String((event as { kernel?: unknown }).kernel ?? ""),
      cwd: sessions.cwdOf(sessionId) ?? "",
      origin: { tier: "user" },
      ...(event.type === "tool.started" || event.type === "tool.updated"
        ? { toolTitle: (event as { tool?: { title?: string } }).tool?.title }
        : {}),
      ...(event.type === "turn.completed"
        ? { stopReason: String((event as { stopReason?: unknown }).stopReason ?? "") }
        : {}),
    };
    void runHooks(
      {
        managed: readManagedPolicy(app.getPath("userData")).hooks,
        plugin: collectPluginHooks(currentPlugins()),
        user: settingsStore?.get().hooks,
      },
      hookEvent,
      ctx,
      {
        appRoot: app.getAppPath(),
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
      },
      (line) => console.log(line),
    );
  }

  // 权限审计：所有会话事件都汇入这里，本地落盘（见 docs/security.md）
  if (event.type === "permission.requested") {
    appendAudit({
      ts: Date.now(),
      kind: "permission.requested",
      sessionId,
      title: event.request.title,
      detail: event.request.options.map((o) => o.name).join(" / "),
    });
  } else if (event.type === "permission.resolved") {
    appendAudit({
      ts: Date.now(),
      kind: "permission.resolved",
      sessionId,
      title: event.id,
      detail: event.optionId ?? "（取消）",
    });
  }
  const envelope: AgentEventEnvelope = { sessionId, event };
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.agentEvent, envelope);
  }
}

/** 活动项目 cwd：settings.activeProjectPath → recentProjects[0]。 */
function resolveKnowledgeProjectCwd(): string | undefined {
  const settings = settingsStore.get();
  const active = settings.activeProjectPath?.trim();
  if (active && path.isAbsolute(active)) return active;
  const first = settings.recentProjects?.[0]?.path?.trim();
  if (first && path.isAbsolute(first)) return first;
  return undefined;
}

let learningJobs: LearningJobService | null = null;

function broadcastLearningJobs(jobs: import("../shared/learning").LearningJob[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.learningChanged, { jobs });
  }
}

function ensureLearningJobs(): LearningJobService {
  if (learningJobs) return learningJobs;
  const userDataLearningDir = path.join(app.getPath("userData"), "learning");
  learningJobs = new LearningJobService({
    paths: createLearningPathsResolver(userDataLearningDir),
    openKnowledgeStore: (projectPath) => openKnowledgeStore(projectPath),
    onChange: broadcastLearningJobs,
  });
  const projectPath = resolveKnowledgeProjectCwd();
  learningJobs.bootstrap([
    { scope: "global" },
    ...(projectPath ? [{ scope: "project" as const, projectPath }] : []),
  ]);
  return learningJobs;
}

/** 知识库 store 工厂：IPC / 工作流 knowledge 步骤共用（含 maxContextChars 与 team 来源）。 */
function openKnowledgeStore(projectCwd?: string): KnowledgeStore {
  const settings = settingsStore.get();
  const maxChars =
    typeof settings.knowledge?.maxContextChars === "number"
      ? settings.knowledge.maxContextChars
      : undefined;
  const team = settings.knowledge?.teamPack;
  const embedding = settings.knowledge?.embedding;
  return new KnowledgeStore(
    knowledgeRoots(
      app.getPath("userData"),
      projectCwd ?? resolveKnowledgeProjectCwd(),
      team?.teamId,
    ),
    {
      maxContextChars: maxChars,
      ...(team ? { team } : {}),
      ...(embedding ? { embedding } : {}),
    },
  );
}

function registerIpc(): void {
  ipcMain.handle(IPC.appInfo, () => ({
    version: app.getVersion(),
    platform: process.platform,
    homeDir: app.getPath("home"),
  }));

  // —— 窗口最大化/还原（TopBar 图标）——
  ipcMain.handle(IPC.windowToggleMaximize, () => {
    const win = mainWindow;
    if (!win || win.isDestroyed()) return { maximized: false };
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return { maximized: win.isMaximized() };
  });
  // 渲染端主动查询（bootstrap 拉取初始态，避免错过 did-finish-load 的一次性推送）
  ipcMain.handle(IPC.windowState, () => ({ maximized: mainWindow?.isMaximized() ?? false }));

  ipcMain.handle(IPC.settingsGet, () => settingsStore.getForRenderer());
  // update() 内部自带逐字段 sanitize；此处不再外层预清洗——
  // 预清洗会把局部 patch 补成「全默认值」形态，反而冲掉用户已有偏好
  ipcMain.handle(IPC.settingsSet, async (_e, patch: Partial<Settings>) => {
    const prev = settingsStore.get();
    const prevBudget = prev.sessionBudget;
    const next = settingsStore.update(patch);
    if (patch.plugins?.enabled) {
      const before = prev.plugins?.enabled ?? {};
      const after = next.plugins?.enabled ?? {};
      const names = new Set([...Object.keys(before), ...Object.keys(after)]);
      for (const name of names) {
        const was = before[name] ?? true;
        const now = after[name] ?? true;
        if (was === now) continue;
        appendAudit({
          ts: Date.now(),
          kind: now ? "plugin.enabled" : "plugin.disabled",
          sessionId: "settings",
          title: name,
          detail: now ? "enabled" : "disabled",
        });
      }
    }
    if (patch.sessionBudget && sessions) {
      for (const item of sessions.list()) {
        const sid = item.sessionId;
        const oldEffort = prevBudget?.[sid]?.effort;
        const newEffort = next.sessionBudget?.[sid]?.effort;
        if (newEffort !== oldEffort) {
          await sessions.applyEffort(sid);
        }
      }
    }
    // 套餐/模型或路由组变更后，剔除工作流绑定与方案草稿中的失效路由，
    // 并刷新活会话适配器目录（否则座位弹层/setModel 仍用启动快照）
    if (patch.providers !== undefined || patch.routeGroups !== undefined) {
      const routes = listWorkflowModelRoutes(next.providers, {
        routeGroups: next.routeGroups,
      });
      const allowed = routes.map((r) => r.value);
      pruneStaleWorkflowBindings(app.getPath("userData"), next.providers, {
        routeGroups: next.routeGroups,
      });
      const prunedProfiles = pruneUnavailableModelProfileRoutes(next.modelProfiles, allowed);
      if (prunedProfiles.changed && prunedProfiles.modelProfiles) {
        settingsStore.update({ modelProfiles: prunedProfiles.modelProfiles });
      }
      if (sessions) {
        refreshLiveSessionProviderCatalogs(sessions, settingsStore.get());
      }
    }
    // 与 settings:get 一致：勿把内存明文 Key/token 回传渲染端
    return settingsStore.getForRenderer();
  });
  ipcMain.handle(IPC.kernelList, () => probeKernels(settingsStore.get()));

  ipcMain.handle(IPC.sessionList, () => ({ sessions: sessions.list() }));

  ipcMain.handle(
    IPC.sessionCreate,
    async (_e, args: { kernel: KernelId; cwd: string; model?: string; mode?: string; title?: string; titlePinned?: boolean; resumeKernelSession?: string; mcpAllow?: string[]; skillAllow?: string[]; permissionMode?: "default" | "auto-accept" | "readonly"; parentSessionId?: string; workspaceId?: string; role?: "root" | "subagent" }) => {
      // 运行时校验（编译期类型在 IPC 边界不成立）
      if (typeof args !== "object" || args === null) throw new Error("无效的请求参数");
      if (!isKernelId(args.kernel)) throw new Error(`未知内核: ${String(args.kernel)}`);
      if (typeof args.cwd !== "string" || !args.cwd.trim()) throw new Error("缺少项目目录");
      let cwdStat: fs.Stats;
      try {
        cwdStat = fs.statSync(args.cwd);
      } catch {
        throw new Error(`目录不存在: ${args.cwd}`);
      }
      if (!cwdStat.isDirectory()) throw new Error(`不是目录: ${args.cwd}`);
      const settings = settingsStore.get();
      if (settings.kernels[args.kernel]?.enabled === false) {
        throw new Error(`内核已禁用: ${args.kernel}`);
      }
      const plugins = currentPlugins();
      const skillRoots = collectPluginSkillRoots(plugins);
      // 会话级白名单：缺省 = 跟随全局；非缺省时按本会话勾选取子集
      const mcpAllow = sanitizeNameList(args.mcpAllow);
      const skillAllow = sanitizeNameList(args.skillAllow);
      // 跟随全局：写入用户级内核配置。白名单会话：写 userData/session-mcp 覆盖，避免渗漏。
      let mcpOverlay: SessionMcpOverlay | undefined;
      try {
        const merged = { ...collectPluginMcpServers(plugins), ...(settings.mcpServers ?? {}) };
        if (mcpAllow === undefined) {
          const injected = injectMcpToKernels(merged, {
            ...defaultInjectPaths(app.getPath("home")),
            injectedSet: path.join(app.getPath("userData"), "mcp-injected.json"),
          });
          if (injected.errors.length > 0) console.error("[mcp] 注入错误:", injected.errors);
        } else {
          mcpOverlay = writeSessionMcpOverlay(
            filterMcpByAllow(merged, mcpAllow),
            path.join(app.getPath("userData"), "session-mcp", randomUUID()),
            app.getPath("home"),
          );
        }
      } catch (err) {
        console.error("[mcp] 注入失败:", err);
      }
      // 未显式指定模型时回落到该内核的默认模型设置
      const model = args.model ?? settings.kernels[args.kernel]?.model;
      const mcpOverlayOpts = mcpOverlay
        ? {
            opencodeConfig: mcpOverlay.opencodeConfig,
            claudeMcpConfig: mcpOverlay.claudeMcpConfig,
            kimiHome: mcpOverlay.kimiHome,
            piAgentDir: mcpOverlay.piAgentDir,
            dshHome: mcpOverlay.dshHome,
          }
        : undefined;
      const buildOpts = (resumeKernelSession?: string, cwd = args.cwd) => {
        const startArgs = buildStartArgs(
          args.kernel,
          {
            cwd,
            projectCwd: args.cwd,
            model,
            resumeKernelSession,
            skillBundleDir: path.join(app.getPath("userData"), "skills-bundle"),
            claudeSkillPluginDir: path.join(app.getPath("userData"), "claude-skills-plugin"),
            pluginSkillRoots: skillRoots,
            skillAllow,
            mcpOverlay: mcpOverlayOpts,
            workflowSettingsFile: getWorkflowSettingsPath(app.getPath("userData")),
          },
          settings,
          app.getAppPath(),
          app.isPackaged,
          process.resourcesPath,
        );
        const assembled = assembleStartOptions(
          args.kernel,
          { ...args, cwd, model, resumeKernelSession },
          startArgs,
          settings,
        );
        if (args.permissionMode && args.permissionMode !== "default") {
          return { ...assembled, permissionMode: args.permissionMode };
        }
        return assembled;
      };
      // 先记最近项目：在创建会话之前，避免会话已启动后因设置异常导致 IPC 失败的不一致状态
      settingsStore.touchProject(args.cwd);
      // 跨内核项目记忆：缺失则脚手架 .vca/project/（best-effort，不阻断建会话）
      ensureProjectContext(args.cwd);
      // pi 恢复前置校验：get_state 记下的 id 在 pi 从未持久化过（空会话）时没有
      // 对应 .jsonl，直接传 --session 会让 pi 启动即退（No session found matching）。
      // 本地按 pi 的 sessionDir 规则确认文件存在，缺失则直接按新建处理。
      let resumeKernelSession = args.resumeKernelSession;
      let resumeSkipped = false;
      if (resumeKernelSession && args.kernel === "pi") {
        const piEnv: Record<string, string | undefined> = {
          ...process.env,
          ...(settings.kernels.pi?.env ?? {}),
          ...(mcpOverlayOpts?.piAgentDir ? { PI_CODING_AGENT_DIR: mcpOverlayOpts.piAgentDir } : {}),
        };
        const lookup = lookupPiSessionFile(resumeKernelSession, {
          cwd: args.cwd,
          home: app.getPath("home"),
          env: piEnv,
          extraArgs: settings.kernels.pi?.args,
        });
        if (lookup.status === "missing") {
          console.warn(
            `[session] pi 会话 ${resumeKernelSession} 无对应会话文件（pi 未持久化过），跳过恢复`,
          );
          resumeKernelSession = undefined;
          resumeSkipped = true;
        }
      }
      const initialStartOptions = buildOpts(resumeKernelSession);
      try {
        return await sessions.create({
          ...args,
          model: initialStartOptions.model,
          resumeKernelSession,
          startOptions: initialStartOptions,
          // 工作区后端改 cwd 后，openCode 等把 cwd 写进 CLI 参数的内核也要跟着改
          startOptionsForCwd: (cwd) => buildOpts(resumeKernelSession, cwd),
          ...(resumeSkipped ? { resumeSkipped: true } : {}),
        });
      } catch (err) {
        // pi --session 恢复失败（找不到会话 / 启动即退）：降级为新建，避免续开/重启整段失败；
        // 第二次不带 --session 的启动若仍失败，真实原因会原样上抛
        if (resumeKernelSession && args.kernel === "pi" && (isMissingPiSessionError(err) || isPiStartupExitError(err))) {
          console.warn(
            `[session] pi 会话 ${resumeKernelSession} 恢复失败，降级为新建：`,
            err instanceof Error ? err.message : err,
          );
          const created = await sessions.create({
            ...args,
            model,
            resumeKernelSession: undefined,
            startOptions: buildOpts(undefined),
            startOptionsForCwd: (cwd) => buildOpts(undefined, cwd),
          });
          return { ...created, resumeSkipped: true };
        }
        throw err;
      }
    },
  );

  ipcMain.handle(IPC.sessionClose, async (_e, raw: unknown) => {
    const sessionId = typeof raw === "string" ? raw : (raw as { sessionId?: string } | null)?.sessionId;
    const force = typeof raw === "object" && raw !== null && (raw as { force?: boolean }).force === true;
    if (typeof sessionId !== "string" || !sessionId) return { ok: true };
    const kids = sessions.childrenOf(sessionId);
    if (kids.length > 0 && !force) {
      const live = kids.filter((id) => sessions.metaOf(id)?.running);
      if (live.length > 0) return { ok: false, error: "子代理仍在运行", children: live };
    }
    try {
      shellConsoles?.kill(sessionId);
    } catch {
      // 控制台可能已退出
    }
    const closed = await sessions.close(sessionId, { force: true });
    scheduleAutoPrune(); // 会话关闭后按环形策略治理检查点总量
    return closed;
  });

  ipcMain.handle(IPC.sessionTimelineFetch, (_e, args: { sessionId?: string; afterSeq?: number; epoch?: number; limit?: number }) => {
    if (typeof args?.sessionId !== "string" || !args.sessionId) {
      return { epoch: 1, fromSeq: 0, toSeq: 0, hasNewer: false, events: [] };
    }
    return sessions.fetchTimeline(args.sessionId, args.afterSeq ?? 0, args.epoch, args.limit);
  });

  ipcMain.handle(IPC.sessionDetach, (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) return { ok: false };
    return { ok: sessions.detach(sessionId) };
  });

  ipcMain.handle(IPC.gitStatus, async (_e, args: { sessionId?: string }) => {
    if (typeof args?.sessionId !== "string" || !args.sessionId) {
      return { cwd: "", ok: false, dirty: false, files: [], insertions: 0, deletions: 0, error: "无效的请求", sampledAt: Date.now() };
    }
    const cwd = sessions.cwdOf(args.sessionId);
    if (!cwd) return { cwd: "", ok: false, dirty: false, files: [], insertions: 0, deletions: 0, error: "会话不存在或已关闭", sampledAt: Date.now() };
    return readGitStatus(cwd);
  });

  ipcMain.handle(IPC.gitDiff, async (_e, args: { sessionId?: string; path?: string }) => {
    if (typeof args?.sessionId !== "string" || !args.sessionId) return { ok: false, diff: "", error: "无效的请求" };
    const cwd = sessions.cwdOf(args.sessionId);
    if (!cwd) return { ok: false, diff: "", error: "会话不存在或已关闭" };
    const rel = typeof args.path === "string" && args.path ? args.path : undefined;
    if (rel && (rel.includes("..") || path.isAbsolute(rel))) return { ok: false, diff: "", error: "路径越界" };
    return readGitDiff(cwd, rel);
  });

  ipcMain.handle(IPC.gitRevertFile, async (_e, args: { sessionId?: string; path?: string }) => {
    if (typeof args?.sessionId !== "string" || !args.sessionId) return { ok: false, error: "无效的请求" };
    if (typeof args?.path !== "string" || !args.path.trim()) return { ok: false, error: "无效的文件路径" };
    const cwd = sessions.cwdOf(args.sessionId);
    if (!cwd) return { ok: false, error: "会话不存在或已关闭" };
    return revertGitFile(cwd, args.path);
  });

  ipcMain.handle(IPC.sessionPrompt, async (_e, args: { sessionId: string; blocks: ContentBlock[]; turnNo?: number; mode?: PromptDispatchMode }) => {
    if (typeof args !== "object" || args === null || typeof args.sessionId !== "string" || !args.sessionId) {
      return { ok: false, error: "无效的请求" };
    }
    if (!Array.isArray(args.blocks) || args.blocks.length === 0) {
      return { ok: false, error: "消息内容为空" };
    }
    for (const b of args.blocks) {
      if (typeof b !== "object" || b === null) return { ok: false, error: "无效的消息内容" };
      if (b.type === "text" && typeof b.text === "string") continue;
      if (b.type === "image" && typeof b.data === "string" && typeof b.mimeType === "string") continue;
      return { ok: false, error: "无效的消息内容" };
    }
    if (!sessions.get(args.sessionId)) return { ok: false, error: "会话不存在或已关闭" };
    sessions.touch(args.sessionId);
    const mode: PromptDispatchMode =
      args.mode === "steer" || args.mode === "queue" || args.mode === "prompt" ? args.mode : "prompt";
    // 写前快照簿记：回合号由渲染端按 user 消息序数传入（fail-open，不阻断回合）
    if (Number.isInteger(args.turnNo) && (args.turnNo as number) > 0 && mode !== "queue") {
      checkpointBeginTurn(args.sessionId, sessions.cwdOf(args.sessionId) ?? "", args.turnNo as number);
    }
    // 跨内核项目记忆：**本会话的首条 prompt** 注入 context.md（设置可关；未编辑模板自动跳过）
    //
    // 判据用「本会话是否已注水过」，而非 turnNo === 1。
    // 旧写法在**回滚场景下失效**：回滚到第 N>1 回合后，渲染端按剩余 user 消息数
    // 算出 turnNo = N，于是永不满足 === 1 —— 而回滚恰恰是内核上下文被清空、
    // 最需要项目背景的时刻。文档曾称「回滚后首条消息会重新注入」，与实现不符。
    // 按 sessionId 记账：重启后 Map 自然清空，首条 prompt 重新注水，符合预期。
    let blocks = args.blocks;
    const plan = planProjectContextInjection({
      alreadyInjected: contextInjectedSessions.has(args.sessionId),
      enabled: settingsStore.get().ui.injectProjectContext,
      cwd: sessions.cwdOf(args.sessionId) ?? "",
    });
    if (plan.inject) blocks = injectProjectContext(blocks, plan.prefix);
    if (plan.markInjected) contextInjectedSessions.add(args.sessionId);
    return sessions.dispatchPrompt(args.sessionId, blocks, mode);
  });

  ipcMain.handle(IPC.sessionCancel, async (_e, sessionId: string) => {
    const adapter = sessions.get(sessionId);
    if (!adapter) return { ok: false };
    await adapter.cancel();
    return { ok: true };
  });

  ipcMain.handle(IPC.sessionSetModel, async (_e, args: { sessionId: string; modelId: string }) => {
    const adapter = sessions.get(args.sessionId);
    if (!adapter?.setModel) return { ok: false, error: "该内核不支持切换模型" };
    try {
      await adapter.setModel(args.modelId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(IPC.sessionSetMode, async (_e, args: { sessionId: string; modeId: string }) => {
    const adapter = sessions.get(args.sessionId);
    if (!adapter?.setMode) return { ok: false, error: "该内核不支持切换模式" };
    try {
      await adapter.setMode(args.modeId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(IPC.sessionSetEffort, async (_e, args: { sessionId: string; effort: string }) => {
    if (typeof args?.sessionId !== "string" || !args.sessionId) {
      return { ok: false, error: "无效的请求" };
    }
    if (!sessions.get(args.sessionId)) return { ok: false, error: "会话不存在或已关闭" };
    try {
      await sessions.applyEffort(args.sessionId, args.effort as import("../shared/protocol").EffortLevel);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(IPC.sessionRename, async (_e, args: { sessionId: string; title: string }) => {
    if (typeof args?.sessionId !== "string" || !args.sessionId) {
      return { ok: false, error: "无效的请求" };
    }
    if (typeof args.title !== "string") return { ok: false, error: "无效的标题" };
    const clean = args.title.trim().slice(0, 80);
    if (!clean) return { ok: false, error: "无效的标题" };
    // 活跃会话：更新内存 meta（窗口重载走 session:list）
    const liveOk = sessions.rename(args.sessionId, clean);
    // 已有归档：主进程直接改盘上 title/titlePinned（跨重启真相源；不依赖渲染端整包刷盘）
    const disk = await patchArchiveTitle(app.getPath("userData"), args.sessionId, clean);
    if (!liveOk && !disk.ok) {
      return {
        ok: false,
        error: disk.error !== "归档不存在" ? disk.error : "会话不存在或已关闭",
      };
    }
    return { ok: true };
  });

  ipcMain.handle(
    IPC.sessionPermissionRespond,
    async (_e, args: { sessionId: string; requestId: string; optionId: string | null }) => {
      const adapter = sessions.get(args.sessionId);
      if (!adapter?.respondPermission) return { ok: false };
      try {
        await adapter.respondPermission(args.requestId, args.optionId);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  );

  ipcMain.handle(IPC.sessionRawLog, (_e, sessionId: string) => ({
    lines: sessions.get(sessionId)?.rawLog() ?? [],
  }));

  // 工作流门禁决议：透传 adapter.resolveGate（ACP `workflow/resolve_gate`）
  ipcMain.handle(
    IPC.sessionResolveGate,
    async (
      _e,
      args: { sessionId: string; runId: string; gateId: string; decision: string; token?: string },
    ) => {
      if (typeof args !== "object" || args === null || typeof args.sessionId !== "string" || !args.sessionId) {
        return { ok: false, error: "无效的请求" };
      }
      const adapter = sessions.get(args.sessionId);
      if (!adapter?.resolveGate) return { ok: false, error: "该内核不支持工作流门禁" };
      try {
        await adapter.resolveGate({
          runId: args.runId,
          gateId: args.gateId,
          decision: args.decision,
          token: args.token,
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  // —— 文件检查点（写前快照 / 回滚；见 docs/kernel-integration.md）——
  ipcMain.handle(IPC.sessionCheckpoints, (_e, sessionId: string) => {
    if (typeof sessionId !== "string" || !sessionId) return { turns: [] };
    const cwd = sessions.cwdOf(sessionId);
    if (!cwd) return { turns: [] };
    return { turns: listCheckpoints(sessionId, cwd) };
  });

  ipcMain.handle(
    IPC.sessionRewind,
    (_e, args: { sessionId: string; turnNo: number }) => {
      if (typeof args !== "object" || args === null || typeof args.sessionId !== "string" || !args.sessionId) {
        return { ok: false, error: "无效的请求" };
      }
      if (!Number.isInteger(args.turnNo) || args.turnNo < 1) {
        return { ok: false, error: "无效的回合号" };
      }
      const cwd = sessions.cwdOf(args.sessionId);
      if (!cwd) return { ok: false, error: "会话不存在或已关闭" };
      try {
        const r = checkpointRewind(args.sessionId, cwd, args.turnNo);
        // 回滚计入返工率（分子），在 dogfood 会话统计里累计
        const dprev = dogfoodSessions.get(args.sessionId);
        dogfoodSessions.set(args.sessionId, {
          kernel: dprev?.kernel ?? "unknown",
          ...(dprev?.model ? { model: dprev.model } : {}),
          rewinds: (dprev?.rewinds ?? 0) + 1,
          crashed: dprev?.crashed ?? false,
        });
        broadcast(args.sessionId, {
          type: "notify",
          level: "info",
          message: `已回滚到第 ${args.turnNo} 回合前：恢复 ${r.restored.length} 个文件、删除 ${r.deleted.length} 个新建文件${
            r.unrestorable.length > 0 ? `；${r.unrestorable.length} 个文件不经壳写入、无法恢复` : ""
          }${r.plansDropped.length > 0 ? `；同时退回 ${r.plansDropped.length} 份计划` : ""}`,
        });
        return { ok: true, ...r };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(IPC.workspaceStatus, async (_e, args?: { sessionId?: string; cwd?: string }) => {
    const fromSession = typeof args?.sessionId === "string" ? sessions.cwdOf(args.sessionId) : undefined;
    const project =
      fromSession ??
      (typeof args?.cwd === "string" && path.isAbsolute(args.cwd) ? args.cwd : undefined) ??
      settingsStore.get().activeProjectPath;
    return workspaceManager.probe(project);
  });

  ipcMain.handle(IPC.workspaceMerge, async (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) {
      return { ok: false, errorCode: "unsupported_backend" };
    }
    return workspaceManager.merge(sessionId);
  });

  ipcMain.handle(IPC.workspaceCommit, async (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) {
      return { ok: false, error: { code: "unsupported_backend" } };
    }
    return workspaceManager.commit(sessionId);
  });

  ipcMain.handle(IPC.workspaceConflicts, async (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) {
      return { ok: false, error: { code: "unsupported_backend" } };
    }
    return workspaceManager.listConflicts(sessionId);
  });

  ipcMain.handle(IPC.workspaceResolveConflict, async (_e, args: unknown) => {
    const a = args as { sessionId?: unknown; conflictId?: unknown; choice?: unknown };
    if (typeof a?.sessionId !== "string" || !a.sessionId) {
      return { ok: false, error: { code: "unsupported_backend" } };
    }
    if (typeof a.conflictId !== "string" || !a.conflictId.trim()) {
      return { ok: false, error: { code: "layerfs_command_failed", detail: "missing conflictId" } };
    }
    const choice =
      a.choice === "branch" || a.choice === "layer" || a.choice === "working-tree"
        ? a.choice
        : null;
    if (!choice) {
      return { ok: false, error: { code: "layerfs_command_failed", detail: "invalid choice" } };
    }
    return workspaceManager.resolveConflict(a.sessionId, a.conflictId, choice);
  });

  ipcMain.handle(IPC.workspacePublish, async (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) {
      return { ok: false, error: { code: "unsupported_backend" } };
    }
    return workspaceManager.publish(sessionId);
  });

  ipcMain.handle(IPC.workspaceList, () => ({
    // 活跃会话的工作区由会话生命周期管理，不在此处暴露「清理」入口
    workspaces: workspaceManager.list().filter((w) => !sessions.metaOf(w.sessionId)),
  }));

  ipcMain.handle(IPC.workspaceRemove, async (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) return { removed: false };
    if (sessions.metaOf(sessionId)) {
      return { removed: false, kept: true, reason: { code: "unsupported_backend", detail: "session is live" } };
    }
    return workspaceManager.cleanup(sessionId);
  });

  ipcMain.handle(IPC.layerfsStatus, () => workspaceManager.layerfsQuery("status"));
  ipcMain.handle(IPC.layerfsBranches, () => workspaceManager.layerfsQuery("branches"));
  ipcMain.handle(IPC.layerfsCommits, () => workspaceManager.layerfsQuery("commits"));

  ipcMain.handle(IPC.auditRecent, (_e, limit?: number) => ({
    entries: readRecentAudit(
      typeof limit === "number" && Number.isInteger(limit) && limit > 0 && limit <= 500 ? limit : 100,
    ),
  }));

  // —— 项目笔记（<cwd>/.vca/notes/；root 由主进程按会话派生；归档只读可传 cwd）——
  const resolveNotesCwd = (sessionId: string | undefined, cwdArg?: unknown): string | null => {
    // 笔记是项目级壳簿记，不是工作树内容：隔离会话读写仍落原始项目目录，
    // 避免 worktree 里复制出一份永不回写的笔记。
    const meta = sessions.metaOf(typeof sessionId === "string" ? sessionId : "");
    if (meta) return workspaceProjectPath(meta);
    if (typeof cwdArg === "string" && path.isAbsolute(cwdArg)) return cwdArg;
    return null;
  };

  ipcMain.handle(IPC.notesList, (_e, sessionId: string) => {
    const cwd = resolveNotesCwd(typeof sessionId === "string" ? sessionId : "");
    if (!cwd) return { notes: [] };
    try {
      return { notes: listNotes(cwd) };
    } catch {
      return { notes: [] };
    }
  });

  ipcMain.handle(IPC.notesRead, (_e, args: { sessionId: string; name: string; cwd?: string }) => {
    const cwd = resolveNotesCwd(args?.sessionId, args?.cwd);
    if (!cwd) throw new Error("会话不存在或已关闭");
    return { content: readNote(cwd, args.name) };
  });

  ipcMain.handle(IPC.notesWrite, (_e, args: { sessionId: string; name: string; content: string; cwd?: string }) => {
    const cwd = resolveNotesCwd(args?.sessionId, args?.cwd);
    if (!cwd) return { ok: false, error: "会话不存在或已关闭" };
    try {
      writeNote(cwd, args.name, args.content);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // —— 知识库（project=.vca/kb；global=userData/kb）——
  // store 工厂与项目 cwd 解析提到模块级：IPC 与工作流 knowledge 步骤共用。

  ipcMain.handle(IPC.knowledgeList, (_e, args?: { scope?: KnowledgeScope | "all" }) => {
    const scope = args?.scope ?? "all";
    try {
      return { documents: openKnowledgeStore().listDocuments(scope) };
    } catch {
      return { documents: [] };
    }
  });

  ipcMain.handle(
    IPC.knowledgeGet,
    (_e, args: { scope?: string; id?: string }) => {
      const scope = args?.scope;
      if (scope !== "project" && scope !== "global") {
        return { ok: false as const, error: "scope 须为 project 或 global" };
      }
      const id = typeof args?.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false as const, error: "缺少文档 id" };
      try {
        const store = openKnowledgeStore();
        const doc = store.listDocuments(scope).find((d) => d.id === id);
        if (!doc) return { ok: false as const, error: "文档不存在" };
        const body = store.getDocumentText(scope, id) ?? "";
        return { ok: true as const, document: doc, body };
      } catch (err) {
        return { ok: false as const, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.knowledgeUpsert,
    (
      _e,
      args: {
        scope?: string;
        title?: string;
        body?: string;
        tags?: string[];
        id?: string;
        enabled?: boolean;
        priority?: number;
        category?: string;
        domain?: string;
      },
    ) => {
      const scope = args?.scope;
      if (scope !== "project" && scope !== "global") {
        return { ok: false as const, error: "scope 须为 project 或 global" };
      }
      if (scope === "project" && !resolveKnowledgeProjectCwd()) {
        return { ok: false as const, error: "无活动项目，无法写入项目知识库" };
      }
      const title = typeof args?.title === "string" ? args.title.trim().slice(0, 200) : "";
      const body = typeof args?.body === "string" ? args.body.slice(0, 200_000) : "";
      if (!title) return { ok: false as const, error: "标题不能为空" };
      if (!body.trim()) return { ok: false as const, error: "正文不能为空" };
      const tags = Array.isArray(args?.tags)
        ? args.tags
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim().slice(0, 40))
            .filter(Boolean)
            .slice(0, 16)
        : [];
      const id =
        typeof args?.id === "string" && /^[A-Za-z0-9_./-]{1,80}$/.test(args.id.trim())
          ? args.id.trim()
          : newKnowledgeDocId();
      const projectPath = scope === "project" ? resolveKnowledgeProjectCwd() : undefined;
      const category = sanitizeKnowledgeLabel(args?.category);
      const domain = sanitizeKnowledgeLabel(args?.domain);
      const priority = clampKnowledgePriority(args?.priority);
      const enabled = args?.enabled !== false;
      const doc = {
        id,
        scope: scope as KnowledgeScope,
        ...(projectPath ? { projectPath } : {}),
        title,
        sourcePath: `inline:${id}.md`,
        tags,
        mtime: Date.now(),
        summary: body.trim().slice(0, 160),
        enabled,
        ...(priority > 0 ? { priority } : {}),
        ...(category ? { category } : {}),
        ...(domain ? { domain } : {}),
      };
      const chunks = chunkMarkdownText(id, scope, body, { projectPath, tags });
      try {
        openKnowledgeStore().upsertDocument(doc, chunks);
        return { ok: true as const, document: doc };
      } catch (err) {
        return { ok: false as const, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.knowledgeDelete,
    (_e, args: { scope?: string; id?: string }) => {
      const scope = args?.scope;
      if (scope !== "project" && scope !== "global") {
        return { ok: false as const, error: "scope 须为 project 或 global" };
      }
      const id = typeof args?.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false as const, error: "缺少文档 id" };
      try {
        const ok = openKnowledgeStore().deleteDocument(scope, id);
        return ok ? { ok: true as const } : { ok: false as const, error: "文档不存在" };
      } catch (err) {
        return { ok: false as const, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.knowledgeRetrieve,
    async (
      _e,
      args: {
        query?: string;
        scope?: KnowledgeScope | "all" | KnowledgeScope[];
        tags?: string[];
        category?: string;
        domain?: string;
        limit?: number;
      },
    ) => {
      const query = typeof args?.query === "string" ? args.query : "";
      const store = openKnowledgeStore();
      const category = sanitizeKnowledgeLabel(args?.category);
      const domain = sanitizeKnowledgeLabel(args?.domain);
      return store.retrieveHybrid({
        query,
        scope: args?.scope ?? "all",
        projectPath: resolveKnowledgeProjectCwd(),
        tags: Array.isArray(args?.tags)
          ? args.tags.filter((t): t is string => typeof t === "string").slice(0, 16)
          : undefined,
        ...(category ? { category } : {}),
        ...(domain ? { domain } : {}),
        limit: typeof args?.limit === "number" ? args.limit : undefined,
        includeNeighbors: true,
      });
    },
  );

  ipcMain.handle(
    IPC.knowledgeGetContext,
    async (
      _e,
      args: {
        query?: string;
        scope?: KnowledgeScope | "all" | KnowledgeScope[];
        tags?: string[];
        category?: string;
        domain?: string;
      },
    ) => {
      const query = typeof args?.query === "string" ? args.query : "";
      const store = openKnowledgeStore();
      const category = sanitizeKnowledgeLabel(args?.category);
      const domain = sanitizeKnowledgeLabel(args?.domain);
      const result = await store.retrieveHybrid({
        query,
        scope: args?.scope ?? "all",
        projectPath: resolveKnowledgeProjectCwd(),
        tags: Array.isArray(args?.tags)
          ? args.tags.filter((t): t is string => typeof t === "string").slice(0, 16)
          : undefined,
        ...(category ? { category } : {}),
        ...(domain ? { domain } : {}),
        includeNeighbors: true,
      });
      return {
        context: result.hits.length > 0 ? result.contextBlock : "",
        ...(result.embedding ? { embedding: result.embedding } : {}),
      };
    },
  );

  ipcMain.handle(IPC.knowledgeTeamRefresh, () => openKnowledgeStore().refreshTeamCache());

  ipcMain.handle(IPC.learningList, (_e, args?: { projectPath?: string }) => {
    const svc = ensureLearningJobs();
    const projectPath =
      typeof args?.projectPath === "string" && args.projectPath.trim()
        ? args.projectPath.trim()
        : resolveKnowledgeProjectCwd();
    return { jobs: svc.list(projectPath ? { projectPath } : undefined) };
  });

  ipcMain.handle(IPC.learningEnqueue, (_e, args: LearningEnqueueArgs) => {
    const svc = ensureLearningJobs();
    const scope = args?.scope === "global" ? "global" : "project";
    const projectPath =
      scope === "project"
        ? (typeof (args as { projectPath?: string }).projectPath === "string" &&
          (args as { projectPath?: string }).projectPath!.trim()
            ? (args as { projectPath?: string }).projectPath!.trim()
            : resolveKnowledgeProjectCwd())
        : undefined;
    if (scope === "project" && !projectPath) {
      return { ok: false as const, error: "无活动项目，无法写入项目学习任务" };
    }
    if (args?.kind === "ingest") {
      const paths = Array.isArray(args.paths) ? args.paths : [];
      return svc.enqueue({
        kind: "ingest",
        scope,
        ...(projectPath ? { projectPath } : {}),
        paths,
      });
    }
    if (args?.kind === "study-paper") {
      const paths = Array.isArray(args.paths) ? args.paths : [];
      return svc.enqueue({
        kind: "study-paper",
        scope,
        ...(projectPath ? { projectPath } : {}),
        paths,
        identifier: typeof args.identifier === "string" ? args.identifier : undefined,
        title: typeof args.title === "string" ? args.title : undefined,
      });
    }
    if (args?.kind === "distill-survey") {
      const documentIds = Array.isArray(args.documentIds) ? args.documentIds.map(String) : [];
      return svc.enqueue({
        kind: "distill-survey",
        scope,
        ...(projectPath ? { projectPath } : {}),
        documentIds,
        title: typeof args.title === "string" ? args.title : undefined,
      });
    }
    if (
      args?.kind === "distill-lesson" ||
      args?.kind === "distill-skill" ||
      args?.kind === "distill-hypothesis" ||
      args?.kind === "distill-experiment"
    ) {
      return svc.enqueue({
        kind: args.kind,
        scope,
        ...(projectPath ? { projectPath } : {}),
        sessionId: typeof args.sessionId === "string" ? args.sessionId : undefined,
        title: typeof args.title === "string" ? args.title : undefined,
        excerpt: typeof args.excerpt === "string" ? args.excerpt : undefined,
        draft: typeof args.draft === "string" ? args.draft : undefined,
        createBeadsIssue: args.createBeadsIssue === true,
      });
    }
    return { ok: false as const, error: "未知 learning kind" };
  });

  ipcMain.handle(IPC.learningPause, (_e, args: { id?: string }) => {
    const id = typeof args?.id === "string" ? args.id.trim() : "";
    if (!id) return { ok: false as const, error: "缺少 id" };
    return ensureLearningJobs().pause(id);
  });

  ipcMain.handle(IPC.learningRetry, (_e, args: { id?: string }) => {
    const id = typeof args?.id === "string" ? args.id.trim() : "";
    if (!id) return { ok: false as const, error: "缺少 id" };
    return ensureLearningJobs().retry(id);
  });

  ipcMain.handle(IPC.learningCancel, (_e, args: { id?: string }) => {
    const id = typeof args?.id === "string" ? args.id.trim() : "";
    if (!id) return { ok: false as const, error: "缺少 id" };
    return ensureLearningJobs().cancel(id);
  });

  ipcMain.handle(
    IPC.learningConfirm,
    (
      _e,
      args: {
        id?: string;
        draft?: string;
        title?: string;
        target?: "knowledge" | "skill-pending";
        createBeadsIssue?: boolean;
      },
    ) => {
      const id = typeof args?.id === "string" ? args.id.trim() : "";
      const draft = typeof args?.draft === "string" ? args.draft : "";
      const target = args?.target === "skill-pending" ? "skill-pending" : "knowledge";
      if (!id) return { ok: false as const, error: "缺少 id" };
      return ensureLearningJobs().confirmDistill(id, {
        draft,
        title: typeof args?.title === "string" ? args.title : undefined,
        target,
        createBeadsIssue: args?.createBeadsIssue === true,
      });
    },
  );

  ipcMain.handle(
    IPC.learningAnnotate,
    (
      _e,
      args: {
        scope?: string;
        projectPath?: string;
        docId?: string;
        anchor?: string;
        note?: string;
      },
    ) => {
      const docId = typeof args?.docId === "string" ? args.docId.trim() : "";
      const note = typeof args?.note === "string" ? args.note : "";
      if (!docId) return { ok: false as const, error: "缺少文档 id" };
      if (!note.trim()) return { ok: false as const, error: "批注不能为空" };
      const scope = args?.scope === "global" ? "global" : "project";
      const projectPath =
        typeof args?.projectPath === "string" && args.projectPath.trim()
          ? args.projectPath.trim()
          : resolveKnowledgeProjectCwd() ?? undefined;
      if (scope === "project" && !projectPath) {
        return { ok: false as const, error: "无活动项目，无法写入项目知识库" };
      }
      return ensureLearningJobs().annotateDocument({
        scope,
        ...(projectPath ? { projectPath } : {}),
        docId,
        anchor: typeof args?.anchor === "string" ? args.anchor : "",
        note,
      });
    },
  );

  ipcMain.handle(
    IPC.knowledgeImportNotes,
    (_e, args?: { scope?: string }) => {
      const scope = args?.scope === "global" ? "global" : "project";
      const projectCwd = resolveKnowledgeProjectCwd();
      if (scope === "project" && !projectCwd) {
        return { ok: false as const, error: "无活动项目，无法写入项目知识库" };
      }
      const notesDir =
        scope === "project"
          ? path.join(projectCwd!, ".vca", "notes")
          : path.join(app.getPath("userData"), "notes");
      try {
        return importNotesIntoKnowledge({
          store: openKnowledgeStore(),
          scope,
          notesDir,
          ...(projectCwd ? { projectPath: projectCwd } : {}),
        });
      } catch (err) {
        return { ok: false as const, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.knowledgeGraph,
    (_e, args?: { scope?: KnowledgeScope | "all" }) => {
      const raw = args?.scope;
      const scope: KnowledgeScope | "all" =
        raw === "project" || raw === "global" || raw === "team" || raw === "remote"
          ? raw
          : "all";
      try {
        return openKnowledgeStore()
          .listGraph(scope)
          .catch(() => ({ entities: [], edges: [] }));
      } catch {
        return { entities: [], edges: [] };
      }
    },
  );

  ipcMain.handle(
    IPC.knowledgeGraphWrite,
    async (_e, raw?: KnowledgeGraphWriteArgs) => {
      if (!raw || typeof raw !== "object" || typeof raw.op !== "string") {
        return { ok: false as const, error: "无效的请求参数" };
      }
      const scope = raw.scope;
      if (scope !== "project" && scope !== "global") {
        return { ok: false as const, error: "scope 须为 project 或 global" };
      }
      if (scope === "project" && !resolveKnowledgeProjectCwd()) {
        return { ok: false as const, error: "无活动项目，无法写入项目知识库" };
      }
      try {
        const store = openKnowledgeStore();
        switch (raw.op) {
          case "upsert-entity":
            return await store.upsertGraphEntity(scope, raw.entity);
          case "delete-entity":
            return await store.deleteGraphEntity(scope, raw.id);
          case "upsert-edge":
            return await store.upsertGraphEdge(scope, raw.edge);
          case "delete-edge":
            return await store.deleteGraphEdge(scope, raw.id);
          default:
            return { ok: false as const, error: "未知操作" };
        }
      } catch (err) {
        return { ok: false as const, error: String(err) };
      }
    },
  );

  const embeddingModelStore = (() => {
    let store: EmbeddingModelStore | undefined;
    return () => {
      if (!store) {
        store = new EmbeddingModelStore({
          // 与 Electron userData 解耦：权重落在 ~/.vas/kb-models，缺目录时自动创建
          rootDir: defaultKbModelsRootDir(),
          onProgress: (progress) => {
            for (const win of BrowserWindow.getAllWindows()) {
              if (!win.isDestroyed()) {
                win.webContents.send(IPC.knowledgeEmbeddingModelProgress, progress);
              }
            }
          },
        });
      }
      return store;
    };
  })();

  ipcMain.handle(IPC.knowledgeEmbeddingModelList, () => {
    const store = embeddingModelStore();
    store.ensureRoot();
    return {
      models: store.listStatus(),
      rootDir: store.getRootDir(),
    };
  });

  ipcMain.handle(
    IPC.knowledgeEmbeddingModelDownload,
    async (_e, args?: { catalogId?: string }) => {
      const catalogId = typeof args?.catalogId === "string" ? args.catalogId.trim() : "";
      if (!catalogId) return { ok: false as const, error: "缺少 catalogId" };
      return embeddingModelStore().download(catalogId);
    },
  );

  ipcMain.handle(
    IPC.knowledgeEmbeddingModelCancel,
    (_e, args?: { jobId?: string }) => {
      const jobId = typeof args?.jobId === "string" ? args.jobId.trim() : "";
      if (!jobId) return { ok: false };
      return embeddingModelStore().cancel(jobId);
    },
  );

  ipcMain.handle(
    IPC.knowledgeEmbeddingModelProbe,
    async (_e, args?: { catalogId?: string }) => {
      const catalogId = typeof args?.catalogId === "string" ? args.catalogId.trim() : "";
      const entry = catalogId ? findEmbeddingCatalogEntry(catalogId) : undefined;
      if (!entry) return { ok: false as const, error: "catalog entry not found" };
      const modelPath = embeddingModelStore().resolveInstalledPath(catalogId);
      if (!modelPath) return { ok: false as const, error: "model not downloaded" };
      clearLocalEmbedderCache();
      const result = await probeLocalEmbedding({
        modelDir: modelPath,
        modelId: entry.modelId,
        dim: entry.dim,
      });
      const at = new Date().toISOString();
      if (result.ok) {
        embeddingModelStore().updateProbe(catalogId, {
          ok: true,
          at,
          dim: result.dim,
          ms: result.ms,
        });
        return { ok: true as const, dim: result.dim, ms: result.ms, modelPath };
      }
      embeddingModelStore().updateProbe(catalogId, {
        ok: false,
        at,
        error: result.error,
        ms: result.ms,
      });
      return { ok: false as const, error: result.error, ms: result.ms };
    },
  );

  ipcMain.handle(IPC.notesDelete, (_e, args: { sessionId: string; name: string; cwd?: string }) => {
    const cwd = resolveNotesCwd(args?.sessionId, args?.cwd);
    if (!cwd) return { ok: false, error: "会话不存在或已关闭" };
    try {
      deleteNote(cwd, args.name);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // —— 驾驶舱 ——
  ipcMain.handle(IPC.systemMetrics, () => {
    const kernels = sessions
      .list()
      .map((item) => {
        const pid = sessions.get(item.sessionId)?.processPid?.();
        return pid ? { sessionId: item.sessionId, kernel: String(item.kernel), pid } : null;
      })
      .filter((x): x is { sessionId: string; kernel: string; pid: number } => x !== null);
    return collectSystemMetrics(kernels);
  });

  ipcMain.handle(IPC.projectIssues, (_e, args: { cwd?: string }) => {
    const cwd =
      (typeof args?.cwd === "string" && args.cwd.trim() ? args.cwd : "") ||
      sessions.list()[0]?.cwd ||
      settingsStore.get().recentProjects[0]?.path ||
      "";
    return queryProjectIssues(cwd);
  });

  ipcMain.handle(IPC.projectIssuesBatch, async (_e, args: { cwds?: unknown }) => {
    const cwds = Array.isArray(args?.cwds)
      ? args.cwds.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 12)
      : [];
    const projects = cwds.length
      ? cwds.map((p) => ({ path: p }))
      : settingsStore.get().recentProjects.map((p) => ({ path: p.path }));
    const results = await gatherRecentProjectIssues(projects);
    return { results };
  });

  ipcMain.handle(
    IPC.vasAgentChat,
    async (
      _e,
      args: {
        mode?: string;
        text?: string;
        context?: string;
        model?: string;
        reset?: boolean;
        subAgentId?: string;
        /** 显式 CollabScope.knowledge；优先于 loop/taskref */
        collabKnowledge?: CollabScope["knowledge"];
        loopId?: string;
        runId?: string;
      },
    ) => {
      const mode = parseVasAgentMode(args?.mode);
      if (typeof args?.text !== "string") return { ok: false as const, error: "无效请求" };
      const subAgentId =
        typeof args?.subAgentId === "string" && args.subAgentId.trim()
          ? args.subAgentId.trim().slice(0, 80)
          : undefined;
      const settings = settingsStore.get();
      let context = typeof args.context === "string" ? args.context : undefined;
      // 讨论咨询：检索知识库并注入 context（库空 / 关闭 / 未实现 scope → no-op）
      if (mode === "chat") {
        try {
          const userData = app.getPath("userData");
          const loopId =
            typeof args.loopId === "string" && args.loopId.trim() ? args.loopId.trim() : undefined;
          const runId =
            typeof args.runId === "string" && args.runId.trim() ? args.runId.trim() : undefined;
          const taskRef =
            loopId || runId
              ? findTaskRef(userData, { loopId, runId })
              : null;
          const loop =
            (loopId ? readCollabLoop(userData, loopId) : null) ??
            (taskRef?.loopId ? readCollabLoop(userData, taskRef.loopId) : null);
          const collabKnowledge = resolveChatCollabKnowledge({
            explicit: args.collabKnowledge,
            taskRef,
            loop,
          });
          const kbBlock = await buildKnowledgeConsultContextAsync({
            store: openKnowledgeStore(),
            query: args.text,
            knowledge: settings.knowledge,
            projectPath: resolveKnowledgeProjectCwd(),
            ...(collabKnowledge !== undefined ? { collabKnowledge } : {}),
          });
          context = mergeConsultContext(context, kbBlock);
        } catch {
          // 知识库故障不阻断咨询
        }
      }
      return runVasAgentChat({
        settings,
        wfSettings: loadWorkflowSettings(app.getPath("userData")),
        mode,
        text: args.text,
        context,
        model: typeof args.model === "string" ? args.model : undefined,
        reset: args.reset === true,
        subAgentId,
      });
    },
  );

  ipcMain.handle(
    IPC.vasAgentReset,
    (_e, args?: { mode?: string; subAgentId?: string }) => {
      const modeRaw = args?.mode;
      const subAgentId =
        typeof args?.subAgentId === "string" && args.subAgentId.trim()
          ? args.subAgentId.trim().slice(0, 80)
          : undefined;
      if (modeRaw) {
        resetVasAgentHistory(parseVasAgentMode(modeRaw), subAgentId);
      } else {
        resetVasAgentHistory();
      }
      return { ok: true as const };
    },
  );

  ipcMain.handle(
    IPC.vasAgentHistory,
    (_e, args: { mode?: string; subAgentId?: string }) => {
      const mode = parseVasAgentMode(args?.mode);
      const subAgentId =
        typeof args?.subAgentId === "string" && args.subAgentId.trim()
          ? args.subAgentId.trim().slice(0, 80)
          : undefined;
      return { messages: getVasAgentHistory(mode, subAgentId) };
    },
  );

  ipcMain.handle(IPC.vasAgentHistoryAll, () => {
    return { threads: listVasAgentHistoryThreads() };
  });

  // —— 会话级权限模式：readonly 在 adapter 的 fs.write 分支拦截 ——
  // Cursor → ask/agent；agy 只读写禁靠启动 --settings（运行时提示重启）。
  ipcMain.handle(
    IPC.sessionPermissionMode,
    (_e, args: { sessionId: string; mode: SessionPermissionMode }) => {
      if (
        typeof args !== "object" || args === null || typeof args.sessionId !== "string" ||
        !["default", "auto-accept", "readonly"].includes(args.mode)
      ) {
        return { ok: false };
      }
      setPermissionMode(args.sessionId, args.mode);
      const adapter = sessions.get(args.sessionId) as
        | (ReturnType<typeof sessions.get> & {
            applyShellPermissionMode?: (mode: SessionPermissionMode) => Promise<void>;
          })
        | undefined;
      if (adapter && typeof adapter.applyShellPermissionMode === "function") {
        void adapter.applyShellPermissionMode(args.mode).catch((err) => {
          console.warn(`[permission] applyShellPermissionMode(${args.mode}) failed:`, err);
        });
      }
      return { ok: true };
    },
  );

  // —— 工作区环形管理——
  ipcMain.handle(IPC.workspaceStats, () => {
    const settings = settingsStore.get();
    return getWorkspaceStats(
      app.getPath("userData"),
      settings.recentProjects ?? [],
      settings,
    );
  });

  ipcMain.handle(IPC.workspacePrune, async () => {
    const settings = settingsStore.get();
    return pruneWorkspace(app.getPath("userData"), settings, settings.recentProjects ?? []);
  });

  ipcMain.handle(IPC.workspaceClear, (_e, args: { category: "archives" | "checkpoints" | "auditLog" }) => {
    const userData = app.getPath("userData");
    const settings = settingsStore.get();
    switch (args?.category) {
      case "archives": return { ok: true, cleared: clearAllArchives(userData) };
      case "checkpoints": return { ok: true, cleared: clearAllCheckpoints(userData, settings.recentProjects ?? []) };
      case "auditLog": clearAuditLog(userData); return { ok: true, cleared: 1 };
      default: return { ok: false, cleared: 0 };
    }
  });

  // —— 归档回收站（不自动删除，定期提示） ——
  ipcMain.handle(IPC.trashList, () => ({ entries: listTrash(app.getPath("userData")) }));

  ipcMain.handle(IPC.trashRestore, (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string") return { ok: false, error: "无效的请求" };
    const ok = restoreFromTrash(app.getPath("userData"), sessionId);
    resetStatsCache();
    return ok ? { ok: true } : { ok: false, error: "条目不存在或恢复失败" };
  });

  ipcMain.handle(IPC.trashPurge, (_e, sessionId: unknown) => {
    if (sessionId !== undefined && typeof sessionId !== "string") {
      return { ok: false, purged: 0, error: "无效的请求" };
    }
    const purged = purgeTrash(app.getPath("userData"), sessionId ?? undefined);
    resetStatsCache();
    return { ok: true, purged };
  });

  registerShellIpc();

  const EXPORT_PREVIEW_MAX_BYTES = 24 * 1024 * 1024;
  const STUDY_ANNOTATED_PDF_MAX_BYTES = 200 * 1024 * 1024;
  const STUDY_READ_PDF_MAX_BYTES = 300 * 1024 * 1024;

  async function pickExportSavePath(
    defaultPath: string,
    filters: ExportSaveFilter[],
  ): Promise<{ canceled: true } | { canceled: false; path: string }> {
    if (!mainWindow) return { canceled: true };
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath,
      filters: filters.length > 0 ? filters : undefined,
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    return { canceled: false, path: result.filePath };
  }

  async function loadHtmlInHiddenWindow(html: string): Promise<{
    win: BrowserWindow;
    tmp: string;
  }> {
    const tmp = path.join(app.getPath("temp"), `vca-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`);
    fs.writeFileSync(tmp, html, "utf8");
    const win = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: {
        offscreen: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    await win.loadFile(tmp);
    return { win, tmp };
  }

  function cleanupHiddenExport(win: BrowserWindow, tmp: string): void {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }

  /** 读取导出页内容尺寸（含滚动高度）。 */
  async function measureExportPage(win: BrowserWindow): Promise<{ width: number; height: number }> {
    const metrics = (await win.webContents.executeJavaScript(`(() => {
      const doc = document.documentElement;
      const body = document.body;
      const width = Math.max(
        doc?.scrollWidth || 0, body?.scrollWidth || 0,
        doc?.offsetWidth || 0, body?.offsetWidth || 0, 900
      );
      const height = Math.max(
        doc?.scrollHeight || 0, body?.scrollHeight || 0,
        doc?.offsetHeight || 0, body?.offsetHeight || 0, 1
      );
      return { width: Math.ceil(width), height: Math.ceil(height) };
    })()`)) as { width?: number; height?: number };
    return {
      width: Math.min(Math.max(Number(metrics?.width) || 900, 400), 2400),
      height: Math.max(Number(metrics?.height) || 1, 1),
    };
  }

  /**
   * 全页 PNG：优先 CDP captureBeyondViewport；失败则按 scrollHeight 扩窗 / 切片拼接。
   * 避免固定视口高度导致长 Markdown 底部被截断。
   */
  async function captureFullPagePng(win: BrowserWindow): Promise<Buffer> {
    const { width, height: fullHeight } = await measureExportPage(win);
    const MAX_SINGLE = 12000;
    const SLICE_H = 4000;

    // 1) CDP 全页截图（含视口外内容）
    try {
      const wc = win.webContents;
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      const captureH = Math.min(fullHeight, 32000);
      await wc.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
        width,
        height: captureH,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await new Promise((r) => setTimeout(r, 120));
      const shot = (await wc.debugger.sendCommand("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        fromSurface: true,
      })) as { data?: string };
      try {
        await wc.debugger.sendCommand("Emulation.clearDeviceMetricsOverride");
      } catch {
        /* ignore */
      }
      try {
        if (wc.debugger.isAttached()) wc.debugger.detach();
      } catch {
        /* ignore */
      }
      if (typeof shot?.data === "string" && shot.data.length > 0) {
        return Buffer.from(shot.data, "base64");
      }
    } catch {
      try {
        if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach();
      } catch {
        /* ignore */
      }
    }

    // 2) 单窗扩到 scrollHeight 后 capturePage
    if (fullHeight <= MAX_SINGLE) {
      win.setContentSize(width, fullHeight);
      await new Promise((r) => setTimeout(r, 150));
      return (await win.webContents.capturePage()).toPNG();
    }

    // 3) 超长内容：纵向切片滚动拼接
    win.setContentSize(width, SLICE_H);
    await new Promise((r) => setTimeout(r, 100));
    const natives: Electron.NativeImage[] = [];
    let y = 0;
    while (y < fullHeight) {
      const sliceH = Math.min(SLICE_H, fullHeight - y);
      await win.webContents.executeJavaScript(`window.scrollTo(0, ${y})`);
      await new Promise((r) => setTimeout(r, 80));
      natives.push(
        await win.webContents.capturePage({
          x: 0,
          y: 0,
          width,
          height: sliceH,
        }),
      );
      y += sliceH;
    }
    if (natives.length === 1) return natives[0]!.toPNG();
    const totalH = natives.reduce((sum, img) => sum + img.getSize().height, 0);
    const outBitmap = Buffer.alloc(width * totalH * 4);
    let row = 0;
    const rowBytes = width * 4;
    for (const img of natives) {
      const piece = img.toBitmap();
      const h = img.getSize().height;
      for (let r = 0; r < h; r++) {
        piece.copy(outBitmap, (row + r) * rowBytes, r * rowBytes, (r + 1) * rowBytes);
      }
      row += h;
    }
    return nativeImage.createFromBitmap(outBitmap, { width, height: totalH }).toPNG();
  }

  ipcMain.handle(
    IPC.exportSaveText,
    async (_e, args: { content?: unknown; defaultPath?: unknown; filters?: unknown }): Promise<ExportSaveResult> => {
      if (typeof args?.content !== "string" || typeof args?.defaultPath !== "string" || !args.defaultPath.trim()) {
        return { ok: false, error: "无效的请求" };
      }
      const filters = Array.isArray(args.filters)
        ? (args.filters as ExportSaveFilter[]).filter(
            (f) =>
              f &&
              typeof f.name === "string" &&
              Array.isArray(f.extensions) &&
              f.extensions.every((x) => typeof x === "string"),
          )
        : [{ name: "Text", extensions: ["txt", "md", "html"] }];
      try {
        const picked = await pickExportSavePath(args.defaultPath, filters);
        if (picked.canceled) return { ok: false, canceled: true };
        fs.writeFileSync(picked.path, args.content, "utf8");
        return { ok: true, path: picked.path };
      } catch (err) {
        return { ok: false, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  ipcMain.handle(
    IPC.exportHtmlToPdf,
    async (_e, args: { html?: unknown; defaultPath?: unknown }): Promise<ExportSaveResult> => {
      if (typeof args?.html !== "string" || !args.html.trim()) {
        return { ok: false, error: "无效的请求" };
      }
      const defaultPath =
        typeof args.defaultPath === "string" && args.defaultPath.trim()
          ? args.defaultPath
          : path.join(app.getPath("documents"), "export.pdf");
      let win: BrowserWindow | null = null;
      let tmp = "";
      try {
        const loaded = await loadHtmlInHiddenWindow(args.html);
        win = loaded.win;
        tmp = loaded.tmp;
        const pdf = await win.webContents.printToPDF({
          printBackground: true,
          pageSize: "A4",
          margins: { marginType: "default" },
        });
        cleanupHiddenExport(win, tmp);
        win = null;
        const picked = await pickExportSavePath(defaultPath, [{ name: "PDF", extensions: ["pdf"] }]);
        if (picked.canceled) return { ok: false, canceled: true };
        fs.writeFileSync(picked.path, pdf);
        return { ok: true, path: picked.path };
      } catch (err) {
        if (win && tmp) cleanupHiddenExport(win, tmp);
        return { ok: false, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  ipcMain.handle(
    IPC.exportHtmlToPng,
    async (_e, args: { html?: unknown; defaultPath?: unknown }): Promise<ExportSaveResult> => {
      if (typeof args?.html !== "string" || !args.html.trim()) {
        return { ok: false, error: "无效的请求" };
      }
      const defaultPath =
        typeof args.defaultPath === "string" && args.defaultPath.trim()
          ? args.defaultPath
          : path.join(app.getPath("documents"), "export.png");
      let win: BrowserWindow | null = null;
      let tmp = "";
      try {
        const loaded = await loadHtmlInHiddenWindow(args.html);
        win = loaded.win;
        tmp = loaded.tmp;
        // 等布局/字体稍作稳定，再按全文高度截图（避免底部截断）
        await new Promise((r) => setTimeout(r, 200));
        const png = await captureFullPagePng(win);
        cleanupHiddenExport(win, tmp);
        win = null;
        const picked = await pickExportSavePath(defaultPath, [{ name: "PNG", extensions: ["png"] }]);
        if (picked.canceled) return { ok: false, canceled: true };
        fs.writeFileSync(picked.path, png);
        return { ok: true, path: picked.path };
      } catch (err) {
        if (win && tmp) cleanupHiddenExport(win, tmp);
        return { ok: false, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  ipcMain.handle(IPC.studyReadPdf, (_e, args: { path?: unknown }): StudyReadPdfResult => {
    if (typeof args?.path !== "string" || !path.isAbsolute(args.path) || !/\.pdf$/i.test(args.path)) {
      return { ok: false, error: "无效的 PDF 路径" };
    }
    const gate = assertShellAccessiblePath(args.path);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const st = fs.statSync(gate.path);
      if (!st.isFile()) return { ok: false, error: "不是文件" };
      if (st.size > STUDY_READ_PDF_MAX_BYTES) return { ok: false, error: "PDF 过大（超过 300 MB），无法打开" };
      const buf = fs.readFileSync(gate.path);
      return { ok: true, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), size: st.size };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  let studyStateStore: StudyStateStore | null = null;
  const getStudyStateStore = (): StudyStateStore => {
    if (!studyStateStore) {
      studyStateStore = new StudyStateStore(path.join(app.getPath("userData"), "study-state.json"));
    }
    return studyStateStore;
  };
  ipcMain.handle(IPC.studyStateGetAll, () => {
    try {
      return { ok: true as const, entries: getStudyStateStore().getAll() };
    } catch (err) {
      return { ok: false as const, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(
    IPC.studyStateSet,
    (_e, args: { key?: unknown; value?: unknown; baseRev?: unknown }) => {
      try {
        return getStudyStateStore().set(args?.key, args?.value, args?.baseRev);
      } catch (err) {
        return { ok: false as const, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  ipcMain.handle(IPC.studySaveCrop, (_e, args: { docKey?: unknown; id?: unknown; dataUrl?: unknown }) => {
    try {
      return saveStudyCrop(path.join(app.getPath("userData"), "study-crops"), args);
    } catch (err) {
      return { ok: false as const, error: String((err as Error)?.message ?? err) };
    }
  });
  let studyTranslateService: StudyTranslateService | null = null;
  const getStudyTranslateService = (): StudyTranslateService => {
    if (!studyTranslateService) {
      studyTranslateService = new StudyTranslateService({
        dir: path.join(app.getPath("userData"), "study-translate"),
        emit: (ev) => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.studyTranslateEvent, ev);
        },
        // 一次性、只读权限的内核回合：翻译不需要工具，也不允许借文档内容改文件
        runBatch: async (args, signal) => {
          const r = await runEphemeralTaskKernel({
            kernel: args.kernel,
            ...(args.model ? { model: args.model } : {}),
            prompt: args.prompt,
            cwd: args.cwd,
            timeoutMs: 3 * 60_000,
            permissionPolicy: "readonly",
            signal,
            settings: settingsStore.get(),
            appRoot: app.getAppPath(),
            isPackaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
          });
          return r.ok && typeof r.text === "string"
            ? { ok: true as const, text: r.text }
            : { ok: false as const, error: r.error ?? "empty" };
        },
      });
    }
    return studyTranslateService;
  };
  // 重启后只恢复「运行中」的翻译任务（暂停/失败/已完成保持原状）；延后启动避开启动高峰
  setTimeout(() => {
    try {
      getStudyTranslateService().resumeAll();
    } catch (err) {
      console.warn("[study-translate] 恢复任务失败:", err);
    }
  }, 5_000).unref?.();
  // 研读图解：只读权限的一次性内核回合；按 requestId 支持取消。不创建会话。
  const studyVisualRuns = new Map<string, AbortController>();
  ipcMain.handle(IPC.studyVisual, async (_e, args: unknown) => {
    const a = (args ?? {}) as Record<string, unknown>;
    const requestId = typeof a.requestId === "string" ? a.requestId.slice(0, 100) : "";
    if (!requestId) return { ok: false as const, error: "图解请求无效" };
    if (a.op === "cancel") {
      studyVisualRuns.get(requestId)?.abort();
      studyVisualRuns.delete(requestId);
      return { ok: true as const, text: "" };
    }
    if (a.op !== "generate") return { ok: false as const, error: "图解请求无效" };
    const prompt = typeof a.prompt === "string" ? a.prompt.trim() : "";
    const kernel = typeof a.kernel === "string" ? a.kernel.trim() : "";
    const cwd = typeof a.cwd === "string" && a.cwd.trim() ? a.cwd.trim() : app.getPath("home");
    if (!prompt || prompt.length > 60_000 || !kernel) return { ok: false as const, error: "图解请求无效" };
    studyVisualRuns.get(requestId)?.abort();
    const ctrl = new AbortController();
    studyVisualRuns.set(requestId, ctrl);
    try {
      const r = await runEphemeralTaskKernel({
        kernel,
        prompt,
        cwd,
        timeoutMs: 3 * 60_000,
        permissionPolicy: "readonly",
        signal: ctrl.signal,
        settings: settingsStore.get(),
        appRoot: app.getAppPath(),
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
      });
      if (ctrl.signal.aborted) return { ok: false as const, error: "已取消生成", canceled: true };
      return r.ok && typeof r.text === "string" && r.text.trim()
        ? { ok: true as const, text: r.text.slice(0, 200_000) }
        : { ok: false as const, error: r.error ?? "图解生成失败" };
    } catch (err) {
      if (ctrl.signal.aborted) return { ok: false as const, error: "已取消生成", canceled: true };
      return { ok: false as const, error: String((err as Error)?.message ?? err) };
    } finally {
      if (studyVisualRuns.get(requestId) === ctrl) studyVisualRuns.delete(requestId);
    }
  });

  ipcMain.handle(IPC.studyTranslate, (_e, args: unknown) => {
    try {
      const a = args as Record<string, unknown> | null;
      const docKey = typeof a?.docKey === "string" ? a.docKey : "";
      const svc = getStudyTranslateService();
      switch (a?.op) {
        case "start":
          return svc.start(args as Parameters<StudyTranslateService["start"]>[0]);
        case "pause":
          return svc.pause(docKey);
        case "resume":
          return svc.resume(docKey);
        case "get":
          return svc.get(docKey);
        case "remove":
          return svc.remove(docKey);
        default:
          return { ok: false as const, error: "unknown-op" };
      }
    } catch (err) {
      return { ok: false as const, error: String((err as Error)?.message ?? err) };
    }
  });

  ipcMain.handle(
    IPC.studyExportAnnotatedPdf,
    async (
      _e,
      args: { path?: unknown; annotations?: unknown; navigation?: unknown; defaultPath?: unknown },
    ): Promise<StudyAnnotatedPdfResult> => {
      if (typeof args?.path !== "string" || !path.isAbsolute(args.path) || !/\.pdf$/i.test(args.path)) {
        return { ok: false, error: "无效的 PDF 路径" };
      }
      const gate = assertShellAccessiblePath(args.path);
      if (!gate.ok) return { ok: false, error: gate.error };
      const { items, dropped } = sanitizeExportAnnotations(args.annotations);
      const navigation = Array.isArray(args.navigation)
        ? (args.navigation as unknown[])
            .filter(
              (n): n is NavExportItem =>
                !!n &&
                typeof (n as NavExportItem).title === "string" &&
                Number.isFinite((n as NavExportItem).page) &&
                Number.isFinite((n as NavExportItem).depth),
            )
            .slice(0, 5000)
        : [];
      if (items.length === 0 && navigation.length === 0) {
        return { ok: false, error: dropped > 0 ? "所有批注均无法定位，未导出" : "没有可导出的批注" };
      }
      try {
        const st = fs.statSync(gate.path);
        if (!st.isFile()) return { ok: false, error: "不是文件" };
        if (st.size > STUDY_ANNOTATED_PDF_MAX_BYTES) return { ok: false, error: "PDF 过大，无法导出批注" };
        const result = await writeAnnotatedPdf(new Uint8Array(fs.readFileSync(gate.path)), items, {
          navigation,
        });
        if (!result.ok) return { ok: false, error: result.error };
        if (result.written === 0 && result.navWritten === 0) {
          return { ok: false, error: "所有批注均无法定位，未导出" };
        }
        const base = path.basename(gate.path).replace(/\.pdf$/i, "");
        const defaultPath =
          typeof args.defaultPath === "string" && args.defaultPath.trim()
            ? args.defaultPath
            : path.join(path.dirname(gate.path), `${base}-annotated.pdf`);
        const picked = await pickExportSavePath(defaultPath, [{ name: "PDF", extensions: ["pdf"] }]);
        if (picked.canceled) return { ok: false, canceled: true };
        // 原文件必须保持不变：禁止覆盖源文件
        if (path.resolve(picked.path) === path.resolve(gate.path)) {
          return { ok: false, error: "不能覆盖原 PDF，请另存为新文件" };
        }
        fs.writeFileSync(picked.path, result.bytes);
        return {
          ok: true,
          path: picked.path,
          written: result.written,
          skipped: result.skipped + dropped,
          navWritten: result.navWritten,
        };
      } catch (err) {
        return { ok: false, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  ipcMain.handle(
    IPC.exportReadPreview,
    async (_e, args: { path?: unknown }): Promise<ExportPreviewReadResult> => {
      if (typeof args?.path !== "string" || !path.isAbsolute(args.path)) {
        return { ok: false, error: "无效的路径" };
      }
      const gate = assertShellAccessiblePath(args.path);
      if (!gate.ok) return { ok: false, error: gate.error };
      const kind = previewKindFromPath(gate.path);
      if (!kind) return { ok: false, error: "不支持的预览类型" };
      try {
        const st = fs.statSync(gate.path);
        if (!st.isFile()) return { ok: false, error: "不是文件" };
        if (st.size > EXPORT_PREVIEW_MAX_BYTES) return { ok: false, error: "文件过大，无法内部预览" };
        if (kind === "markdown" || kind === "html") {
          return { ok: true, kind, text: fs.readFileSync(gate.path, "utf8") };
        }
        const buf = fs.readFileSync(gate.path);
        const mime = mimeForPreviewKind(kind, gate.path);
        return { ok: true, kind, dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
      } catch (err) {
        return { ok: false, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  // —— 项目 git 信息（顶栏项目卡：分支，纯 fs 解析）——
  ipcMain.handle(IPC.projectGitInfo, (_e, args: { cwd?: unknown }) => {
    if (typeof args?.cwd !== "string" || !args.cwd.trim()) return { ok: false, error: "无效的请求" };
    return readGitInfo(args.cwd);
  });

  ipcMain.handle(IPC.shellExec, (_e, args: { consoleId?: unknown; cwd?: unknown; command?: unknown }) => {
    if (
      typeof args?.consoleId !== "string" || !args.consoleId ||
      typeof args?.cwd !== "string" || !args.cwd ||
      typeof args?.command !== "string"
    ) {
      return { ok: false, error: "无效的请求" };
    }
    if (!shellConsoles) return { ok: false, error: "控制台未就绪" };
    return shellConsoles.exec(args.consoleId, args.cwd, args.command);
  });

  ipcMain.handle(IPC.shellKill, (_e, consoleId: unknown) => {
    if (typeof consoleId !== "string" || !consoleId) return { ok: false };
    return { ok: shellConsoles?.kill(consoleId) ?? false };
  });

  // —— 自动化中心——
  const ruleView = (r: import("./automations").AutomationRule): AutomationRuleView => ({
    id: r.id,
    name: r.name,
    cwd: r.cwd,
    workflowName: r.workflowName,
    ...(r.workflowScope ? { workflowScope: r.workflowScope } : {}),
    prompt: r.prompt,
    schedule: r.schedule,
    scheduleText: describeSchedule(r.schedule),
    enabled: r.enabled,
    createdAt: r.createdAt,
    lastRunAt: r.lastRunAt,
    lastStatus: r.lastStatus,
    lastSessionId: r.lastSessionId,
    nextRunAt: nextRunAt(r, new Date()),
  });

  ipcMain.handle(IPC.automationList, () => {
    const list = automations?.list();
    return {
      rules: (list?.rules ?? []).map(ruleView),
      history: list?.history ?? [],
    };
  });

  ipcMain.handle(IPC.automationSave, (_e, rule: unknown) => {
    if (!automations) return { ok: false, error: "自动化未就绪" };
    const sanitized = sanitizeRule(rule);
    if (!sanitized) return { ok: false, error: "规则不合法（需要名称、目录，以及工作流名或提示词）" };
    // 保留原规则的运行状态字段（编辑不应清掉 lastRun/lastStatus）
    const existing = automations.list().rules.find((r) => r.id === sanitized.id);
    if (existing) {
      sanitized.lastRunAt = existing.lastRunAt;
      sanitized.lastStatus = existing.lastStatus;
      sanitized.lastSessionId = existing.lastSessionId;
      sanitized.createdAt = existing.createdAt;
    }
    automations.save(sanitized);
    return { ok: true, rule: ruleView(sanitized) };
  });

  ipcMain.handle(IPC.automationDelete, (_e, ruleId: unknown) => {
    if (typeof ruleId !== "string" || !ruleId) return { ok: false };
    automations?.remove(ruleId);
    return { ok: true };
  });

  ipcMain.handle(IPC.automationRunNow, async (_e, ruleId: unknown) => {
    if (typeof ruleId !== "string" || !ruleId) return { ok: false, error: "无效的请求" };
    if (!automations) return { ok: false, error: "自动化未就绪" };
    return automations.runNow(ruleId);
  });

  ipcMain.handle(IPC.automationWorkflows, (_e, cwd: unknown) => {
    if (typeof cwd !== "string" || !cwd.trim()) return { names: [] };
    return { names: automations?.listWorkflows(cwd) ?? [] };
  });

  // —— 用量账本（时间大师：context.usage 累计值的本地估算源）——
  ipcMain.handle(IPC.usageLedger, () => ({ entries: usageLedger?.list() ?? [] }));

  // —— 回合级账本——
  ipcMain.handle(IPC.usageTurns, (_e, limit: unknown) => ({
    entries: turnUsage?.recent(typeof limit === "number" ? limit : 200) ?? [],
  }));

  // —— dogfood 指标：纯本地，无遥测、无网络外发 ——
  ipcMain.handle(IPC.dogfoodReport, () => ({
    report: computeDogfood(
      turnUsage?.all() ?? [],
      [...dogfoodSessions.entries()].map(([sessionId, s]) => ({
        sessionId,
        kernel: s.kernel,
        ...(s.model ? { model: s.model } : {}),
        rewinds: s.rewinds,
        crashed: s.crashed,
        endedAt: Date.now(),
      })),
    ),
  }));

  // 显式导出到本地文件：只落 userData，不发网络。文件名带日期便于归档。
  ipcMain.handle(IPC.dogfoodExport, (_e, args: { format?: unknown }) => {
    const format = args?.format === "csv" ? "csv" : "json";
    try {
      const turns = turnUsage?.all() ?? [];
      const stamp = new Date().toISOString().slice(0, 10);
      const file = path.join(app.getPath("userData"), `dogfood-${stamp}.${format}`);
      const body =
        format === "csv"
          ? turnsToCsv(turns)
          : JSON.stringify(computeDogfood(turns, [...dogfoodSessions.values()].map((v, i) => ({
              sessionId: `s${i}`,
              kernel: v.kernel,
              ...(v.model ? { model: v.model } : {}),
              rewinds: v.rewinds,
              crashed: v.crashed,
              endedAt: Date.now(),
            }))), null, 2);
      fs.writeFileSync(file, body);
      return { ok: true, path: file };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // —— 内置 MCP 能力（browser use / computer use；解析 resources 脚本绝对路径）——
  ipcMain.handle(IPC.builtinMcp, () => ({
    entries: builtinMcpServers(app.getAppPath(), app.isPackaged, process.resourcesPath),
  }));

  ipcMain.handle(IPC.workflowTemplatesList, () => ({
    templates: listWorkflowTemplates(app.getAppPath(), app.isPackaged, process.resourcesPath, app.getPath("userData")),
  }));
  ipcMain.handle(IPC.workflowFileRead, (_e, args: unknown) => {
    const a = args as { cwd?: unknown; name?: unknown };
    if (typeof a?.cwd !== "string" || typeof a?.name !== "string" || !a.cwd.trim()) {
      return { ok: false, error: "无效的请求" };
    }
    if (!isSafeWorkflowStem(a.name)) return { ok: false, error: "非法工作流名称" };
    try {
      const rel = `.vca/workflows/${a.name}.yaml`;
      return { ok: true, content: readWithinCwd(rel, a.cwd) };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(IPC.workflowFileSave, (_e, args: unknown) => {
    const a = args as { cwd?: unknown; name?: unknown; content?: unknown };
    if (typeof a?.cwd !== "string" || typeof a?.name !== "string" || typeof a?.content !== "string" || !a.cwd.trim()) {
      return { ok: false, error: "无效的请求" };
    }
    if (!isSafeWorkflowStem(a.name)) return { ok: false, error: "非法工作流名称" };
    try {
      const rel = `.vca/workflows/${a.name}.yaml`;
      writeWithinCwd(rel, a.cwd, a.content);
      return { ok: true, path: path.join(a.cwd, rel) };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(IPC.workflowFileDelete, (_e, args: unknown) => {
    const a = args as { cwd?: unknown; name?: unknown };
    if (typeof a?.cwd !== "string" || typeof a?.name !== "string" || !a.cwd.trim()) {
      return { ok: false, error: "无效的请求" };
    }
    if (!isSafeWorkflowStem(a.name)) return { ok: false, error: "非法工作流名称" };
    try {
      const rel = `.vca/workflows/${a.name}.yaml`;
      const abs = path.join(a.cwd, rel);
      if (!abs.startsWith(path.resolve(a.cwd))) return { ok: false, error: "路径越界" };
      // 删除前读 uid，连同本机 step pin 一起清理（按 uid 或 name 键）。
      let uid: string | undefined;
      try {
        uid = readWorkflowUid(readWithinCwd(rel, a.cwd));
      } catch {
        uid = undefined;
      }
      if (fs.existsSync(abs)) fs.rmSync(abs);
      deleteStepPinsForInput(app.getPath("userData"), {
        uid,
        name: a.name,
        scope: "project",
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(IPC.workflowFileRename, (_e, args: unknown) => {
    const a = args as { cwd?: unknown; from?: unknown; to?: unknown; content?: unknown };
    if (
      typeof a?.cwd !== "string" ||
      typeof a?.from !== "string" ||
      typeof a?.to !== "string" ||
      !a.cwd.trim()
    ) {
      return { ok: false, error: "无效的请求" };
    }
    if (!isSafeWorkflowStem(a.from) || !isSafeWorkflowStem(a.to)) {
      return { ok: false, error: "非法工作流名称" };
    }
    if (a.from === a.to) return { ok: false, error: "新旧名称相同" };
    try {
      const cwd = path.resolve(a.cwd);
      const fromRel = `.vca/workflows/${a.from}.yaml`;
      const toRel = `.vca/workflows/${a.to}.yaml`;
      const fromAbs = path.join(cwd, fromRel);
      const toAbs = path.join(cwd, toRel);
      if (!fromAbs.startsWith(cwd + path.sep) || !toAbs.startsWith(cwd + path.sep)) {
        return { ok: false, error: "路径越界" };
      }
      if (!fs.existsSync(fromAbs)) return { ok: false, error: "源工作流不存在" };
      if (fs.existsSync(toAbs)) return { ok: false, error: "目标名称已存在" };
      const raw =
        typeof a.content === "string" ? a.content : readWithinCwd(fromRel, a.cwd);
      const body = renameWorkflowYaml(raw, a.to);
      writeWithinCwd(toRel, a.cwd, body);
      fs.rmSync(fromAbs, { force: true });
      return { ok: true, path: toAbs };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  // 全局可运行工作流：合并列表 + 全局库读写删。
  // 项目库行为完全不变；这里只是多一个可运行作用域，与项目库并存。
  ipcMain.handle(IPC.workflowScopedList, (_e, args: unknown) => {
    const a = args as { cwd?: unknown };
    if (typeof a?.cwd !== "string" || !a.cwd.trim()) {
      return { workflows: [] as ScopedWorkflow[] };
    }
    try {
      const projectNames = listWorkflowsOf(a.cwd);
      const ud = app.getPath("userData");
      const globalNames = listGlobalWorkflows(ud);
      const merged = mergeWorkflowLists(projectNames, globalNames, a.cwd);
      // 注解 metadata.enabled（缺省 true）；库面板展示全量，选择器另滤 runnable
      const workflows = merged.map((w): ScopedWorkflow => {
        try {
          const yaml =
            w.scope === "project"
              ? readWithinCwd(`.vca/workflows/${w.name}.yaml`, a.cwd as string)
              : readGlobalWorkflow(ud, w.name);
          return { ...w, enabled: readWorkflowEnabled(yaml) };
        } catch {
          return { ...w, enabled: true };
        }
      });
      return { workflows };
    } catch {
      // 枚举失败按空列表返回：UI 不因一个坏目录整体崩
      return { workflows: mergeWorkflowLists([], [], a.cwd) };
    }
  });
  ipcMain.handle(IPC.workflowGlobalRead, (_e, args: unknown) => {
    const a = args as { name?: unknown };
    if (typeof a?.name !== "string") return { ok: false, error: "无效的请求" };
    try {
      return { ok: true, content: readGlobalWorkflow(app.getPath("userData"), a.name) };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(IPC.workflowGlobalSave, (_e, args: unknown) => {
    const a = args as { name?: unknown; content?: unknown };
    if (typeof a?.name !== "string" || typeof a?.content !== "string") {
      return { ok: false, error: "无效的请求" };
    }
    try {
      writeGlobalWorkflow(app.getPath("userData"), a.name, a.content);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(IPC.workflowGlobalDelete, (_e, args: unknown) => {
    const a = args as { name?: unknown };
    if (typeof a?.name !== "string") return { ok: false, error: "无效的请求" };
    try {
      let uid: string | undefined;
      try {
        uid = readWorkflowUid(readGlobalWorkflow(app.getPath("userData"), a.name));
      } catch {
        uid = undefined;
      }
      deleteGlobalWorkflow(app.getPath("userData"), a.name);
      deleteStepPinsForInput(app.getPath("userData"), {
        uid,
        name: a.name,
        scope: "global",
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(IPC.workflowGlobalRename, (_e, args: unknown) => {
    const a = args as { from?: unknown; to?: unknown; content?: unknown };
    if (typeof a?.from !== "string" || typeof a?.to !== "string") {
      return { ok: false, error: "无效的请求" };
    }
    try {
      const ud = app.getPath("userData");
      const body =
        typeof a.content === "string"
          ? renameWorkflowYaml(a.content, a.to)
          : renameWorkflowYaml(readGlobalWorkflow(ud, a.from), a.to);
      return renameGlobalWorkflow(ud, a.from, a.to, body);
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(IPC.workflowGlobalCopyToProject, (_e, args: unknown) => {
    const a = args as { name?: unknown; cwd?: unknown };
    if (typeof a?.name !== "string" || typeof a?.cwd !== "string" || !a.cwd.trim()) {
      return { ok: false, error: "无效的请求" };
    }
    if (!isSafeWorkflowStem(a.name)) return { ok: false, error: "非法工作流名称" };
    try {
      const ud = app.getPath("userData");
      const yaml = readGlobalWorkflow(ud, a.name);
      // 写进项目库走与项目内保存完全相同的路径/防护（含 cwd realpath 包含性校验）
      const rel = `.vca/workflows/${a.name}.yaml`;
      writeWithinCwd(rel, a.cwd, yaml);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  });
  ipcMain.handle(IPC.workflowTemplateApply, (_e, args: unknown) => {
    const a = args as { id?: unknown; cwd?: unknown };
    if (typeof a?.id !== "string" || typeof a?.cwd !== "string" || !a.cwd.trim()) {
      return { ok: false, error: "无效的请求" };
    }
    return applyWorkflowTemplate(
      a.id,
      a.cwd,
      app.getAppPath(),
      app.isPackaged,
      process.resourcesPath,
      app.getPath("userData"),
    );
  });
  ipcMain.handle(IPC.workflowTemplateSave, async (_e, args: unknown) => {
    const a = args as { yaml?: unknown; name?: unknown; id?: unknown; description?: unknown; sourceWorkflowName?: unknown };
    if (typeof a?.yaml !== "string") return { ok: false, error: "无效的请求" };
    return saveUserWorkflowTemplate({
      yaml: a.yaml,
      userData: app.getPath("userData"),
      appRoot: app.getAppPath(),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      name: typeof a.name === "string" ? a.name : undefined,
      id: typeof a.id === "string" ? a.id : undefined,
      description: typeof a.description === "string" ? a.description : undefined,
      sourceWorkflowName: typeof a.sourceWorkflowName === "string" ? a.sourceWorkflowName : undefined,
    });
  });
  ipcMain.handle(IPC.workflowTemplateDelete, (_e, args: unknown) => {
    const a = args as { id?: unknown };
    if (typeof a?.id !== "string") return { ok: false, error: "无效的请求" };
    return deleteUserWorkflowTemplate(a.id, app.getPath("userData"), app.getAppPath(), app.isPackaged, process.resourcesPath);
  });
  ipcMain.handle(IPC.workflowSettingsGet, () => loadWorkflowSettings(app.getPath("userData")));
  ipcMain.handle(IPC.workflowSettingsSet, (_e, next: unknown) => {
    if (typeof next !== "object" || next === null) {
      return loadWorkflowSettings(app.getPath("userData"));
    }
    return saveWorkflowSettings(app.getPath("userData"), next);
  });
  ipcMain.handle(IPC.workflowModelRoutes, () => ({
    routes: listWorkflowModelRoutes(settingsStore.get().providers, {
      routeGroups: settingsStore.get().routeGroups,
    }),
  }));
  ipcMain.handle(IPC.domainCatalogGet, () => {
    const cache = ensureDomainCatalogCache(app.getPath("userData"));
    return { ok: true, cache, source: cache.source };
  });
  ipcMain.handle(IPC.domainCatalogRefresh, async () => {
    const awf = settingsStore.get().awf;
    if (!awf?.baseUrl) {
      const cache = ensureDomainCatalogCache(app.getPath("userData"));
      return {
        ok: false,
        cache,
        source: cache.source === "awf" ? "cache" : cache.source,
        error: "未配置 AWF 地址",
      };
    }
    const result = await fetchDomainCatalog(awf, app.getPath("userData"), {
      request: awfRequest,
    });
    if (result.ok) return { ok: true, cache: result.cache, source: result.source };
    return {
      ok: false,
      cache: result.cache,
      source: result.source,
      error: result.error,
    };
  });
  ipcMain.handle(IPC.workflowCatalogGet, () => {
    const catalog = ensureMergedCatalog(app.getPath("userData"));
    return { ok: true, catalog, source: catalog.source };
  });
  ipcMain.handle(IPC.workflowCatalogRefresh, async () => {
    const awf = settingsStore.get().awf;
    const userData = app.getPath("userData");
    if (!awf?.baseUrl) {
      const catalog = ensureMergedCatalog(userData);
      return {
        ok: false,
        catalog,
        source: catalog.source,
        error: "未配置 AWF 地址",
      };
    }
    const result = await fetchWorkflowCatalog(awf, userData, { request: awfRequest });
    if (result.ok) return { ok: true, catalog: result.catalog, source: result.source };
    return {
      ok: false,
      catalog: result.catalog,
      source: result.source,
      error: result.error,
    };
  });
  ipcMain.handle(IPC.workflowCatalogLocalSet, (_e, local) => {
    const userData = app.getPath("userData");
    const saved = saveCatalogLocal(userData, local ?? {});
    const catalog = ensureMergedCatalog(userData);
    if (!saved.ok) {
      return { ok: false, catalog, source: catalog.source, error: saved.error };
    }
    return { ok: true, catalog, source: catalog.source };
  });
  ipcMain.handle(IPC.workflowCatalogLocalGet, () => {
    try {
      return { ok: true, local: loadCatalogLocal(app.getPath("userData")) };
    } catch (err) {
      return {
        ok: false,
        local: { domains: [], difficulties: [], roles: [] },
        error: String((err as Error)?.message ?? err),
      };
    }
  });
  ipcMain.handle(IPC.workflowDesign, async (_e, args: unknown) => {
    const a = args as {
      prompt?: unknown;
      yaml?: unknown;
      mode?: unknown;
      capability?: unknown;
      model?: unknown;
      costBias?: unknown;
    };
    if (typeof a?.prompt !== "string" || !a.prompt.trim()) {
      return { ok: false, error: "请填写设计需求" };
    }
    const { isDesignCostBias } = await import("../shared/model-pricing");
    const wfSettings = loadWorkflowSettings(app.getPath("userData"));
    const snap = settingsStore.get();
    const routes = buildWorkflowLlmRoutes(snap.providers, wfSettings, {
      routeGroups: snap.routeGroups,
      costBias: snap.ui?.modelCostBias,
    });
    return designWorkflowYaml({
      prompt: a.prompt.trim(),
      yaml: typeof a.yaml === "string" ? a.yaml : undefined,
      mode: a.mode === "modify" || a.mode === "create" ? a.mode : undefined,
      capability: typeof a.capability === "string" ? a.capability : undefined,
      model: typeof a.model === "string" ? a.model : undefined,
      costBias: isDesignCostBias(a.costBias) ? a.costBias : "balanced",
      providers: snap.providers,
      routes,
    });
  });

  ipcMain.handle(IPC.intentClassifyDifficulty, async (_e, args: unknown) => {
    const a = args as { text?: unknown; model?: unknown };
    if (typeof a?.text !== "string" || !a.text.trim()) {
      return { ok: false, error: "问题文本为空" };
    }
    return classifyDifficultyWithJev({
      text: a.text,
      model: typeof a.model === "string" ? a.model : undefined,
      settings: settingsStore.get(),
      userDataPath: app.getPath("userData"),
    });
  });

  ipcMain.handle(IPC.freeFlowThrottleReview, async (_e, args: unknown) => {
    const a = args as { kind?: unknown; excerpt?: unknown; model?: unknown };
    if (typeof a?.excerpt !== "string" || !a.excerpt.trim()) {
      return { ok: false, error: "审核摘录为空" };
    }
    const kind = a.kind === "stage" ? ("stage" as const) : ("plan" as const);
    return runFreeFlowThrottleReview({
      kind,
      excerpt: a.excerpt,
      model: typeof a.model === "string" ? a.model : undefined,
      settings: settingsStore.get(),
      userDataPath: app.getPath("userData"),
    });
  });

  ipcMain.handle(IPC.providersDiscoverModels, async (_e, args: unknown) => {
    const a = args as { kind?: unknown; baseURL?: unknown; apiKey?: unknown; useProxy?: unknown };
    if (a?.kind !== "anthropic" && a?.kind !== "openai-compatible") {
      return { ok: false, error: "无效的协议 kind" };
    }
    if (typeof a.baseURL !== "string") return { ok: false, error: "缺少 Base URL" };
    let apiKey = typeof a.apiKey === "string" ? a.apiKey : undefined;
    // 渲染端持有掩码；探活改用主进程内存明文（按 kind+baseURL 匹配套餐）
    if (apiKey && isMaskedSecret(apiKey)) {
      const match = Object.values(settingsStore.get().providers ?? {}).find(
        (p) => p.kind === a.kind && p.options.baseURL === a.baseURL,
      );
      const slots = match?.options.apiKeys ?? [];
      const activeId = match?.options.activeApiKeyId;
      const active = activeId ? slots.find((s) => s.id === activeId) : undefined;
      apiKey =
        (active?.key || slots[0]?.key || match?.options.apiKey || "").trim() || undefined;
    }
    return discoverProviderModels({
      kind: a.kind,
      baseURL: a.baseURL,
      apiKey,
      useProxy: a.useProxy === true,
    });
  });

  ipcMain.handle(IPC.providersMagpieProbe, async () => {
    const { probeMagpieGateway } = await import("./magpie-probe");
    const result = await probeMagpieGateway();
    if (result.ok) {
      return {
        ok: true as const,
        ...(result.version ? { version: result.version } : {}),
        openaiBaseURL: result.endpoints.openaiBaseURL,
        anthropicBaseURL: result.endpoints.anthropicBaseURL,
        suggestedApiKey: result.suggestedApiKey,
        ...(result.settingsPath ? { settingsPath: result.settingsPath } : {}),
      };
    }
    return {
      ok: false as const,
      error: result.error,
      openaiBaseURL: result.endpoints.openaiBaseURL,
      anthropicBaseURL: result.endpoints.anthropicBaseURL,
      suggestedApiKey: result.suggestedApiKey,
      ...(result.settingsPath ? { settingsPath: result.settingsPath } : {}),
    };
  });

  ipcMain.handle(IPC.providersSyncPricing, async (_e, args: unknown) => {
    const a = args as {
      providerId?: unknown;
      catalogUrl?: unknown;
      useLlmAssist?: unknown;
      forceLlmAssist?: unknown;
      assistModel?: unknown;
    };
    const providerId = typeof a?.providerId === "string" ? a.providerId.trim() : "";
    if (!providerId) return { ok: false as const, error: "缺少 providerId" };
    const snap = settingsStore.get();
    const entry = snap.providers?.[providerId];
    if (!entry) return { ok: false as const, error: "套餐不存在" };
    const { syncProviderPricing } = await import("./pricing-sync");
    const forceLlmAssist = a.forceLlmAssist === true;
    const useLlmAssist = a.useLlmAssist === true || forceLlmAssist;
    const catalogUrl = typeof a.catalogUrl === "string" ? a.catalogUrl.trim() : undefined;
    const assistModel =
      typeof a.assistModel === "string" && a.assistModel.includes("/")
        ? a.assistModel.trim()
        : undefined;
    return syncProviderPricing(entry, {
      catalogUrlOverride: catalogUrl,
      useLlmAssist,
      forceLlmAssist,
      llmAssist: useLlmAssist
        ? async (prompt) => {
            const wfSettings = loadWorkflowSettings(app.getPath("userData"));
            const routes = buildWorkflowLlmRoutes(snap.providers, wfSettings, {
              routeGroups: snap.routeGroups,
              costBias: snap.ui?.modelCostBias,
            });
            const explicit = assistModel
              ? routes[assistModel.toLowerCase()] ?? routes[assistModel]
              : undefined;
            const route =
              (explicit ? coerceWorkflowLlmRoute(explicit) : undefined) ??
              pickWorkflowLlmRoute(routes, { capability: "analysis" });
            if (!route) {
              return {
                ok: false as const,
                error: "无可用辅助解析模型；请在设置中启用套餐并绑定 Host LLM",
              };
            }
            return completeWorkflowLlm(route, prompt, { maxTokens: 4096 });
          }
        : undefined,
    });
  });

  // —— 工作流启动：透传 adapter.startWorkflow（ACP workflow/start）——
  ipcMain.handle(
    IPC.sessionWorkflowStart,
    async (
      _e,
      args: {
        sessionId: string;
        yaml?: string;
        workflowName?: string;
        params?: Record<string, unknown>;
        resume?: unknown;
      },
    ) => {
      if (typeof args !== "object" || args === null || typeof args.sessionId !== "string") {
        return { ok: false, error: "无效的请求" };
      }
      const adapter = sessions.get(args.sessionId);
      if (!adapter?.startWorkflow) return { ok: false, error: "该内核不支持工作流启动" };
      try {
        const resume = sanitizeWorkflowResumeSeed(args.resume);
        const pinned = applyLaunchStepPins({
          userData: app.getPath("userData"),
          ...(typeof args.yaml === "string" && args.yaml.trim() ? { yaml: args.yaml } : {}),
          ...(typeof args.workflowName === "string" && args.workflowName
            ? { workflowName: args.workflowName }
            : {}),
          cwd: sessions.cwdOf(args.sessionId),
        });
        const inlineYaml =
          pinned.yaml ??
          (typeof args.yaml === "string" && args.yaml.trim() ? args.yaml : undefined);
        const cwd = sessions.cwdOf(args.sessionId);
        // 按名启动时也要读一次正文，仅用于扫描 sub_workflow ref（不改变启动方式）。
        let sourceYaml = inlineYaml;
        if (
          !sourceYaml &&
          cwd &&
          typeof args.workflowName === "string" &&
          isSafeWorkflowStem(args.workflowName)
        ) {
          try {
            sourceYaml = readWithinCwd(
              `.vca/workflows/${args.workflowName}.yaml`,
              cwd,
            );
          } catch {
            sourceYaml = undefined;
          }
        }
        const baseParams =
          typeof args.params === "object" && args.params !== null && !Array.isArray(args.params)
            ? (args.params as Record<string, unknown>)
            : undefined;
        const launchParams = injectGlobalSubWorkflowSources({
          userData: app.getPath("userData"),
          ...(cwd ? { cwd } : {}),
          ...(sourceYaml ? { yaml: sourceYaml } : {}),
          ...(baseParams ? { params: baseParams } : {}),
        });
        const { runId } = await adapter.startWorkflow({
          yaml: inlineYaml,
          ...(inlineYaml
            ? {}
            : {
                workflowName:
                  typeof args.workflowName === "string" && args.workflowName
                    ? args.workflowName
                    : undefined,
              }),
          params: launchParams,
          ...(resume ? { resume } : {}),
        });
        return { ok: true, runId };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(IPC.sessionWorkflowAbort, async (_e, args: unknown) => {
    const a = args as { sessionId?: unknown; runId?: unknown };
    if (typeof a?.sessionId !== "string" || typeof a?.runId !== "string" || !a.runId) {
      return { ok: false, error: "无效的请求" };
    }
    const adapter = sessions.get(a.sessionId);
    if (!adapter?.abortRun) return { ok: false, error: "该内核不支持工作流中止" };
    try {
      await adapter.abortRun(a.runId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(IPC.workflowTranscriptGet, (_e, args: unknown) => {
    const a = args as { cwd?: unknown; runId?: unknown; limit?: unknown };
    if (typeof a?.cwd !== "string" || typeof a?.runId !== "string") {
      return { ok: false, error: "无效的请求" };
    }
    const limit = typeof a.limit === "number" && Number.isFinite(a.limit) ? a.limit : 200;
    return readWorkflowTranscript(a.cwd, a.runId, limit);
  });

  ipcMain.handle(IPC.workflowUsageStats, (_e, args: unknown) => {
    const a = args as { cwd?: unknown };
    if (typeof a?.cwd !== "string") return { ok: false, error: "无效的请求" };
    return listWorkflowUsage(a.cwd);
  });

  // 文件面板：root 由主进程按会话派生（渲染端只传会话内相对路径）
  ipcMain.handle(IPC.fsList, (_e, args: { sessionId: string; path?: string }) => {
    if (typeof args !== "object" || args === null || typeof args.sessionId !== "string") {
      throw new Error("无效的请求");
    }
    const cwd = sessions.cwdOf(args.sessionId);
    if (!cwd) throw new Error("会话不存在或已关闭");
    const rel = args.path === undefined ? "" : args.path;
    if (typeof rel !== "string") throw new Error("无效的路径");
    return { entries: listWithinCwd(rel, cwd) };
  });

  ipcMain.handle(IPC.fsReadFile, (_e, args: { sessionId: string; path: string }) => {
    if (
      typeof args !== "object" ||
      args === null ||
      typeof args.sessionId !== "string" ||
      typeof args.path !== "string" ||
      !args.path
    ) {
      throw new Error("无效的请求");
    }
    const cwd = sessions.cwdOf(args.sessionId);
    if (!cwd) throw new Error("会话不存在或已关闭");
    return { content: readWithinCwd(args.path, cwd) };
  });

  ipcMain.handle("dialog:pick-folder", async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  // —— MCP 连接中心 ——
  ipcMain.handle(IPC.mcpDiscover, () => ({
    sources: discoverImportSources(app.getPath("home")),
  }));

  ipcMain.handle(IPC.mcpCatalog, () => {
    const settings = settingsStore.get();
    const fromSettings = settings.mcpServers ?? {};
    const fromPlugin = collectPluginMcpServers(currentPlugins());
    const items: {
      name: string;
      server: (typeof fromSettings)[string];
      origin: "settings" | "plugin";
      pluginSource?: string;
    }[] = [];
    for (const [name, server] of Object.entries(fromSettings)) {
      const pluginSource =
        typeof server.source === "string" && server.source.startsWith("plugin:")
          ? server.source
          : undefined;
      items.push({
        name,
        server,
        origin: "settings",
        ...(pluginSource ? { pluginSource } : {}),
      });
    }
    for (const [name, server] of Object.entries(fromPlugin)) {
      if (fromSettings[name]) continue;
      const pluginSource = server.source?.startsWith("plugin:") ? server.source : `plugin:${name}`;
      items.push({ name, server, origin: "plugin", pluginSource });
    }
    return { items };
  });

  ipcMain.handle(IPC.mcpProbe, async (_e, args: { server: unknown }) => {
    const server = sanitizeMcpServer(
      typeof args === "object" && args !== null ? (args as { server: unknown }).server : undefined,
    );
    if (!server) return { ok: false, detail: "服务器配置非法", ms: 0 };
    return probeMcpServer(server);
  });

  // 设计器：列出某个 MCP 服务器的 tools（操作选择器）。失败不抛，返回错误文本。
  ipcMain.handle(IPC.mcpToolsList, async (_e, args: { name?: unknown } | undefined) => {
    const name = typeof args?.name === "string" ? args.name.trim() : "";
    if (!name) return { ok: false, error: "缺少服务器名" };
    const settings = settingsStore.get();
    let server: McpServer | undefined = settings.mcpServers?.[name];
    if (!server) {
      const builtin = builtinMcpServers(app.getAppPath(), app.isPackaged, process.resourcesPath).find(
        (entry) => entry.name === name,
      );
      server = builtin?.server;
    }
    if (!server) return { ok: false, error: "未找到 MCP 服务器" };
    if (server.enabled === false) return { ok: false, error: "服务器已禁用" };
    const client = new McpClient(server, {
      timeoutMs: 15_000,
      useProxy: server.type === "remote",
    });
    try {
      await client.protocolVersion();
      const tools = await client.listTools();
      return {
        ok: true,
        tools: tools.slice(0, 200).map((tool) => ({
          name: tool.name,
          ...(tool.title ? { title: tool.title } : {}),
          ...(tool.description ? { description: tool.description } : {}),
        })),
      };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    } finally {
      client.close();
    }
  });

  ipcMain.handle(IPC.notifierTest, async (_e, args: { id?: unknown } | undefined) => {
    const id = typeof args?.id === "string" ? args.id.trim() : "";
    if (!id) return { ok: false, error: "缺少通知器 id" };
    return testNotifier(settingsStore.get(), id);
  });

  ipcMain.handle(IPC.mcpInject, () => {
    return injectMcpToKernels(mergedMcpServers(), {
      ...defaultInjectPaths(app.getPath("home")),
      injectedSet: path.join(app.getPath("userData"), "mcp-injected.json"),
    });
  });

  // —— Skills ——
  ipcMain.handle(IPC.skillsList, (_e, args: { cwd?: string }) => {
    const settings = settingsStore.get();
    const cwd =
      typeof args === "object" && args !== null && typeof args.cwd === "string" && args.cwd
        ? args.cwd
        : undefined;
    const plugins = currentPlugins();
    return {
      skills: discoverSkills({
        home: app.getPath("home"),
        projectCwd: cwd,
        extraRoots: settings.skills?.extraRoots ?? [],
        pluginSkillRoots: collectPluginSkillRoots(plugins),
        disabled: settings.skills?.disabled ?? [],
      }),
    };
  });

  // —— 会话蒸馏为 Skill（写入 <cwd|home>/.agents/skills/<name>/SKILL.md；已存在报错不覆盖）——
  ipcMain.handle(IPC.skillsCreate, (_e, args: { scope?: unknown; cwd?: unknown; name?: unknown; content?: unknown }) => {
    if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
    return createSkill({
      scope: args.scope as "project" | "global",
      cwd: typeof args.cwd === "string" ? args.cwd : undefined,
      name: typeof args.name === "string" ? args.name : "",
      content: typeof args.content === "string" ? args.content : "",
      home: app.getPath("home"),
    });
  });

  // —— 插件 ——
  ipcMain.handle(IPC.pluginsList, () => ({ plugins: currentPlugins() }));

  const confirmAndInstallPlugin = async (
    srcDir: string,
    install: (force: boolean) => InstallPluginResult,
    previewExtra?: string,
  ): Promise<InstallPluginResult> => {
    if (!mainWindow) return { ok: false, error: "窗口不可用" };
    const preview = previewPluginInstall(srcDir);
    if ("error" in preview) return { ok: false, error: preview.error };
    const { message, detail } = formatPluginInstallConfirm(preview);
    const confirm = await dialog.showMessageBox(mainWindow, {
      type: preview.hasStdioMcp ? "warning" : "info",
      buttons: ["安装", "取消"],
      defaultId: 0,
      cancelId: 1,
      title: "确认安装插件",
      message,
      detail: previewExtra ? `${detail}\n${previewExtra}` : detail,
    });
    if (confirm.response !== 0) return { ok: false, error: "已取消" };

    let r = install(false);
    if (!r.ok && r.upgradeBlocked) {
      const forceAsk = await dialog.showMessageBox(mainWindow, {
        type: "warning",
        buttons: ["强制重装", "取消"],
        defaultId: 1,
        cancelId: 1,
        title: "升级被阻止",
        message: r.error,
        detail: "强制重装将覆盖已安装的同名插件，忽略 semver 门闸。",
      });
      if (forceAsk.response !== 0) return r;
      r = install(true);
    }
    if (r.ok) {
      auditPluginInstalled(r.name, preview, r.upgraded);
    }
    return r;
  };

  const auditPluginInstalled = (
    name: string,
    preview: PluginInstallPreview,
    upgraded?: boolean,
  ): void => {
    appendAudit({
      ts: Date.now(),
      kind: "plugin.installed",
      sessionId: "settings",
      title: name,
      detail: [
        preview.version ? `v${preview.version}` : null,
        upgraded ? "upgrade" : null,
        `skills=${preview.skillsCount}`,
        `mcp=${preview.mcpCount}`,
        preview.hasStdioMcp ? "stdio" : null,
      ]
        .filter(Boolean)
        .join(" "),
    });
  };

  ipcMain.handle(IPC.pluginsInstall, async () => {
    if (!mainWindow) return { ok: false, error: "窗口不可用" };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择插件目录（含 vca-plugin.json）",
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, error: "已取消" };
    const src = result.filePaths[0];
    const ud = app.getPath("userData");
    return confirmAndInstallPlugin(src, (force) => installPlugin(src, ud, { force }));
  });

  ipcMain.handle(IPC.pluginsInstallZip, async () => {
    if (!mainWindow) return { ok: false, error: "窗口不可用" };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择插件 zip（内含 vca-plugin.json）",
      properties: ["openFile"],
      filters: [{ name: "Plugin zip", extensions: ["zip"] }],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, error: "已取消" };
    const zipPath = result.filePaths[0];
    const ud = app.getPath("userData");
    // 预览需先解压；确认后再从原 zip 正式安装（installPluginFromZip 自带临时目录）
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-plg-zip-prev-"));
    try {
      const extracted = extractZipArchive(zipPath, tmp);
      if (!extracted.ok) return extracted;
      const root = findPluginRootInExtract(tmp);
      if (!root) return { ok: false, error: "zip 内未找到唯一 vca-plugin.json" };
      return await confirmAndInstallPlugin(
        root,
        (force) => installPluginFromZip(zipPath, ud, { force }),
        `来源：zip ${zipPath}`,
      );
    } finally {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  let cachedPluginCatalog: PluginCatalog = emptyPluginCatalog();

  ipcMain.handle(IPC.pluginsCatalogFetch, async () => {
    const plugins = settingsStore.get().plugins;
    const url = plugins.catalogUrl ?? "";
    const r = await fetchAndAnnotatePluginCatalog(url, plugins.trustRoots);
    cachedPluginCatalog = r.catalog;
    return r;
  });

  ipcMain.handle(IPC.pluginsCatalogInstall, async (_e, args: unknown) => {
    if (!mainWindow) return { ok: false, error: "窗口不可用" };
    if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
    const a = args as { name?: unknown; version?: unknown; force?: unknown };
    if (typeof a.name !== "string" || !a.name || typeof a.version !== "string" || !a.version) {
      return { ok: false, error: "缺少 name/version" };
    }
    const entry = cachedPluginCatalog.plugins.find((p) => p.name === a.name && p.version === a.version);
    if (!entry) return { ok: false, error: "目录条目不存在（请先刷新目录）" };

    const pluginsCfg = settingsStore.get().plugins;
    const sigLabel = signatureStatusLabel(entry.signatureStatus ?? "unsigned");
    const detailLines = [
      entry.description ?? "",
      entry.publisher ? `发布者：${entry.publisher}` : "",
      `下载：${entry.downloadUrl}`,
      `sha256：${entry.sha256.slice(0, 16)}…`,
      `签名：${sigLabel}`,
      pluginsCfg.requireSignedCatalog ? "已启用「仅安装已验证签名」。" : "",
      "将下载 zip 并走本地完整性校验后安装。",
    ].filter(Boolean);
    const confirm = await dialog.showMessageBox(mainWindow, {
      type: entry.signatureStatus === "invalid" ? "warning" : "info",
      buttons: ["安装", "取消"],
      defaultId: 0,
      cancelId: 1,
      title: "从目录安装插件",
      message: `安装 ${entry.name} v${entry.version}？`,
      detail: detailLines.join("\n"),
    });
    if (confirm.response !== 0) return { ok: false, error: "已取消" };

    const ud = app.getPath("userData");
    const installOpts = {
      force: a.force === true,
      trustRoots: pluginsCfg.trustRoots,
      requireSigned: pluginsCfg.requireSignedCatalog === true,
    };
    let r = await installFromCatalogEntry(entry, ud, installOpts);
    if (!r.ok && r.upgradeBlocked) {
      const forceAsk = await dialog.showMessageBox(mainWindow, {
        type: "warning",
        buttons: ["强制重装", "取消"],
        defaultId: 1,
        cancelId: 1,
        title: "升级被阻止",
        message: r.error,
        detail: "强制重装将覆盖已安装的同名插件。",
      });
      if (forceAsk.response !== 0) return r;
      r = await installFromCatalogEntry(entry, ud, { ...installOpts, force: true });
    }
    if (r.ok) {
      appendAudit({
        ts: Date.now(),
        kind: "plugin.installed",
        sessionId: "settings",
        title: r.name ?? entry.name,
        detail: [
          `v${entry.version}`,
          "catalog",
          entry.publisher ? `pub=${entry.publisher}` : null,
          `sig=${entry.signatureStatus ?? "unsigned"}`,
          r.upgraded ? "upgrade" : null,
        ]
          .filter(Boolean)
          .join(" "),
      });
    }
    return r;
  });

  ipcMain.handle(IPC.pluginsUninstall, (_e, name: unknown) => {
    if (typeof name !== "string" || !name) return { ok: false, error: "非法插件名" };
    const r = uninstallPlugin(name, app.getPath("userData"));
    if (r.ok) {
      appendAudit({
        ts: Date.now(),
        kind: "plugin.uninstalled",
        sessionId: "settings",
        title: name,
      });
      // 清理启停表中的残留键
      const s = settingsStore.get();
      if (s.plugins.enabled[name] !== undefined) {
        const enabled = { ...s.plugins.enabled };
        delete enabled[name];
        settingsStore.update({ plugins: { ...s.plugins, enabled } });
      }
    }
    return r;
  });

  // —— AWF 市场（主进程代理，path 白名单 /api/；失效 access 自动 refresh 后重试）——
  const awfAuthedRequest = createAwfAuthedRequester({
    getSettings: () => settingsStore.get().awf,
    setAccessToken: (access) => {
      settingsStore.update({ awf: { ...settingsStore.get().awf, token: access } });
    },
    getRefreshToken: () => readAwfAuthMeta(app.getPath("userData"))?.refreshToken,
    setRefreshToken: (refresh) => {
      const userData = app.getPath("userData");
      const meta = readAwfAuthMeta(userData);
      if (!meta?.email) return;
      writeAwfAuthMeta(userData, {
        email: meta.email,
        ...(meta.userId !== undefined ? { userId: meta.userId } : {}),
        ...(meta.displayName ? { displayName: meta.displayName } : {}),
        ...(refresh ? { refreshToken: refresh } : {}),
      });
    },
    clearAccessToken: () => {
      const cur = settingsStore.get().awf;
      if (!cur.token) return;
      const next = { ...cur };
      delete next.token;
      settingsStore.update({ awf: next });
    },
  });

  // workflow-agent `dispatch: awf-executor` 步骤 → AWF /api/executor-tasks。
  // 取消注册表按 externalRef 索引：本地中止时内核发 host/awf/cancel，宿主 abort 轮询并 DELETE queued 任务。
  const awfTaskCancels = new Map<string, AbortController>();
  setWorkflowAwfCancelHost((externalRef) => {
    awfTaskCancels.get(externalRef)?.abort();
  });
  setWorkflowAwfTaskHost(async (args) => {
    const externalRef = args.externalRef?.trim() || buildAwfExternalRef(args);
    const controller = new AbortController();
    awfTaskCancels.set(externalRef, controller);
    try {
      const result = await dispatchAwfTask(
        settingsStore.get().awf,
        {
          runId: args.runId,
          stepId: args.stepId,
          dispatchId: args.dispatchId,
          externalRef,
          prompt: args.prompt,
          capability: args.capability,
          labels: args.labels,
          deadlineSec: args.deadline_sec,
          permissionPolicy: args.permission_policy,
        },
        { request: awfAuthedRequest, signal: controller.signal },
      );
      return { ...result };
    } finally {
      awfTaskCancels.delete(externalRef);
    }
  });

  ipcMain.handle(IPC.awfProxy, async (_e, args: { path?: string; method?: string; body?: unknown }) => {
    if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
    return awfAuthedRequest(settingsStore.get().awf, args.path, { method: args.method, body: args.body });
  });

  ipcMain.handle(
    IPC.knowledgeExportPack,
    (
      _e,
      args?: {
        scope?: "project" | "global" | "all";
        docIds?: string[];
        studyOnly?: boolean;
        title?: string;
        summary?: string;
        license?: string;
        tags?: string[];
        priceCredits?: number;
        redistributableSources?: boolean;
      },
    ) => {
      try {
        const store = openKnowledgeStore();
        const scope = args?.scope === "project" || args?.scope === "global" ? args.scope : "all";
        const collected = store.collectExportCatalog(scope);
        const selected = selectStudyPackSources(collected.documents, collected.chunks, {
          docIds: Array.isArray(args?.docIds) ? args.docIds.filter((id) => typeof id === "string") : undefined,
          studyOnly: args?.studyOnly !== false,
        });
        if (selected.documents.length === 0) {
          return { ok: false as const, error: "没有可导出的研读/知识文档" };
        }
        const pack = buildKnowledgePackV1({
          title: typeof args?.title === "string" && args.title.trim() ? args.title.trim() : "研读知识包",
          summary: typeof args?.summary === "string" ? args.summary : undefined,
          license: typeof args?.license === "string" ? args.license : undefined,
          tags: Array.isArray(args?.tags) ? args.tags.filter((t): t is string => typeof t === "string") : undefined,
          priceCredits: typeof args?.priceCredits === "number" ? args.priceCredits : 0,
          redistributableSources: args?.redistributableSources === true,
          documents: selected.documents,
          chunks: selected.chunks,
          sourceScopes: collected.scopes,
        });
        return { ok: true as const, pack };
      } catch (err) {
        return { ok: false as const, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  ipcMain.handle(
    IPC.knowledgePublishAwf,
    async (
      _e,
      args?: {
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
      },
    ) => {
      try {
        const store = openKnowledgeStore();
        const scope = args?.scope === "project" || args?.scope === "global" ? args.scope : "all";
        const collected = store.collectExportCatalog(scope);
        const selected = selectStudyPackSources(collected.documents, collected.chunks, {
          docIds: Array.isArray(args?.docIds) ? args.docIds.filter((id) => typeof id === "string") : undefined,
          studyOnly: args?.studyOnly !== false,
        });
        if (selected.documents.length === 0) {
          return { ok: false as const, error: "没有可发布的研读/知识文档" };
        }
        const pack = buildKnowledgePackV1({
          title: typeof args?.title === "string" && args.title.trim() ? args.title.trim() : "研读知识包",
          summary: typeof args?.summary === "string" ? args.summary : undefined,
          license: typeof args?.license === "string" ? args.license : undefined,
          tags: Array.isArray(args?.tags) ? args.tags.filter((t): t is string => typeof t === "string") : undefined,
          priceCredits: typeof args?.priceCredits === "number" ? args.priceCredits : 0,
          redistributableSources: args?.redistributableSources === true,
          documents: selected.documents,
          chunks: selected.chunks,
          sourceScopes: collected.scopes,
        });
        const awf = settingsStore.get().awf;
        const published = await publishKnowledgePackToAwf(
          (req) => awfAuthedRequest(awf, req.path, { method: req.method, body: req.body }),
          {
            pack,
            visibility: args?.visibility,
            priceCredits: args?.priceCredits,
            teamId: typeof args?.teamId === "number" ? args.teamId : undefined,
            license: args?.license,
            redistributableSources: args?.redistributableSources,
            publish: args?.publish !== false,
          },
        );
        if (!published.ok) return published;
        return {
          ...published,
          downloadUrl: knowledgePackDownloadUrl(awf.baseUrl, published.packId, published.shareToken),
        };
      } catch (err) {
        return { ok: false as const, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  ipcMain.handle(
    IPC.knowledgeInstallAwfPack,
    async (
      _e,
      args: {
        packId?: number;
        priceCredits?: number;
        entitled?: boolean;
        shareToken?: string;
        teamId?: string | number;
        skipPurchase?: boolean;
      },
    ) => {
      try {
        if (typeof args !== "object" || args === null) {
          return { ok: false as const, error: "无效的请求" };
        }
        const packId = typeof args.packId === "number" ? args.packId : Number(args.packId);
        if (!Number.isFinite(packId) || packId <= 0) {
          return { ok: false as const, error: "无效的知识包 id" };
        }
        const awf = settingsStore.get().awf;
        const prepared = await prepareKnowledgePackInstall(
          (req) => awfAuthedRequest(awf, req.path, { method: req.method, body: req.body }),
          {
            packId,
            baseUrl: awf.baseUrl,
            priceCredits: typeof args.priceCredits === "number" ? args.priceCredits : undefined,
            entitled: args.entitled === true,
            shareToken: typeof args.shareToken === "string" ? args.shareToken : undefined,
            teamId: args.teamId,
            skipPurchase: args.skipPurchase === true,
          },
        );
        if (!prepared.ok) return prepared;
        const token = typeof awf.token === "string" && awf.token.trim() ? awf.token.trim() : undefined;
        settingsStore.update({
          knowledge: {
            ...(settingsStore.get().knowledge ?? {}),
            teamPack: {
              teamId: prepared.teamId,
              url: prepared.downloadUrl,
              ...(token ? { token } : {}),
            },
          },
        });
        const refresh = await openKnowledgeStore().refreshTeamCache();
        return {
          ok: true as const,
          packId: prepared.packId,
          downloadUrl: prepared.downloadUrl,
          teamId: prepared.teamId,
          purchased: prepared.purchased,
          refresh,
        };
      } catch (err) {
        return { ok: false as const, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  ipcMain.handle(
    IPC.awfProbeEndpoint,
    async (_e, args: { url?: unknown; method?: unknown; authToken?: unknown; body?: unknown }) => {
      if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
      return awfProbeCapabilityEndpoint(settingsStore.get().awf, args);
    },
  );

  ipcMain.handle(
    IPC.awfRemoteRun,
    (_e, args: { workflowId?: unknown; params?: unknown; timeoutMs?: unknown; pollIntervalMs?: unknown }) => {
      if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
      return remoteRunAndWait(settingsStore.get().awf, {
        workflowId: args.workflowId,
        params: args.params,
        timeoutMs: args.timeoutMs,
        pollIntervalMs: args.pollIntervalMs,
      });
    },
  );

  ipcMain.handle(
    IPC.awfImportTemplate,
    (
      _e,
      args: {
        templateId?: string;
        id?: string;
        kind?: string;
        projectCwd?: string;
        authorHint?: { email?: string; name?: string; userId?: number };
      },
    ) => {
      if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
      const kind = args.kind === "catalog" || args.kind === "share" ? args.kind : "template";
      const hint = args.authorHint;
      const authorHint =
        hint && typeof hint === "object"
          ? {
              ...(typeof hint.email === "string" && hint.email.trim()
                ? { email: hint.email.trim() }
                : {}),
              ...(typeof hint.name === "string" && hint.name.trim() ? { name: hint.name.trim() } : {}),
              ...(typeof hint.userId === "number" && Number.isFinite(hint.userId) && hint.userId > 0
                ? { userId: Math.floor(hint.userId) }
                : {}),
            }
          : undefined;
      return importPublicToProject(settingsStore.get().awf, {
        kind,
        id: args.id ?? args.templateId,
        projectCwd: args.projectCwd,
        ...(authorHint && (authorHint.email || authorHint.name || authorHint.userId !== undefined)
          ? { authorHint }
          : {}),
      });
    },
  );

  ipcMain.handle(
    IPC.awfImportGlobal,
    (
      _e,
      args: {
        templateId?: string;
        id?: string;
        kind?: string;
        authorHint?: { email?: string; name?: string; userId?: number };
      },
    ) => {
      if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
      const kind = args.kind === "catalog" || args.kind === "share" ? args.kind : "template";
      const hint = args.authorHint;
      const authorHint =
        hint && typeof hint === "object"
          ? {
              ...(typeof hint.email === "string" && hint.email.trim()
                ? { email: hint.email.trim() }
                : {}),
              ...(typeof hint.name === "string" && hint.name.trim() ? { name: hint.name.trim() } : {}),
              ...(typeof hint.userId === "number" && Number.isFinite(hint.userId) && hint.userId > 0
                ? { userId: Math.floor(hint.userId) }
                : {}),
            }
          : undefined;
      return importPublicToGlobal(settingsStore.get().awf, app.getPath("userData"), {
        kind,
        id: args.id ?? args.templateId,
        ...(authorHint && (authorHint.email || authorHint.name || authorHint.userId !== undefined)
          ? { authorHint }
          : {}),
      });
    },
  );

  registerAwfAuthIpc(ipcMain, {
    getUserData: () => app.getPath("userData"),
    getAwf: () => settingsStore.get().awf,
    updateAwf: (nextAwf) => settingsStore.update({ awf: nextAwf }),
    authedRequest: awfAuthedRequest,
  });

  ipcMain.handle(
    IPC.awfNode,
    async (_e, args: { action?: string; name?: unknown; capabilities?: unknown; concurrency?: unknown; advertisePalette?: unknown; scheduling?: unknown }) => {
      if (!awfNode) return { enabled: false, online: false, name: "", capabilities: [], concurrency: 1, advertisePalette: true, lastError: "节点服务未启动" };
      if (typeof args !== "object" || args === null) return awfNode.status();
      if (args.action === "status") return awfNode.status();
      if (args.action === "stop") return awfNode.stop();
      if (args.action === "start") {
        return awfNode.start({
          name: args.name,
          capabilities: args.capabilities,
          concurrency: args.concurrency,
          advertisePalette: args.advertisePalette,
          // 调度预留：非法项在 sanitizeNodeConfig 内丢弃
          scheduling: args.scheduling,
        });
      }
      return { ...awfNode.status(), lastError: "未知操作" };
    },
  );

  ipcMain.handle(
    IPC.awfVasAgent,
    async (_e, args: { action?: string; code?: unknown }) => {
      if (!awfVasAgent) {
        return { enabled: false, online: false, paired: false, lastError: "AWF 离线节点服务未启动" };
      }
      if (typeof args !== "object" || args === null) return awfVasAgent.status();
      if (args.action === "status") return awfVasAgent.status();
      if (args.action === "pair") {
        return awfVasAgent.pair(typeof args.code === "string" ? args.code : "");
      }
      if (args.action === "start") return awfVasAgent.start();
      if (args.action === "stop") return awfVasAgent.stop();
      if (args.action === "logout") return awfVasAgent.logout();
      return { ...awfVasAgent.status(), lastError: "未知操作" };
    },
  );

  ipcMain.handle(
    IPC.vasDiscovery,
    async (_e, args: { action?: string; policy?: unknown }): Promise<VasDiscoveryStatus> => {
      const userData = app.getPath("userData");
      const localPeerId = getOrCreateDeviceId(userData);
      if (!discoveryPolicyStore) {
        discoveryPolicyStore = new DiscoveryPolicyStore(userData);
      }
      if (typeof args === "object" && args !== null && args.action === "set") {
        return { policy: discoveryPolicyStore.set(args.policy), localPeerId };
      }
      if (typeof args === "object" && args !== null && args.action === "suggest") {
        const { collectDiscoveryPeerHints } = await import("./discovery-acl-hints");
        const { proposeDiscoveryAclPeers } = await import("../shared/discovery-acl-suggest");
        const policy = discoveryPolicyStore.get();
        const existing =
          policy.aclMode === "denylist" ? policy.denylist : policy.allowlist;
        const proposal = proposeDiscoveryAclPeers({
          hints: collectDiscoveryPeerHints(userData),
          existing,
        });
        return { policy, localPeerId, proposal };
      }
      return { policy: discoveryPolicyStore.get(), localPeerId };
    },
  );

  ipcMain.handle(
    IPC.workflowOpenAiHttp,
    async (
      _e,
      args: {
        action?: string;
        enabled?: unknown;
        port?: unknown;
        token?: unknown;
        middleware?: unknown;
      },
    ) => {
      if (!workflowOpenAiHttp) {
        return {
          enabled: false,
          listening: false,
          bindHost: "127.0.0.1",
          port: 8787,
          actualPort: null,
          baseUrl: null,
          tokenSet: false,
          lastError: "服务未启动",
          middleware: [],
        };
      }
      if (typeof args !== "object" || args === null || args.action === "status") return workflowOpenAiHttp.status();
      if (args.action === "stop") return workflowOpenAiHttp.stop();
      if (args.action === "calls") return { calls: workflowOpenAiHttp.listCalls() };
      if (args.action === "apply") {
        return workflowOpenAiHttp.apply({
          enabled: args.enabled,
          port: args.port,
          token: args.token,
          middleware: args.middleware,
        });
      }
      return { ...workflowOpenAiHttp.status(), lastError: "未知操作" };
    },
  );

  ipcMain.handle(IPC.workflowCollab, (_e, args: unknown) => {
    if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
    const a = args as { op?: unknown };
    if (typeof a.op !== "string") return { ok: false, error: "缺少 op" };
    const snap = settingsStore.get();
    const routes = buildWorkflowLlmRoutes(
      snap.providers,
      loadWorkflowSettings(app.getPath("userData")),
      { routeGroups: snap.routeGroups, costBias: snap.ui?.modelCostBias },
    );
    return executeCollabOp(app.getPath("userData"), args as import("../shared/workflow-collab").WorkflowCollabRequest, {
      llmRoutes: routes,
    });
  });

  ipcMain.handle(IPC.workflowLoopSummaryExport, async (_e, args: { loopId?: unknown }) => {
    const loopId = typeof args?.loopId === "string" ? args.loopId.trim() : "";
    if (!loopId) return { ok: false as const, error: "缺少 loopId" };
    const summary = buildLoopSummaryForLoop(app.getPath("userData"), loopId);
    if (!summary) return { ok: false as const, error: "loop 不存在" };
    if (!mainWindow) return { ok: false as const, error: "窗口不可用" };
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(app.getPath("documents"), `loop-${summary.loop.loopId}.summary.json`),
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return { ok: false as const, canceled: true };
    try {
      fs.writeFileSync(result.filePath, serializeLoopSummary(summary), {
        encoding: "utf8",
        mode: 0o600,
      });
      return { ok: true as const, summary, path: result.filePath };
    } catch (err) {
      return { ok: false as const, error: String((err as Error)?.message ?? err) };
    }
  });

  ipcMain.handle(IPC.workflowLoopSummaryImport, async () => {
    if (!mainWindow) return { ok: false as const, error: "窗口不可用" };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "导入 Loop 摘要 JSON（只读副本）",
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false as const, canceled: true };
    try {
      const file = result.filePaths[0];
      const stat = fs.statSync(file);
      if (stat.size > 2 * 1024 * 1024) return { ok: false as const, error: "摘要文件超过 2MB" };
      return importLoopSummaryText(app.getPath("userData"), fs.readFileSync(file, "utf8"));
    } catch (err) {
      return { ok: false as const, error: String((err as Error)?.message ?? err) };
    }
  });

  ipcMain.handle(IPC.workflowLoopSummaryGet, (_e, args: { loopId?: unknown }) => {
    const loopId = typeof args?.loopId === "string" ? args.loopId.trim() : "";
    if (!loopId) return { ok: false as const, error: "缺少 loopId" };
    return { ok: true as const, summary: buildLoopSummaryForLoop(app.getPath("userData"), loopId) };
  });

  ipcMain.handle(IPC.workflowTaskref, (_e, args: unknown) => {
    if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
    const a = args as {
      action?: string;
      ref?: unknown;
      id?: string;
      note?: string;
      issueId?: string;
      loopId?: string;
      runId?: string;
    };
    const userData = app.getPath("userData");
    if (a.action === "list") {
      return { ok: true, refs: listTaskRefs(userData) };
    }
    if (a.action === "upsert") {
      const r = upsertTaskRef(userData, a.ref, { note: a.note });
      if (!r.ok) return r;
      return { ok: true, ref: r.ref, marker: formatVasTaskRefMarker(r.ref) };
    }
    if (a.action === "remove") {
      return removeTaskRef(userData, a.id ?? "");
    }
    if (a.action === "find") {
      return {
        ok: true,
        ref: findTaskRef(userData, {
          issueId: a.issueId,
          loopId: a.loopId,
          runId: a.runId,
        }),
      };
    }
    return { ok: false, error: "未知 action" };
  });

  ipcMain.handle(IPC.controlPlane, async (_e, args: unknown) => {
    if (!controlPlane) return { ok: false, error: "Control plane not ready" };
    if (typeof args !== "object" || args === null) return { ok: false, error: "无效的请求" };
    const a = args as {
      action?: string;
      kind?: VasSurfaceKind;
      sessionId?: string;
      module?: VasModule;
      templateId?: string;
      focus?: VasModule;
      to?: "chat" | VasModule;
      patch?: {
        modules?: unknown;
        focus?: unknown;
        templateId?: unknown;
      };
      policy?: { permissionMode?: unknown };
      reason?: string;
      morph?: import("../shared/shell-morph").ShellMorphState;
      commandId?: string;
      config?: {
        api?: { enabled?: boolean; port?: number; token?: string };
        mcp?: { enabled?: boolean };
        agent?: { enabled?: boolean };
        autoRestart?: { enabled?: boolean; intervalMs?: number };
      };
    };
    switch (a.action) {
      case "status":
        return {
          ...controlPlane.status(),
          http: controlPlaneHttp?.status() ?? null,
        };
      case "ensureApi": {
        controlPlane.startSurface("api");
        await controlPlaneHttp?.syncFromConfig();
        return {
          ...controlPlane.status(),
          http: controlPlaneHttp?.status() ?? null,
        };
      }
      case "startSurface": {
        if (!a.kind) return { ok: false, error: "Missing kind" };
        const snap = controlPlane.startSurface(a.kind);
        await controlPlaneHttp?.syncFromConfig();
        return { ok: true, ...snap, http: controlPlaneHttp?.status() ?? null };
      }
      case "stopSurface": {
        if (!a.kind) return { ok: false, error: "Missing kind" };
        const snap = controlPlane.stopSurface(a.kind);
        await controlPlaneHttp?.syncFromConfig();
        return { ok: true, ...snap, http: controlPlaneHttp?.status() ?? null };
      }
      case "applyConfig": {
        if (!a.config) return { ok: false, error: "Missing config" };
        const cur = controlPlane.snapshot().config;
        controlPlane.applyConfig({
          api: {
            enabled: a.config.api?.enabled ?? cur.api.enabled,
            port: a.config.api?.port ?? cur.api.port,
            token: a.config.api?.token ?? cur.api.token,
          },
          mcp: { enabled: a.config.mcp?.enabled ?? cur.mcp.enabled },
          agent: { enabled: a.config.agent?.enabled ?? cur.agent.enabled },
          autoRestart: {
            enabled: a.config.autoRestart?.enabled ?? cur.autoRestart.enabled,
            intervalMs: a.config.autoRestart?.intervalMs ?? cur.autoRestart.intervalMs,
          },
        });
        await controlPlaneHttp?.syncFromConfig();
        return {
          ...controlPlane.status(),
          http: controlPlaneHttp?.status() ?? null,
        };
      }
      case "arm": {
        if (!a.sessionId || !isVasModule(a.module)) return { ok: false, error: "Invalid sessionId/module" };
        return { ok: true, command: controlPlane.arm(a.sessionId, a.module, { templateId: a.templateId }) };
      }
      case "reduce": {
        if (!a.sessionId) return { ok: false, error: "Missing sessionId" };
        const to = a.to && isVasModule(a.to) ? a.to : "chat";
        return { ok: true, command: controlPlane.reduce(a.sessionId, to === "chat" ? "chat" : to) };
      }
      case "applyTemplate": {
        if (!a.sessionId || !a.templateId) return { ok: false, error: "Missing parameters" };
        return { ok: true, command: controlPlane.applyTemplate(a.sessionId, a.templateId) };
      }
      case "setFocus": {
        if (!a.sessionId || !isVasModule(a.focus)) return { ok: false, error: "Invalid sessionId/focus" };
        return { ok: true, command: controlPlane.setFocus(a.sessionId, a.focus) };
      }
      case "applyPatch": {
        if (!a.sessionId || !a.patch || typeof a.patch !== "object") {
          return { ok: false, error: "Missing sessionId/patch" };
        }
        const patch = a.patch;
        if (!Array.isArray(patch.modules) || !isVasModule(patch.focus)) {
          return { ok: false, error: "patch.modules[] and valid patch.focus required" };
        }
        const modules = patch.modules.filter(isVasModule);
        if (!modules.length) return { ok: false, error: "patch.modules empty" };
        return {
          ok: true,
          command: controlPlane.applyPatch(a.sessionId, {
            modules,
            focus: patch.focus,
            templateId: typeof patch.templateId === "string" ? patch.templateId : undefined,
          }),
          pendingConfirm: true,
        };
      }
      case "setPolicy": {
        if (!a.sessionId || !a.policy || typeof a.policy !== "object") {
          return { ok: false, error: "Missing sessionId/policy" };
        }
        if (!isPermissionModePolicy(a.policy.permissionMode)) {
          return { ok: false, error: "policy.permissionMode must be default|auto-accept|readonly" };
        }
        return {
          ok: true,
          command: controlPlane.setPolicy(
            a.sessionId,
            { permissionMode: a.policy.permissionMode },
            typeof a.reason === "string" ? a.reason : undefined,
          ),
          pendingConfirm: true,
        };
      }
      case "syncMorph": {
        if (!a.morph?.sessionId) return { ok: false, error: "Missing morph" };
        controlPlane.upsertMorph(a.morph);
        return { ok: true };
      }
      case "ackCommand": {
        if (!a.commandId) return { ok: false, error: "Missing commandId" };
        controlPlane.ackCommand(a.commandId);
        return { ok: true };
      }
      default:
        return { ok: false, error: `Unknown action: ${String(a.action)}` };
    }
  });

  // —— 会话归档（跨应用重启恢复）——
  ipcMain.handle(IPC.sessionArchive, async (_e, archive: ArchivedSession) => {
    if (typeof archive !== "object" || archive === null) return { ok: false, error: "无效的请求" };
    const r = await saveArchive(app.getPath("userData"), archive); // async（原子写 + 不阻塞事件循环）
    if (r.ok) scheduleAutoPrune(); // autoPrune 布线（原先设置项是死的）
    return r;
  });
  ipcMain.handle(IPC.sessionArchives, () => ({ archives: listArchives(app.getPath("userData")) }));
  ipcMain.handle(IPC.sessionArchiveLoad, async (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) return { error: "无效的请求" };
    const archive = await loadArchive(app.getPath("userData"), sessionId);
    return archive ? { archive } : { error: "归档不存在" };
  });
  ipcMain.handle(IPC.sessionArchiveDelete, (_e, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, error: "无效的请求" };
    return deleteArchive(app.getPath("userData"), sessionId);
  });
  // 渲染端完成刷盘后的应答（窗口 close 拦截 / before-quit 流程等待）
  ipcMain.handle(IPC.appFlushDone, () => {
    flushDoneNotify?.();
    return { ok: true as const };
  });
  // 渲染端对退出确认的应答（proceed=true 关窗 / false 取消）。
  // 幂等：即使没有在途等待（如超时后才到）也安全丢弃。
  ipcMain.handle(IPC.appQuitDecision, (_e, args: unknown) => {
    const proceed = (args as { proceed?: unknown } | undefined)?.proceed === true;
    quitDecider.onDecision(proceed);
    return { ok: true as const };
  });
}

app.whenReady().then(() => {
  // 性能基线：GPU 加速状态落日志（软件光栅回退是 GPU 进程 CPU 满核的头号嫌疑，
  // 排查见 scripts/perf-sample.mjs）。
  // 注意：GPU 信息收集完成前 getGPUFeatureStatus 会全量返回 disabled_software（假阴性），
  // 故等 getGPUInfo('basic') 落地后再读；不阻塞启动主流程。
  void app
    .getGPUInfo("basic")
    .then((info) => {
      try {
        const devices = (info as { gpuDevice?: unknown }).gpuDevice ?? [];
        console.log(
          "[perf] gpuFeatureStatus",
          JSON.stringify({ feature: app.getGPUFeatureStatus(), devices }),
        );
      } catch (err) {
        console.warn("[perf] gpuFeatureStatus 读取失败:", err);
      }
    })
    .catch(() => {
      try {
        console.log("[perf] gpuFeatureStatus", JSON.stringify(app.getGPUFeatureStatus()));
      } catch {
        /* GPU 信息不可得：放弃打点 */
      }
    });
  // 稳态复查：启动瞬间 GPU 信息可能未就绪（上面那次可能全 disabled_software，假阴性），
  // +12s 再读一次作为稳态判定依据。
  setTimeout(() => {
    try {
      console.log("[perf] gpuFeatureStatus(steady)", JSON.stringify(app.getGPUFeatureStatus()));
    } catch {
      /* ignore */
    }
  }, 12_000);
  settingsStore = new SettingsStore(path.join(app.getPath("userData"), "settings.json"), app.getLocale());
  setNetworkProxySettingsAccessor(() => settingsStore.get().networkProxy);
  // workflow-agent task 步 → Host ephemeral 聊天内核（带工具）
  setWorkflowEphemeralTaskHost(async (args) => {
    // 期 4：并行步骤声明 workspace: isolated → 为该步单独准备工作树，结束即回收。
    // 非 git 项目降级 passthrough（reason 通过 notify 明示，不静默假装隔离）。
    let stepCwd = args.cwd;
    let ephemeralId: string | undefined;
    if (args.workspace === "isolated") {
      const safe = (s: string | undefined, dflt: string): string =>
        (s ?? dflt).replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 32) || dflt;
      ephemeralId = `wf-${safe(args.runId, "run")}-${safe(args.stepId ?? args.dispatchId, "step")}-${Date.now().toString(36)}`;
      try {
        const prepared = await workspaceManager.prepareEphemeral(ephemeralId, args.cwd);
        stepCwd = prepared.cwd;
        if (prepared.degraded && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.appNotice, {
            level: "warning",
            message: `工作流步骤 ${args.stepId ?? ""} 请求独立工作区，但已降级为共用目录：${prepared.degraded.reason.code}`,
          });
        }
      } catch (err) {
        console.warn("[workflow] 单步工作区准备失败，回落共用目录:", err);
        ephemeralId = undefined;
      }
    }
    try {
      return await runEphemeralTaskKernel({
        kernel: args.kernel,
        model: args.model,
        prompt: args.prompt,
        cwd: stepCwd,
        projectCwd: args.cwd,
        timeoutMs: args.timeoutMs,
        permissionPolicy: args.permissionPolicy,
        ...(args.skills?.length ? { skills: args.skills } : {}),
        ...(args.onEvent ? { onEvent: args.onEvent } : {}),
        ...(args.runId || args.stepId || args.dispatchId
          ? {
              mirrorScope: {
                runId: args.runId,
                stepId: args.stepId,
                dispatchId: args.dispatchId,
              },
            }
          : {}),
        settings: settingsStore.get(),
        appRoot: app.getAppPath(),
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
      });
    } finally {
      if (ephemeralId) {
        try {
          const rel = await workspaceManager.releaseEphemeral(ephemeralId);
          // 脏树不静默丢弃：留痕并把路径告诉用户，避免并行实验产物变成孤儿。
          if (rel.kept && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC.appNotice, {
              level: "warning",
              message: `工作流步骤 ${args.stepId ?? "?"} 的独立工作树有未提交改动，已保留：${rel.path ?? ""}`,
            });
          }
        } catch (err) {
          console.warn("[workflow] 单步工作区回收失败:", err);
        }
      }
    }
  });
  // workflow-agent use 步 → Host 资源调用。授权判定在 resource-invoke.ts，
  // 这里只提供运行期上下文（分层装配 / 已发现清单 / 内核解析）。
  const resourceRuntimeDeps = {
    userData: app.getPath("userData"),
    appRoot: app.getAppPath(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    settings: () => settingsStore.get(),
    cwd: () => (settingsStore.get().activeProjectPath || undefined) as string | undefined,
    // 会话级授权按「发起 use 步骤的那个会话」装配；此处拿不到具体会话，
    // 故保守省略 session 层 —— 会话层授权由 run 时的 runRules 之外路径提供。
    // 宁可少一层授权（fail-closed），也不要把 A 会话的授权借给 B 会话。
    sessionId: () => undefined,
  };
  setWorkflowResourceHost(buildResourceInvokeHost(resourceRuntimeDeps));
  // workflow-agent knowledge 步 → Host 只读知识检索；scope 解析与咨询注入同源。
  setWorkflowKnowledgeHost(async (args) => {
    const snap = settingsStore.get();
    const cwd =
      typeof args.cwd === "string" && path.isAbsolute(args.cwd)
        ? args.cwd
        : resolveKnowledgeProjectCwd();
    const collabKnowledge =
      args.collabScope && typeof args.collabScope === "object"
        ? (args.collabScope as { knowledge?: CollabScope["knowledge"] }).knowledge
        : undefined;
    return retrieveForWorkflowStep({
      store: openKnowledgeStore(cwd),
      knowledge: snap.knowledge,
      query: args.query,
      stepScope: args.scope,
      collabKnowledge,
      tags: args.tags,
      limit: args.limit,
      ...(cwd ? { projectPath: cwd } : {}),
    });
  });
  setLlmInfoToolBinding(() => {
    const snap = settingsStore.get();
    const uris = infoToolGrantUris(snap.infoEndpoints);
    const tools = createInfoInprocTools(() => settingsStore.get());
    return {
      search: uris.includes(INFO_TOOL_URIS.search),
      fetch: uris.includes(INFO_TOOL_URIS.fetch),
      call: (name, args) => tools[name](args),
    };
  });
  configureVasAgentHistoryStore(app.getPath("userData"));
  awfNode = new AwfNodeService(
    app.getPath("userData"),
    () => settingsStore.get().awf,
    () => {
      const snap = settingsStore.get();
      return buildWorkflowLlmRoutes(
        snap.providers,
        loadWorkflowSettings(app.getPath("userData")),
        { routeGroups: snap.routeGroups, costBias: snap.ui?.modelCostBias },
      );
    },
    awfRequest,
    os.hostname(),
    () => {
      const cur = settingsStore.get().awf;
      if (!cur.token) return;
      const next = { ...cur };
      delete next.token;
      settingsStore.update({ awf: next });
    },
    () => {
      if (!discoveryPolicyStore) {
        discoveryPolicyStore = new DiscoveryPolicyStore(app.getPath("userData"));
      }
      return discoveryPolicyStore.get();
    },
  );
  const savedNode = awfNode.status();
  if (savedNode.enabled && savedNode.tokenFingerprint) {
    void awfNode.start(undefined, { reuseToken: true });
  }
  awfVasAgent = new AwfVasAgentService(
    app.getPath("userData"),
    () => settingsStore.get().awf,
    () => {
      const snap = settingsStore.get();
      return buildWorkflowLlmRoutes(
        snap.providers,
        loadWorkflowSettings(app.getPath("userData")),
        { routeGroups: snap.routeGroups, costBias: snap.ui?.modelCostBias },
      );
    },
    awfRequest,
  );
  const savedVasAgent = awfVasAgent.status();
  if (savedVasAgent.enabled && savedVasAgent.paired) {
    void awfVasAgent.start();
  }
  workflowOpenAiHttp = new WorkflowOpenAiHttpServer(app.getPath("userData"), () => {
    const snap = settingsStore.get();
    return buildWorkflowLlmRoutes(
      snap.providers,
      loadWorkflowSettings(app.getPath("userData")),
      { routeGroups: snap.routeGroups, costBias: snap.ui?.modelCostBias },
    );
  });
  if (workflowOpenAiHttp.status().enabled) {
    void workflowOpenAiHttp.start();
  }
  ipcMain.handle(IPC.resourceGrantLayers, (_e, args: { sessionId?: string; cwd?: string }) => ({
    layers: currentResourceGrantLayers({
      ...resourceRuntimeDeps,
      sessionId: () => args?.sessionId,
      cwd: () => args?.cwd ?? resourceRuntimeDeps.cwd(),
    }),
    managed: currentManagedGrants(resourceRuntimeDeps),
    discovered: currentDiscovered(resourceRuntimeDeps),
  }));

  // 显式授予一条资源（项目/全局层）。拖放只声明需求；授权必须由用户动作触发。
  ipcMain.handle(
    IPC.resourceGrantEnsure,
    (_e, raw: { scope?: unknown; cwd?: unknown; uri?: unknown } | undefined) => {
      const uri = typeof raw?.uri === "string" ? raw.uri.trim() : "";
      const parsed = parseResourceURI(uri);
      if (!parsed) return { ok: false, error: "非法资源 URI" };
      const scope = raw?.scope === "global" ? "global" : "project";
      let rules: ResourceKindRules | undefined;
      let cwd = "";
      try {
        if (scope === "global") {
          rules = loadGlobalResourceGrants(app.getPath("userData")).rules;
        } else {
          cwd = typeof raw?.cwd === "string" ? raw.cwd.trim() : "";
          if (!cwd) return { ok: false, error: "缺少项目目录" };
          rules = loadProjectResourceGrants(cwd).rules;
        }
      } catch (err) {
        return { ok: false, error: String((err as Error)?.message ?? err) };
      }
      const rule = rules?.[parsed.kind];
      if (rule?.denyAll) {
        return { ok: false, error: "该层已全禁这一类资源；请先在设置中解除" };
      }
      if (rule?.deny?.some((pattern) => matchesGrant(pattern, uri))) {
        return { ok: false, error: "该层已有拒绝规则；请先在设置中调整" };
      }
      const allow = [...(rule?.allow ?? [])];
      if (!allow.some((pattern) => matchesGrant(pattern, uri))) allow.push(uri);
      const next: ResourceKindRules = {
        ...(rules ?? {}),
        [parsed.kind]: { ...(rule ?? {}), allow },
      };
      try {
        const saved =
          scope === "global"
            ? saveGlobalResourceGrants(app.getPath("userData"), next)
            : saveProjectResourceGrants(cwd, next);
        return { ok: true, rules: saved.rules };
      } catch (err) {
        return { ok: false, error: String((err as Error)?.message ?? err) };
      }
    },
  );

  // 设计器「能力工具」目录：主进程采集技能/内置 MCP/套餐模型，渲染端只渲染快照。
  ipcMain.handle(
    IPC.workflowCapabilityToolCatalog,
    (_e, raw: { cwd?: unknown; domains?: unknown } | undefined) => {
      const cwd =
        typeof raw?.cwd === "string" && raw.cwd.trim() ? raw.cwd.trim() : undefined;
      const domains = Array.isArray(raw?.domains)
        ? raw.domains
            .map((d) => {
              const r = d as { id?: unknown; title?: unknown };
              if (typeof r?.id !== "string" || typeof r?.title !== "string") return null;
              const id = r.id.trim();
              const title = r.title.trim();
              if (!id || !title || id.length > 64 || title.length > 128) return null;
              return { id, title };
            })
            .filter((d): d is { id: string; title: string } => d !== null)
            .slice(0, 64)
        : [];
      const workflows: { name: string; scope: "project" | "global" }[] = [];
      if (cwd) {
        try {
          for (const item of listWithinCwd(".vca/workflows", cwd)) {
            if (item.type === "file" && item.name.endsWith(".yaml")) {
              workflows.push({ name: item.name.replace(/\.yaml$/, ""), scope: "project" });
            }
          }
        } catch {
          /* 目录不存在 / 越界：项目工作流列表为空即可 */
        }
      }
      // 全局库也能作为 sub_workflow：启动时把全局 YAML 注入 params.workflows，
      // 引擎 resolveSubWorkflowYaml 会优先命中；项目同名仍由项目优先。
      for (const name of listGlobalWorkflows(app.getPath("userData"))) {
        workflows.push({ name, scope: "global" });
      }
      return collectCapabilityToolCatalog({
        settings: settingsStore.get(),
        plugins: currentPlugins(),
        discovered: currentDiscovered(resourceRuntimeDeps),
        ...(cwd ? { cwd } : {}),
        appRoot: app.getAppPath(),
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        domains,
        workflows,
      });
    },
  );

  // 本机步骤模型固定（step pin）：设计器写、启动读；项目 YAML 永不落物理模型。
  ipcMain.handle(
    IPC.workflowStepPinsGet,
    (_e, raw: { uid?: unknown; name?: unknown; scope?: unknown } | undefined) =>
      stepPinsForInput(app.getPath("userData"), {
        uid: typeof raw?.uid === "string" ? raw.uid : null,
        name: typeof raw?.name === "string" ? raw.name : null,
        scope: typeof raw?.scope === "string" ? raw.scope : null,
      }),
  );
  ipcMain.handle(
    IPC.workflowStepPinsSet,
    (_e, raw: { uid?: unknown; name?: unknown; scope?: unknown; pins?: unknown } | undefined) => {
      const pinsRaw = raw?.pins;
      if (!pinsRaw || typeof pinsRaw !== "object" || Array.isArray(pinsRaw)) {
        return { ok: false, key: null, error: "pins 需为对象" };
      }
      const pins: Record<string, string> = {};
      for (const [stepId, model] of Object.entries(pinsRaw)) {
        if (
          typeof stepId === "string" &&
          stepId.length <= 64 &&
          typeof model === "string" &&
          model.trim().length > 0 &&
          model.length <= 256
        ) {
          pins[stepId] = model.trim();
        }
      }
      return setStepPinsForInput(
        app.getPath("userData"),
        {
          uid: typeof raw?.uid === "string" ? raw.uid : null,
          name: typeof raw?.name === "string" ? raw.name : null,
          scope: typeof raw?.scope === "string" ? raw.scope : null,
        },
        pins,
      );
    },
  );

  controlPlane = new ControlPlane(app.getPath("userData"));
  discoveryPolicyStore = new DiscoveryPolicyStore(app.getPath("userData"));
  controlPlaneHttp = new ControlPlaneHttpServer(controlPlane, {
    node: () => {
      const id = getOrCreateDeviceId(app.getPath("userData"));
      return { id, name: os.hostname() };
    },
    resources: () => builtinResourceDescriptors(resourceRuntimeDeps),
    discoveryPolicy: () => discoveryPolicyStore?.get() ?? sanitizeDiscoveryPolicy(undefined),
  });
  initAuditLog(path.join(app.getPath("userData"), "audit-log.jsonl"));
  usageLedger = createUsageLedger(app.getPath("userData"));
  turnUsage = createTurnUsageLedger(app.getPath("userData"));
  // 决策型 hook 拦截门（tool.check / tool.describe / prompt.submit）。
  // 来源三路：managed → plugin（启用静态包）→ user；managed 外层先行；
  // hasHooks 预判保证无配置时零开销；托管策略读不出时安全类 fail-closed。
  const managedPolicyPath = app.getPath("userData");
  const eventHookGate: EventHookGate = {
    hasHooks: (sessionId, hookEvent) => {
      const meta = sessions.metaOf(sessionId);
      const managed = readManagedPolicy(managedPolicyPath);
      const pluginHooks = collectPluginHooks(currentPlugins());
      return hookConfigured(managed.hooks, hookEvent, meta?.kernel)
        || hookConfigured(pluginHooks, hookEvent, meta?.kernel)
        || hookConfigured(settingsStore?.get().hooks, hookEvent, meta?.kernel);
    },
    run: async (sessionId, hookEvent, ctx) => {
      const managed = readManagedPolicy(managedPolicyPath);
      return runHooks(
        {
          managed: managed.hooks,
          managedReadFailed: managed.readFailed,
          plugin: collectPluginHooks(currentPlugins()),
          user: settingsStore?.get().hooks,
        },
        hookEvent,
        { ...ctx, origin: { tier: "user" } },
        { appRoot: app.getAppPath(), isPackaged: app.isPackaged, resourcesPath: process.resourcesPath },
        (line) => console.log(line),
      );
    },
  };
  workspaceManager = new WorkspaceManager({
    getSettings: () => settingsStore.get(),
    userDataDir: app.getPath("userData"),
    log: (msg, err) => console.warn(msg, err ?? ""),
  });
  sessions = new SessionManager(
    broadcast,
    eventHookGate,
    (sid) => settingsStore.get().sessionBudget?.[sid],
    {
      getTokenBudget: () => settingsStore.get().tokenBudget,
      getDailyUsage: () => dailyTokenUsage(usageLedger?.list() ?? [], new Date()),
    },
    workspaceManager,
  );
  controlPlane.bind({
    getWindow: () => mainWindow,
    listSessions: () =>
      sessions.list().map((s) => ({
        sessionId: s.sessionId,
        title: s.title,
        cwd: s.cwd,
        kernel: String(s.kernel),
      })),
    prompt: async (sessionId, text) => {
      try {
        const adapter = sessions.get(sessionId);
        if (!adapter) return { ok: false, error: "session not found" };
        await adapter.prompt([{ type: "text", text }]);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });
  if (controlPlane.snapshot().config.api.enabled) {
    void controlPlaneHttp.syncFromConfig();
  }
  automations = createAutomationScheduler(app.getPath("userData"), {
    run: async (rule) => {
      // 执行体：真 workflow 内核建会话（注入 settings-file + WORKFLOW_LLM_ROUTES），
      // 有工作流名走 workflow/start，否则把 prompt 作为首条消息发送
      const settings = settingsStore.get();
      const kernel = "workflow";
      const buildAutoStart = (cwd: string) => {
        const startArgs = buildStartArgs(
          kernel,
          {
            cwd,
            projectCwd: rule.cwd,
            model: undefined,
            resumeKernelSession: undefined,
            skillBundleDir: path.join(app.getPath("userData"), "skills-bundle"),
            pluginSkillRoots: [],
            workflowSettingsFile: getWorkflowSettingsPath(app.getPath("userData")),
          },
          settings,
          app.getAppPath(),
          app.isPackaged,
          process.resourcesPath,
        );
        return assembleStartOptions(kernel, { cwd, model: undefined }, startArgs);
      };
      const created = await sessions.create({
        kernel,
        cwd: rule.cwd,
        title: `[自动化] ${rule.name}`,
        startOptions: buildAutoStart(rule.cwd),
        startOptionsForCwd: buildAutoStart,
      });
      const adapter = sessions.get(created.sessionId);
      if (rule.workflowName) {
        if (!adapter?.startWorkflow) throw new Error("工作流内核不可用");
        // global 作用域：工作流定义在 userData/workflow-global，运行仍绑 rule.cwd。
        // 引擎只认 cwd，故把全局 YAML 读出来内联传入（startWorkflow 支持 yaml 参数）——
        // 不改引擎、不改内核协议，作用域只影响「定义从哪读」，运行语义完全一致。
        const scope = rule.workflowScope === "global" ? ("global" as const) : ("project" as const);
        const globalYaml =
          rule.workflowScope === "global"
            ? readGlobalWorkflow(app.getPath("userData"), rule.workflowName)
            : undefined;
        // 本机步骤 pin 只注入内存 YAML；找不到 pin 时保持原来的按名寻址。
        const pinned = applyLaunchStepPins({
          userData: app.getPath("userData"),
          ...(globalYaml ? { yaml: globalYaml } : {}),
          workflowName: rule.workflowName,
          cwd: rule.cwd,
          scope,
        });
        const launchYaml = pinned.yaml ?? globalYaml;
        let sourceYaml = launchYaml;
        if (!sourceYaml && rule.workflowName && isSafeWorkflowStem(rule.workflowName)) {
          try {
            sourceYaml = readWithinCwd(
              `.vca/workflows/${rule.workflowName}.yaml`,
              rule.cwd,
            );
          } catch {
            sourceYaml = undefined;
          }
        }
        const params = injectGlobalSubWorkflowSources({
          userData: app.getPath("userData"),
          cwd: rule.cwd,
          ...(sourceYaml ? { yaml: sourceYaml } : {}),
        });
        if (launchYaml) {
          await adapter.startWorkflow({ yaml: launchYaml, ...(params ? { params } : {}) });
        } else {
          await adapter.startWorkflow({
            workflowName: rule.workflowName,
            ...(params ? { params } : {}),
          });
        }
      } else if (rule.prompt) {
        await adapter?.prompt([{ type: "text", text: rule.prompt }]);
      }
      return { sessionId: created.sessionId };
    },
    notify: (level, message) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.appNotice, { level, message });
      }
    },
  });
  shellConsoles = createConsoleManager((event: ShellConsoleEvent) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.shellEvent, event);
    }
  });
  registerIpc();
  try {
    ensureLearningJobs();
  } catch (err) {
    console.warn("[learning] bootstrap failed:", err);
  }
  createWindow();
  startTrashReminder();
  // 自动化调度（30s 复查；启动 45s 后首查，避免与启动高峰叠加）
  const autoTick = setInterval(() => automations?.tick(), 30_000);
  const autoFirst = setTimeout(() => automations?.tick(), 45_000);
  autoTick.unref?.();
  autoFirst.unref?.();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

// —— 自动环形淘汰（布线）：归档落盘/会话关闭后防抖执行 ——
// 原先 workspace.autoPrune 设置项存在但主进程从未调用，检查点跨会话无界增长。
let autoPruneTimer: NodeJS.Timeout | null = null;
function scheduleAutoPrune(): void {
  const ws = settingsStore?.get().workspace;
  if (!ws?.autoPrune) return;
  if (autoPruneTimer) clearTimeout(autoPruneTimer);
  autoPruneTimer = setTimeout(() => {
    autoPruneTimer = null;
    try {
      const settings = settingsStore!.get();
      void pruneWorkspace(app.getPath("userData"), settings, settings.recentProjects ?? [])
        .catch((err: unknown) => console.warn("[workspace] 自动环形淘汰失败:", err));
    } catch (err) {
      console.warn("[workspace] 自动环形淘汰调度失败:", err);
    }
  }, 15_000); // 防抖：批量关会话/退出刷盘只触发一次走查
  autoPruneTimer.unref?.();
}

// —— 回收站定期提醒：只提示用户处理，绝不自动删除 ——
let lastTrashRemindTs = 0;
function startTrashReminder(): void {
  const check = (): void => {
    const ws = settingsStore?.get().workspace;
    const intervalH = ws?.remindIntervalHours ?? 24;
    if (intervalH <= 0) return; // 0 = 关闭提醒
    const now = Date.now();
    if (now - lastTrashRemindTs < intervalH * 3_600_000) return; // 同一批次只提示一次
    const userData = app.getPath("userData");
    const entries = listTrash(userData);
    if (entries.length === 0) return;
    lastTrashRemindTs = now;
    const oldestDays = Math.floor((now - entries[entries.length - 1].trashedAt) / 86_400_000);
    const bytes = getTrashSize(userData);
    const sizeText = bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const retentionDays = ws?.trashRetentionDays ?? 30;
    const retentionText = oldestDays >= retentionDays
      ? `，已超 ${retentionDays} 天保留期`
      : `（保留期 ${retentionDays} 天）`;
    const message =
      `回收站有 ${entries.length} 条归档（共 ${sizeText}），最早 ${oldestDays} 天前移入${retentionText}。` +
      `可到驾驶舱「工作区」恢复或永久删除；回收站不会自动清理。`;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.appNotice, { level: "warning", message });
    }
  };
  // 启动 45s 后首查（避开启动高峰），之后每 30 分钟复查提醒条件
  const t1 = setTimeout(check, 45_000);
  const t2 = setInterval(check, 30 * 60_000);
  t1.unref?.();
  t2.unref?.();
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** 渲染端刷盘完成应答的等待者（app:flush-done 是 invoke 通道，不能用 ipcMain.once 接）。 */
let flushDoneNotify: (() => void) | null = null;

/**
 * 退出确认决策器（纯逻辑见 quit-decision.ts，此处只做 Electron 绑定）。
 * 退出确认的教训已内建：硬超时默认放行 + 可重入 + 不等无界。
 */
const quitDecider = createQuitDecider({
  isRendererReachable: () => {
    const w = mainWindow;
    if (!w) return false;
    return !w.isDestroyed() && !w.webContents.isDestroyed();
  },
  sendRequest: () => {
    mainWindow?.webContents.send(IPC.appQuitRequest);
  },
});

/**
 * 请求渲染端确认退出（仅有进行中任务时才弹 UI）。返回 true=关窗 / false=取消。
 * 超时应足够长以容纳人工确认（见调用处 30s），但始终有界：渲染端死/未订阅也必放行。
 */
function requestQuitDecision(timeoutMs: number): Promise<boolean> {
  return quitDecider.request(timeoutMs);
}

/**
 * 请求渲染端把内存会话刷进归档（窗口 close 拦截与 before-quit 共用）。
 * 在刷盘完成或 timeoutMs 超时后 resolve；窗口/渲染端已销毁时立即 resolve。
 * 主进程硬超时：渲染端未 ready / 无订阅 / 挂起时仍保证关窗。
 */
function requestRendererFlush(timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      flushDoneNotify = null;
      resolve();
    }, timeoutMs);
    flushDoneNotify = () => {
      clearTimeout(timer);
      flushDoneNotify = null;
      resolve();
    };
    mainWindow.webContents.send(IPC.appFlushSessions);
  });
}

let quitting = false;
app.on("before-quit", (event) => {
  settingsStore?.flush();
  awfNode?.halt();
  awfVasAgent?.halt();
  workflowOpenAiHttp?.halt();
  controlPlaneHttp?.halt();
  shellConsoles?.killAll(); // 清理内置控制台子进程
  if (quitting || !sessions || sessions.list().length === 0) return;
  // 拦一次：与窗口 close 同构 —— 先问「是否退出」（有进行中任务才弹，硬超时放行），
  // 确认要退再刷盘（同样有界），最后杀内核进程树并退出。
  // （窗口 close 拦截是主路径；此处兜底直接 app.quit() 的场景，如 macOS Cmd+Q）
  event.preventDefault();
  quitting = true;
  void requestQuitDecision(30000)
    .then(async (proceed) => {
      if (!proceed) {
        quitting = false; // 用户取消：允许下次再退，且不退出
        return;
      }
      await requestRendererFlush(2000).catch(() => {});
      await sessions.closeAll();
      app.quit();
    })
    .catch(() => app.quit());
});

// 供截图脚本使用：--screenshot=<path> 加载完成后延时截图退出；
// --demo 自动创建一个演示会话并发起演示回合（配合截图验证完整 UI）。
if (process.argv.some((a) => a.startsWith("--screenshot"))) {
  const arg = process.argv.find((a) => a.startsWith("--screenshot")) ?? "";
  const out = arg.split("=")[1] || "screenshot.png";
  const delayArg = process.argv.find((a) => a.startsWith("--shot-delay"));
  const delay = delayArg ? Number(delayArg.split("=")[1]) || 1500 : 1500;
  const shotWidth = Number(process.argv.find((a) => a.startsWith("--shot-width="))?.split("=")[1]);
  const shotHeight = Number(process.argv.find((a) => a.startsWith("--shot-height="))?.split("=")[1]);
  // --demo-workflow / --demo-workflow-seeded 也走 demo；--demo-kernel=<id> 可选已装内核。
  // --shot-permission / --shot-streaming 隐含 mock 演示回合（产品面已卸下 mock，截图路径临时注入 custom:shot-mock）。
  const shotPermission = process.argv.includes("--shot-permission");
  const shotStreaming = process.argv.includes("--shot-streaming");
  const shotWorkflowNodes =
    process.argv.includes("--shot-workflow-nodes") || process.argv.includes("--demo-workflow-seeded");
  const demo =
    process.argv.includes("--demo") ||
    process.argv.includes("--demo-workflow") ||
    shotWorkflowNodes ||
    shotPermission ||
    shotStreaming ||
    process.argv.some((a) => a.startsWith("--demo-kernel="));
  const shotLangArg = process.argv.find((a) => a.startsWith("--shot-lang="))?.split("=")[1] ?? "";
  /** 截图专用 mock：注入为 custom ACP，不恢复已移除的产品内核 id `mock`。 */
  const ensureShotMockKernel = (): KernelId => {
    const id = "custom:shot-mock" as const;
    const mockPath = mockAgentFile(app.getAppPath(), app.isPackaged, process.resourcesPath);
    const existing = settingsStore.get().customKernels ?? [];
    if (!existing.some((c) => c.id === id && c.enabled)) {
      settingsStore.update({
        customKernels: [
          ...existing.filter((c) => c.id !== id),
          {
            id,
            label: "Mock (shot)",
            protocol: "acp",
            program: "node",
            defaultArgs: [mockPath],
            enabled: true,
            hint: "截图/演示用 ACP mock（非产品内核）",
          },
        ],
      });
    }
    return id;
  };
  const SHOT_NODES_YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: shot-nodes
  title: Screenshot Nodes
spec:
  steps:
    - id: prepare
      type: script
      run: |
        echo prepare
        sleep 2
    - id: analyze
      type: script
      deps: [prepare]
      run: |
        echo analyze
        sleep 4
    - id: finish
      type: script
      deps: [analyze]
      run: echo done
`;
  app.whenReady().then(() => {
    const win = mainWindow;
    if (!win) return;
    // 演示目录用一次性临时目录，绝不写用户 HOME。
    // 须在渲染端 bootstrap（settingsGet）之前落盘：设置没有热推通道，did-finish-load 后再写，
    // 渲染端拿不到 recentProjects，工作流库会停在「未选项目」空态。
    const demoDir = demo ? fs.mkdtempSync(path.join(os.tmpdir(), "vca-demo-")) : "";
    if (demo && (shotWorkflowNodes || process.argv.includes("--shot-workflow"))) {
      if (shotWorkflowNodes) {
        const wfDir = path.join(demoDir, ".vca", "workflows");
        fs.mkdirSync(wfDir, { recursive: true });
        fs.writeFileSync(path.join(wfDir, "shot-nodes.yaml"), SHOT_NODES_YAML, "utf8");
        fs.writeFileSync(path.join(demoDir, "package.json"), '{"name":"shot-nodes"}\n', "utf8");
      }
      // 写入 recentProjects[0] + activeProjectPath（WorkflowLibraryPanel 据此取 projectCwd）
      settingsStore.touchProject(demoDir);
    }
    if (shotWidth > 0 || shotHeight > 0) {
      const [width, height] = win.getSize();
      win.setSize(shotWidth > 0 ? Math.trunc(shotWidth) : width, shotHeight > 0 ? Math.trunc(shotHeight) : height);
    }
    win.webContents.once("did-finish-load", () => {
      // 截图回归：重置视图区域与设置分类至初始默认值，防止开发态历史缓存污染截图
      void win.webContents.executeJavaScript(`
        try {
          localStorage.removeItem('vas.shellSurfaceRegion');
          localStorage.removeItem('vca-settings-section');
        } catch {}
      `).catch(() => {});
      // --shot-lang=zh-CN|en：切 Welcome/界面语言（改 select 并触发 change，走既有 updateSettings）
      if (shotLangArg === "zh-CN" || shotLangArg === "en" || shotLangArg === "zh-TW") {
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => {
                 const want = ${JSON.stringify(shotLangArg)};
                 const sels = [...document.querySelectorAll('select')];
                 const sel = sels.find((s) => [...s.options].some((o) => o.value === want));
                 if (!sel) return 'no-select';
                 sel.value = want;
                 sel.dispatchEvent(new Event('change', { bubbles: true }));
                 return 'ok';
               })()`,
            )
            .then((r) => {
              if (r !== "ok") console.error("[shot] --shot-lang 未命中语言选择器:", shotLangArg);
            })
            .catch(() => {});
        }, 400);
      }
      if (demo) {
        const kernelArg = process.argv.find((a) => a.startsWith("--demo-kernel=")) ?? "";
        const kernelRaw =
          kernelArg.split("=")[1] ||
          (process.argv.includes("--demo-workflow") || shotWorkflowNodes
            ? "workflow"
            : shotPermission || shotStreaming
              ? "mock"
              : "llm");
        let demoKernel: KernelId;
        if (kernelRaw === "mock" || shotPermission || shotStreaming) {
          demoKernel = ensureShotMockKernel();
          if (kernelRaw && kernelRaw !== "mock" && !shotPermission && !shotStreaming) {
            console.warn(`[shot] --demo-kernel=${kernelRaw} 与 mock 截图旗标冲突，改用 custom:shot-mock`);
          } else if (kernelRaw === "mock") {
            console.log("[shot] --demo-kernel=mock → 临时注入 custom:shot-mock（resources/mock-agent.mjs）");
          }
        } else if (isKnownKernelId(kernelRaw, settingsStore.get().customKernels ?? [])) {
          demoKernel = kernelRaw;
        } else {
          console.error(`[shot] 未知内核 ${kernelRaw}，回落 llm（若要 mock 请用 --demo-kernel=mock）`);
          demoKernel = "llm";
        }
        const demoPrompt =
          demoKernel === "workflow" && !shotWorkflowNodes
            ? "并行评审最近的改动：安全与质量双视角"
            : "读取 package.json，只回答一个数字：name 字段的值包含多少个字符。不要修改任何文件。";
        void (async () => {
          try {
            const settings = settingsStore.get();
            const buildDemoStart = (cwd: string) => {
              const startArgs = buildStartArgs(
                demoKernel,
                {
                  cwd,
                  projectCwd: demoDir,
                  workflowSettingsFile: getWorkflowSettingsPath(app.getPath("userData")),
                },
                settings,
                app.getAppPath(),
                app.isPackaged,
                process.resourcesPath,
              );
              return assembleStartOptions(demoKernel, { cwd }, startArgs, settings);
            };
            const { sessionId } = await sessions.create({
              kernel: demoKernel,
              cwd: demoDir,
              title: "演示会话",
              startOptions: buildDemoStart(demoDir),
              startOptionsForCwd: buildDemoStart,
            });
            // 演示自动化：权限弹窗出现 3 秒后自动点"允许"；--auto-allow 同样自动放行工作流门禁
            // --shot-permission 故意不自动放行，以便截到 PermissionModal
            if (process.argv.includes("--auto-allow") && !shotPermission) {
              sessions.get(sessionId)?.onEvent((event) => {
                if (event.type === "permission.requested") {
                  setTimeout(() => {
                    void sessions
                      .get(sessionId)
                      ?.respondPermission?.(event.request.id, event.request.options[0]?.optionId ?? null);
                  }, 3000);
                }
                if (event.type === "workflow.gate.requested") {
                  setTimeout(() => {
                    void sessions.get(sessionId)?.resolveGate?.({
                      runId: event.request.runId,
                      gateId: event.request.id,
                      decision: event.request.options[0] ?? "approved",
                      token: event.request.token,
                    });
                  }, 3000);
                }
              });
            }
            if (shotWorkflowNodes) {
              const adapter = sessions.get(sessionId);
              if (!adapter?.startWorkflow) {
                console.error("[shot] workflow 内核无 startWorkflow，无法拍节点拓扑");
              } else {
                try {
                  await adapter.startWorkflow({ yaml: SHOT_NODES_YAML });
                } catch (err) {
                  console.error("[shot] startWorkflow(shot-nodes) 失败:", err);
                }
              }
            } else {
              sessions.get(sessionId)?.prompt([{ type: "text", text: demoPrompt }]);
            }
          } catch (err) {
            console.error("demo 启动失败:", err);
          }
        })();
      }
      // --shot-settings：截图前打开设置面板（可配合 --shot-section=<文案> 切分类）
      if (process.argv.includes("--shot-settings")) {
        const sectionArg = process.argv.find((a) => a.startsWith("--shot-section")) ?? "";
        const sectionId = sectionArg.split("=")[1] || "";
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              // 轮询重试点击：设置入口/分类按钮可能晚于首帧渲染（React 挂载 + demo 会话并发）
              `(() => new Promise((resolve) => {
                 const want = ${JSON.stringify(sectionId)};
                 let tries = 0;
                 const tick = () => {
                   tries += 1;
                   const modal = document.querySelector('.settings-modal');
                   if (!modal) {
                     (document.querySelector('[data-testid="sidebar-footer-settings"]')
                       || document.querySelector('.sidebar-footer[title^="设置"]'))?.click();
                     if (tries < 24) {
                       setTimeout(tick, 250);
                       return;
                     }
                     resolve('modal-not-found');
                     return;
                   }
                   let nav = null;
                   if (want) {
                     nav =
                       document.querySelector('.settings-nav-item[data-section="' + want + '"]') ||
                       [...document.querySelectorAll('.settings-nav-item')].find(
                         (b) => (b.textContent || '').trim() === want,
                       ) ||
                       null;
                   }
                   if (!want || nav) {
                     if (nav) nav.click();
                     resolve('ok');
                   } else if (tries < 24) {
                     setTimeout(tick, 250);
                   } else {
                     resolve('section-not-found');
                   }
                 };
                 tick();
               }))()`,
            )
            .then((r) => {
              if (r !== "ok") console.error("[shot] --shot-section 未命中:", sectionId);
            })
            .catch((err) => console.error("[shot] 设置页切换失败:", String(err)));
        }, 500);
      }
      // --shot-notes：打开项目笔记面板（TopBar「笔记」入口）
      if (process.argv.includes("--shot-notes")) {
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => {
                 const btn = [...document.querySelectorAll('button')].find(b => b.title?.includes('项目笔记'));
                 btn?.click();
                 return !!btn;
               })()`,
            )
            .then((found) => {
              if (!found) console.error("[shot] 未找到笔记入口（无活动会话？）");
            })
            .catch(() => {});
        }, 800);
      }
      // --shot-workflow：打开工作流主视图（侧栏入口）；--shot-workflow-page=<文案> 切子页
      if (process.argv.includes("--shot-workflow")) {
        const pageArg = process.argv.find((a) => a.startsWith("--shot-workflow-page=")) ?? "";
        const pageLabel = pageArg.split("=")[1] || "";
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => new Promise((resolve) => {
                 const want = ${JSON.stringify(pageLabel)};
                 let tries = 0;
                 const tick = () => {
                   tries += 1;
                   if (!document.querySelector('.workflow-view')) {
                     (document.querySelector('[data-testid="sidebar-footer-workflow"]')
                       || [...document.querySelectorAll('.sidebar-footer')].find(b => (b.title || '').includes('工作流')))?.click();
                   }
                   let tab = null;
                   if (want) {
                     tab = [...document.querySelectorAll('.workflow-view-tab')].find(
                       (b) => (b.textContent || '').trim() === want,
                     ) || null;
                   }
                   if (!want || tab) {
                     if (tab) tab.click();
                     resolve('ok');
                   } else if (tries < 24) {
                     setTimeout(tick, 250);
                   } else {
                     resolve('page-not-found');
                   }
                 };
                 tick();
               }))()`,
            )
            .then((r) => {
              if (r !== "ok") console.error("[shot] --shot-workflow-page 未命中:", pageLabel);
            })
            .catch(() => {});
        }, 1500);
      }
      // --shot-dashboard：打开全局驾驶舱（侧栏入口）
      if (process.argv.includes("--shot-dashboard")) {
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => {
                 const btn = document.querySelector('[data-testid="sidebar-footer-dashboard"]')
                   || [...document.querySelectorAll('.sidebar-footer, .nav-rail-item')].find(b => (b.title || '').includes('驾驶舱'));
                 btn?.click();
                 return !!btn;
               })()`,
            )
            .then((found) => {
              if (!found) console.error("[shot] 未找到驾驶舱入口");
            })
            .catch(() => {});
        }, 800);
      }
      // --shot-proj-card：悬浮顶栏目录图标，展示项目卡（分支/最近活动/统计）
      if (process.argv.includes("--shot-proj-card")) {
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => new Promise((resolve) => {
                 const btn = document.querySelector('.topbar-hover-wrap .topbar-icon-btn');
                 if (!btn) { resolve('no-btn'); return; }
                 btn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
                 setTimeout(() => resolve(document.querySelector('.proj-card') ? 'ok' : 'no-card'), 700);
               }))()`,
            )
            .then((r) => { if (r !== "ok") console.error("[shot] proj-card:", r); })
            .catch(() => {});
        }, 800);
      }
      // --shot-ctx-menu：在第一个项目卡片上触发右键菜单
      if (process.argv.includes("--shot-ctx-menu")) {
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => {
                 const card = document.querySelector('.project-card');
                 if (!card) return 'no-card';
                 const rect = card.getBoundingClientRect();
                 card.dispatchEvent(new MouseEvent('contextmenu', {
                   bubbles: true, clientX: rect.left + 50, clientY: rect.top + 20,
                 }));
                 return 'ok';
               })()`,
            )
            .then((r) => { if (r !== "ok") console.error("[shot] ctx-menu:", r); })
            .catch(() => {});
        }, 800);
      }
      // --shot-kernel-menu / --shot-composer-seat：打开 Composer 座位弹层并展开内核 KernelSelect
      // （侧栏 .sidebar .kernel-select 已不存在；家在 Composer seat）
      if (
        process.argv.includes("--shot-kernel-menu") ||
        process.argv.includes("--shot-composer-seat")
      ) {
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => new Promise((resolve) => {
                 const seat =
                   document.querySelector('.composer-chip.seat') ||
                   document.querySelector('button.composer-chip[data-anchor="workflow"]');
                 if (!seat) { resolve('no-seat'); return; }
                 seat.click();
                 let tries = 0;
                 const tick = () => {
                   tries += 1;
                   const trigger =
                     document.querySelector('[data-testid="composer-seat-kernel"] .kernel-select') ||
                     document.querySelector('.composer-seat-kernel-select .kernel-select');
                   if (trigger) {
                     trigger.click();
                     setTimeout(
                       () => resolve(document.querySelector('.kernel-select-menu') ? 'ok' : 'no-menu'),
                       200,
                     );
                     return;
                   }
                   if (tries < 20) setTimeout(tick, 200);
                   else resolve('no-kernel-trigger');
                 };
                 setTimeout(tick, 250);
               }))()`,
            )
            .then((r) => {
              if (r !== "ok") console.error("[shot] --shot-kernel-menu:", r);
            })
            .catch((err) => console.error("[shot] --shot-kernel-menu 失败:", String(err)));
        }, 1200);
      }
      // --shot-palette：打开命令面板（优先点入口，否则 window Ctrl/⌘K）
      if (process.argv.includes("--shot-palette")) {
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => new Promise((resolve) => {
                 const btn =
                   document.querySelector('[title*="命令面板"]') ||
                   document.querySelector('[title*="Command palette"]') ||
                   document.querySelector('[title*="全局命令面板"]') ||
                   [...document.querySelectorAll('button')].find(
                     (b) => (b.title || '').includes('⌘K') || (b.title || '').includes('Ctrl+K'),
                   );
                 if (btn) btn.click();
                 else {
                   window.dispatchEvent(new KeyboardEvent('keydown', {
                     key: 'k', code: 'KeyK', ctrlKey: true, metaKey: true, bubbles: true,
                   }));
                 }
                 setTimeout(
                   () => resolve(document.querySelector('.cmd-palette') ? 'ok' : 'no-palette'),
                   200,
                 );
               }))()`,
            )
            .then((r) => {
              if (r !== "ok") console.error("[shot] --shot-palette:", r);
            })
            .catch(() => {});
        }, 800);
      }
      // --shot-kernel-missing：Welcome 内核下拉点开并选中「未安装」组第一项（若无则仍展开菜单）
      if (process.argv.includes("--shot-kernel-missing")) {
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => new Promise((resolve) => {
                 const trigger =
                   document.querySelector('.welcome-kernel-select .kernel-select') ||
                   document.querySelector('.starter-capsule') ||
                   document.querySelector('.kernel-select');
                 if (!trigger) { resolve('no-trigger'); return; }
                 trigger.click();
                 setTimeout(() => {
                   const group = [...document.querySelectorAll('.kernel-select-group-title')]
                     .find((el) => /未安装|Not installed|未安裝/i.test(el.textContent || ''));
                   const item = group
                     ? group.parentElement?.querySelector('button, .kernel-select-item, [role="option"]')
                     : null;
                   if (item) item.click();
                   resolve(document.querySelector('.kernel-select-menu, .starter-menu') ? 'ok' : 'no-menu');
                 }, 250);
               }))()`,
            )
            .then((r) => {
              if (r !== "ok") console.error("[shot] --shot-kernel-missing:", r);
            })
            .catch(() => {});
        }, 900);
      }
      // --shot-session-panel：打开会话能力面板；--shot-session-panel-tab=mcp|skills 切 tab
      if (process.argv.includes("--shot-session-panel")) {
        const tabArg = process.argv.find((a) => a.startsWith("--shot-session-panel-tab="));
        const tab = tabArg ? tabArg.split("=")[1] : "context";
        setTimeout(() => {
          void win.webContents
            .executeJavaScript(
              `(() => {
                 // 面板切换菜单是下拉：先展开再点条目
                 const dd = document.querySelector('.topbar-actions button[aria-haspopup="menu"]');
                 if (!dd) return 'no-dropdown';
                 dd.click();
                 return new Promise((resolve) => setTimeout(() => {
                   const btn = [...document.querySelectorAll('button')]
                     .find(b => b.title?.includes('Context / MCP / Skills'));
                   if (!btn) { resolve('no-entry'); return; }
                   btn.click();
                   resolve('ok');
                 }, 300));
               })()`,
            )
            .then((r) => {
              if (r !== "ok") { console.error("[shot] 未找到会话能力面板入口"); return; }
              setTimeout(() => {
                void win.webContents
                  .executeJavaScript(
                    `(() => {
                       const t = [...document.querySelectorAll('.session-panel-tabs .settings-tab')]
                         .find(b => b.textContent.trim().toLowerCase().startsWith(${JSON.stringify(tab)}));
                       t?.click();
                       return !!t;
                     })()`,
                  )
                  .then((found) => {
                    if (!found) console.error("[shot] 未找到会话面板 tab:", tab);
                  })
                  .catch(() => {});
              }, 400);
            })
            .catch(() => {});
        }, 800);
      }
      setTimeout(() => {
        void win.webContents.capturePage().then((image) => {
          fs.writeFileSync(out, image.toPNG());
          app.exit(0);
        });
      }, delay);
    });
  });
}
