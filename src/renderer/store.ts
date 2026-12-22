import { create } from "zustand";
import { translate } from "./i18n";
import { requestConfirm } from "./components/ui/ConfirmHost";
import { bootstrapStudyKv } from "../shared/study-kv";
import { studyDiag } from "../shared/study-diagnostics";
import { canStartAssistRun } from "../shared/study-assist-sessions";
import {
  readStoredShellSurfaceRegion,
  writeStoredShellSurfaceRegion,
} from "./surface-region";
import type {
  AgentEvent,
  KernelId,
} from "../shared/protocol";
import { resolveFallbackKernel } from "../shared/default-kernel";
import { isExternalCliKernel } from "../shared/default-kernel";
import { kernelRouteMissingHint } from "../shared/kernel-install-hint";
import { resolvePermission } from "../shared/permission-policy";
import { resolveSessionModelClass } from "../shared/providers";
import { suggestRoutes } from "../shared/route-suggest";
import {
  pickEffectiveRef,
  type ScopedWorkflow,
  type WorkflowScope,
} from "../shared/workflow-scope";
import {
  applyStepModelPinsToYaml,
  pruneStepPinsForYaml,
} from "../shared/workflow-step-pins";
import { readWorkflowUid } from "../shared/workflow-identity";
import {
  buildReviewTaskRunParams,
  detectReviewIntent,
  seedlessYamlForReviewPrompt,
} from "../shared/workflow-review-intent";
import type { SessionMeta } from "../shared/ipc";
import type { SessionCaps } from "../shared/settings";
import { emptyWorkspaceUi, workspaceIdFromCwd } from "../shared/shell";
import {
  ensureStudyAssistPromptHasPath,
  isStudyAssistSession,
  resolveStudyReaderFilePath,
  resolveStudyReaderSourceMdPath,
  selectStudyReaderJobs,
  studySourceBasename,
} from "../shared/study-reader";
import { workspaceProjectPath } from "../shared/workspace";
import {
  isQuotaRoutingEnabled,
  pickBestModelRoute,
  suggestLaunchRoute,
} from "../shared/time-master-route";
import { migrateCapabilityBindingsToRouteBindings } from "../shared/workflow-settings";
import {
  freeFlowConfirmBindings,
  freeFlowPreflight,
  freeFlowSettingsFingerprint,
} from "../shared/workflow-free-flow-preflight";
import {
  DEFAULT_FREE_FLOW_THROTTLE,
  detectFreeFlowThrottleIntent,
  freeFlowThrottleCooldownReady,
  normalizeFreeFlowThrottleSettings,
} from "../shared/workflow-free-flow-throttle";
import { sanitizeIntentRouteSettings } from "../shared/intent-routes";
import { buildOfflineDomainCatalog } from "../shared/domain-catalog";
import { buildLocalSkillDraft, buildSkillDistillPrompt, collectSessionResults, turnOutputSummary } from "./results";
import {
  collectSessionExportHtmlPayload,
  composeSessionExportMarkdown,
} from "./session-export";
import {
  collectNeededCapabilities,
  extractConceptualSteps,
  mergeCapabilityBindings,
  mergeRouteBindings,
  unboundCapabilities,
} from "../shared/workflow-cdm";
import { preflightWorkflow } from "./workflow-preflight";
import {
  ensureSeedlessLaunchYaml,
  readSupervisorConfig,
  writeSupervisorConfig,
} from "../shared/workflow-supervisor-config";
export type { WorkflowPatchLogEntry } from "../shared/workflow-supervisor-config";
import {
  resolveWorkflowUserPrompt,
  workflowLaunchInputGate,
} from "../shared/workflow-run-problem";
export { resolveWorkflowUserPrompt } from "../shared/workflow-run-problem";
import {
  buildWorkflowDelivery,
  buildWorkflowFollowUpYaml,
  composeWorkflowFollowUpPrompt,
  formatWorkflowDeliveryMarkdown,
  inferWorkflowFollowUpCapability,
  shouldExportWorkflowAnalysisReport,
  workflowAnalysisReportNoteName,
} from "../shared/workflow-run-delivery";
import * as YAML from "yaml";
import {
  armModule,
  createDefaultMorph,
  parseShellMorph,
  ASP_CHAT_UI_ENABLED,
  setMorphFocus,
  morphFocusOpensStudio,
  studioPageForFocus,
  writeStoredMorph,
  type MorphCommand,
} from "../shared/shell-morph";

import type {
  AppNotice,
  AppStore,
  CapabilityBindResult,
  FreeFlowLaunchResult,
  SessionCapKind,
  SessionState,
} from "./store-types";
import {
  emptyWorkflow,
  sessionWorthArchiving,
} from "./store-types";
export type {
  AppNotice,
  AppStore,
  CapabilityBindPromptState,
  CapabilityBindResult,
  ConnectionState,
  FreeFlowLaunchPromptState,
  FreeFlowLaunchResult,
  FreeFlowThrottlePromptState,
  KernelHubPage,
  SessionCapKind,
  SessionPanelTab,
  SessionState,
  TerminalConsoleState,
  TerminalLine,
  WorkflowPreflightPending,
  WorkflowProblemPromptPending,
  WorkflowRunView,
  WorkflowState,
  WorkflowStepView,
  WorkflowStudioPage,
} from "./store-types";
export { NOTICE_TTL_MS, emptyWorkflow, sessionAttention, sessionWorthArchiving } from "./store-types";
import {
  applyEvent,
  applyShellEvent,
  attachWorkflowLaunchParams,
  branchDraft,
  buildStewardPrompt,
  buildTimeMasterPrompt,
  collectLiveWorkLabels,
  emptySession,
  finalizeStaleWorkflowRun,
  findWorkflowReaskSource,
  isWorkflowSessionKernel,
  rehydrateFromList,
  sessionCapsSnapshot,
  stripWorkflowPromptParams,
  toggledSessionCap,
  truncateIndexAtTurn,
} from "./store-session";
export { collectBackgroundTasks } from "./store-session";
export {
  STEP_OUTPUT_MAX_CHARS,
  applyEvent,
  applyShellEvent,
  branchDraft,
  briefTitle,
  buildStewardPrompt,
  buildTimeMasterPrompt,
  capsNeedRestart,
  collectLiveWorkLabels,
  effectiveSessionCaps,
  emptySession,
  finalizeStaleWorkflowRun,
  findWorkflowReaskSource,
  isSessionTitlePlaceholder,
  isWorkflowKernelId,
  isWorkflowSessionKernel,
  rehydrateFromList,
  sessionCapList,
  sessionCapsSnapshot,
  stripWorkflowPromptParams,
  toggledSessionCap,
  truncateIndexAtTurn,
  usagePercent,
  type BackgroundTaskItem,
  type BackgroundTaskKind,
} from "./store-session";

import {
  createStreamBatcher,
  coalesceAgentEvents,
} from "./stream-batcher";
export { coalesceAgentEvents, createStreamBatcher } from "./stream-batcher";
export type { StreamEnvelope } from "./stream-batcher";
import {
  LIVE_RUN_STATUSES,
  RIGHT_DOCKS_CLOSED,
  catchUpTimeline,
  errText,
  fetchControlPlaneSurfaces,
  isKnownKernelEventId,
  loginHintFor,
  openRightDockPatch,
  pushAppNotice,
  performUpdateCheck,
  quietCheckForUpdates,
  readSeenUpdateVersion,
  writeSeenUpdateVersion,
  restoreArchivedWorkflow,
  toArchivedSession,
  workflowMetaName,
} from "./store-helpers";
import { createExtensionsSlice } from "./store-extensions";
import { createMorphSlice, persistMorphToStore } from "./store-morph";

let capabilityBindWaiter: ((result: CapabilityBindResult) => void) | null = null;

/** 自由流启动确认写回。 */

let freeFlowLaunchWaiter: ((result: FreeFlowLaunchResult) => void) | null = null;
/** 自由流节流：sessionId → 上次弹窗时的 user turn 序数。 */
const freeFlowThrottleLastUserTurn = new Map<string, number>();
/** 自由流节流：sessionId → 上次弹窗 fingerprint（同文去重）。 */
const freeFlowThrottleLastFingerprint = new Map<string, string>();
/** 本进程内已确认的设置指纹（同指纹快通）。 */
let freeFlowConfirmedFingerprint: string | null = null;

/** 自动放行清单上限：长会话不无限增长，够用户回看最近行为。 */
const AUTO_ALLOWED_MAX = 50;

export const useStore = create<AppStore>((set, get) => ({
  ...createExtensionsSlice(set, get),
  ...createMorphSlice(set, get),
  bridge: null,
  connection: "connecting",
  bootstrapError: undefined,
  appVersion: "",
  updateCheck: null,
  updateLastCheckedAt: null,
  updateSeenVersion: readSeenUpdateVersion(),
  settings: null,
  kernels: [],
  sessions: {},
  sessionOrder: [],
  activeSessionId: null,
  appNotices: [],
  /** 通知中心日志（TopBar 铃铛下拉）：最近 20 条，含已读标记 */
  noticeLog: [],
  rawLogOpen: false,
  marketOpen: false,
  awfAuth: null,
  awfMarketForceAuth: false,
  marketFocusShareId: null,
  aspChatPeerHint: null,
  dashboardOpen: false,
  kernelHubOpen: false,
  kernelHubPage: "overview",
  draftKernel: null,
  draftLlmModel: "",
  workflowOpen: false,
  workflowDesignerOpen: false,
  sidebarCollapsed: false,
  workflowStudioPage: "studio",
  workflowDesignDirty: false,
  workflowDesignLeaveHandler: null,
  workflowMachineDirty: false,
  workflowMachineLeaveHandler: null,
  workflowLibraryTick: 0,
  workflowSettingsTick: 0,
  workflowDesignFocus: null,
  capabilityBindPrompt: null,
  freeFlowLaunchPrompt: null,
  freeFlowThrottlePrompt: null,
  workflowPreflight: null,
  workflowProblemPrompt: null,
  workflowDesignTarget: null,
  workflowDesignStepTarget: null,
  workflowDesignLayerTarget: null,
  workflowDesignScopeTarget: "project",
  workflowDesignInlineYaml: null,
  workflowStepFocus: null,
  systemMetrics: null,
  projectIssues: null,
  issuesLoading: false,
  settingsOpen: false,
  surfaceRegion: readStoredShellSurfaceRegion(),
  creating: false,
  filePanelOpen: false,
  outputPreview: null,
  terminalOpen: false,
  windowMaximized: false,
  terminals: {},
  paletteOpen: false,
  permissionDetailOpen: false,
  setPermissionDetailOpen(open) {
    set({ permissionDetailOpen: open });
  },
  promptHistoryBySession: {},
  rememberSessionPrompt(sessionId, text) {
    const trimmed = String(text ?? "").trim();
    if (!sessionId || !trimmed) return;
    set((state) => {
      const prev = state.promptHistoryBySession[sessionId] ?? [];
      if (prev[prev.length - 1] === text) return state;
      return {
        promptHistoryBySession: {
          ...state.promptHistoryBySession,
          [sessionId]: [...prev, text],
        },
      };
    });
  },
  /** 输入框回填请求（编辑已发送消息/分支草稿；Composer 监听 seq） */
  composerPrefill: { text: "", seq: 0 },
  composerWorkflowArm: { workflowName: "", paramsJson: "{}", seq: 0 },
  reviewTaskConfirm: null,
  openReviewTaskConfirm({ prompt, sessionId }) {
    set({ reviewTaskConfirm: { prompt, sessionId } });
  },
  closeReviewTaskConfirm() {
    set({ reviewTaskConfirm: null });
  },
  async confirmReviewTaskAndRun({ kernel, model }) {
    const pending = get().reviewTaskConfirm;
    if (!pending) return false;
    const intent = detectReviewIntent(pending.prompt);
    const yaml = seedlessYamlForReviewPrompt(pending.prompt);
    const params = buildReviewTaskRunParams({
      kernel: String(kernel),
      model: model?.trim() || undefined,
      prompt: pending.prompt,
      target: intent.matched ? intent.target : undefined,
    });
    // 确保活动会话是挂起确认的那一个
    if (get().activeSessionId !== pending.sessionId) {
      set({ activeSessionId: pending.sessionId });
    }
    const result = await get().startWorkflow({ yaml, params });
    if (!result.ok) {
      pushAppNotice(set, get, "warning", result.error ?? "评审任务启动失败");
      return false;
    }
    set({ reviewTaskConfirm: null });
    return true;
  },
  workflowPickerRequest: 0,
  automations: null,
  usageLedger: null,
  fileTarget: null,
  mcpSources: null,
  mcpCatalog: [],
  capabilityToolCatalog: null,
  capabilityToolCatalogLoading: false,
  mcpProbeResults: {},
  mcpBusy: false,
  skillItems: [],
  skillsLoading: false,
  plugins: [],
  pluginsLoading: false,
  pluginCatalog: null,
  pluginCatalogLoading: false,
  archives: [],
  archivesLoading: false,
  auditEntries: [],
  notesOpen: false,
  notesItems: [],
  knowledgeOpen: false,
  studyHomeOpen: false,
  studyReader: {
    paths: [],
    jobIds: [],
    activePath: null,
    docId: null,
    identifier: null,
  },
  learningJobs: [],
  lessonConfirm: null,
  knowledgeDocs: [],
  vasAgentOpen: false,
  vasAgentModeHint: null,
  permissionModes: {},
  sessionPanelOpen: false,
  sessionPanelTab: "context",
  resultPanelOpen: false,
  workflowTopologyOpen: false,
  skillDraft: null,
  capsApplied: {},
  sessionMorph: {},
  pendingMorphPatch: null,
  pendingMorphCommandId: null,
  pendingPolicyPatch: null,
  pendingPolicyCommandId: null,
  quitConfirm: null,
  quitConfirmBusy: false,
  stewardHistory: [],
  abComparison: null,
  abViewOpen: false,
  gitByCwd: {},
  workspaceUi: {},

  async bootstrap(bridge) {
    if (!bridge) {
      set({ bridge: null, connection: "no-bridge" });
      return;
    }
    set({ bridge, connection: "ready" });
    // 研读本地数据：迁出 localStorage → 主进程文件（旧键一次性迁移；失败仅回落 localStorage）
    if (bridge.studyStateGetAll && bridge.studyStateSet) {
      void bootstrapStudyKv(
        {
          getAll: () => bridge.studyStateGetAll(),
          set: (key, value, baseRev) => bridge.studyStateSet({ key, value, baseRev }),
        },
        {
          onError: (m) => {
            get().notify("warning", m);
            studyDiag.record("study.kv.error", { op: "write" });
          },
          onConflict: (m) => get().notify("info", m),
        },
      ).catch(() => undefined);
    }
    try {
      // 1. 订阅先行 + 缓冲：主进程可能在快照 IPC 往返期间就推事件
      //    （如 --demo 在 did-finish-load 后立即建会话）——先订阅再拉快照，
      //    快照期间到达的事件进缓冲，重建后统一 flush，杜绝事件丢失。
      const pending: { sessionId: string; event: AgentEvent }[] = [];
      const unbuffer = bridge.onAgentEvent((envelope) => pending.push(envelope));
      // 退出请求必须尽早订阅：否则启动中关窗会 preventDefault 后无人应答。
      bridge.onAppQuitRequest?.(() => {
        void get().handleAppQuitRequest();
      });
      bridge.onAppFlushSessions(() => {
        void get()
          .flushArchives()
          .finally(() => {
            void get().bridge?.appFlushDone();
          });
      });
      const [info, settings, kernels, { sessions: live }] = await Promise.all([
        bridge.appInfo(),
        bridge.settingsGet(),
        bridge.kernelList(),
        bridge.sessionList(),
      ]);
      set({ appVersion: info.version, settings, kernels });
      // 2. 快照重建（窗口重载恢复：sessionList 回放）
      if (live.length > 0) {
        set((state) => rehydrateFromList(state.sessions, state.sessionOrder, state.activeSessionId, live));
      }
      // 3. 切换为正式订阅（Claude Code 式合帧流式防抖批量归约），撤缓冲并 flush。
      //    注：flush 与快照在毫秒级窗口内可能重复应用个别流式事件
      //    （如 chunk 追加两遍）——窗口极小且仅影响流式中文本，
      //    相比「订阅前事件全丢」是正确取舍。
      const batcher = createStreamBatcher({
        onFlush: (batch) => {
          get().handleEventsBatch(batch);
        },
      });
      bridge.onAgentEvent((envelope) => {
        batcher.push(envelope);
      });
      unbuffer();
      if (pending.length > 0) {
        get().handleEventsBatch(pending);
      }
      // 主进程全局通知（回收站定期提醒等）→ 全局提示条。
      // 可选链特性守护：preload 与渲染端版本错位（如 dist-electron 未重编译）时
      // 只损失该功能，不再让 bootstrap 崩成「初始化失败」白屏
      bridge.onAppNotice?.((notice) => {
        pushAppNotice(set, get, notice.level, notice.message);
      });
      // 内置终端流：输出/退出码/cd 事件 → 控制台行
      bridge.onShellEvent?.((event) => set((state) => applyShellEvent(state, event)));
      // 窗口最大化状态：系统标题栏操作也经此同步 TopBar 图标；
      // 主动拉一次初始态（did-finish-load 的一次性推送可能早于本订阅）
      bridge.onWindowEvent?.((state) => set({ windowMaximized: !!state.maximized }));
      bridge.onControlPlaneEvent?.((envelope) => {
        const env = envelope as { type?: string; command?: MorphCommand };
        if (env?.type === "morph.command" && env.command) {
          get().applyMorphCommand(env.command);
        }
      });
      for (const item of live) {
        get().ensureSessionMorph(item.sessionId);
      }
      if (typeof bridge.windowState === "function") {
        void bridge.windowState().then((r) => set({ windowMaximized: !!r.maximized }));
      }
      // 长会话定期自动归档：退出 2s 刷盘窗口不再是唯一持久化时机
      setInterval(() => {
        if (Object.keys(get().sessions).length > 0) void get().flushArchives();
      }, AUTOSAVE_INTERVAL_MS);
      void get().refreshArchives();
      // 窗口重载恢复：为存活会话拉取文件检查点列表 + timeline catch-up
      for (const item of live) {
        void get().refreshCheckpoints(item.sessionId);
        if (typeof item.timelineSeq === "number") {
          void catchUpTimeline(bridge, item.sessionId, item.timelineSeq, item.timelineEpoch, (sid, ev) =>
            get().handleEvent(sid, ev),
          );
        }
      }
      // 静默检查 AWF 桌面版本发布（不阻塞启动；同版本只提示一次）
      void quietCheckForUpdates(set, get);
    } catch (err) {
      set({ connection: "bootstrap-failed", bootstrapError: errText(err) });
    }
  },

  handleEvent(sessionId, event) {
    get().handleEventsBatch([{ sessionId, event }]);
  },

  handleEventsBatch(events) {
    if (events.length === 0) return;
    const coalesced = coalesceAgentEvents(events);

    set((state) => {
      let sessions = state.sessions;
      let sessionOrder = state.sessionOrder;
      let activeSessionId = state.activeSessionId;
      let openTopology = false;
      let stateChanged = false;

      for (const { sessionId, event } of coalesced) {
        // 脏计数（自动归档脏检查用）
        eventCounts.set(sessionId, (eventCounts.get(sessionId) ?? 0) + 1);

        let s = sessions[sessionId];
        if (!s) {
          // 未知会话：只接受建会话类事件；其余（迟到 closed/chunk 等）直接丢弃，
          // 避免 closeSession 后出现幽灵会话
          if (event.type !== "session.started" && event.type !== "session.config") {
            continue;
          }
          s = emptySession(sessionId);
          eventCounts.set(sessionId, 0);
          flushMarks.delete(sessionId);
        }

        // 从归档恢复的会话一旦有新事件即视为活跃——退出刷盘不再因
        // meta.archived 标记跳过它（续聊内容此前会静默丢失）
        if (s.meta.archived) {
          s = { ...s, meta: { ...s.meta, archived: false } };
        }

        const next = applyEvent(s, event);
        if (next !== s || sessions !== state.sessions || !(sessionId in state.sessions)) {
          sessions = { ...sessions, [sessionId]: next };
          stateChanged = true;
        }

        if (!sessionOrder.includes(sessionId)) {
          sessionOrder = [sessionId, ...sessionOrder];
          stateChanged = true;
        }
        // 研读阅读态：勿因后台会话事件自动抢活动会话（否则主栏会离开 PDF）
        if (!activeSessionId && !state.studyHomeOpen) {
          activeSessionId = sessionId;
          stateChanged = true;
        }

        // 仅当前活动会话的 Run 且未占屏打开其它面板时才自动打开拓扑；无头/后台 Run 不抢焦点
        if (
          event.type === "workflow.run.started" &&
          activeSessionId === sessionId &&
          !(
            state.settingsOpen ||
            state.dashboardOpen ||
            state.kernelHubOpen ||
            state.workflowOpen ||
            morphFocusOpensStudio(state.sessionMorph[sessionId]?.focus ?? "chat")
          )
        ) {
          openTopology = true;
          stateChanged = true;
        }
      }

      if (!stateChanged) {
        return state;
      }

      return {
        sessions,
        sessionOrder,
        activeSessionId,
        ...(openTopology
          ? {
              // 新 Run 自动亮拓扑时让出互斥右侧栏，避免被 VAS Agent 等挡住
              ...RIGHT_DOCKS_CLOSED,
              workflowTopologyOpen: true,
            }
          : {}),
      };
    });

    for (const { sessionId, event } of coalesced) {
      if (event.type === "user.message" && event.text?.trim()) {
        get().rememberSessionPrompt(sessionId, event.text);
      }
      // 回合结束：本回合可能产生新的写前快照，刷新检查点列表
      if (event.type === "turn.completed") {
        get().maybeOpenFreeFlowThrottle(sessionId);
        void get().refreshGit(sessionId);
        void get()
          .refreshCheckpoints(sessionId)
          .then(() => {
            // 产出提示：刷新完成后以最新 state 判断——本轮有新文件或助手输出含链接时
            // 轻提示去「结果」面板查看（不自动弹面板，避免打扰）
            const s = get().sessions[sessionId];
            if (!s || s.closed) return;
            const out = turnOutputSummary(s);
            if (out.files > 0 || out.urls > 0) {
              pushAppNotice(
                set,
                get,
                "info",
                `本轮产出 ${out.files} 个文件 · ${out.urls} 个链接，点击顶栏「结果」查看`,
              );
            }
          });
      }
      // 回合/会话结束即刷盘归档（修「重启丢会话」）：此前只有 5 分钟定时 +
      // 退出刷盘两个时机，且退出刷盘在「窗口先销毁」路径上被跳过——崩溃/断电/直接
      // 关窗至多损失一个进行中的回合。flushArchives 有脏检查，无新事件时是空转。
      // 工作流 Run 结束同样刷盘（无 user 消息也会进历史）。
      if (
        event.type === "turn.completed" ||
        event.type === "session.closed" ||
        event.type === "workflow.run.completed" ||
        event.type === "workflow.run.failed"
      ) {
        void get().flushArchives();
      }
      if (event.type === "workflow.run.completed" || event.type === "workflow.run.failed") {
        void get().maybeExportWorkflowReport(sessionId, event.runId);
      }
      // 权限自动应答：用户显式三档→ 模型类别建议策略。
      // 两级优先级：用户设定永远胜出，模型类别只在用户留在 default 档时给建议。
      if (event.type === "permission.requested") {
        const mode = get().permissionModes[sessionId];
        const session = get().sessions[sessionId];
        const st = get().settings;
        const cls = resolveSessionModelClass({
          kernel: session?.meta.kernel,
          model: session?.currentModel,
          providers: st?.providers,
          kernelProviders: st?.kernels,
        });
        const decision = resolvePermission(mode, cls.cls, event.request, st?.permissionAllowRules);
        if (decision.autoDecide) {
          const want = decision.autoDecide;
          const optionId =
            want === "allow"
              ? (event.request.options.find((o) => o.kind.startsWith("allow"))?.optionId ??
                event.request.options[0]?.optionId ??
                null)
              : (event.request.options.find((o) => o.kind.startsWith("reject"))?.optionId ??
                event.request.options.at(-1)?.optionId ??
                null);
          if (want === "allow") get().pushAutoAllowed(sessionId, event.request);
          // 逐条走 respondPermission：主进程审计链路不变（自动放行也逐条落审计）
          void get().respondPermission(sessionId, event.request.id, optionId);
        }
      }
    }
  },

  setActive(sessionId) {
    if (sessionId) get().ensureSessionMorph(sessionId);
    const morph = sessionId ? get().sessionMorph[sessionId] : undefined;
    const studio = morph ? studioPageForFocus(morph.focus) : null;
    const openStudio = morph ? morphFocusOpensStudio(morph.focus) : false;
    const prevStudy = get().studyReader;
    const isAssist = Boolean(sessionId && prevStudy.assistSessionIds?.includes(sessionId));
    set({
      activeSessionId: sessionId,
      // 选中会话即切回会话视图：收起设置/市场/驾驶舱等占满主列的视图与右侧互斥抽屉（取消选中不触发）
      // 切到常规会话时不销毁 studyReader，以便随时通过顶栏「返回研读」自由互切
      ...(sessionId
        ? {
            studyHomeOpen: false,
            ...(isAssist ? { studyReader: { ...prevStudy, activeAssistSessionId: sessionId } } : {}),
            settingsOpen: false,
            marketOpen: false,
            dashboardOpen: false,
            kernelHubOpen: false,
            workflowOpen: openStudio,
            ...(openStudio && studio ? { workflowStudioPage: studio } : {}),
            workflowDesignerOpen: false,
            ...RIGHT_DOCKS_CLOSED,
          }
        : {}),
    });
    // 联动：切换会话 → 项目指针跟随（starter 项目胶囊/项目高亮随之改变）。
    // 取消选中（null）不动指针——保留项目上下文供新建会话；cwd 未变不重复写设置。
    const cwd = sessionId ? get().sessions[sessionId]?.meta.cwd : undefined;
    if (cwd && cwd !== get().settings?.activeProjectPath) {
      void get().updateSettings({ activeProjectPath: cwd });
    }
  },

  async createSession({ kernel, cwd, model, parentSessionId, role, templateId, studyAssist, title }) {
    const bridge = get().bridge;
    if (!bridge) return;
    if (get().creating) return;

    // 编码会话要的 CLI 本机没有：只提示安装命令，不代为执行 npm。直连模型与工作流引擎不走这里。
    if (isExternalCliKernel(kernel) && get().kernels.length > 0) {
      const probed = get().kernels;
      const self = probed.find((k) => k.kernel === kernel);
      const externalReady = probed.some((k) => k.available && isExternalCliKernel(k.kernel));
      const missingNamed = !!self && !self.available && self.hint !== "已在设置中禁用";
      const unnamedGap = !self && !externalReady;
      if (missingNamed || unnamedGap) {
        pushAppNotice(set, get, "warning", kernelRouteMissingHint(kernel, self?.hint));
        return;
      }
    }

    // 套餐额度选路：按有效期/额度避开耗尽套餐（优先换内核；否则改绑更健康的 provider）
    let launchKernel = kernel;
    let launchModel = model;
    const settings0 = get().settings;
    if (settings0 && isQuotaRoutingEnabled(settings0.ui) && !parentSessionId) {
      await get().refreshUsageLedger();
      const suggestion = suggestLaunchRoute({
        kernel: launchKernel,
        model: launchModel,
        providers: settings0.providers ?? {},
        kernels: settings0.kernels ?? {},
        ledger: get().usageLedger ?? [],
        now: new Date(),
        hardGate: true,
      });
      if (suggestion.notice) {
        pushAppNotice(set, get, suggestion.blocked ? "warning" : "info", suggestion.notice);
      }
      if (suggestion.blocked) return;
      launchKernel = suggestion.kernel as typeof kernel;
      launchModel = suggestion.model ?? launchModel;
      if (
        suggestion.providerId &&
        suggestion.swapped &&
        settings0.kernels[launchKernel]?.provider !== suggestion.providerId
      ) {
        await get().updateSettings({
          kernels: {
            ...settings0.kernels,
            [launchKernel]: {
              ...settings0.kernels[launchKernel],
              provider: suggestion.providerId,
            },
          },
        });
      }
    }

    // 自由流：在 set(creating) 之前锁门闩，避免并行新建覆盖 freeFlowLaunchWaiter
    set({ creating: true });
    if (
      (launchKernel === "workflow") &&
      !parentSessionId
    ) {
      try {
        const ready = await get().ensureFreeFlowLaunchReady();
        if (!ready) {
          set({ creating: false });
          return;
        }
      } catch (err) {
        set({ creating: false });
        throw err;
      }
    }
    let staleDir = false;
    try {
      const created = await bridge.sessionCreate({
        kernel: launchKernel,
        cwd,
        model: launchModel ?? undefined,
        parentSessionId,
        role,
      });
      const { sessionId, kernelSessionId } = created;
      if (created.resumeSkipped) {
        pushAppNotice(set, get, "warning", "内核侧旧会话已不存在，已新建会话（本地对话记录仍保留）");
      }
      const meta: SessionMeta = {
        sessionId,
        kernel: launchKernel,
        cwd: created.cwd ?? cwd,
        title: title?.trim() || cwd.split(/[\\/]/).pop() || cwd,
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
        running: true,
        kernelSessionId,
        workspaceId: created.workspaceId ?? workspaceIdFromCwd(created.cwd ?? cwd),
        ...(created.workspace ? { workspace: created.workspace } : {}),
        parentSessionId,
        role: role ?? (parentSessionId ? "subagent" : "root"),
        kernelCaps: created.kernelCaps,
      };
      set((state) => {
        const existing = state.sessions[sessionId];
        // start() 期间可能已有 config/started 事件先到，合并而不是整体覆盖
        const merged: SessionState = existing
          ? { ...existing, meta: { ...existing.meta, ...meta } }
          : { ...emptySession(sessionId), meta };
        const nextStudyReader = studyAssist
          ? {
              ...state.studyReader,
              assistSessionIds: [
                sessionId,
                ...(state.studyReader.assistSessionIds ?? []).filter((id) => id !== sessionId),
              ],
              activeAssistSessionId: sessionId,
            }
          : state.studyReader;
        return {
          sessions: { ...state.sessions, [sessionId]: merged },
          sessionOrder: state.sessionOrder.includes(sessionId)
            ? state.sessionOrder
            : [sessionId, ...state.sessionOrder],
          activeSessionId: sessionId,
          // 新建会话切到会话主区；保留 studyReader 以便随时在常规模式与研读模式间互切
          studyHomeOpen: false,
          studyReader: nextStudyReader,
          // 新会话即刻可见：收起覆盖主列的设置/市场视图
          settingsOpen: false,
          marketOpen: false,
          // 本次启动未带会话级白名单（缺省=跟随全局），快照据此记录
          capsApplied: { ...state.capsApplied, [sessionId]: sessionCapsSnapshot(undefined) },
        };
      });
      get().ensureSessionMorph(sessionId, templateId);
      if (templateId) {
        // 语义 A：记忆 templateId + 武装 executor，focus 保持 chat；首次真跑仍走 MorphToolbar/arm 预检
        const prev = get().sessionMorph[sessionId] ?? createDefaultMorph(sessionId);
        const attached = armModule(prev, "executor", { templateId, focus: false });
        persistMorphToStore(set, get, { ...attached, focus: "chat" });
      }
    } catch (err) {
      const msg = errText(err);
      if (/目录不存在|不是目录/.test(msg)) {
        staleDir = true;
      } else {
        const login = /登录|认证|auth|login/i.test(msg)
          ? loginHintFor(get().kernels, launchKernel)
          : undefined;
        pushAppNotice(
          set,
          get,
          "error",
          login ? `创建会话失败：${msg}；登录引导：${login}` : `创建会话失败：${msg}`,
        );
      }
    } finally {
      set({ creating: false });
    }
    if (!staleDir) return;
    // 目录已被移动/删除：从最近列表移除并清除活动指针，随后打开目录选择器，
    // 用户重选后用新目录自动重试创建（starter 目录胶囊因此始终可执行真实操作）。
    const settings = get().settings;
    if (settings) {
      await get().updateSettings({
        recentProjects: (settings.recentProjects ?? []).filter((p) => p.path !== cwd),
        ...(settings.activeProjectPath === cwd ? { activeProjectPath: "" } : {}),
      });
    }
    pushAppNotice(set, get, "warning", `创建会话失败：目录不存在: ${cwd}`);
    const dir = typeof bridge.pickFolder === "function" ? await get().pickFolder() : null;
    if (dir) await get().createSession({ kernel, cwd: dir, model });
  },

  async restartSession(sessionId, opts): Promise<boolean> {
    const bridge = get().bridge;
    if (!bridge) return false;
    if (get().creating) return false;
    const old = get().sessions[sessionId];
    if (!old) return false;
    const kernel = opts?.kernel ?? old.meta.kernel;
      // 跨内核切换：内核会话 id / model / mode 均为内核私有，不可迁移；
      // fresh：显式放弃内核侧恢复（回滚后重启），本地转写仍迁移
      const sameKernel = kernel === old.meta.kernel;
      const fromArchive = old.meta.archived === true;
      // 会话级 MCP / Skills 白名单：随重启迁移到新会话 id，并把选择带给内核启动
      const caps = get().settings?.sessionCaps?.[sessionId];
      const prevPermissionMode = get().permissionModes[sessionId];
      const prevTerminals = get().terminals[sessionId];
      const prevPromptHistory = get().promptHistoryBySession[sessionId] ?? [];
      const startModel =
        opts?.model?.trim() ||
        (sameKernel ? old.currentModel ?? undefined : undefined);
      set({ creating: true });
      try {
        const projectCwd = old.meta.workspace?.requestedCwd ?? old.meta.cwd;
        const migratedTitle = sameKernel
          ? old.meta.title
          : projectCwd.split(/[\\/]/).pop() || projectCwd;
        const created = await bridge.sessionCreate({
          kernel,
          // 传旧的实际 cwd：隔离树仍在 → 主进程接管（保住未提交改动与内核 resume 路径）；
          // 已被清理 → 主进程用 cwdFallback 回原始项目目录重建。
          cwd: old.meta.cwd,
          ...(old.meta.workspace
            ? { cwdFallback: projectCwd, reuseWorkspace: true }
            : {}),
          title: migratedTitle,
          ...(sameKernel && old.meta.titlePinned ? { titlePinned: true } : {}),
          model: startModel,
          mode: sameKernel ? old.currentMode ?? undefined : undefined,
          resumeKernelSession: sameKernel && !opts?.fresh ? old.meta.kernelSessionId : undefined,
          mcpAllow: caps?.mcp,
          skillAllow: caps?.skills,
          ...(prevPermissionMode && prevPermissionMode !== "default"
            ? { permissionMode: prevPermissionMode }
            : {}),
        });
        const { sessionId: newId, kernelSessionId } = created;
        // 空会话（无本地记录）静默跳过：没有可保留的对话，也无需提示“旧会话不存在”
        if (created.resumeSkipped && old.items.length > 0) {
          pushAppNotice(set, get, "warning", "内核侧旧会话已不存在，已新建会话（本地对话记录仍保留）");
        }
        set((state) => {
          const sessions = { ...state.sessions };
          // 本地历史迁移进新会话（同内核且支持 loadSession / pi --session 时上下文也一并恢复）
          const fresh = sessions[newId] ?? emptySession(newId);
          sessions[newId] = {
            ...fresh,
            meta: {
              ...fresh.meta,
              kernel,
              cwd: created.cwd ?? projectCwd,
              title: migratedTitle,
              ...(sameKernel && old.meta.titlePinned ? { titlePinned: true } : {}),
              ...(created.workspace ? { workspace: created.workspace } : { workspace: undefined }),
              kernelSessionId,
              running: true,
            },
            items: old.items,
            tools: old.tools,
            toolOrder: old.toolOrder,
            plan: old.plan,
            // 新会话 start 已发过 session.config；同内核也不要盖回旧 models 快照
            models: fresh.models.length > 0 ? fresh.models : sameKernel ? old.models : fresh.models,
            currentModel: startModel ?? fresh.currentModel ?? (sameKernel ? old.currentModel : undefined),
            modes: fresh.modes.length > 0 ? fresh.modes : sameKernel ? old.modes : fresh.modes,
            currentMode: fresh.currentMode ?? (sameKernel ? old.currentMode : undefined),
            // 工作流 Run/拓扑必须随重启迁移，否则历史会话恢复后只剩提问气泡
            workflow: old.workflow ?? emptyWorkflow(),
            busy: false,
            turnActive: false,
            permissions: [],
            autoAllowed: [],
            closed: false,
            notices: [],
          };
          delete sessions[sessionId];
          const order = state.sessionOrder.filter((id) => id !== sessionId);
          const sessionOrder = order.includes(newId) ? order : [newId, ...order];
          // 快照记为「已生效」：本次内核启动就带着该选择
          const capsApplied = { ...state.capsApplied };
          delete capsApplied[sessionId];
          capsApplied[newId] = sessionCapsSnapshot(caps);
          // 会话附属状态随 id 迁移：权限模式（readonly 写闸不能因换 id 静默失效）
          // 与内置终端控制台（旧行历史跟随，避免孤儿）
          const permissionModes = { ...state.permissionModes };
          if (prevPermissionMode) {
            delete permissionModes[sessionId];
            permissionModes[newId] = prevPermissionMode;
          }
          const terminals = { ...state.terminals };
          if (prevTerminals) {
            delete terminals[sessionId];
            terminals[newId] = prevTerminals;
          }
          const focus = state.workflowStepFocus;
          const workflowStepFocus =
            focus?.sessionId === sessionId ? { ...focus, sessionId: newId } : focus;
          const promptHistoryBySession = { ...state.promptHistoryBySession };
          delete promptHistoryBySession[sessionId];
          if (prevPromptHistory.length > 0) {
            promptHistoryBySession[newId] = prevPromptHistory;
          }
          const wasStudyAssist = Boolean(
            state.studyReader.assistSessionIds?.includes(sessionId),
          );
          const nextStudyReader = wasStudyAssist
            ? {
                ...state.studyReader,
                assistSessionIds: (state.studyReader.assistSessionIds ?? []).map((id) =>
                  id === sessionId ? newId : id,
                ),
                activeAssistSessionId:
                  state.studyReader.activeAssistSessionId === sessionId
                    ? newId
                    : state.studyReader.activeAssistSessionId,
              }
            : state.studyReader;
          return {
            sessions,
            sessionOrder,
            activeSessionId: newId,
            studyReader: nextStudyReader,
            settingsOpen: false,
            marketOpen: false,
            dashboardOpen: false,
            kernelHubOpen: false,
            workflowOpen: false,
            capsApplied,
            workflowStepFocus,
            promptHistoryBySession,
            ...(prevPermissionMode ? { permissionModes } : {}),
            ...(prevTerminals ? { terminals } : {}),
          };
        });
        // 白名单换会话 id 后落盘（否则刷新即丢失）：删旧键、写新键
        if (caps) {
          const sessionCaps = { ...(get().settings?.sessionCaps ?? {}) };
          delete sessionCaps[sessionId];
          sessionCaps[newId] = caps;
          void get().updateSettings({ sessionCaps });
        }
        // 换核成功：同步「下一会话」草稿，避免侧栏与活动会话长期不一致
        if (!sameKernel) {
          set({ draftKernel: kernel });
        }
        // 从历史归档恢复成功：先把新会话立刻刷盘，再删旧归档，避免「删档后未落盘 → 重启丢历史」
        if (fromArchive) {
          try {
            const live = get().sessions[newId];
            if (live && sessionWorthArchiving(live)) {
              await bridge.sessionArchive(
                toArchivedSession(live, "auto", get().permissionModes[newId]),
              );
              flushMarks.set(newId, eventCounts.get(newId) ?? 0);
            }
          } catch {
            // 刷盘失败则保留旧归档，宁可列表短暂重复也不丢数据
            void get().refreshArchives();
            return true;
          }
          try {
            await bridge.sessionArchiveDelete(sessionId);
          } catch {
            // 忽略清理失败
          }
          void get().refreshArchives();
        } else {
          // 活跃会话重启：关掉主进程里的旧会话（旧内核进程不再被引用 → 防泄漏；
          // 未知 id 时主进程侧无害早退）。失败仅留痕，不影响新会话。
          try {
            await bridge.sessionClose(sessionId);
          } catch {
            // 旧进程可能已退出
          }
          try {
            await bridge.shellKill(sessionId);
          } catch {
            // 旧控制台可能无子进程
          }
        }
        // 权限模式向主进程重申：readonly/auto-accept 的主进程写闸随新 id 重建
        if (prevPermissionMode && prevPermissionMode !== "default") {
          void get().setPermissionMode(newId, prevPermissionMode);
        }
        return true;
      } catch (err) {
        pushAppNotice(set, get, "error", `重启会话失败：${errText(err)}`);
        return false;
      } finally {
        set({ creating: false });
      }
  },

  async closeSession(sessionId, opts) {
    const bridge = get().bridge;
    if (!bridge) return;
    const snapshot = get().sessions[sessionId];
    if (!snapshot) return;
    const children = Object.values(get().sessions).filter(
      (s) => s.meta.parentSessionId === sessionId && !s.closed && !s.meta.archived,
    );
    if (children.length > 0 && !opts?.force) {
      const ok =
        typeof window === "undefined" ||
        (await requestConfirm({
          message: translate(get().settings?.ui?.language ?? "zh-CN", "子代理仍在运行。关闭父会话也会结束它们。继续？"),
          danger: true,
        }));
      if (!ok) return;
    }
    // 先归档再移除：关闭即持久化，应用重启后可在「历史会话」恢复。
    // manual：用户主动关闭/归档 → 打开时保持只读，不自动恢复内核。
    // 空会话（未用过的对话 / 未跑过 Run 的工作流）没有保留价值：直接放弃。
    if (!snapshot.meta.archived && sessionWorthArchiving(snapshot)) {
      try {
        await bridge.sessionArchive(toArchivedSession(snapshot, "manual", get().permissionModes[sessionId]));
      } catch (err) {
        pushAppNotice(set, get, "warning", `会话归档失败：${errText(err)}`);
      }
    }
    set((state) => {
      const sessions = { ...state.sessions };
      delete sessions[sessionId];
      const sessionOrder = state.sessionOrder.filter((id) => id !== sessionId);
      const wasAssist = Boolean(state.studyReader.assistSessionIds?.includes(sessionId));
      const nextAssistIds = (state.studyReader.assistSessionIds ?? []).filter((id) => id !== sessionId);
      const nextActiveAssist =
        state.studyReader.activeAssistSessionId === sessionId
          ? (nextAssistIds[0] ?? null)
          : (state.studyReader.activeAssistSessionId ?? null);
      const hasStudy = Boolean(
        state.studyReader.activePath ||
          state.studyReader.paths.length > 0 ||
          state.studyReader.docId ||
          state.studyReader.identifier,
      );
      const activeSessionId =
        state.activeSessionId === sessionId
          ? wasAssist
            ? (nextAssistIds[0] ?? sessionOrder.find((id) => !nextAssistIds.includes(id)) ?? null)
            : (sessionOrder[0] ?? null)
          : state.activeSessionId;
      // 若关闭的是最后一个当前活动研读助读会话，自动回到研读主形态而非掉入常规会话
      const returnToReader =
        wasAssist && state.activeSessionId === sessionId && nextAssistIds.length === 0 && hasStudy;
      return {
        sessions,
        sessionOrder,
        activeSessionId,
        ...(returnToReader ? { studyHomeOpen: true } : {}),
        ...(wasAssist
          ? {
              studyReader: {
                ...state.studyReader,
                assistSessionIds: nextAssistIds,
                activeAssistSessionId: nextActiveAssist,
              },
            }
          : {}),
      };
    });
    try {
      if (children.length > 0) await bridge.sessionClose(sessionId, { force: true });
      else await bridge.sessionClose(sessionId);
    } catch (err) {
      // 关闭失败：回滚乐观删除，避免主进程会话从 UI 中消失
      if (!get().sessions[sessionId]) {
        set((state) => ({
          sessions: { ...state.sessions, [sessionId]: snapshot },
          sessionOrder: state.sessionOrder.includes(sessionId)
            ? state.sessionOrder
            : [sessionId, ...state.sessionOrder],
          activeSessionId: state.activeSessionId ?? sessionId,
        }));
      }
      pushAppNotice(set, get, "warning", `关闭会话失败：${errText(err)}`);
    }
    void get().refreshArchives();
  },

  async sendText(text, opts) {
    const { bridge, activeSessionId, sessions } = get();
    if (!bridge || !activeSessionId) return false;
    if (!text.trim()) return false;
    // 统一评审确认：所有 session/prompt 入口都在这里拦截（不只 Composer）。
    // 内部自动化（巡检/压缩/Skill/时间大师）显式传 skipReviewConfirm，避免弹窗打断。
    const session = sessions[activeSessionId];
    if (
      !opts?.skipReviewConfirm &&
      session &&
      isWorkflowSessionKernel(session.meta.kernel) &&
      detectReviewIntent(text).matched
    ) {
      get().openReviewTaskConfirm({ prompt: text, sessionId: activeSessionId });
      return true;
    }
    // 回合号 = user 消息序数（1 基）：与文件检查点/回滚截断对齐
    const userCount = (sessions[activeSessionId]?.items ?? []).filter((it) => it.kind === "user").length;
    const result = await bridge.sessionPrompt({
      sessionId: activeSessionId,
      blocks: [{ type: "text", text }],
      turnNo: userCount + 1,
    });
    if (!result.ok) {
      pushAppNotice(set, get, "error", result.error ?? "发送失败：会话不存在或已关闭");
      return false;
    }
    return true;
  },

  /** 带附件的多块发送：附件块在前（带路径标题），用户文本块在末位。 */
  async sendMessage(text, attachments, opts) {
    const { bridge, activeSessionId, sessions } = get();
    if (!bridge || !activeSessionId) return false;
    if (!text.trim() && (!attachments || attachments.length === 0)) return false;
    const session = sessions[activeSessionId];
    if (session && session.permissions.length > 0) {
      pushAppNotice(set, get, "warning", "等待授权完成后再发送");
      return false;
    }
    // 统一评审确认（与 sendText 同源）；带附件时保持历史行为，不拦截。
    if (
      !opts?.skipReviewConfirm &&
      session &&
      !attachments?.length &&
      isWorkflowSessionKernel(session.meta.kernel) &&
      detectReviewIntent(text).matched
    ) {
      get().openReviewTaskConfirm({ prompt: text, sessionId: activeSessionId });
      return true;
    }
    // 助读会话并发上限：最多 4 个同时运行（本会话已在运行则进主进程队列，不占新名额）
    if (
      isStudyAssistSession(get().studyReader, activeSessionId) &&
      !canStartAssistRun(get().studyReader, get().sessions, activeSessionId)
    ) {
      pushAppNotice(
        set,
        get,
        "warning",
        "助读最多同时运行 4 个会话，请等其中一个结束后再提问",
      );
      return false;
    }
    const blocks = (attachments ?? []).map((a) => ({
      type: "text" as const,
      text: `## 上下文：${a.path}\n\n${a.content}`,
    }));
    let finalText = text;
    if (finalText.trim() && isStudyAssistSession(get().studyReader, activeSessionId)) {
      const sr = get().studyReader;
      const matchedJobs = selectStudyReaderJobs(get().learningJobs, sr);
      const filePath = resolveStudyReaderFilePath(sr, matchedJobs);
      const sourceMdPath = resolveStudyReaderSourceMdPath(matchedJobs);
      const title =
        (filePath && studySourceBasename(filePath)) ||
        sr.identifier ||
        "研读文献";
      finalText = ensureStudyAssistPromptHasPath(finalText, {
        title,
        filePath,
        sourceMdPath,
        docId: sr.docId,
        identifier: sr.identifier,
      });
    }
    if (finalText.trim()) blocks.push({ type: "text" as const, text: finalText });
    if (blocks.length === 0) return false;
    const userCount = (session?.items ?? []).filter((it) => it.kind === "user").length;
    const result = await bridge.sessionPrompt({
      sessionId: activeSessionId,
      blocks,
      turnNo: userCount + 1,
      mode: opts?.mode,
    });
    if (!result.ok) {
      pushAppNotice(set, get, "error", result.error ?? "发送失败：会话不存在或已关闭");
      return false;
    }
    if (result.queued) {
      pushAppNotice(set, get, "info", "已加入队列，本轮结束后发送");
    }
    return true;
  },

  async spawnSubagent(parentSessionId, kernel) {
    const parent = get().sessions[parentSessionId];
    if (!parent) return;
    await get().createSession({
      kernel: kernel ?? parent.meta.kernel,
      cwd: parent.meta.cwd,
      parentSessionId,
      role: "subagent",
    });
  },

  async detachSubagent(sessionId) {
    const bridge = get().bridge;
    if (!bridge?.sessionDetach) return;
    const r = await bridge.sessionDetach(sessionId);
    if (!r.ok) return;
    set((state) => {
      const s = state.sessions[sessionId];
      if (!s) return state;
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: { ...s, meta: { ...s.meta, parentSessionId: undefined, role: "root" } },
        },
      };
    });
  },

  async refreshGit(sessionId) {
    const { bridge, sessions, activeSessionId } = get();
    const id = sessionId ?? activeSessionId;
    if (!bridge?.gitStatus || !id) return;
    const s = sessions[id];
    if (!s) return;
    try {
      const snap = await bridge.gitStatus({ sessionId: id });
      set((state) => ({ gitByCwd: { ...state.gitByCwd, [s.meta.cwd]: snap } }));
    } catch {
      // git 缺失不阻断会话
    }
  },

  setWorkspaceFileTab(workspaceId, tab) {
    set((state) => {
      const prev = state.workspaceUi[workspaceId] ?? emptyWorkspaceUi();
      return { workspaceUi: { ...state.workspaceUi, [workspaceId]: { ...prev, fileTab: tab } } };
    });
  },

  async setPermissionMode(sessionId, mode) {
    const { bridge } = get();
    if (!bridge) return;
    set((s) => ({ permissionModes: { ...s.permissionModes, [sessionId]: mode } }));
    try {
      await bridge.sessionPermissionMode({ sessionId, mode });
    } catch {
      // 主进程不可达时保留本地态（readonly 的主进程闸门会失效，UI 提示以本地为准）
    }
  },

  async startWorkflow(args) {
    const { bridge, activeSessionId, sessions, settings } = get();
    if (!bridge || !activeSessionId) return { ok: false, error: "无活动会话" };
    const active = sessions[activeSessionId];
    const cwd = active?.meta.cwd ?? settings?.activeProjectPath ?? "";

    let yamlForGate = args.yaml;
    if (!yamlForGate && args.workflowName && bridge.workflowFileRead && cwd) {
      const file = await bridge.workflowFileRead({ cwd, name: args.workflowName });
      if (file.ok && file.content) yamlForGate = file.content;
    }
    if (yamlForGate) {
      yamlForGate = ensureSeedlessLaunchYaml(yamlForGate);
      const name = args.workflowName ?? workflowMetaName(yamlForGate) ?? "inline";
      const ready = await get().assertWorkflowLaunchReady(yamlForGate, {
        workflowName: name,
        cwd: cwd || ".",
        params: args.params,
        resumeMode: args.yaml ? "inline" : "armed",
        yaml: yamlForGate,
        sessionId: activeSessionId,
      });
      if (!ready) return { ok: false, error: "工作流校验未通过" };
    }

    const userPrompt = resolveWorkflowUserPrompt(undefined, args.params);
    if (userPrompt) {
      get().handleEvent(activeSessionId, { type: "user.message", text: userPrompt });
    }
    const result = await bridge.sessionWorkflowStart({
      sessionId: activeSessionId,
      ...args,
      ...(yamlForGate ? { yaml: yamlForGate } : {}),
    });
    if (!result.ok) {
      pushAppNotice(set, get, "warning", result.error ?? "工作流启动失败");
    } else if (result.runId && args.params) {
      set((state) => ({
        sessions: attachWorkflowLaunchParams(state.sessions, activeSessionId, result.runId, args.params),
      }));
    }
    return result;
  },

  async startArmedWorkflow(args) {
    const { bridge, activeSessionId, sessions, sessionOrder, kernels } = get();
    if (!bridge) return { ok: false, error: "桥接未就绪" };
    const active = activeSessionId ? sessions[activeSessionId] : undefined;
    const cwd = args.cwd ?? active?.meta.cwd;
    if (!cwd) return { ok: false, error: "缺少项目目录" };

    // 正文来源：显式 yaml（全局库/内存）优先，否则按名读项目库
    const inlineYaml = typeof args.yaml === "string" && args.yaml.trim() ? args.yaml : undefined;
    let content = inlineYaml;
    if (!content && bridge.workflowFileRead) {
      const file = await bridge.workflowFileRead({ cwd, name: args.workflowName });
      if (file.ok && file.content) content = file.content;
    }
    // 无种子：启动前写齐 knobs 并强制启用监督者（与 designAndRun 对齐）
    if (content) content = ensureSeedlessLaunchYaml(content);
    // 本机步骤模型固定：只注入内存 YAML，保证预检/启动与 PWF 显示一致。
    if (content && bridge.workflowStepPinsGet) {
      try {
        const pins = await bridge.workflowStepPinsGet({
          uid: readWorkflowUid(content),
          name: args.workflowName,
          scope: args.scope ?? "project",
        });
        if (pins?.ok && Object.keys(pins.pins ?? {}).length > 0) {
          const pruned = pruneStepPinsForYaml(content, pins.pins);
          const applied = applyStepModelPinsToYaml(content, pruned);
          if (applied.applied.length > 0) content = applied.yaml;
        }
      } catch {
        /* pin 读取失败不阻断启动（fail-open 仅限展示层覆盖） */
      }
    }
    // 统一问题/附件闸门：库面板、executor 武装等无 prompt 时拦截（设计器已自收集则带 prompt 或 skip）
    if (content && !args.skipProblemGate) {
      const gate = workflowLaunchInputGate(content, {
        prompt: args.prompt,
        params: args.params,
      });
      if (gate.blocked) {
        set({
          workflowProblemPrompt: {
            workflowName: args.workflowName,
            cwd,
            yaml: content,
            params: args.params,
            resume: args.resume,
            needsProblem: gate.needsProblem,
            slots: gate.slots,
            ...(args.headless ? { headless: true } : {}),
          },
        });
        return { ok: false, needsInput: true, error: "需要输入运行问题" };
      }
    }
    if (content) {
      const ready = await get().assertWorkflowLaunchReady(content, {
        workflowName: args.workflowName,
        cwd,
        prompt: args.prompt,
        params: args.params,
        resumeMode: "armed",
        yaml: content,
      });
      if (!ready) return { ok: false, error: "工作流校验未通过" };
    }

    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    const params: Record<string, unknown> = { ...(args.params ?? {}) };
    if (prompt) {
      // 模板常用 $PROMPT / $PROBLEM / $QUESTION，启动时统一注入别名
      if (params.prompt === undefined) params.prompt = prompt;
      if (params.problem === undefined) params.problem = prompt;
      if (params.QUESTION === undefined) params.QUESTION = prompt;
      if (params.question === undefined) params.question = prompt;
      if (params.PROMPT === undefined) params.PROMPT = prompt;
      if (params.PROBLEM === undefined) params.PROBLEM = prompt;
    }

    const isWf = (k: string) => k === "workflow";
    let targetId = activeSessionId && active && isWf(active.meta.kernel) && !active.closed
      ? activeSessionId
      : undefined;

    if (!targetId) {
      // 同 cwd 下复用未关闭的 workflow 会话（优先真核）
      for (const id of sessionOrder) {
        const s = sessions[id];
        if (!s || s.closed || s.meta.archived) continue;
        if (workspaceProjectPath(s.meta) !== cwd || !isWf(s.meta.kernel)) continue;
        targetId = id;
        if (s.meta.kernel === "workflow") break;
      }
    }

    // 无头：已有活动会话时保留焦点；无活动会话时仍激活目标（否则欢迎页无法进入会话）
    const preserveActive = Boolean(args.headless) && Boolean(get().activeSessionId);

    if (!targetId) {
      if (!kernels.some((k) => k.kernel === "workflow" && k.available)) {
        return { ok: false, error: "工作流内核不可用（请在设置中启用 Workflow）" };
      }
      const kernel = "workflow" as const;
      if (get().creating) return { ok: false, error: "正在创建会话，请稍后" };
      set({ creating: true });
      try {
        const created = await bridge.sessionCreate({
          kernel,
          cwd,
          title: `${translate(get().settings?.ui?.language ?? "zh-CN", "工作流")} · ${cwd.split(/[\\/]/).pop() || cwd}`,
        });
        targetId = created.sessionId;
        const meta: SessionMeta = {
          sessionId: created.sessionId,
          kernel,
          cwd,
          title: `${translate(get().settings?.ui?.language ?? "zh-CN", "工作流")} · ${cwd.split(/[\\/]/).pop() || cwd}`,
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
          running: true,
          kernelSessionId: created.kernelSessionId,
        };
        set((state) => {
          const existing = state.sessions[created.sessionId];
          const merged: SessionState = existing
            ? { ...existing, meta: { ...existing.meta, ...meta } }
            : { ...emptySession(created.sessionId), meta };
          return {
            sessions: { ...state.sessions, [created.sessionId]: merged },
            sessionOrder: state.sessionOrder.includes(created.sessionId)
              ? state.sessionOrder
              : [created.sessionId, ...state.sessionOrder],
            ...(preserveActive
              ? {}
              : {
                  activeSessionId: created.sessionId,
                  settingsOpen: false,
                  marketOpen: false,
                  dashboardOpen: false,
                  kernelHubOpen: false,
                  workflowOpen: false,
                }),
          };
        });
      } catch (err) {
        pushAppNotice(set, get, "error", `创建工作流会话失败：${errText(err)}`);
        return { ok: false, error: errText(err) };
      } finally {
        set({ creating: false });
      }
    } else if (!preserveActive) {
      // 工作流 Run 落在常规输出区（ChatView）；工作室仅显式导航进入
      set({
        activeSessionId: targetId,
        settingsOpen: false,
        marketOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        workflowOpen: false,
      });
    }

    const userPrompt = resolveWorkflowUserPrompt(prompt, params);
    if (userPrompt && targetId) {
      get().handleEvent(targetId, { type: "user.message", text: userPrompt });
    }

    try {
      const result = await bridge.sessionWorkflowStart({
        sessionId: targetId!,
        // 有正文（含启动前 seedless 对齐）则内联；否则按名寻址
        ...(content ? { yaml: content } : { workflowName: args.workflowName }),
        params: Object.keys(params).length > 0 ? params : undefined,
        ...(args.resume ? { resume: args.resume } : {}),
      });
      if (!result.ok) {
        pushAppNotice(set, get, "warning", result.error ?? "工作流启动失败");
        return { ok: false, error: result.error, sessionId: targetId };
      }
      if (result.runId && Object.keys(params).length > 0) {
        set((state) => ({
          sessions: attachWorkflowLaunchParams(state.sessions, targetId!, result.runId, params),
        }));
      }
      if (preserveActive) {
        const name = args.workflowName || result.runId || "workflow";
        // 文案先译再传入，避免 pushAppNotice 字面量扫描把「已在后台启动：」登记为通知前缀
        const bgMsg = translate(
          get().settings?.ui?.language ?? "zh-CN",
          "已在后台启动：{0}",
        ).replace("{0}", String(name));
        pushAppNotice(set, get, "info", bgMsg);
      }
      return { ok: true, runId: result.runId, sessionId: targetId };
    } catch (err) {
      const error = errText(err);
      pushAppNotice(set, get, "warning", `工作流启动失败：${error}`);
      return { ok: false, error, sessionId: targetId };
    }
  },

  async startArmedGlobalWorkflow(args) {
    const { bridge } = get();
    if (!bridge?.workflowGlobalRead) return { ok: false, error: "桥接未就绪" };
    let content: string;
    try {
      const r = await bridge.workflowGlobalRead({ name: args.name });
      if (!r.ok || typeof r.content !== "string") {
        return { ok: false, error: r.error ?? "全局工作流不存在" };
      }
      content = r.content;
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
    // 复用同一条启动/校验/建会话链路，仅把正文换成全局库内容内联传入
    return get().startArmedWorkflow({
      workflowName: args.name,
      yaml: content,
      ...(args.params ? { params: args.params } : {}),
      ...(args.prompt ? { prompt: args.prompt } : {}),
      ...(args.cwd ? { cwd: args.cwd } : {}),
      ...(args.skipProblemGate ? { skipProblemGate: true } : {}),
      ...(args.headless ? { headless: true } : {}),
      scope: "global",
    });
  },

  async designAndRunWorkflow(args) {
    const { bridge, activeSessionId, sessions, sessionOrder, kernels } = get();
    if (!bridge?.workflowDesign) return { ok: false, error: "当前版本不支持工作流设计" };
    const prompt = args.prompt.trim();
    if (!prompt) return { ok: false, error: "请输入任务描述" };
    const active = activeSessionId ? sessions[activeSessionId] : undefined;
    const cwd = args.cwd ?? active?.meta.cwd;
    if (!cwd) return { ok: false, error: "缺少项目目录" };

    pushAppNotice(set, get, "info", "正在根据任务生成工作流…");
    let designed;
    try {
      designed = await bridge.workflowDesign({ prompt, mode: "create" });
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
    if (!designed.ok || !designed.yaml) {
      pushAppNotice(set, get, "warning", designed.error ?? "工作流生成失败");
      return { ok: false, error: designed.error ?? "工作流生成失败" };
    }

    let yaml = designed.yaml;
    const enableSupervisor = args.enableSupervisor !== false;
    const existing = readSupervisorConfig(yaml);
    let stepsEmpty: boolean;
    try {
      const doc = YAML.parse(yaml) as { spec?: { steps?: unknown } } | null;
      const steps = doc?.spec?.steps;
      stepsEmpty = Array.isArray(steps) && steps.length === 0;
    } catch {
      stepsEmpty = false;
    }
    // 空 steps / 已标 seedless：走无种子动态图（自动启用监督者 + YAML knobs）
    if (stepsEmpty || existing.seedless) {
      yaml = ensureSeedlessLaunchYaml(
        writeSupervisorConfig(yaml, {
          ...existing,
          seedless: true,
          requireApproval: false,
        }),
      );
    } else if (enableSupervisor) {
      const declared =
        /vas-supervisor\s*:/.test(yaml) || /supervisor\s*:/.test(yaml);
      if (!declared) {
        // 未声明：注入监督者，默认免审全自动闭环
        yaml = writeSupervisorConfig(yaml, {
          ...existing,
          enabled: true,
          capability: existing.capability || "analysis",
          ref: existing.ref || "",
          requireApproval: false,
        });
      } else if (existing.enabled && !/requireApproval\s*:/.test(yaml) && !/require_approval\s*:/.test(yaml)) {
        // 已启用但未写审批字段：补默认免审（保留 capability/ref）
        yaml = writeSupervisorConfig(yaml, { ...existing, requireApproval: false });
      }
    }

    const params: Record<string, unknown> = { prompt, problem: prompt };
    const isWf = (k: string) => k === "workflow";
    let targetId = activeSessionId && active && isWf(active.meta.kernel) && !active.closed
      ? activeSessionId
      : undefined;
    if (!targetId) {
      for (const id of sessionOrder) {
        const s = sessions[id];
        if (!s || s.closed || s.meta.archived) continue;
        if (workspaceProjectPath(s.meta) !== cwd || !isWf(s.meta.kernel)) continue;
        targetId = id;
        if (s.meta.kernel === "workflow") break;
      }
    }
    if (!targetId) {
      if (!kernels.some((k) => k.kernel === "workflow" && k.available)) {
        return { ok: false, error: "工作流内核不可用（请在设置中启用 Workflow）" };
      }
      const kernel = "workflow" as const;
      if (get().creating) return { ok: false, error: "正在创建会话，请稍后" };
      set({ creating: true });
      try {
        const created = await bridge.sessionCreate({
          kernel,
          cwd,
          title: `${translate(get().settings?.ui?.language ?? "zh-CN", "工作流")} · ${cwd.split(/[\\/]/).pop() || cwd}`,
        });
        targetId = created.sessionId;
        const meta: SessionMeta = {
          sessionId: created.sessionId,
          kernel,
          cwd: created.cwd ?? cwd,
          title: `${translate(get().settings?.ui?.language ?? "zh-CN", "工作流")} · ${cwd.split(/[\\/]/).pop() || cwd}`,
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
          running: true,
          kernelSessionId: created.kernelSessionId,
          workspaceId: created.workspaceId,
          ...(created.workspace ? { workspace: created.workspace } : {}),
        };
        set((state) => {
          const existing = state.sessions[created.sessionId];
          const merged: SessionState = existing
            ? { ...existing, meta: { ...existing.meta, ...meta } }
            : { ...emptySession(created.sessionId), meta };
          return {
            sessions: { ...state.sessions, [created.sessionId]: merged },
            sessionOrder: state.sessionOrder.includes(created.sessionId)
              ? state.sessionOrder
              : [created.sessionId, ...state.sessionOrder],
            activeSessionId: created.sessionId,
            settingsOpen: false,
            marketOpen: false,
            dashboardOpen: false,
            kernelHubOpen: false,
            workflowOpen: false,
          };
        });
      } catch (err) {
        pushAppNotice(set, get, "error", `创建工作流会话失败：${errText(err)}`);
        return { ok: false, error: errText(err) };
      } finally {
        set({ creating: false });
      }
    } else {
      set({
        activeSessionId: targetId,
        settingsOpen: false,
        marketOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        workflowOpen: false,
      });
    }

    const designedName = workflowMetaName(yaml) ?? "designed";
    const ready = await get().assertWorkflowLaunchReady(yaml, {
      workflowName: designedName,
      cwd,
      prompt,
      params,
      resumeMode: "inline",
      yaml,
      sessionId: targetId,
    });
    if (!ready) return { ok: false, error: "工作流校验未通过", sessionId: targetId };

    get().handleEvent(targetId!, { type: "user.message", text: prompt });

    try {
      const result = await bridge.sessionWorkflowStart({
        sessionId: targetId!,
        yaml,
        params,
      });
      if (!result.ok) {
        pushAppNotice(set, get, "warning", result.error ?? "工作流启动失败");
        return { ok: false, error: result.error, sessionId: targetId };
      }
      if (result.runId) {
        set((state) => ({
          sessions: attachWorkflowLaunchParams(state.sessions, targetId!, result.runId, params),
        }));
      }
      pushAppNotice(set, get, "info", "已根据任务生成并启动工作流");
      return { ok: true, runId: result.runId, sessionId: targetId };
    } catch (err) {
      const error = errText(err);
      pushAppNotice(set, get, "warning", `工作流启动失败：${error}`);
      return { ok: false, error, sessionId: targetId };
    }
  },

  async runWorkflowFollowUp(sessionId, runId, question) {
    const { bridge, sessions, sessionOrder, kernels } = get();
    if (!bridge?.sessionWorkflowStart) return { ok: false, error: "当前版本不支持工作流" };
    const shortQ = question.trim();
    if (!shortQ) return { ok: false, error: "跟进问题为空" };
    const source = sessions[sessionId];
    const run = source?.workflow.runs[runId];
    if (!source || !run) return { ok: false, error: "运行不存在" };
    const cwd = source.meta.cwd;
    if (!cwd) return { ok: false, error: "缺少项目目录" };

    const delivery = buildWorkflowDelivery({
      order: run.order,
      steps: run.steps,
      workflowName: run.workflowName,
    });
    const problem = resolveWorkflowUserPrompt(undefined, run.params);
    const capability = inferWorkflowFollowUpCapability({
      workflowName: run.workflowName,
      order: run.order,
      steps: run.steps,
      deliveryStepId: delivery?.stepId,
    });
    const fullPrompt = composeWorkflowFollowUpPrompt({
      question: shortQ,
      reportPath: run.reportPath,
      delivery,
      workflowName: run.workflowName,
      problem,
    });
    const yaml = buildWorkflowFollowUpYaml(capability);

    const isWf = (k: string) => k === "workflow";
    let targetId =
      source && isWf(source.meta.kernel) && !source.closed && !source.meta.archived
        ? sessionId
        : undefined;
    if (!targetId) {
      for (const id of sessionOrder) {
        const s = sessions[id];
        if (!s || s.closed || s.meta.archived) continue;
        if (workspaceProjectPath(s.meta) !== cwd || !isWf(s.meta.kernel)) continue;
        targetId = id;
        if (s.meta.kernel === "workflow") break;
      }
    }
    if (!targetId) {
      if (!kernels.some((k) => k.kernel === "workflow" && k.available)) {
        return { ok: false, error: "工作流内核不可用（请在设置中启用 Workflow）" };
      }
      const kernel = "workflow" as const;
      if (get().creating) return { ok: false, error: "正在创建会话，请稍后" };
      set({ creating: true });
      try {
        const created = await bridge.sessionCreate({
          kernel,
          cwd,
          title: `${translate(get().settings?.ui?.language ?? "zh-CN", "工作流")} · ${cwd.split(/[\\/]/).pop() || cwd}`,
        });
        targetId = created.sessionId;
        const meta: SessionMeta = {
          sessionId: created.sessionId,
          kernel,
          cwd: created.cwd ?? cwd,
          title: `${translate(get().settings?.ui?.language ?? "zh-CN", "工作流")} · ${cwd.split(/[\\/]/).pop() || cwd}`,
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
          running: true,
          kernelSessionId: created.kernelSessionId,
          workspaceId: created.workspaceId,
          ...(created.workspace ? { workspace: created.workspace } : {}),
        };
        set((state) => {
          const existing = state.sessions[created.sessionId];
          const merged: SessionState = existing
            ? { ...existing, meta: { ...existing.meta, ...meta } }
            : { ...emptySession(created.sessionId), meta };
          return {
            sessions: { ...state.sessions, [created.sessionId]: merged },
            sessionOrder: state.sessionOrder.includes(created.sessionId)
              ? state.sessionOrder
              : [created.sessionId, ...state.sessionOrder],
            activeSessionId: created.sessionId,
            settingsOpen: false,
            marketOpen: false,
            dashboardOpen: false,
            kernelHubOpen: false,
            workflowOpen: false,
          };
        });
      } catch (err) {
        pushAppNotice(set, get, "error", `创建工作流会话失败：${errText(err)}`);
        return { ok: false, error: errText(err) };
      } finally {
        set({ creating: false });
      }
    } else {
      set({
        activeSessionId: targetId,
        settingsOpen: false,
        marketOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        workflowOpen: false,
      });
    }

    const params: Record<string, unknown> = {
      prompt: fullPrompt,
      problem: fullPrompt,
      QUESTION: fullPrompt,
      question: fullPrompt,
      PROMPT: fullPrompt,
      PROBLEM: fullPrompt,
    };
    const followName = workflowMetaName(yaml) ?? `follow-up-${capability}`;
    const ready = await get().assertWorkflowLaunchReady(yaml, {
      workflowName: followName,
      cwd,
      params,
      resumeMode: "inline",
      yaml,
      sessionId: targetId,
    });
    if (!ready) return { ok: false, error: "工作流校验未通过", sessionId: targetId, capability };

    get().handleEvent(targetId!, { type: "user.message", text: shortQ });

    try {
      const result = await bridge.sessionWorkflowStart({
        sessionId: targetId!,
        yaml,
        params,
      });
      if (!result.ok) {
        pushAppNotice(set, get, "warning", result.error ?? "跟进工作流启动失败");
        return { ok: false, error: result.error, sessionId: targetId, capability };
      }
      if (result.runId) {
        set((state) => ({
          sessions: attachWorkflowLaunchParams(state.sessions, targetId!, result.runId, params),
        }));
      }
      pushAppNotice(
        set,
        get,
        "info",
        translate(get().settings?.ui?.language ?? "zh-CN", "已按能力「{0}」绑定启动跟进作答").replace(
          "{0}",
          capability,
        ),
      );
      return { ok: true, runId: result.runId, sessionId: targetId, capability };
    } catch (err) {
      const error = errText(err);
      pushAppNotice(set, get, "warning", `跟进工作流启动失败：${error}`);
      return { ok: false, error, sessionId: targetId, capability };
    }
  },

  async abortWorkflow(sessionId, runId) {
    const session = get().sessions[sessionId];
    // 归档/已关闭会话无活动内核：本地收尾，避免「该内核不支持工作流中止」
    if (session?.meta.archived || session?.closed) {
      set((s) => {
        const sess = s.sessions[sessionId];
        const run = sess?.workflow.runs[runId];
        if (!sess || !run) return {};
        const next = finalizeStaleWorkflowRun({ ...run, status: "cancelled" });
        return {
          sessions: {
            ...s.sessions,
            [sessionId]: {
              ...sess,
              workflow: {
                ...sess.workflow,
                runs: { ...sess.workflow.runs, [runId]: { ...next, status: "cancelled" } },
              },
            },
          },
        };
      });
      return { ok: true };
    }
    const { bridge } = get();
    if (!bridge?.sessionWorkflowAbort) return { ok: false, error: "当前版本不支持中止" };
    try {
      const result = await bridge.sessionWorkflowAbort({ sessionId, runId });
      if (!result.ok) {
        pushAppNotice(set, get, "warning", result.error ?? "工作流中止失败");
      }
      return result;
    } catch (err) {
      const error = String((err as Error)?.message ?? err);
      pushAppNotice(set, get, "warning", `工作流中止失败：${error}`);
      return { ok: false, error };
    }
  },

  async maybeExportWorkflowReport(sessionId, runId) {
    const { bridge } = get();
    if (!bridge?.notesWrite) return;
    const session = get().sessions[sessionId];
    const run = session?.workflow.runs[runId];
    if (!session || !run || run.reportPath) return;
    if (
      !shouldExportWorkflowAnalysisReport({
        workflowName: run.workflowName,
        order: run.order,
        steps: run.steps,
        status: run.status,
      })
    ) {
      return;
    }
    const delivery = buildWorkflowDelivery({
      order: run.order,
      steps: run.steps,
      workflowName: run.workflowName,
    });
    if (!delivery) return;
    const noteName = workflowAnalysisReportNoteName(run.workflowName, run.runId);
    const md = formatWorkflowDeliveryMarkdown({
      workflowName: run.workflowName,
      runId: run.runId,
      problem: resolveWorkflowUserPrompt(undefined, run.params),
      delivery,
      status: run.status,
    });
    try {
      const result = await bridge.notesWrite({
        sessionId,
        name: noteName,
        content: md,
        cwd: session.meta.cwd || undefined,
      });
      if (!result.ok) return;
      const reportPath = `.vca/notes/${noteName}`;
      set((s) => {
        const sess = s.sessions[sessionId];
        const cur = sess?.workflow.runs[runId];
        if (!sess || !cur || cur.reportPath) return {};
        return {
          sessions: {
            ...s.sessions,
            [sessionId]: {
              ...sess,
              workflow: {
                ...sess.workflow,
                runs: { ...sess.workflow.runs, [runId]: { ...cur, reportPath } },
              },
            },
          },
        };
      });
    } catch {
      /* 落盘失败不阻断 Run 展示 */
    }
  },

  /** 多内核并行对照 A/B——同 prompt 双内核同时执行 */
  async runAbComparison(prompt, kernelA, kernelB) {
    const { bridge, settings } = get();
    if (!bridge) return;
    const cwd = settings?.recentProjects[0]?.path;
    if (!cwd) {
      pushAppNotice(set, get, "warning", "A/B 对照需要项目目录");
      return;
    }
    if (get().creating) return;
    set({ creating: true });
    try {
      // 创建 A 会话
      const a = await bridge.sessionCreate({ kernel: kernelA, cwd, title: `A/B · A ${kernelA}` });
      const aMeta: SessionMeta = {
        sessionId: a.sessionId,
        kernel: kernelA,
        cwd: a.cwd ?? cwd,
        title: `A/B · A ${kernelA}`,
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
        running: true,
        kernelSessionId: a.kernelSessionId,
        ...(a.workspace ? { workspace: a.workspace } : {}),
      };
      // 创建 B 会话
      const b = await bridge.sessionCreate({ kernel: kernelB, cwd, title: `A/B · B ${kernelB}` });
      const bMeta: SessionMeta = {
        sessionId: b.sessionId,
        kernel: kernelB,
        cwd: b.cwd ?? cwd,
        title: `A/B · B ${kernelB}`,
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
        running: true,
        kernelSessionId: b.kernelSessionId,
        ...(b.workspace ? { workspace: b.workspace } : {}),
      };
      set((state) => ({
        sessions: {
          ...state.sessions,
          [a.sessionId]: { ...emptySession(a.sessionId), meta: aMeta },
          [b.sessionId]: { ...emptySession(b.sessionId), meta: bMeta },
        },
        sessionOrder: [b.sessionId, a.sessionId, ...state.sessionOrder],
        activeSessionId: a.sessionId,
        abComparison: { prompt, aSessionId: a.sessionId, bSessionId: b.sessionId, startedAt: Date.now() },
        abViewOpen: true,
      }));
      // 同时发送 prompt。
      // 显式跳过 review 确认：A/B 对照是用户已选定双内核的对比实验，
      // 无单一评审目标；两次弹窗会打断并让两路结果不可比。
      const blocks = [{ type: "text" as const, text: prompt }];
      void bridge.sessionPrompt({ sessionId: a.sessionId, blocks, turnNo: 1 });
      void bridge.sessionPrompt({ sessionId: b.sessionId, blocks, turnNo: 1 });
    } catch (err) {
      pushAppNotice(set, get, "error", `A/B 对照创建失败：${errText(err)}`);
    } finally {
      set({ creating: false });
    }
  },

  toggleAbView() {
    set((s) => ({ abViewOpen: !s.abViewOpen }));
  },

  /** compact——向内核发送压缩请求（分段摘要降级） */
  async compactContext() {
    const { bridge, activeSessionId } = get();
    if (!bridge || !activeSessionId) return;
    const s = get().sessions[activeSessionId];
    if (!s || s.busy) return;
    const prompt =
      "请把以上对话历史压缩为一份简洁的执行摘要（保留：已完成的关键事实、未完成的任务、" +
      "重要决策与理由、涉及的文件路径、下一步建议），以便继续工作。不要新增信息，只做忠实压缩。" +
      "压缩完成后以「## 已压缩上下文」开头输出。";
    await get().sendMessage(prompt, undefined, { skipReviewConfirm: true });
    pushAppNotice(set, get, "info", "已发送压缩请求（内核将输出执行摘要）");
  },

  /** AI 管家常驻巡检（定时触发 runStewardScan） */
  startStewardTimer() {
    const interval = 10 * 60 * 1000; // 10 分钟
    const timer = setInterval(() => {
      void get().autoStewardScan();
    }, interval);
    (get() as unknown as { _stewardTimer: ReturnType<typeof setInterval> })._stewardTimer = timer;
  },

  stopStewardTimer() {
    const timer = (get() as unknown as { _stewardTimer?: ReturnType<typeof setInterval> })._stewardTimer;
    if (timer) {
      clearInterval(timer);
      (get() as unknown as { _stewardTimer?: ReturnType<typeof setInterval> })._stewardTimer = undefined;
    }
  },

  async autoStewardScan() {
    const { sessions, systemMetrics, projectIssues, bridge } = get();
    if (!bridge) return;
    // 有 busy 会话时跳过本轮（不打扰正在进行的工作）
    const anyBusy = Object.values(sessions).some((s) => s.busy);
    if (anyBusy) return;

    const cwd = Object.values(sessions)[0]?.meta.cwd ?? get().settings?.recentProjects[0]?.path;
    if (!cwd) return;

    const surfaces = await fetchControlPlaneSurfaces(bridge);
    const prompt = buildStewardPrompt({
      sessions: Object.values(sessions),
      issues: projectIssues,
      metrics: systemMetrics,
      projectDir: cwd,
      surfaces,
    });

    // 在当前会话中发送巡检（不新建，避免刷屏）；无会话则新建
    const targetId = get().activeSessionId;
    if (targetId && get().sessions[targetId] && !get().sessions[targetId].closed) {
      await get().sendText(`[定时巡检]\n${prompt}`, { skipReviewConfirm: true });
    } else {
      await get().createSession({
        kernel: resolveFallbackKernel({
          kernels: get().kernels,
          settingsDefault: get().settings?.defaultKernel,
        }),
        cwd,
      });
      if (get().activeSessionId) await get().sendText(prompt, { skipReviewConfirm: true });
    }

    // 记录巡检历史（取当前时间；AI 回复内容需等 turn 完成后从 items 取）
    const entry = {
      ts: Date.now(),
      summary: `巡检 ${Object.keys(sessions).length} 会话 · ${projectIssues?.issues.filter((i) => i.status !== "closed").length ?? 0} 任务未关闭`,
      sessionId: targetId ?? get().activeSessionId ?? "",
    };
    set((s) => ({ stewardHistory: [...s.stewardHistory.slice(-19), entry] }));

    // 结论自动写入 .vca/notes/steward/
    const noteName = `steward-${new Date().toISOString().slice(0, 16).replace("T", "-").replace(":", "")}.md`;
    const noteContent = `# AI 健康检查 · ${new Date().toLocaleString()}\n\n${entry.summary}\n\n---\n\n${prompt}\n`;
    try {
      await bridge.notesWrite({ sessionId: entry.sessionId || targetId || "", name: noteName, content: noteContent });
    } catch {
      // notes 写入失败不阻断巡检
    }
  },

  async cancelActive() {
    const { bridge, activeSessionId } = get();
    if (!bridge || !activeSessionId) return;
    const result = await bridge.sessionCancel(activeSessionId);
    if (!result.ok) {
      pushAppNotice(set, get, "warning", "会话不存在或已关闭，无法取消");
    }
  },

  async stopAllLiveWork() {
    const { bridge, sessions } = get();
    if (!bridge) return;
    const tasks: Promise<unknown>[] = [];
    for (const s of Object.values(sessions)) {
      if (s.closed || s.meta.archived) continue;
      if (s.busy || s.turnActive) {
        tasks.push(
          Promise.resolve(bridge.sessionCancel(s.meta.sessionId)).catch(() => ({ ok: false as const })),
        );
      }
      for (const run of Object.values(s.workflow.runs)) {
        if (!LIVE_RUN_STATUSES.has(run.status)) continue;
        tasks.push(get().abortWorkflow(s.meta.sessionId, run.runId));
      }
    }
    await Promise.all(tasks);
  },

  async handleAppQuitRequest() {
    // 已在确认流程中：忽略重复请求（等用户点确认/取消）
    if (get().quitConfirm || get().quitConfirmBusy) return;
    const labels = collectLiveWorkLabels(get().sessions);
    if (labels.length > 0) {
      set({ quitConfirm: { labels }, quitConfirmBusy: false });
      return;
    }
    // 无 live work：刷盘后必应答。flush 挂起时 1.5s 仍 proceed，避免主进程干等。
    try {
      await Promise.race([
        get().flushArchives(),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    } finally {
      void get().bridge?.appQuitDecision?.({ proceed: true });
    }
  },

  cancelQuitConfirm() {
    if (get().quitConfirmBusy) return;
    set({ quitConfirm: null, quitConfirmBusy: false });
    void get().bridge?.appQuitDecision?.({ proceed: false });
  },

  async confirmQuitAndExit() {
    if (get().quitConfirmBusy) return;
    set({ quitConfirmBusy: true });
    try {
      await get().stopAllLiveWork();
      await get().flushArchives();
    } finally {
      set({ quitConfirm: null, quitConfirmBusy: false });
      void get().bridge?.appQuitDecision?.({ proceed: true });
    }
  },

  async respondPermission(sessionId, requestId, optionId) {
    const { bridge } = get();
    if (!bridge) return;
    // 乐观出队：内核应答后不回发 resolved 事件，不清理则队列残留
    //（权限弹窗 FIFO 与自动应答共用本路径；重复 resolved 幂等）
    get().handleEvent(sessionId, { type: "permission.resolved", id: requestId, optionId });
    set({ permissionDetailOpen: false });
    await bridge.sessionPermissionRespond({ sessionId, requestId, optionId });
  },

  pushAutoAllowed(sessionId, request) {
    // 环形缓冲：只留最近 AUTO_ALLOWED_MAX 条，避免长会话无限增长
    set((state) => {
      const cur = state.sessions[sessionId];
      if (!cur) return state;
      const next = [...cur.autoAllowed, request];
      if (next.length > AUTO_ALLOWED_MAX) next.splice(0, next.length - AUTO_ALLOWED_MAX);
      return { sessions: { ...state.sessions, [sessionId]: { ...cur, autoAllowed: next } } };
    });
  },

  async resolveGate(sessionId, gateId, decision) {
    const { bridge } = get();
    if (!bridge) return;
    const gate = get().sessions[sessionId]?.workflow.gates.find((g) => g.id === gateId);
    // 乐观移除：内核收到 resolve_gate 后会回发 gate.resolved（按 id 幂等移除）
    get().handleEvent(sessionId, { type: "workflow.gate.resolved", gateId, decision });
    const result = await bridge.sessionResolveGate({
      sessionId,
      runId: gate?.runId ?? "",
      gateId,
      decision,
      token: gate?.token,
    });
    if (!result.ok) {
      // 回滚队列：重新入队让弹窗再次出现（runId 保持，内核侧 gate 仍在等待）
      if (gate) get().handleEvent(sessionId, { type: "workflow.gate.requested", request: gate });
      pushAppNotice(set, get, "warning", `审批结果发送失败：${result.error ?? "内核不可达"}`);
    }
  },

  async refreshCheckpoints(sessionId) {
    const { bridge } = get();
    if (!bridge) return;
    try {
      const { turns } = await bridge.sessionCheckpoints(sessionId);
      set((state) => {
        const s = state.sessions[sessionId];
        if (!s) return state; // 会话已关闭/归档只读：丢弃
        return { sessions: { ...state.sessions, [sessionId]: { ...s, checkpoints: turns } } };
      });
    } catch {
      // 主进程无该会话（归档视图等）：静默
    }
  },

  async refreshAudit() {
    const { bridge } = get();
    if (!bridge) return;
    try {
      const { entries } = await bridge.auditRecent(200);
      set({ auditEntries: entries });
    } catch {
      // 审计不可用时保持现有列表
    }
  },

  async rewindTo(sessionId, turnNo) {
    const { bridge } = get();
    if (!bridge) return;
    const snapshot = get().sessions[sessionId];
    if (!snapshot) return;
    if (snapshot.busy) {
      pushAppNotice(set, get, "warning", "正在回复，无法回滚：请稍候完成或先停止");
      return;
    }
    const res = await bridge.sessionRewind({ sessionId, turnNo });
    if (!res.ok) {
      pushAppNotice(set, get, "warning", `回滚失败：${res.error ?? "无法回滚"}`);
      return;
    }
    // 截断本地转写：第 turnNo 条 user 消息（1 基）起全部移除，并丢弃该回合及之后的检查点
    set((state) => {
      const s = state.sessions[sessionId];
      if (!s) return state;
      const cutAt = truncateIndexAtTurn(s.items, turnNo);
      if (cutAt < 0) return state;
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: {
            ...s,
            items: s.items.slice(0, cutAt),
            plan: [],
            checkpoints: s.checkpoints.filter((c) => c.turnNo < turnNo),
          },
        },
      };
    });
    await get().restartSession(sessionId, { fresh: true });
    // 回滚后内核上下文是**全新的**，必须讲明。
    // restartSession({fresh:true}) 不带 resumeKernelSession → 内核侧从零开始，
    // 之前保留的 N-1 个回合对模型而言完全不存在。用户在界面上只看到转写被截断，
    // 若不告知，会以为「模型还记得前面的对话」而据此给出错误的后续指令 ——
    // 这是比回滚本身更隐蔽的坑。Claude Code 的 /rewind 会把对话一并退回内核，
    // 我们做不到（内核协议无「回退到历史点」的能力），因此只能如实说明。
    pushAppNotice(
      set,
      get,
      "info",
      "内核上下文已重置：回滚需要全新内核会话，模型不再记得本次回滚之前的任何对话。继续前请把必要背景重新说明一遍。",
    );
    // 把退回的计划明确告诉用户，而不是让它静默消失。
    // 只报「N 份」等于让用户事后翻历史猜；这里给出可展开的内容。
    const dropped = res.plansDropped ?? [];
    if (dropped.length > 0) {
      for (const p of dropped) {
        const head = p.excerpt.length > 120 ? `${p.excerpt.slice(0, 120)}…` : p.excerpt;
        pushAppNotice(
          set,
          get,
          "info",
          `已退回第 ${p.turnNo} 回合的计划：${head}${p.chars > p.excerpt.length ? `（原 ${p.chars} 字，已截断）` : ""}`,
        );
      }
    }
  },

  async setModel(modelId) {
    const { bridge, activeSessionId } = get();
    if (!bridge || !activeSessionId) return;
    const result = await bridge.sessionSetModel({ sessionId: activeSessionId, modelId });
    if (!result.ok) {
      pushAppNotice(set, get, "warning", result.error ?? "切换模型失败");
    }
  },

  async setMode(modeId) {
    const { bridge, activeSessionId } = get();
    if (!bridge || !activeSessionId) return;
    const result = await bridge.sessionSetMode({ sessionId: activeSessionId, modeId });
    if (!result.ok) {
      pushAppNotice(set, get, "warning", result.error ?? "切换模式失败");
    }
  },

  async pickFolder() {
    const { bridge } = get();
    if (!bridge) return null;
    const dir = await bridge.pickFolder();
    if (dir) {
      await get().updateSettings({
        recentProjects: [
          { path: dir, lastOpenedAt: Date.now() },
          ...(get().settings?.recentProjects ?? []).filter((p) => p.path !== dir),
        ].slice(0, 20),
      });
    }
    return dir;
  },

  async newSessionQuick() {
    const { bridge, settings, creating } = get();
    if (!bridge || creating) return;
    // 尊重显式项目指针（starter 胶囊/项目卡/会话联动写入）；缺省才回落最近列表第一个
    let cwd = settings?.activeProjectPath ?? settings?.recentProjects[0]?.path ?? "";
    if (!cwd) {
      const dir = await get().pickFolder();
      if (!dir) return;
      cwd = dir;
    }
    const kernel = resolveFallbackKernel({
      kernels: get().kernels,
      settingsDefault: settings?.defaultKernel,
    });
    await get().createSession({ kernel, cwd });
  },

  exportActiveSession() {
    const { activeSessionId, sessions } = get();
    const s = activeSessionId ? sessions[activeSessionId] : undefined;
    if (!s) return;
    // 工作流正文在 workflow.runs，不在 items；compose 一并写入
    const md = composeSessionExportMarkdown({
      meta: { title: s.meta.title, kernel: s.meta.kernel, cwd: s.meta.cwd },
      items: s.items,
      tools: s.tools,
      toolOrder: s.toolOrder,
      workflow: s.workflow,
    });
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${s.meta.title.replace(/[^\w一-鿿-]+/g, "_").slice(0, 60) || "session"}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    pushAppNotice(set, get, "info", "会话已导出为 Markdown");
  },

  async exportActiveSessionHtml() {
    const { activeSessionId, sessions } = get();
    const s = activeSessionId ? sessions[activeSessionId] : undefined;
    if (!s) return;
    const {
      buildSessionExportHtml,
      downloadTextFile,
      safeExportBasename,
      snapshotThemeCssVars,
    } = await import("./markdown-html-export");
    const { items, toolLines } = collectSessionExportHtmlPayload({
      meta: { title: s.meta.title, kernel: s.meta.kernel, cwd: s.meta.cwd },
      items: s.items,
      tools: s.tools,
      toolOrder: s.toolOrder,
      workflow: s.workflow,
    });
    try {
      const html = await buildSessionExportHtml({
        title: s.meta.title,
        kernel: s.meta.kernel,
        cwd: s.meta.cwd,
        items,
        toolLines,
        themeVars: snapshotThemeCssVars(),
      });
      downloadTextFile(`${safeExportBasename(s.meta.title, "session")}.html`, html);
      pushAppNotice(set, get, "info", "会话已导出为 HTML");
    } catch (err) {
      pushAppNotice(set, get, "error", `导出 HTML 失败：${String(err)}`);
    }
  },

  async updateSettings(patch) {
    const { bridge, settings } = get();
    if (!bridge) return;
    try {
      const next = await bridge.settingsSet(patch);
      set({ settings: next ?? settings });
      // 内核可用性只受 PATH/自定义内核影响：展示性 patch（recentProjects/ui 等）
      // 不再触发重探测——项目切换每次点击都要走这条链（卡顿修复 B）
      const probeKeys: (keyof import("../shared/settings").Settings)[] = [
        "defaultKernel", "kernels", "customKernels", "mcpServers", "skills", "plugins", "providers", "hooks", "awf",
      ];
      const affectsKernels = Object.keys(patch as Record<string, unknown>).some((k) =>
        (probeKeys as string[]).includes(k),
      );
      if (affectsKernels) {
        const kernels = await bridge.kernelList();
        set({ kernels });
      }
    } catch (err) {
      pushAppNotice(set, get, "error", `保存设置失败：${errText(err)}`);
    }
  },

  async refreshAwfAuth() {
    const bridge = get().bridge;
    if (!bridge?.awfAuth) return null;
    const r = await bridge.awfAuth({ action: "status" });
    set({ awfAuth: r });
    return r;
  },

  async submitAwfAuth(args) {
    const bridge = get().bridge;
    if (!bridge?.awfAuth) return { ok: false, hasSession: false, error: "Bridge unavailable" };
    const r = await bridge.awfAuth(args);
    if (r.ok && r.hasSession) {
      set({ awfAuth: r });
    }
    return r;
  },

  async logoutAwfAuth() {
    const bridge = get().bridge;
    if (bridge?.awfAuth) {
      await bridge.awfAuth({ action: "logout" });
    }
    set({ awfAuth: { ok: true, hasSession: false } });
  },

  toggleRawLog() {
    set((s) => ({ rawLogOpen: !s.rawLogOpen }));
  },

  toggleMarket() {
    const sid = get().activeSessionId;
    // 有活动会话：写 morph（community），主列由 deriveMainColumnView 与旗标一致
    if (sid) {
      const morph = get().ensureSessionMorph(sid);
      if (morph.focus === "community") {
        get().setSessionMorphFocus(sid, "chat");
        return;
      }
      void get().armSessionModule(sid, "community");
      return;
    }
    const { workflowOpen, workflowStudioPage } = get();
    if (workflowOpen && workflowStudioPage === "market") {
      set({ workflowOpen: false });
      return;
    }
    set({
      workflowOpen: true,
      workflowStudioPage: "market",
      marketOpen: false,
      dashboardOpen: false,
      kernelHubOpen: false,
      settingsOpen: false,
    });
  },

  openMarketCommunity(shareId) {
    const sid = get().activeSessionId;
    set({
      marketFocusShareId: shareId?.trim() ? shareId.trim() : null,
      dashboardOpen: false,
      kernelHubOpen: false,
      settingsOpen: false,
      marketOpen: false,
    });
    if (sid) {
      void get().armSessionModule(sid, "community");
      return;
    }
    set({ workflowOpen: true, workflowStudioPage: "market" });
  },

  openAspCommunityChat(peerJid) {
    // ASP 交流 UI 关闭时不武装、不跳转
    if (!ASP_CHAT_UI_ENABLED) return;
    const sid = get().activeSessionId;
    set({
      aspChatPeerHint: peerJid?.trim() ? peerJid.trim() : null,
      dashboardOpen: false,
      kernelHubOpen: false,
      settingsOpen: false,
      marketOpen: false,
    });
    if (sid) {
      void get().armSessionModule(sid, "aspChat");
      return;
    }
    // 无会话：仍打开协作页，用户可先建会话再武装 ASP
    set({ workflowOpen: true, workflowStudioPage: "collab" });
    pushAppNotice(set, get, "info", "请先新建或打开一个会话，再武装 ASP 对话与社区用户交流。");
  },

  toggleWorkflow() {
    const sid = get().activeSessionId;
    // 有活动会话：写 morph（library=项目库），使主列与侧栏/命令「工作流」双向一致
    if (sid) {
      const morph = get().ensureSessionMorph(sid);
      if (morphFocusOpensStudio(morph.focus)) {
        get().setSessionMorphFocus(sid, "chat");
        return;
      }
      void get().armSessionModule(sid, "library");
      return;
    }
    // 无会话：保留 workflowOpen 兼容欢迎/库入口
    if (get().workflowOpen) {
      set({ workflowOpen: false });
      return;
    }
    set({
      workflowOpen: true,
      workflowStudioPage: "studio",
      settingsOpen: false,
      marketOpen: false,
      dashboardOpen: false,
      kernelHubOpen: false,
      ...RIGHT_DOCKS_CLOSED,
    });
  },

  openWorkflowDesigner(opts) {
    const apply = (scope: WorkflowScope) => {
      const designPatch = {
        settingsOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        marketOpen: false,
        workflowOpen: true,
        ...RIGHT_DOCKS_CLOSED,
        workflowStudioPage: "design" as const,
        workflowDesignerOpen: false,
        workflowDesignFocus: "manual" as const,
        ...(opts?.name !== undefined ? { workflowDesignTarget: opts.name } : {}),
        ...(opts?.stepId !== undefined ? { workflowDesignStepTarget: opts.stepId } : {}),
        ...(opts?.layer !== undefined ? { workflowDesignLayerTarget: opts.layer } : {}),
        workflowDesignScopeTarget: scope,
        ...(opts?.inlineYaml !== undefined ? { workflowDesignInlineYaml: opts.inlineYaml } : {}),
      };
      const sid = get().activeSessionId;
      if (sid) {
        set(designPatch);
        void get().armSessionModule(sid, "designer");
        return;
      }
      set(designPatch);
    };

    const name = typeof opts?.name === "string" ? opts.name.trim() : "";
    const hasInline =
      typeof opts?.inlineYaml === "string" && opts.inlineYaml.trim().length > 0;
    // 显式 scope / 无名字 / 内联种子：同步打开（存量行为；新建与预检修复不依赖磁盘存在）
    if (opts?.scope !== undefined || !name || hasInline) {
      apply(opts?.scope ?? "project");
      return;
    }

    // 历史/拓扑/使用统计等未带 scope：按项目→全局解析；两边都不存在则拒绝编辑
    // （全局库定义不应再误读成项目 .vca/workflows）
    const bridge = get().bridge;
    const activeId = get().activeSessionId;
    const cwd =
      (get().settings?.activeProjectPath ?? "").trim() ||
      (activeId ? (get().sessions[activeId]?.meta.cwd ?? "").trim() : "");
    if (!bridge?.workflowScopedList || !cwd) {
      apply("project");
      return;
    }

    void (async () => {
      let workflows: ScopedWorkflow[];
      try {
        const listed = await bridge.workflowScopedList({ cwd });
        workflows = Array.isArray(listed?.workflows) ? listed.workflows : [];
      } catch {
        // 列表探测失败：保持存量按项目库打开，由设计器读失败呈现
        apply("project");
        return;
      }
      const ref = pickEffectiveRef(workflows, name);
      if (!ref) {
        const lang = get().settings?.ui?.language ?? "zh-CN";
        get().notify(
          "error",
          translate(lang, "工作流「{0}」不存在于项目库或全局库，无法编辑").replace("{0}", name),
        );
        return;
      }
      apply(ref.scope);
    })();
  },

  closeWorkflowDesigner() {
    const sid = get().activeSessionId;
    if (sid) {
      const m = get().sessionMorph[sid];
      if (m?.focus === "designer") {
        persistMorphToStore(set, get, setMorphFocus(m, "chat"), {
          workflowOpen: false,
          workflowDesignerOpen: false,
          workflowDesignFocus: null,
          workflowStudioPage: "studio",
        });
        return;
      }
    }
    set({
      workflowDesignerOpen: false,
      workflowDesignFocus: null,
      workflowStudioPage: "studio",
    });
  },

  toggleSidebarCollapsed() {
    set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed }));
  },

  setSurfaceRegion(region) {
    writeStoredShellSurfaceRegion(region);
    set({ surfaceRegion: region });
  },

  setWorkflowStudioPage(page) {
    set({
      workflowStudioPage: page,
      workflowOpen: true,
      marketOpen: false,
      dashboardOpen: false,
      settingsOpen: false,
      kernelHubOpen: false,
    });
  },

  openSettingsWorkflowCenter() {
    // 打开主列工作室，避免设置内嵌双宿主（审查视觉-desktop-ucpv）
    set({
      settingsOpen: false,
      workflowOpen: true,
      workflowStudioPage: "studio",
      kernelHubOpen: false,
      dashboardOpen: false,
      marketOpen: false,
      ...RIGHT_DOCKS_CLOSED,
    });
    const sid = get().activeSessionId;
    if (sid) void get().armSessionModule(sid, "library");
  },

  openSettingsKernelCenter(page = "overview") {
    set({
      settingsOpen: false,
      kernelHubOpen: true,
      kernelHubPage: page,
      workflowOpen: false,
      dashboardOpen: false,
      marketOpen: false,
      ...RIGHT_DOCKS_CLOSED,
    });
  },


  setWorkflowDesignDirty(dirty) {
    set({ workflowDesignDirty: dirty });
  },

  setWorkflowDesignLeaveHandler(handler) {
    set({ workflowDesignLeaveHandler: handler });
  },

  setWorkflowMachineDirty(dirty) {
    set({ workflowMachineDirty: dirty });
  },

  setWorkflowMachineLeaveHandler(handler) {
    set({ workflowMachineLeaveHandler: handler });
  },

  bumpWorkflowLibrary() {
    set((s) => ({ workflowLibraryTick: s.workflowLibraryTick + 1 }));
  },

  bumpWorkflowSettings() {
    set((s) => ({ workflowSettingsTick: s.workflowSettingsTick + 1 }));
  },

  setWorkflowDesignFocus(focus) {
    set({ workflowDesignFocus: focus });
  },

  async assertWorkflowLaunchReady(yaml, pending) {
    const bridge = get().bridge;
    const wfSettings = bridge?.workflowSettingsGet
      ? await bridge.workflowSettingsGet()
      : undefined;
    let catalog: Parameters<typeof preflightWorkflow>[2];
    try {
      const cat = bridge?.workflowCatalogGet ? await bridge.workflowCatalogGet() : null;
      catalog = cat?.catalog ?? null;
    } catch {
      catalog = null;
    }
    // 资源授权快照（只读；判定仍在主进程 resource-invoke）。
    // 取不到就传 undefined —— preflight 会跳过资源检查而不是误报通过，
    // 因为「拿不到授权状态」与「都授权了」不能混同。
    let grants: Parameters<typeof preflightWorkflow>[3];
    try {
      const snap = await bridge?.resourceGrantLayers({
        sessionId: pending?.sessionId,
        cwd: get().settings?.activeProjectPath || undefined,
      });
      if (!snap) throw new Error("no bridge");
      grants = { layers: snap.layers, managed: snap.managed, discovered: snap.discovered };
    } catch {
      grants = undefined;
    }
    const report = preflightWorkflow(yaml, wfSettings, catalog, grants);
    if (!report.ok) {
      set({
        workflowPreflight: {
          ...pending,
          report,
          yaml: pending.yaml ?? yaml,
        },
      });
      return false;
    }
    return get().ensureWorkflowPhysicalBindings(yaml);
  },

  dismissWorkflowPreflight() {
    set({ workflowPreflight: null });
  },

  dismissWorkflowProblemPrompt() {
    set({ workflowProblemPrompt: null });
  },

  async confirmWorkflowProblemPrompt(problem, extraParams) {
    const pending = get().workflowProblemPrompt;
    if (!pending) return { ok: false, error: "无待确认的问题输入" };
    set({ workflowProblemPrompt: null });
    const prompt = typeof problem === "string" ? problem.trim() : "";
    const params: Record<string, unknown> = {
      ...(pending.params ?? {}),
      ...(extraParams ?? {}),
    };
    return get().startArmedWorkflow({
      workflowName: pending.workflowName,
      cwd: pending.cwd,
      yaml: pending.yaml,
      params: Object.keys(params).length > 0 ? params : undefined,
      ...(prompt ? { prompt } : {}),
      ...(pending.resume ? { resume: pending.resume } : {}),
      skipProblemGate: true,
      ...(pending.headless ? { headless: true } : {}),
    });
  },

  retryArmedWorkflow() {
    const pending = get().workflowPreflight;
    if (!pending) return;
    set({ workflowPreflight: null });
    if (pending.resumeMode === "inline" && pending.yaml) {
      if (pending.sessionId) {
        set({ activeSessionId: pending.sessionId });
      }
      void get().startWorkflow({
        yaml: pending.yaml,
        workflowName: pending.workflowName,
        params: pending.params,
      });
      return;
    }
    void get().startArmedWorkflow({
      workflowName: pending.workflowName,
      cwd: pending.cwd,
      prompt: pending.prompt,
      params: pending.params,
      ...(pending.yaml ? { yaml: pending.yaml } : {}),
    });
  },

  openWorkflowPreflightTarget(stepId) {
    const pending = get().workflowPreflight;
    if (!pending) return;
    const issue =
      (stepId
        ? pending.report.issues.find((i) => i.stepId === stepId)
        : undefined) ??
      pending.report.issues.find((i) => i.stepId) ??
      pending.report.issues[0];
    const focusStep = stepId ?? issue?.stepId ?? null;
    const layer: "cdm" | "pdm" | null =
      issue?.phase === "physical" ? "pdm" : issue?.phase === "concept" ? "cdm" : null;
    const inline =
      pending.resumeMode === "inline" && pending.yaml ? pending.yaml : null;
    get().openWorkflowDesigner({
      name: pending.workflowName,
      stepId: focusStep ?? undefined,
      layer: layer ?? undefined,
      inlineYaml: inline ?? undefined,
    });
    set({ workflowPreflight: null });
  },

  setWorkflowDesignTarget(name) {
    set({ workflowDesignTarget: name });
  },

  setWorkflowDesignStepTarget(stepId) {
    set({ workflowDesignStepTarget: stepId });
  },

  setWorkflowDesignLayerTarget(layer) {
    set({ workflowDesignLayerTarget: layer });
  },

  setWorkflowDesignInlineYaml(yaml) {
    set({ workflowDesignInlineYaml: yaml });
  },

  resolveCapabilityBind(result) {
    const waiter = capabilityBindWaiter;
    capabilityBindWaiter = null;
    set({ capabilityBindPrompt: null });
    waiter?.(result);
  },

  resolveFreeFlowLaunch(result) {
    const waiter = freeFlowLaunchWaiter;
    freeFlowLaunchWaiter = null;
    set({ freeFlowLaunchPrompt: null });
    waiter?.(result);
  },

  maybeOpenFreeFlowThrottle(sessionId) {
    const settings = get().settings;
    const fft = normalizeFreeFlowThrottleSettings(
      settings?.ui?.freeFlowThrottle ?? DEFAULT_FREE_FLOW_THROTTLE,
    );
    if (!fft.enabled) return;
    if (get().freeFlowThrottlePrompt) return;
    const session = get().sessions[sessionId];
    if (!session || session.closed) return;
    if (!isWorkflowSessionKernel(session.meta.kernel)) return;
    if (session.permissions.length > 0) return;
    if ((session.workflow?.gates?.length ?? 0) > 0) return;

    let lastAssistant = "";
    for (let i = session.items.length - 1; i >= 0; i--) {
      const it = session.items[i];
      if (it.kind === "assistant" && typeof it.text === "string" && it.text.trim()) {
        lastAssistant = it.text;
        break;
      }
    }
    const hit = detectFreeFlowThrottleIntent(lastAssistant);
    if (!hit.matched) return;

    const userTurn = session.items.filter((it) => it.kind === "user").length;
    if (freeFlowThrottleLastFingerprint.get(sessionId) === hit.fingerprint) return;
    if (
      !freeFlowThrottleCooldownReady({
        cooldownTurns: fft.cooldownTurns,
        lastPromptUserTurn: freeFlowThrottleLastUserTurn.get(sessionId),
        currentUserTurn: userTurn,
      })
    ) {
      return;
    }

    freeFlowThrottleLastUserTurn.set(sessionId, userTurn);
    freeFlowThrottleLastFingerprint.set(sessionId, hit.fingerprint);
    set({
      freeFlowThrottlePrompt: {
        sessionId,
        kind: hit.kind,
        excerpt: hit.excerpt,
        fingerprint: hit.fingerprint,
      },
    });

    // askBeforeReview=false：打开后立即审核
    if (!fft.askBeforeReview) {
      void get().runFreeFlowThrottleReview();
    }
  },

  dismissFreeFlowThrottle() {
    set({ freeFlowThrottlePrompt: null });
  },

  agreeFreeFlowThrottle() {
    set({ freeFlowThrottlePrompt: null });
    pushAppNotice(set, get, "info", "已同意继续自由流");
  },

  reviseFreeFlowThrottle() {
    const prompt = get().freeFlowThrottlePrompt;
    set({ freeFlowThrottlePrompt: null });
    const kindLabel = prompt?.kind === "stage" ? "阶段成果" : "工作计划";
    pushAppNotice(
      set,
      get,
      "warning",
      `节流审核建议修改${kindLabel}后再继续；可直接在对话中补充约束。`,
    );
  },

  async runFreeFlowThrottleReview() {
    const prompt = get().freeFlowThrottlePrompt;
    const bridge = get().bridge;
    if (!prompt) return;
    if (!bridge?.freeFlowThrottleReview) {
      pushAppNotice(set, get, "warning", "当前环境不支持节流审核");
      return;
    }
    set({
      freeFlowThrottlePrompt: {
        ...prompt,
        reviewing: true,
        reviewError: undefined,
      },
    });
    try {
      const res = await bridge.freeFlowThrottleReview({
        kind: prompt.kind,
        excerpt: prompt.excerpt,
      });
      const cur = get().freeFlowThrottlePrompt;
      if (!cur || cur.fingerprint !== prompt.fingerprint) return;
      if (!res.ok) {
        set({
          freeFlowThrottlePrompt: {
            ...cur,
            reviewing: false,
            reviewError: res.error || "审核失败",
          },
        });
        pushAppNotice(set, get, "warning", `节流审核失败：${res.error ?? "未知错误"}`);
        return;
      }
      set({
        freeFlowThrottlePrompt: {
          ...cur,
          reviewing: false,
          reviewText: res.text,
          reviewRoute: res.route,
          reviewError: undefined,
        },
      });
    } catch (err) {
      const cur = get().freeFlowThrottlePrompt;
      if (!cur || cur.fingerprint !== prompt.fingerprint) return;
      const msg = String((err as Error)?.message ?? err);
      set({
        freeFlowThrottlePrompt: { ...cur, reviewing: false, reviewError: msg },
      });
      pushAppNotice(set, get, "warning", `节流审核异常：${msg}`);
    }
  },

  async refreshFreeFlowLaunchPrompt({ domainId, defaultRole }) {
    const prompt = get().freeFlowLaunchPrompt;
    if (!prompt) return;
    const bridge = get().bridge;
    const settings = get().settings;
    if (!settings || !bridge?.workflowSettingsGet) return;
    const wfSettings = await bridge.workflowSettingsGet();
    let catalog: import("../shared/domain-catalog").DomainCatalogCache | null;
    try {
      const cat = bridge.domainCatalogGet ? await bridge.domainCatalogGet() : null;
      catalog = cat?.cache ?? null;
    } catch {
      catalog = null;
    }
    if (!catalog) catalog = buildOfflineDomainCatalog();
    const report = freeFlowPreflight({
      providers: settings.providers ?? {},
      kernels: settings.kernels ?? {},
      workflowSettings: {
        ...wfSettings,
        defaultDomain: domainId.trim().toLowerCase() || "general",
        defaultRole: defaultRole.trim().toLowerCase() || "coding",
      },
      domainCatalog: catalog,
      intentRoutes: settings.intentRoutes,
      ledger: get().usageLedger ?? [],
      now: new Date(),
      kernel: "workflow",
      domainIdOverride: domainId,
      defaultRoleOverride: defaultRole,
    });
    set({
      freeFlowLaunchPrompt: {
        report,
        openaiRoutes: prompt.openaiRoutes,
      },
    });
  },

  openWorkflowMachineSettings() {
    // 取消进行中的启动闸门，避免挂起 Promise；用户去节点配置深度编辑
    if (get().freeFlowLaunchPrompt) {
      get().resolveFreeFlowLaunch({ kind: "cancelled" });
      set({ creating: false });
    }
    if (get().capabilityBindPrompt) {
      get().resolveCapabilityBind({ kind: "cancelled" });
    }
    get().setWorkflowStudioPage("machine");
  },

  async ensureFreeFlowLaunchReady() {
    const bridge = get().bridge;
    const settings = get().settings;
    if (!settings) return true;

    const wfSettings = bridge?.workflowSettingsGet
      ? await bridge.workflowSettingsGet()
      : undefined;
    if (!wfSettings) {
      pushAppNotice(set, get, "warning", "无法读取工作流设置，已跳过自由流前置");
      return true;
    }

    let catalog: import("../shared/domain-catalog").DomainCatalogCache | null;
    try {
      const cat = bridge?.domainCatalogGet ? await bridge.domainCatalogGet() : null;
      catalog = cat?.cache ?? null;
    } catch {
      catalog = null;
    }
    if (!catalog) catalog = buildOfflineDomainCatalog();

    await get().refreshUsageLedger();
    const report = freeFlowPreflight({
      providers: settings.providers ?? {},
      kernels: settings.kernels ?? {},
      workflowSettings: wfSettings,
      domainCatalog: catalog,
      intentRoutes: settings.intentRoutes,
      ledger: get().usageLedger ?? [],
      now: new Date(),
      kernel: "workflow",
    });

    // 同指纹且无硬错：快通（本进程内已确认过）
    if (
      report.ok &&
      freeFlowConfirmedFingerprint &&
      freeFlowConfirmedFingerprint === report.fingerprint
    ) {
      return true;
    }

    const { routes } = (await bridge?.workflowModelRoutes?.()) ?? { routes: [] };
    const openaiRoutes = (routes ?? []).filter((r) => r.kind === "openai-compatible");

    const result = await new Promise<FreeFlowLaunchResult>((resolve) => {
      freeFlowLaunchWaiter = resolve;
      set({ freeFlowLaunchPrompt: { report, openaiRoutes } });
    });

    if (result.kind !== "confirmed") return false;
    if (!report.ok) {
      // 仍有硬错时不允许确认通过（弹窗应禁用确认；双保险）
      pushAppNotice(set, get, "warning", "自由流前置仍有阻断项，请先修复");
      return false;
    }

    const selectedSet =
      result.selectedCapKeys === null
        ? null
        : new Set(result.selectedCapKeys);
    // 缺槽时默认写入勾选项；已齐则仍可按勾选补写
    const confirmDomain = result.domainId.trim().toLowerCase() || "general";
    const { capabilityBindings: incomingCaps, routeBindings: incomingRoutes } =
      freeFlowConfirmBindings(report.proposal, selectedSet, confirmDomain);

    const nextWf = {
      ...wfSettings,
      defaultDomain: confirmDomain,
      defaultRole: result.defaultRole.trim().toLowerCase() || "coding",
      capabilityBindings: mergeCapabilityBindings(
        wfSettings.capabilityBindings,
        incomingCaps,
      ),
      routeBindings: mergeRouteBindings(
        wfSettings.routeBindings,
        incomingRoutes.length
          ? incomingRoutes
          : migrateCapabilityBindingsToRouteBindings(incomingCaps),
      ),
    };
    await bridge?.workflowSettingsSet?.(nextWf);
    get().bumpWorkflowSettings();

    if (result.classifier) {
      const intent = sanitizeIntentRouteSettings({
        ...(settings.intentRoutes ?? {}),
        classifier: result.classifier.enabled
          ? {
              enabled: true,
              model: result.classifier.model,
              ...(result.classifier.fallbackKeywords === false
                ? { fallbackKeywords: false }
                : {}),
            }
          : result.classifier.model
            ? {
                enabled: false,
                model: result.classifier.model,
              }
            : undefined,
      });
      await get().updateSettings({ intentRoutes: intent });
    }

    freeFlowConfirmedFingerprint = freeFlowSettingsFingerprint({
      domainId: nextWf.defaultDomain ?? "general",
      defaultRole: nextWf.defaultRole ?? "coding",
      routeBindings: nextWf.routeBindings,
      capabilityBindings: nextWf.capabilityBindings,
      classifierModel: result.classifier?.model ?? settings.intentRoutes?.classifier?.model,
      classifierEnabled:
        result.classifier?.enabled ?? settings.intentRoutes?.classifier?.enabled,
    });
    return true;
  },

  async ensureWorkflowPhysicalBindings(yaml) {
    const bridge = get().bridge;
    if (!bridge?.workflowSettingsGet) return true;
    let parsed: unknown;
    try {
      parsed = YAML.parse(yaml);
    } catch {
      return true;
    }
    const wfSettings = await bridge.workflowSettingsGet();
    const needed = collectNeededCapabilities(extractConceptualSteps(parsed), wfSettings);
    const missing = unboundCapabilities(
      needed,
      wfSettings.capabilityBindings,
      wfSettings.routeBindings,
    );
    if (missing.length === 0) return true;
    const { routes } = (await bridge.workflowModelRoutes?.()) ?? { routes: [] };
    if (routes.length === 0) {
      pushAppNotice(set, get, "warning", "没有可用模型，将尝试使用备用路由");
      return true;
    }
    // 给出推荐路由与理由，但只作为预填建议 —— 用户确认后才写入绑定。
    const costBias = get().settings?.ui?.modelCostBias;
    const suggestions = suggestRoutes({
      providers: get().settings?.providers ?? {},
      ledger: get().usageLedger ?? [],
      now: new Date(),
      bindings: missing.map((cap) => ({ capability: cap })),
      ...(costBias === "cheap" || costBias === "ignore" || costBias === "balanced"
        ? { costBias }
        : {}),
    });
    const defaults: Record<string, string> = {};
    for (const cap of missing) {
      // 有建议就用建议（预填但仍可改），没建议才回落到第一个可用路由
      defaults[cap] = suggestions[cap]?.model ?? routes[0]?.value ?? "";
    }
    const result = await new Promise<CapabilityBindResult>((resolve) => {
      capabilityBindWaiter = resolve;
      set({ capabilityBindPrompt: { capabilities: missing, routes, defaults, suggestions } });
    });
    if (result.kind !== "confirmed") return false;
    const mergedCaps = mergeCapabilityBindings(wfSettings.capabilityBindings, result.bindings);
    const migrated = migrateCapabilityBindingsToRouteBindings(mergedCaps);
    const next = {
      ...wfSettings,
      capabilityBindings: mergedCaps,
      routeBindings: mergeRouteBindings(wfSettings.routeBindings, migrated),
    };
    await bridge.workflowSettingsSet(next);
    get().bumpWorkflowSettings();
    pushAppNotice(set, get, "info", "已保存领域×难度×角色绑定，运行视图已刷新");
    return true;
  },

  notify(level, message) {
    pushAppNotice(set, get, level, message);
  },

  setWorkflowStepFocus(focus) {
    set({ workflowStepFocus: focus });
  },

  focusWorkflowRun(focus) {
    set(
      openRightDockPatch(get, {
        workflowStepFocus: {
          sessionId: focus.sessionId,
          runId: focus.runId,
          stepId: focus.stepId ?? null,
          ...(focus.follow ? { follow: focus.follow } : {}),
        },
        workflowTopologyOpen: true,
      }),
    );
  },

  revealBackgroundTask(task) {
    get().setActive(task.sessionId);
    if (task.runId) {
      get().focusWorkflowRun({ sessionId: task.sessionId, runId: task.runId });
    }
  },

  toggleDashboard() {
    const open = !get().dashboardOpen;
    set({
      dashboardOpen: open,
      workflowOpen: false,
      kernelHubOpen: false,
      settingsOpen: false,
      marketOpen: false,
      ...(open ? RIGHT_DOCKS_CLOSED : {}),
    });
    if (open) {
      void get().refreshSystemMetrics();
      void get().refreshProjectIssues();
    }
  },

  toggleKernelHub(page) {
    // 设置内嵌内核中心：关闭按钮回到设置「中心」，不关弹层
    const open = !get().kernelHubOpen;
    set({
      kernelHubOpen: open,
      ...(page ? { kernelHubPage: page } : {}),
      dashboardOpen: false,
      workflowOpen: false,
      settingsOpen: false,
      marketOpen: false,
      ...(open ? RIGHT_DOCKS_CLOSED : {}),
    });
  },

  openKernelHub(page = "overview") {
    set({
      kernelHubOpen: true,
      kernelHubPage: page,
      dashboardOpen: false,
      workflowOpen: false,
      settingsOpen: false,
      marketOpen: false,
      ...RIGHT_DOCKS_CLOSED,
    });
  },

  setKernelHubPage(page) {
    set({
      kernelHubPage: page,
      kernelHubOpen: true,
      dashboardOpen: false,
      workflowOpen: false,
      settingsOpen: false,
      marketOpen: false,
      ...RIGHT_DOCKS_CLOSED,
    });
  },

  setDraftKernel(kernel) {
    set({ draftKernel: kernel });
  },

  setDraftLlmModel(model) {
    set({ draftLlmModel: model });
  },

  async refreshSystemMetrics() {
    const { bridge } = get();
    if (!bridge) return;
    try {
      const metrics = await bridge.systemMetrics();
      set({ systemMetrics: metrics });
    } catch {
      // 指标不可用：保持上次快照
    }
  },

  async refreshProjectIssues() {
    const { bridge, activeSessionId, sessions, settings } = get();
    if (!bridge) return;
    const cwd =
      (activeSessionId ? sessions[activeSessionId]?.meta.cwd : undefined) ??
      settings?.recentProjects[0]?.path ??
      undefined;
    set({ issuesLoading: true });
    try {
      const result = await bridge.projectIssues({ cwd });
      set({ projectIssues: result });
    } catch (err) {
      set({ projectIssues: { ok: false, error: errText(err), issues: [], interactions: [] } });
    } finally {
      set({ issuesLoading: false });
    }
  },

  async runStewardScan() {
    const { bridge, settings, activeSessionId, sessions } = get();
    if (!bridge) return;
    const cwd =
      (activeSessionId ? sessions[activeSessionId]?.meta.cwd : undefined) ??
      settings?.recentProjects[0]?.path;
    if (!cwd) {
      pushAppNotice(set, get, "warning", "AI 检查需要项目目录：请先选择或打开一个会话");
      return;
    }
    const kernel = resolveFallbackKernel({
      kernels: get().kernels,
      settingsDefault: settings?.defaultKernel,
    });
    const surfaces = await fetchControlPlaneSurfaces(bridge);
    const prompt = buildStewardPrompt({
      sessions: Object.values(get().sessions),
      issues: get().projectIssues,
      metrics: get().systemMetrics,
      projectDir: cwd,
      surfaces,
    });
    await get().createSession({ kernel, cwd });
    if (!get().activeSessionId) return; // 创建失败已有通知
    const ok = await get().sendText(prompt, { skipReviewConfirm: true });
    if (ok) set({ dashboardOpen: false, workflowOpen: false, kernelHubOpen: false });
  },

  toggleSettings() {
    set((s) => {
      const open = !s.settingsOpen;
      return {
        settingsOpen: open,
        workflowOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        ...(open ? { marketOpen: false, ...RIGHT_DOCKS_CLOSED } : {}),
      };
    });
  },

  openSettingsSection(section) {
    try {
      localStorage.setItem("vca-settings-section", section);
    } catch {
      /* ignore */
    }
    set({
      settingsOpen: true,
      settingsRequestedSection: section,
      workflowOpen: false,
      dashboardOpen: false,
      kernelHubOpen: false,
      marketOpen: false,
      ...RIGHT_DOCKS_CLOSED,
    });
  },

  clearSettingsRequestedSection() {
    set({ settingsRequestedSection: null });
  },

  checkForUpdates(opts) {
    return performUpdateCheck(set, get, opts);
  },

  markUpdateSeen(version) {
    if (!version) return;
    writeSeenUpdateVersion(version);
    set({ updateSeenVersion: version });
  },

  toggleFilePanel() {
    const open = !get().filePanelOpen;
    set(open ? openRightDockPatch(get, { filePanelOpen: true }) : { filePanelOpen: false });
  },

  toggleTerminal() {
    set((s) => ({ terminalOpen: !s.terminalOpen }));
  },

  toggleSessionPanel() {
    const open = !get().sessionPanelOpen;
    set(open ? openRightDockPatch(get, { sessionPanelOpen: true }) : { sessionPanelOpen: false });
  },

  setSessionPanelTab(tab) {
    set({ sessionPanelTab: tab });
  },

  toggleResultPanel() {
    const open = !get().resultPanelOpen;
    set(open ? openRightDockPatch(get, { resultPanelOpen: true }) : { resultPanelOpen: false });
  },

  toggleWorkflowTopology() {
    const open = !get().workflowTopologyOpen;
    set(
      open
        ? openRightDockPatch(get, { workflowTopologyOpen: true })
        : { workflowTopologyOpen: false },
    );
  },

  openUrl(url) {
    const { bridge } = get();
    if (!bridge || typeof bridge.shellOpenUrl !== "function") {
      pushAppNotice(set, get, "warning", "浏览器打开不可用：preload 版本过旧（重启 npm run dev / 重新 build）");
      return;
    }
    void bridge.shellOpenUrl({ url }).then((r) => {
      if (!r.ok) pushAppNotice(set, get, "warning", `打开链接失败：${r.error ?? "未知错误"}`);
    });
  },

  async requestSkillDraft(name) {
    const { activeSessionId, sessions } = get();
    const s = activeSessionId ? sessions[activeSessionId] : undefined;
    if (!s) {
      pushAppNotice(set, get, "warning", "无活动会话，无法生成 Skill 草稿");
      return null;
    }
    const scopeName = name.trim() || "session-skill";
    if (s.closed || s.busy || s.meta.archived) {
      set({ skillDraft: { name: scopeName, content: buildLocalSkillDraft(s, scopeName) } });
      return "local";
    }
    const results = collectSessionResults(s);
    const ok = await get().sendMessage(
      buildSkillDistillPrompt({ title: s.meta.title, files: results.files, urls: results.urls, scopeName }),
      undefined,
      { skipReviewConfirm: true },
    );
    if (!ok) return null;
    pushAppNotice(set, get, "info", "已发送 Skill 蒸馏请求（完成后草稿自动回填到结果面板）");
    return "sent";
  },

  setSkillDraft(draft) {
    set({ skillDraft: draft });
  },

  async saveSkill(scope, name, content) {
    const { bridge, activeSessionId, sessions } = get();
    if (!bridge || typeof bridge.skillsCreate !== "function") {
      pushAppNotice(set, get, "warning", "Skill 保存不可用：preload 版本过旧（重启 npm run dev / 重新 build）");
      return { ok: false, error: "无桥接" };
    }
    const cwd = activeSessionId ? sessions[activeSessionId]?.meta.cwd : undefined;
    const r = await bridge.skillsCreate({ scope, cwd, name, content });
    if (r.ok) {
      pushAppNotice(set, get, "info", `Skill 已保存：${r.path ?? name}`);
      // SessionPanel 的 Skills tab 立即可见（discoverSkills 扫描同一目录）
      void get().refreshSkills(cwd);
    } else {
      pushAppNotice(set, get, "error", `保存 Skill 失败：${r.error ?? "未知错误"}`);
    }
    return r;
  },

  async toggleSessionMcp(sessionId, name) {
    const settings = get().settings;
    if (!settings) return;
    // 可用集 = 全局启用项：会话级勾选只在全局启用之上再裁剪
    const catalog = get().mcpCatalog;
    const available = [
      ...new Set([
        ...Object.entries(settings.mcpServers ?? {})
          .filter(([, s]) => s.enabled)
          .map(([n]) => n),
        ...catalog.filter((i) => i.server.enabled).map((i) => i.name),
      ]),
    ];
    const names = toggledSessionCap(settings, sessionId, "mcp", name, available);
    await saveSessionCaps(set, get, sessionId, "mcp", names);
  },

  async toggleSessionSkill(sessionId, id) {
    if (!get().settings) return;
    const names = toggledSessionCap(
      get().settings,
      sessionId,
      "skills",
      id,
      (get().skillItems ?? []).filter((s) => s.enabled).map((s) => s.id),
    );
    await saveSessionCaps(set, get, sessionId, "skills", names);
  },

  async resetSessionCap(sessionId, kind) {
    await saveSessionCaps(set, get, sessionId, kind, null);
  },

  async applySessionCaps(sessionId) {
    // 不带 fresh：重启进程即重读 MCP 配置与 --skill 参数，同时用 --session/session-load
    // 保住内核侧会话连续性（fresh 会丢掉内核侧上下文，代价过大）
    await get().restartSession(sessionId);
  },

  setPaletteOpen(open) {
    set({ paletteOpen: open });
  },

  async refreshUsageLedger() {
    const { bridge } = get();
    if (!bridge) return;
    try {
      const { entries } = await bridge.usageLedger();
      set({ usageLedger: entries });
    } catch {
      // 账本不可用：保持上次快照
    }
  },

  async runTimeMasterPlan({ route }) {
    const { bridge, settings } = get();
    if (!bridge || !settings) return;
    const cwd =
      (get().activeSessionId ? get().sessions[get().activeSessionId!]?.meta.cwd : undefined) ??
      settings.recentProjects[0]?.path;
    if (!cwd) {
      pushAppNotice(set, get, "warning", "AI 编排需要项目目录：请先选择或打开一个项目");
      return;
    }
    // 空路由：按额度/有效期挑最优套餐
    let effectiveRoute = route.trim();
    if (!effectiveRoute && isQuotaRoutingEnabled(settings.ui)) {
      await get().refreshUsageLedger();
      effectiveRoute =
        pickBestModelRoute(settings.providers ?? {}, get().usageLedger ?? [], new Date()) ?? "";
      if (effectiveRoute) {
        const pid = effectiveRoute.slice(0, effectiveRoute.indexOf("/"));
        const pname = settings.providers?.[pid]?.name ?? pid;
        pushAppNotice(set, get, "info", `套餐路由：编排已自动选用套餐「${pname}」`);
      }
    }
    const slash = effectiveRoute.indexOf("/");
    const providerId = slash > 0 ? effectiveRoute.slice(0, slash) : effectiveRoute;
    const modelId = slash > 0 ? effectiveRoute.slice(slash + 1) : undefined;
    // 内核解析：找「模型与套餐 → 内核绑定」中绑定了该套餐的内核
    let kernel: KernelId | undefined;
    if (providerId) {
      const hit = Object.keys(settings.kernels).find(
        (k) => settings.kernels[k]?.provider === providerId && isKnownKernelEventId(k),
      );
      if (hit) {
        kernel = hit as KernelId;
      } else {
        // fallback 兜底：未绑定时不中止，回落默认内核并告知（可再到设置里绑定）
        kernel = resolveFallbackKernel({
          kernels: get().kernels,
          settingsDefault: settings.defaultKernel,
        });
        pushAppNotice(set, get, "warning", "未找到绑定该套餐的内核：已回落默认内核继续编排");
      }
    } else {
      kernel = resolveFallbackKernel({
        kernels: get().kernels,
        settingsDefault: settings.defaultKernel,
      });
    }
    // 先刷新账本，让 prompt 里的额度快照尽量新
    await get().refreshUsageLedger();
    const manualTasks = (get().automations?.rules ?? []).filter((r) => r.schedule.kind === "manual");
    const prompt = buildTimeMasterPrompt({
      providers: settings.providers ?? {},
      kernels: settings.kernels,
      ledger: get().usageLedger ?? [],
      manualTasks,
      projects: settings.recentProjects.map((p) => p.path),
      projectDir: cwd,
      now: new Date(),
    });
    await get().createSession({
      kernel,
      cwd,
      ...(modelId ? { model: modelId } : {}),
    });
    if (!get().activeSessionId) return; // 创建失败已有通知
    get().renameSession(get().activeSessionId!, "[套餐编排] 工作计划编排");
    const ok = await get().sendText(prompt, { skipReviewConfirm: true });
    if (ok) set({ dashboardOpen: false, workflowOpen: false, kernelHubOpen: false });
  },

  requestWorkflowPicker() {
    const { activeSessionId } = get();
    if (!activeSessionId) {
      pushAppNotice(set, get, "warning", "先新建或选择一个会话，再启动工作流");
      return;
    }
    set((s) => ({ workflowPickerRequest: s.workflowPickerRequest + 1 }));
  },

  termExec(command) {
    const { bridge, activeSessionId, sessions, settings, terminals } = get();
    if (!bridge) return;
    if (typeof bridge.shellExec !== "function") {
      pushAppNotice(set, get, "warning", "内置终端不可用：preload 版本过旧（重启 npm run dev / 重新 build）");
      return;
    }
    const cmd = command.trim();
    if (!cmd) return;
    // 无活动会话也可用：控制台落到最近项目的 cwd
    const consoleId = activeSessionId ?? "default";
    const cwd =
      terminals[consoleId]?.cwd ??
      (activeSessionId ? sessions[activeSessionId]?.meta.cwd : undefined) ??
      settings?.recentProjects[0]?.path ??
      "";
    if (!cwd) {
      pushAppNotice(set, get, "warning", "内置终端需要先选择项目目录");
      return;
    }
    const now = Date.now();
    set((s) => {
      const prev = s.terminals[consoleId] ?? { cwd, lines: [], running: false };
      return {
        terminals: {
          ...s.terminals,
          [consoleId]: {
            ...prev,
            running: true,
            lines: [...prev.lines.slice(-499), { kind: "cmd", text: cmd, ts: now }],
          },
        },
      };
    });
    const r = bridge.shellExec({ consoleId, cwd, command: cmd });
    void r.then((res) => {
      if (!res.ok) {
        set((s) => {
          const t = s.terminals[consoleId];
          if (!t) return s;
          return {
            terminals: {
              ...s.terminals,
              [consoleId]: {
                ...t,
                running: false,
                lines: [...t.lines.slice(-499), { kind: "error", text: res.error ?? "执行失败", ts: Date.now() }],
              },
            },
          };
        });
      }
    });
  },

  termKill() {
    const { bridge, activeSessionId } = get();
    if (!bridge || !activeSessionId) return;
    void bridge.shellKill(activeSessionId);
  },

  clearTerminal() {
    const { activeSessionId } = get();
    const id = activeSessionId ?? "default";
    set((s) => {
      const t = s.terminals[id];
      if (!t) return s;
      return { terminals: { ...s.terminals, [id]: { ...t, lines: [] } } };
    });
  },

  openExternalTerminal(cwd) {
    const { bridge, activeSessionId, sessions, settings } = get();
    if (!bridge) return;
    if (typeof bridge.shellOpenExternal !== "function") {
      pushAppNotice(set, get, "warning", "外部终端不可用：preload 版本过旧（重启 npm run dev / 重新 build）");
      return;
    }
    const dir =
      cwd ??
      (activeSessionId ? sessions[activeSessionId]?.meta.cwd : undefined) ??
      settings?.recentProjects[0]?.path;
    if (!dir) {
      pushAppNotice(set, get, "warning", "需要先选择项目目录");
      return;
    }
    void bridge.shellOpenExternal({ cwd: dir }).then((r) => {
      if (!r.ok) pushAppNotice(set, get, "warning", `打开外部终端失败：${r.error ?? "未知错误"}`);
    });
  },

  openInFileManager(cwd) {
    const { bridge } = get();
    if (!bridge) return;
    if (typeof bridge.shellOpenPath !== "function") {
      pushAppNotice(set, get, "warning", "文件浏览器打开不可用：preload 版本过旧（重启 npm run dev / 重新 build）");
      return;
    }
    void bridge.shellOpenPath({ path: cwd }).then((r) => {
      if (!r.ok) pushAppNotice(set, get, "warning", `打开目录失败：${r.error ?? "未知错误"}`);
    });
  },

  toggleWindowMaximize() {
    const { bridge } = get();
    if (!bridge || typeof bridge.windowToggleMaximize !== "function") {
      pushAppNotice(set, get, "warning", "窗口控制不可用：preload 版本过旧（重启 npm run dev / 重新 build）");
      return;
    }
    void bridge.windowToggleMaximize().then((r) => set({ windowMaximized: r.maximized }));
  },

  prefillComposer(text, attachments) {
    const cur = get().composerPrefill;
    set({
      composerPrefill: {
        text,
        ...(attachments?.length ? { attachments } : {}),
        seq: cur.seq + 1,
      },
    });
  },

  armComposerWorkflow(workflowName, params) {
    const name = workflowName.trim();
    if (!name) return;
    const cleaned = stripWorkflowPromptParams(params);
    const paramsJson = JSON.stringify(cleaned, null, 2);
    const cur = get().composerWorkflowArm;
    set({
      composerWorkflowArm: {
        workflowName: name,
        paramsJson: paramsJson === "{}" ? "{}" : paramsJson,
        seq: cur.seq + 1,
      },
    });
  },

  async prepareWorkflowReask(args) {
    const prompt = args.prompt.trim();
    if (!prompt) return { ok: false, error: "问题为空" };
    let sessionId = args.sessionId;
    let source = get().sessions[sessionId];
    if (!source) return { ok: false, error: "会话不存在" };

    const run = findWorkflowReaskSource(source, prompt, args.runId);
    const workflowName = run?.workflowName?.trim() ?? "";

    // 归档/已关闭：先恢复为可发送会话（历史 run 随迁移保留，不就地改写）
    if (source.meta.archived || source.closed) {
      const ok = await get().restartSession(sessionId);
      if (!ok) return { ok: false, error: "恢复会话失败" };
      sessionId = get().activeSessionId ?? sessionId;
      source = get().sessions[sessionId];
      if (!source || source.meta.archived || source.closed) {
        return { ok: false, error: "恢复会话失败" };
      }
    } else {
      set({
        activeSessionId: sessionId,
        settingsOpen: false,
        marketOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        workflowOpen: false,
      });
    }

    get().prefillComposer(prompt);
    if (workflowName) {
      get().armComposerWorkflow(workflowName, run?.params);
    } else {
      set((s) => ({ workflowPickerRequest: s.workflowPickerRequest + 1 }));
      pushAppNotice(
        set,
        get,
        "info",
        "未找到可复用的工作流名称，请先在工具栏选用工作流",
      );
    }
    return { ok: true, sessionId };
  },

  async forkFromReply(sessionId, itemIndex) {
    const s = get().sessions[sessionId];
    if (!s || s.meta.archived) {
      pushAppNotice(set, get, "warning", "归档会话不支持分支（请先切内核恢复）");
      return;
    }
    const upto = s.items.slice(0, itemIndex + 1).filter((it) => it.kind === "user" || it.kind === "assistant");
    if (upto.length === 0) return;
    const draft = branchDraft(s.meta.title, upto);
    await get().createSession({ kernel: s.meta.kernel, cwd: s.meta.cwd });
    get().prefillComposer(draft);
  },

  setMessageFeedback(sessionId, itemIndex, value) {
    set((st) => {
      const sess = st.sessions[sessionId];
      if (!sess) return {};
      const prev = sess.messageFeedback?.[itemIndex];
      const next = { ...(sess.messageFeedback ?? {}) };
      if (prev === value) delete next[itemIndex];
      else next[itemIndex] = value;
      return {
        sessions: {
          ...st.sessions,
          [sessionId]: { ...sess, messageFeedback: next },
        },
      };
    });
  },

  renameSession(sessionId, title) {
    const clean = title.trim().slice(0, 80);
    if (!clean) return;
    set((s) => {
      const sess = s.sessions[sessionId];
      if (!sess) return {};
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            meta: { ...sess.meta, title: clean, titlePinned: true, lastActiveAt: Date.now() },
          },
        },
      };
    });
    // 主进程：内存 meta（窗口重载）+ 若已有归档则直接改盘上 title/titlePinned（跨重启）。
    // 勿再因 meta.archived 跳过——只读历史重命名也必须落盘。
    const { bridge } = get();
    const afterRename = (): void => {
      void get().refreshArchives();
    };
    if (bridge?.sessionRename) {
      void bridge
        .sessionRename({ sessionId, title: clean })
        .then(afterRename)
        .catch(() => {});
    }
    const sess = get().sessions[sessionId];
    // 活跃会话另刷整包归档（尚无归档文件时 patch 会失败，靠整包写入建立真相源）
    if (!bridge || !sess || sess.meta.archived || !sessionWorthArchiving(sess)) return;
    if (typeof bridge.sessionArchive !== "function") return;
    flushMarks.delete(sessionId);
    void bridge
      .sessionArchive(toArchivedSession(sess, "auto", get().permissionModes[sessionId]))
      .then((r) => {
        if (r.ok) flushMarks.set(sessionId, eventCounts.get(sessionId) ?? 0);
        afterRename();
      })
      .catch(() => {});
  },

  toggleSessionPin(sessionId) {
    const { settings, updateSettings } = get();
    const cur = settings?.pinnedSessions ?? [];
    const next = cur.includes(sessionId) ? cur.filter((id) => id !== sessionId) : [...cur, sessionId];
    void updateSettings({ pinnedSessions: next });
  },

  openFileAt(sessionId, path) {
    set((s) =>
      openRightDockPatch(get, {
        filePanelOpen: true,
        fileTarget: { sessionId, path, nonce: (s.fileTarget?.nonce ?? 0) + 1 },
      }),
    );
  },

  openOutputPreview(preview) {
    set({ outputPreview: preview });
  },

  async openOutputPreviewPath(filePath, title) {
    const { bridge } = get();
    const { loadOutputPreviewFromPath } = await import("./output-export");
    const r = await loadOutputPreviewFromPath(bridge, filePath, title);
    if (!r.ok) {
      notifyApp("error", `内部预览失败：${r.error}`);
      return;
    }
    set({ outputPreview: r.preview });
  },

  closeOutputPreview() {
    set({ outputPreview: null });
  },

  dismissAppNotice(id) {
    set((s) => ({ appNotices: s.appNotices.filter((n) => n.id !== id) }));
  },

  markAllNoticesRead() {
    set((s) => ({ noticeLog: s.noticeLog.map((n) => ({ ...n, read: true })) }));
  },

  clearNoticeLog() {
    set({ noticeLog: [] });
  },

  async refreshArchives() {
    const { bridge } = get();
    if (!bridge) return;
    set({ archivesLoading: true });
    try {
      const { archives } = await bridge.sessionArchives();
      set({ archives });
    } catch (err) {
      pushAppNotice(set, get, "warning", `历史会话加载失败：${errText(err)}`);
    } finally {
      set({ archivesLoading: false });
    }
  },

  async openArchive(sessionId) {
    const { bridge } = get();
    if (!bridge) return;
    try {
      const { archive, error } = await bridge.sessionArchiveLoad(sessionId);
      if (!archive) {
        pushAppNotice(set, get, "warning", error ?? "归档不存在");
        void get().refreshArchives();
        return;
      }
      // 形状校验：损坏/半成品归档（缺 meta 或 items）不给渲染层制造崩溃面
      if (!archive.meta || !Array.isArray(archive.items)) {
        pushAppNotice(set, get, "warning", "归档数据损坏，无法打开");
        return;
      }
      const state: SessionState = {
        meta: { ...archive.meta, archived: true, running: false },
        items: archive.items.map((it) => ({ ...it, streaming: false })),
        tools: archive.tools ?? {},
        toolOrder: archive.toolOrder ?? [],
        plan: archive.plan ?? [],
        models: archive.models ?? [],
        currentModel: archive.currentModel,
        modes: archive.modes ?? [],
        currentMode: archive.currentMode,
        busy: false,
        turnActive: false,
        permissions: [],
    autoAllowed: [],
        notices: [],
        closed: true,
        workflow: restoreArchivedWorkflow(archive.workflow),
        checkpoints: [],
      };
      const archivedMorph = parseShellMorph(archive.meta.morph);
      if (archivedMorph) {
        writeStoredMorph(archivedMorph);
        void get().bridge?.controlPlane?.({ action: "syncMorph", morph: archivedMorph });
      }
      set((s) => {
        const sessions = {
          ...s.sessions,
          [sessionId]: archivedMorph
            ? { ...state, meta: { ...state.meta, morph: archivedMorph } }
            : state,
        };
        const sessionOrder = s.sessionOrder.includes(sessionId) ? s.sessionOrder : [sessionId, ...s.sessionOrder];
        const permissionModes = { ...s.permissionModes };
        const archivedMode = archive.permissionMode;
        if (archivedMode && archivedMode !== "default") permissionModes[sessionId] = archivedMode;
        return {
          sessions,
          sessionOrder,
          activeSessionId: sessionId,
          settingsOpen: false,
          marketOpen: false,
          dashboardOpen: false,
          kernelHubOpen: false,
          workflowOpen: false,
          ...RIGHT_DOCKS_CLOSED,
          ...(archivedMorph
            ? { sessionMorph: { ...s.sessionMorph, [sessionId]: archivedMorph } }
            : {}),
          permissionModes,
        };
      });
      // 分析类归档：补写 Markdown 报告（只读会话靠 cwd 落盘）
      for (const runId of state.workflow.runOrder) {
        void get().maybeExportWorkflowReport(sessionId, runId);
      }
      // 自动恢复内核连接：仅「自动存档」（上次退出时会话仍活跃），
      // 手动归档保持只读。恢复复用 restartSession（带 kernelSessionId resume、
      // 迁移转写/白名单/权限模式，成功后删旧归档）；失败保留只读态 + 手动按钮。
      // 工作流归档：保留只读（含 Run/拓扑），勿自动 resume——否则会删档且易在下次重启前未刷盘而丢历史。
      const reason = archive.archiveReason ?? "auto";
      const kernel = archive.meta.kernel;
      const isWorkflowKernel = kernel === "workflow";
      if (reason === "auto" && !isWorkflowKernel) {
        if (get().creating) return; // 正在建/重启别的会话：留待下次打开再试（不熔断）
        if (autoResumeTried.has(sessionId)) return; // 失败熔断：本轮运行不再自动重试
        const kernelOk = get().kernels.some((k) => k.kernel === kernel && k.available);
        if (!kernelOk) {
          // 不熔断：用户装好/登录内核后再点开仍可自动恢复
          pushAppNotice(
            set,
            get,
            "warning",
            `内核 ${kernel} 不可用，已打开只读记录（安装或登录后可手动恢复）`,
          );
          return;
        }
        autoResumeTried.add(sessionId);
        void get().restartSession(sessionId).then((ok) => {
          if (!ok) {
            pushAppNotice(
              set,
              get,
              "warning",
              "自动恢复失败，已保留只读记录（可点击「恢复上下文」重试）",
            );
          }
        });
      }
    } catch (err) {
      pushAppNotice(set, get, "warning", `打开历史会话失败：${errText(err)}`);
    }
  },

  async deleteArchiveEntry(sessionId) {
    const { bridge } = get();
    if (!bridge) return;
    try {
      const r = await bridge.sessionArchiveDelete(sessionId);
      if (!r.ok) {
        pushAppNotice(set, get, "warning", r.error ?? "删除历史会话失败");
        return;
      }
      // 若该归档已作为只读视图打开，一并从列表移除
      set((s) => {
        if (!s.sessions[sessionId]?.meta.archived) return {};
        const sessions = { ...s.sessions };
        delete sessions[sessionId];
        const sessionOrder = s.sessionOrder.filter((id) => id !== sessionId);
        const activeSessionId = s.activeSessionId === sessionId ? (sessionOrder[0] ?? null) : s.activeSessionId;
        return { sessions, sessionOrder, activeSessionId };
      });
      await get().refreshArchives();
    } catch (err) {
      pushAppNotice(set, get, "warning", `删除历史会话失败：${errText(err)}`);
    }
  },

  async flushArchives() {
    const { bridge, sessions } = get();
    if (!bridge) return;
    for (const s of Object.values(sessions)) {
      if (s.meta.archived) continue;
      // 空会话不归档——与 closeSession 直接放弃保持一致
      if (!sessionWorthArchiving(s)) continue;
      // 脏检查：距上次成功归档没有新事件的会话跳过——
      // 5 分钟自动归档落地后，退出 2s 窗口内只需真正有变化的会话
      const mark = flushMarks.get(s.meta.sessionId);
      if (mark !== undefined && mark === eventCounts.get(s.meta.sessionId)) continue;
      try {
        await bridge.sessionArchive(toArchivedSession(s, "auto", get().permissionModes[s.meta.sessionId]));
        flushMarks.set(s.meta.sessionId, eventCounts.get(s.meta.sessionId) ?? 0);
      } catch {
        // 单会话失败不阻断其余刷盘
      }
    }
  },
}));

/** 内置终端事件归约（纯函数：bootstrap 订阅与测试共用）。 */

// 自动归档：每会话事件计数 + 上次成功归档时点的计数（flushArchives 脏检查）。
// 5 分钟自动归档落地后，退出 2s 刷盘窗口只处理真正有新事件的会话。
const eventCounts = new Map<string, number>();
const flushMarks = new Map<string, number>();
const AUTOSAVE_INTERVAL_MS = 5 * 60_000;
/** 自动恢复熔断：归档会话自动恢复失败一次后，本轮运行内不再自动重试
 *  （防「打开→失败→通知→再打开」循环；重启应用后熔断重置） */
const autoResumeTried = new Set<string>();

/**
 * 写回会话级能力白名单：names = null 表示该维度回到「跟随全局」。
 * 两个维度都回到跟随全局时删掉整个会话条目，避免设置里堆积空壳。
 */
async function saveSessionCaps(
  set: typeof useStore.setState,
  get: typeof useStore.getState,
  sessionId: string,
  kind: SessionCapKind,
  names: string[] | null,
): Promise<void> {
  const settings = get().settings;
  if (!settings) return;
  const next: SessionCaps = { ...(settings.sessionCaps?.[sessionId] ?? {}) };
  if (names === null) delete next[kind];
  else next[kind] = names;
  const sessionCaps = { ...(settings.sessionCaps ?? {}) };
  if (next.mcp === undefined && next.skills === undefined) delete sessionCaps[sessionId];
  else sessionCaps[sessionId] = next;
  await get().updateSettings({ sessionCaps });
}

/** 渲染层组件推一条全局通知（导出 HTML 等）。 */
export function notifyApp(level: AppNotice["level"], message: string): void {
  pushAppNotice(useStore.setState, useStore.getState, level, message);
}
