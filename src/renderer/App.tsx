import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useStore, NOTICE_TTL_MS } from "./store";
import type { KernelId } from "../shared/protocol";
import { kernelVisual } from "./components/KernelChips";
import { KernelSelect } from "./components/KernelSelect";
import { relTime } from "./components/SessionGroups";
import { shortPath } from "./components/TopBar";
import { Sidebar } from "./components/Sidebar";
import { StudySessionSidebar } from "./components/study/StudySessionSidebar";
import { isStudyAssistSession } from "../shared/study-reader";
import { NavRail } from "./components/NavRail";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { TopBar } from "./components/TopBar";
import { ChatView } from "./components/ChatView";
import { Composer } from "./components/Composer";
import { WorkspaceTabs } from "./components/WorkspaceTabs";
import { StatusBar } from "./components/StatusBar";
import { LanguageSelect } from "./components/LanguageSelect";
import { MorphStage } from "./components/MorphStage";
import { deriveMainColumnView } from "../shared/shell-morph";
import type { ShellSurfaceKind } from "./surface-region";
import { PermissionModal } from "./components/PermissionModal";
import { AutoAllowedNotice } from "./components/AutoAllowedNotice";
import { WorkflowGateModal } from "./components/WorkflowGateModal";
import { NoBridge } from "./components/NoBridge";
import { useKernelPickerState } from "./hooks/useKernelPickerState";
import { hasUsableProvider, isExternalCliKernel } from "../shared/default-kernel";
import { PI_INSTALL_CMD } from "../shared/kernel-install-hint";
import { ColdStartCard } from "./components/ColdStartCard";
import { useApplyTheme } from "./components/ThemePanel";
import { catalogModelsForKernel } from "../shared/model-catalog";
import type { ScopedWorkflow, WorkflowScope } from "../shared/workflow-scope";
import { pathsFromFileList } from "../shared/local-file-paths";
import { translateNotice, useLocale, useTranslation } from "./i18n";
import { CommandPalette } from "./components/CommandPalette";
import { ConfirmHost } from "./components/ui/ConfirmHost";
import { effectiveShortcut, loadCustomShortcuts, matchesShortcut } from "./shortcuts";
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronUp,
  Circle,
  CircleHelp,
  Copy,
  FileUp,
  FolderOpen,
  MessageSquare,
  Settings,
  TriangleAlert,
  Workflow,
  X,
} from "lucide-react";
import logoUrl from "../../assets/logo.png";

const WorkflowStudio = lazy(() => import("./components/WorkflowStudio").then((m) => ({ default: m.WorkflowStudio })));
const CockpitPanel = lazy(() => import("./components/CockpitPanel").then((m) => ({ default: m.CockpitPanel })));
const KernelHub = lazy(() => import("./components/KernelHub").then((m) => ({ default: m.KernelHub })));
const HelpPage = lazy(() => import("./components/HelpPage").then((m) => ({ default: m.HelpPage })));
const SettingsModal = lazy(() => import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })));
const FilePanel = lazy(() => import("./components/FilePanel").then((m) => ({ default: m.FilePanel })));
const OutputPreviewModal = lazy(() => import("./components/OutputPreviewModal").then((m) => ({ default: m.OutputPreviewModal })));
const TerminalPanel = lazy(() => import("./components/TerminalPanel").then((m) => ({ default: m.TerminalPanel })));
const WorkflowPanel = lazy(() => import("./components/WorkflowPanel").then((m) => ({ default: m.WorkflowPanel })));
const NotesPanel = lazy(() => import("./components/NotesPanel").then((m) => ({ default: m.NotesPanel })));
const KnowledgePanel = lazy(() => import("./components/KnowledgePanel").then((m) => ({ default: m.KnowledgePanel })));
const VasAgentPanel = lazy(() => import("./components/VasAgentPanel").then((m) => ({ default: m.VasAgentPanel })));
const SessionPanel = lazy(() => import("./components/SessionPanel").then((m) => ({ default: m.SessionPanel })));
const SessionResultPanel = lazy(() => import("./components/SessionResultPanel").then((m) => ({ default: m.SessionResultPanel })));
const RawLogDrawer = lazy(() => import("./components/RawLogDrawer").then((m) => ({ default: m.RawLogDrawer })));
const MorphPatchModal = lazy(() => import("./components/MorphPatchModal").then((m) => ({ default: m.MorphPatchModal })));
const PolicyPatchModal = lazy(() => import("./components/PolicyPatchModal").then((m) => ({ default: m.PolicyPatchModal })));
const QuitConfirmModal = lazy(() => import("./components/QuitConfirmModal").then((m) => ({ default: m.QuitConfirmModal })));
const ReviewTaskConfirmModal = lazy(() => import("./components/ReviewTaskConfirmModal").then((m) => ({ default: m.ReviewTaskConfirmModal })));
const CapabilityBindModal = lazy(() => import("./components/CapabilityBindModal").then((m) => ({ default: m.CapabilityBindModal })));
const FreeFlowLaunchModal = lazy(() => import("./components/FreeFlowLaunchModal").then((m) => ({ default: m.FreeFlowLaunchModal })));
const WorkflowPreflightModal = lazy(() => import("./components/WorkflowPreflightModal").then((m) => ({ default: m.WorkflowPreflightModal })));
const WorkflowProblemPromptHost = lazy(() => import("./components/WorkflowProblemPromptHost").then((m) => ({ default: m.WorkflowProblemPromptHost })));
const StudyReaderWorkspace = lazy(() =>
  import("./components/study/StudyReaderWorkspace").then((m) => ({ default: m.StudyReaderWorkspace })),
);

/**
 * F6 / Shift+F6 主区域地标焦点循环：
 * 按「导航轨 → 侧栏 → 主工作区 → 右侧抽屉」顺序在可见区域间切换焦点。
 */
export function cycleLandmarkFocus(reverse = false, root: ParentNode = document): boolean {
  const selectors = [
    "nav.nav-rail",
    "aside.sidebar",
    "main",
    "aside.file-panel, aside.session-panel, aside.vas-agent-panel, aside.notes-panel, aside.knowledge-panel",
  ];
  const landmarks: HTMLElement[] = [];
  for (const sel of selectors) {
    const el = root.querySelector<HTMLElement>(sel);
    if (el && !el.hidden && el.getAttribute("aria-hidden") !== "true") {
      landmarks.push(el);
    }
  }
  if (landmarks.length === 0) return false;
  const active = document.activeElement as HTMLElement | null;
  const curIdx = active ? landmarks.findIndex((lm) => lm.contains(active)) : -1;
  const nextIdx =
    curIdx < 0
      ? reverse
        ? landmarks.length - 1
        : 0
      : (curIdx + (reverse ? -1 : 1) + landmarks.length) % landmarks.length;
  const target = landmarks[nextIdx];
  const focusable = target.querySelector<HTMLElement>(
    'textarea:not([disabled]), input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"]), a[href]',
  );
  if (focusable) {
    focusable.focus();
  } else {
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus();
  }
  return true;
}

export function App() {
  useApplyTheme();
  const tr = useTranslation();
  const locale = useLocale();
  const language = useStore((s) => s.settings?.ui?.language ?? "zh-CN");
  const connection = useStore((s) => s.connection);
  const bootstrapError = useStore((s) => s.bootstrapError);
  const appNotices = useStore((s) => s.appNotices);
  const permissionDetailOpen = useStore((s) => s.permissionDetailOpen);
  const setPermissionDetailOpen = useStore((s) => s.setPermissionDetailOpen);
  const dismissAppNotice = useStore((s) => s.dismissAppNotice);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const paletteOpen = useStore((s) => s.paletteOpen);
  const setPaletteOpen = useStore((s) => s.setPaletteOpen);
  const dashboardOpen = useStore((s) => s.dashboardOpen);
  const kernelHubOpen = useStore((s) => s.kernelHubOpen);
  const workflowOpen = useStore((s) => s.workflowOpen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const marketOpen = useStore((s) => s.marketOpen);
  const filePanelOpen = useStore((s) => s.filePanelOpen);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const notesOpen = useStore((s) => s.notesOpen);
  const knowledgeOpen = useStore((s) => s.knowledgeOpen);
  const vasAgentOpen = useStore((s) => s.vasAgentOpen);
  const sessionPanelOpen = useStore((s) => s.sessionPanelOpen);
  const resultPanelOpen = useStore((s) => s.resultPanelOpen);
  const workflowTopologyOpen = useStore((s) => s.workflowTopologyOpen);
  const rawLogOpen = useStore((s) => s.rawLogOpen);
  const outputPreview = useStore((s) => s.outputPreview);
  const reviewTaskConfirm = useStore((s) => s.reviewTaskConfirm);
  const capabilityBindPrompt = useStore((s) => s.capabilityBindPrompt);
  const freeFlowLaunchPrompt = useStore((s) => s.freeFlowLaunchPrompt);
  const workflowPreflight = useStore((s) => s.workflowPreflight);
  const workflowProblemPrompt = useStore((s) => s.workflowProblemPrompt);
  const pendingMorphPatch = useStore((s) => s.pendingMorphPatch);
  const pendingPolicyPatch = useStore((s) => s.pendingPolicyPatch);
  const quitConfirm = useStore((s) => s.quitConfirm);
  const [helpOpen, setHelpOpen] = useState(false);
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed);
  const surfaceRegion = useStore((s) => s.surfaceRegion);
  const sessionMorph = useStore((s) =>
    activeSessionId ? s.sessionMorph[activeSessionId] : undefined,
  );
  const mainView = deriveMainColumnView({
    hasActiveSession: Boolean(activeSessionId),
    morph: sessionMorph ?? null,
    dashboardOpen,
    kernelHubOpen,
    workflowOpen,
  });
  const activeSurface: ShellSurfaceKind | null = settingsOpen
    ? "settings"
    : dashboardOpen
      ? "dashboard"
      : kernelHubOpen
        ? "kernelHub"
        : mainView === "workflow"
          ? "workflow"
          : null;
  const hasCompanionDrawer =
    filePanelOpen ||
    notesOpen ||
    knowledgeOpen ||
    sessionPanelOpen ||
    resultPanelOpen ||
    workflowTopologyOpen;
  const fullSurface = activeSurface !== null && surfaceRegion === "full";
  const studyHomeOpen = useStore((s) => s.studyHomeOpen);
  const studyReader = useStore((s) => s.studyReader);
  const isStudySessionView =
    !studyHomeOpen && Boolean(activeSessionId && isStudyAssistSession(studyReader, activeSessionId));
  // 两列/单主区互斥布局：
  // 1) 打开 设置 / 工作流 / 驾驶舱 / 内核中心（fullSurface）或 VAS Agent 时隐藏项目/会话左侧栏（它们自带内部导航或独占主区，避免视觉上出现三列）；
  // 2) 打开伴随抽屉（文件/笔记/知识/会话能力/结果/拓扑）时同样隐藏项目/会话左侧栏，仅保留「对话 + 抽屉」两列；
  // 3) 研读阅读态隐藏会话侧栏，避免点会话 setActive 无声退出研读；
  // 4) 回到对话态且有活动会话（或市场）时显示左侧栏，构成「项目/会话列表 + 对话」两列。
  const showSidebar =
    !studyHomeOpen &&
    !fullSurface &&
    !vasAgentOpen &&
    !hasCompanionDrawer &&
    (Boolean(activeSessionId) || activeSurface !== null || dashboardOpen || marketOpen);
  const baseView = activeSurface
    ? activeSessionId
      ? "chat"
      : "welcome"
    : mainView;

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  // 订阅收窄：只订活动会话对象——流式 chunk 更新其他会话时不再整壳重渲染
  // （原先是订阅整个 sessions map，任一会话任一事件都触发 App 树协调）。
  const active = useStore((s) => (activeSessionId ? s.sessions[activeSessionId] : undefined));

  // 全局快捷键：统一走 shortcuts.ts 注册表（支持用户在设置中自定义覆盖），外加 F6 区域焦点循环
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const st = useStore.getState();
        if (st.settingsOpen || st.dashboardOpen || st.kernelHubOpen || st.workflowOpen || st.vasAgentOpen) {
          useStore.setState({
            settingsOpen: false,
            dashboardOpen: false,
            kernelHubOpen: false,
            workflowOpen: false,
            vasAgentOpen: false,
          });
        }
        return;
      }
      if (e.key === "F6" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        cycleLandmarkFocus(e.shiftKey);
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) return;
      const overrides = loadCustomShortcuts();
      const st = useStore.getState();
      if (matchesShortcut(e, effectiveShortcut("newSession", overrides))) {
        e.preventDefault();
        void st.newSessionQuick();
      } else if (matchesShortcut(e, effectiveShortcut("commandPalette", overrides))) {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (matchesShortcut(e, effectiveShortcut("toggleSettings", overrides))) {
        e.preventDefault();
        st.toggleSettings();
      } else if (matchesShortcut(e, effectiveShortcut("toggleRawLog", overrides))) {
        e.preventDefault();
        st.toggleRawLog();
      } else if (matchesShortcut(e, effectiveShortcut("toggleFilePanel", overrides))) {
        e.preventDefault();
        st.toggleFilePanel();
      } else if (matchesShortcut(e, effectiveShortcut("toggleSessionPanel", overrides))) {
        e.preventDefault();
        st.toggleSessionPanel();
      } else if (matchesShortcut(e, effectiveShortcut("toggleDashboard", overrides))) {
        e.preventDefault();
        st.toggleDashboard();
      } else if (matchesShortcut(e, effectiveShortcut("toggleTerminal", overrides))) {
        e.preventDefault();
        st.toggleTerminal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (connection === "no-bridge") return <NoBridge />;
  if (connection === "bootstrap-failed") {
    return (
      <div className="welcome">
        <div className="welcome-card">
          <div className="welcome-logo"><TriangleAlert size={40} strokeWidth={1.6} /></div>
            <h1>{tr("初始化失败")}</h1>
            <p>{bootstrapError ?? tr("与主进程通信异常。")}</p>
            <p className="welcome-hint">{tr("请重启应用；若持续出现，请查看应用日志。")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell" data-vas-stage={vasAgentOpen ? "true" : undefined}>
      <NavRail canExpandSidebar={showSidebar && sidebarCollapsed} />
      {showSidebar ? (isStudySessionView ? <StudySessionSidebar /> : <Sidebar />) : null}
      <main className="main-col">
        <TopBar session={active} />
        <div className="main-stage" data-surface-region={activeSurface ? surfaceRegion : "none"}>
          <div
            className={`main-stage-base${fullSurface ? " is-surface-covered" : ""}`}
            aria-hidden={fullSurface || undefined}
          >
            <MorphStage
              viewKey={
                helpOpen
                  ? "help"
                  : studyHomeOpen
                    ? "study-home"
                    : baseView === "aspChat"
                      ? `asp-${active?.meta.sessionId ?? "none"}`
                      : active
                        ? `chat-${active.meta.sessionId}-${sessionMorph?.focus ?? "chat"}`
                        : "welcome"
              }
            >
              <Suspense fallback={<div className="view-loading" role="status">{tr("加载中…")}</div>}>
                <ErrorBoundary
                  key={
                    helpOpen
                      ? "help"
                      : studyHomeOpen
                        ? "study-home"
                        : `${baseView}-${active?.meta.sessionId ?? "welcome"}`
                  }
                  onReset={() => {
                    setHelpOpen(false);
                    useStore.setState({
                      activeSessionId: null,
                      studyHomeOpen: false,
                      workflowOpen: false,
                      dashboardOpen: false,
                      kernelHubOpen: false,
                      settingsOpen: false,
                      marketOpen: false,
                    });
                  }}
                >
                  {helpOpen ? (
                    <HelpPage onClose={() => setHelpOpen(false)} />
                  ) : studyHomeOpen ? (
                    <StudyReaderWorkspace />
                  ) : active ? (
                    <>
                      <WorkspaceTabs />
                      <ChatView session={active} />
                      <Composer session={active} />
                    </>
                  ) : (
                    <EmptyWelcome onOpenHelp={() => setHelpOpen(true)} />
                  )}
                </ErrorBoundary>
              </Suspense>
            </MorphStage>
          </div>
          {activeSurface ? (
            <div
              className={`shell-surface-layer shell-surface-layer--${surfaceRegion}${activeSurface === "settings" ? " settings-mask" : ""}`}
              data-testid="shell-surface-layer"
              data-surface={activeSurface}
              data-region={surfaceRegion}
            >
              <div className="shell-surface">
                <Suspense fallback={<div className="view-loading" role="status">{tr("加载中…")}</div>}>
                  <ErrorBoundary
                    key={activeSurface}
                    onReset={() => {
                      useStore.setState({
                        workflowOpen: false,
                        dashboardOpen: false,
                        kernelHubOpen: false,
                        settingsOpen: false,
                        marketOpen: false,
                      });
                    }}
                  >
                    {activeSurface === "workflow" ? (
                      <WorkflowStudio />
                    ) : activeSurface === "dashboard" ? (
                      <CockpitPanel />
                    ) : activeSurface === "kernelHub" ? (
                      <KernelHub />
                    ) : (
                      <SettingsModal />
                    )}
                  </ErrorBoundary>
                </Suspense>
              </div>
            </div>
          ) : null}
        </div>
        <Suspense fallback={null}>{terminalOpen && <TerminalPanel />}</Suspense>
        <StatusBar session={active} />
      </main>
      <Suspense fallback={null}>
        {filePanelOpen && <FilePanel />}
        {outputPreview && <OutputPreviewModal />}
        {notesOpen && <NotesPanel />}
        {knowledgeOpen && <KnowledgePanel />}
        {vasAgentOpen && <VasAgentPanel />}
        {sessionPanelOpen && <SessionPanel />}
        {resultPanelOpen && <SessionResultPanel />}
        {workflowTopologyOpen && <WorkflowPanel />}
      </Suspense>
      <div className="app-notices" role="region" aria-live="polite" aria-atomic="false" aria-label={tr("通知")}>
        {appNotices.map((n) => (
          <div
            key={n.id}
            className={`notice notice-${n.level}`}
            style={{ "--notice-ttl": `${NOTICE_TTL_MS[n.level]}ms` } as React.CSSProperties}
          >
            <span>{translateNotice(locale, n.message)}</span>
            <button className="notice-close" onClick={() => dismissAppNotice(n.id)} title={tr("关闭")}>
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
      <AutoAllowedNotice session={active} />
      <PermissionModal
        session={active}
        open={permissionDetailOpen}
        onClose={() => setPermissionDetailOpen(false)}
      />
      <WorkflowGateModal session={active} />
      <Suspense fallback={null}>
        {reviewTaskConfirm && <ReviewTaskConfirmModal />}
        {capabilityBindPrompt && <CapabilityBindModal />}
        {freeFlowLaunchPrompt && <FreeFlowLaunchModal />}
        {workflowPreflight && <WorkflowPreflightModal />}
        {workflowProblemPrompt && <WorkflowProblemPromptHost />}
        {pendingMorphPatch?.status === "pending" && <MorphPatchModal />}
        {pendingPolicyPatch?.status === "pending" && <PolicyPatchModal />}
        {quitConfirm && <QuitConfirmModal />}
      </Suspense>
      <Suspense fallback={null}>{rawLogOpen && <RawLogDrawer />}</Suspense>
      {paletteOpen && (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onOpenHelp={() => setHelpOpen(true)}
        />
      )}
      <ConfirmHost />
    </div>
  );
}

/** 欢迎「继续」区：默认预览条数 / 合并列表上限 */
const WELCOME_RECENTS_PREVIEW = 3;
const WELCOME_RECENTS_CAP = 12;

/**
 * 欢迎页 = 「开始会话」对话框。
 * 自建路径：会话 / 工作流 / 研读三选一；模式以带图标的 seat tab 切换。
 */
function EmptyWelcome({ onOpenHelp }: { onOpenHelp: () => void }) {
  const t = useTranslation();
  const tr = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const settings = useStore((s) => s.settings);
  const creating = useStore((s) => s.creating);
  const bridge = useStore((s) => s.bridge);
  const createSession = useStore((s) => s.createSession);
  const startArmedWorkflow = useStore((s) => s.startArmedWorkflow);
  const startArmedGlobalWorkflow = useStore((s) => s.startArmedGlobalWorkflow);
  const pickFolder = useStore((s) => s.pickFolder);
  const setActive = useStore((s) => s.setActive);
  const openArchive = useStore((s) => s.openArchive);
  const notify = useStore((s) => s.notify);
  const enqueueStudyPaper = useStore((s) => s.enqueueStudyPaper);
  const openStudyReader = useStore((s) => s.openStudyReader);
  const updateSettings = useStore((s) => s.updateSettings);
  const sessions = useStore((s) => s.sessions);
  const sessionOrder = useStore((s) => s.sessionOrder);
  const archives = useStore((s) => s.archives);
  const workflowLibraryTick = useStore((s) => s.workflowLibraryTick);
  /** 只跳过本次欢迎页挂载，不落盘。 */
  const [coldStartDismissed, setColdStartDismissed] = useState(false);

  type SeatMode = "chat" | "workflow" | "study";
  const studyModuleOn = settings?.ui.studyModule === true;
  const [seatMode, setSeatMode] = useState<SeatMode>("chat");
  const [studyId, setStudyId] = useState("");
  /** 本地论文绝对路径；选文件后启用「开始研读」，由主 CTA 入队。 */
  const [studyPaths, setStudyPaths] = useState<string[]>([]);
  const [studyBusy, setStudyBusy] = useState(false);
  const studyInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!studyModuleOn && seatMode === "study") setSeatMode("chat");
  }, [studyModuleOn, seatMode]);
  /** 继续区：默认折叠为约 3 条，手工展开其余 */
  const [recentsExpanded, setRecentsExpanded] = useState(false);

  // —— 自建会话：目录 +（对话：内核/模型 | 工作流：YAML）——
  const projects = useMemo(() => settings?.recentProjects ?? [], [settings?.recentProjects]);
  const [dir, setDir] = useState<string>(settings?.activeProjectPath ?? projects[0]?.path ?? "");
  const [workflowName, setWorkflowName] = useState("");
  const [workflowScope, setWorkflowScope] = useState<WorkflowScope>("project");
  const [workflowPrompt, setWorkflowPrompt] = useState("");
  /** 无头：有活动会话时后台跑，不切换当前视图 */
  const [workflowHeadless, setWorkflowHeadless] = useState(false);
  const [workflows, setWorkflows] = useState<ScopedWorkflow[]>([]);
  const [wfLoading, setWfLoading] = useState(false);
  /** 有目录时，列表返回前不算「已启用工作流为 0」，避免冷启动卡先闪一下。 */
  const [wfSettled, setWfSettled] = useState(false);
  const hasEnabledWorkflow = !dir ? false : wfSettled ? workflows.length > 0 : undefined;
  const picker = useKernelPickerState({ hasEnabledWorkflow });
  const available = picker.available;
  const kernel = picker.kernel;
  const setKernel = picker.setKernel;
  const model = picker.model;
  const setModel = picker.setModel;

  const probeDone = kernels.length > 0;
  const externalCliReady = kernels.some((k) => k.available && isExternalCliKernel(k.kernel));
  const usableProvider = hasUsableProvider(settings?.providers);
  const workflowsSettled = !dir || wfSettled;
  const showColdStart =
    probeDone &&
    workflowsSettled &&
    !coldStartDismissed &&
    !externalCliReady &&
    workflows.length === 0 &&
    !usableProvider;

  // 目录默认值收敛：挂载时 settings/recentProjects 可能尚未到达（dir 为空），
  // 或欢迎页常驻期间指针变化——到达/变化后自动补默认值，无需手工再选一遍
  useEffect(() => {
    if (dir) return;
    const fallback = settings?.activeProjectPath ?? projects[0]?.path;
    if (fallback) setDir(fallback);
  }, [dir, settings?.activeProjectPath, projects]);

  // 工作流列表：项目库 + 全局库（他项目提升的全局流在此可见）；仅已启用
  useEffect(() => {
    if (!bridge?.workflowScopedList || !dir) {
      setWorkflows([]);
      setWfLoading(false);
      setWfSettled(true);
      return;
    }
    let cancelled = false;
    setWfLoading(true);
    setWfSettled(false);
    void bridge.workflowScopedList({ cwd: dir }).then((r) => {
      if (cancelled) return;
      setWorkflows((r.workflows ?? []).filter((w) => w.enabled !== false));
      setWfLoading(false);
      setWfSettled(true);
    }).catch(() => {
      if (cancelled) return;
      setWorkflows([]);
      setWfLoading(false);
      setWfSettled(true);
    });
    return () => { cancelled = true; };
  }, [bridge, dir, workflowLibraryTick]);

  useEffect(() => {
    if (!workflowName) return;
    const still = workflows.some((w) => w.name === workflowName && w.scope === workflowScope);
    if (!still) {
      setWorkflowName("");
      setWorkflowScope("project");
    }
  }, [workflows, workflowName, workflowScope]);

  const modelOptions = useMemo(() => {
    if (!kernel || !settings) return [];
    // 与 catalog / 评审确认弹窗同源：claude 族、绑定套餐、llm 全路由、pi 绑定路由
    return catalogModelsForKernel(kernel as KernelId, settings).map((m) => ({
      id: m.id,
      context: m.contextWindow,
    }));
  }, [settings, kernel]);
  useEffect(() => {
    // llm：全套餐路由；pi：绑定套餐路由。有选项时自动落到首项；其余内核允许空=默认模型
    if (kernel === "llm" || kernel === "pi") {
      if (!model && modelOptions.length > 0) setModel(modelOptions[0].id);
      else if (model && modelOptions.length > 0 && !modelOptions.some((m) => m.id === model)) {
        setModel(modelOptions[0]?.id ?? "");
      }
      return;
    }
    if (model && !modelOptions.some((m) => m.id === model)) {
      setModel("");
    }
  }, [modelOptions, model, kernel, setModel]);

  // —— 继续上次会话：活跃（含配置与转写）+ 归档（恢复转写），按最近活动取前 N；UI 默认只露 3 条 ——
  const recents = useMemo(() => {
    const live = sessionOrder
      .map((id) => sessions[id])
      .filter((s): s is NonNullable<typeof s> => !!s)
      .map((s) => ({
        key: `live-${s.meta.sessionId}`,
        kind: "live" as const,
        id: s.meta.sessionId,
        title: s.meta.title,
        cwd: s.meta.cwd,
        kernel: s.meta.kernel,
        at: s.meta.lastActiveAt,
      }));
    const arch = archives.map((a) => ({
      key: `arch-${a.sessionId}`,
      kind: "archive" as const,
      id: a.sessionId,
      title: a.title,
      cwd: a.cwd,
      kernel: a.kernel,
      at: a.lastActiveAt || a.archivedAt,
    }));
    return [...live, ...arch].sort((a, b) => b.at - a.at).slice(0, WELCOME_RECENTS_CAP);
  }, [sessionOrder, sessions, archives]);
  const visibleRecents =
    recentsExpanded || recents.length <= WELCOME_RECENTS_PREVIEW
      ? recents
      : recents.slice(0, WELCOME_RECENTS_PREVIEW);
  const canToggleRecents = recents.length > WELCOME_RECENTS_PREVIEW;

  const startChat = (): void => {
    if (!kernel || !dir) return;
    if (kernel === "llm" && !model) return;
    const effectiveModel =
      modelOptions.length > 0
        ? (modelOptions.some((m) => m.id === model) ? model : undefined)
        : undefined;
    // 极致精简：启动不预挂形态模板；进会话后再经 MorphChrome 召唤武装
    void createSession({
      kernel: kernel as never,
      cwd: dir,
      model: effectiveModel || undefined,
    });
  };

  const startWorkflow = (): void => {
    if (!dir || !workflowName) return;
    const prompt = workflowPrompt.trim() || undefined;
    const headless = workflowHeadless || undefined;
    const run =
      workflowScope === "global"
        ? startArmedGlobalWorkflow({ name: workflowName, cwd: dir, prompt, headless })
        : startArmedWorkflow({ workflowName, cwd: dir, prompt, headless });
    void run.then((r) => {
      if (r.needsInput) return;
      if (!r.ok) notify("warning", r.error ?? t("启动工作流失败"));
    });
  };

  const collectStudyPaths = (files: FileList | null): string[] =>
    pathsFromFileList(files, bridge?.getPathForFile?.bind(bridge));

  /** 选文件后立即入队并进入研读阅读器（不停留在欢迎对话框）。 */
  const startStudyFiles = (files: FileList | null): void => {
    if (studyBusy) return;
    if (!dir) {
      notify("warning", t("请先选择项目目录"));
      if (studyInputRef.current) studyInputRef.current.value = "";
      return;
    }
    const paths = collectStudyPaths(files);
    if (studyInputRef.current) studyInputRef.current.value = "";
    if (paths.length === 0) {
      notify("warning", t("无法读取本地路径（请用桌面端选择文件）"));
      return;
    }
    setStudyPaths(paths);
    setStudyId("");
    void (async () => {
      setStudyBusy(true);
      try {
        if (dir !== settings?.activeProjectPath) {
          await updateSettings({ activeProjectPath: dir });
        }
        const r = await enqueueStudyPaper({ scope: "project", paths });
        if (!r.ok) {
          notify("warning", r.error ?? t("研读失败"));
          return;
        }
        notify("info", t("已加入研读队列：结构化后生成读后卡待确认"));
        setStudyPaths([]);
        openStudyReader({ paths, jobId: r.jobId });
      } finally {
        setStudyBusy(false);
      }
    })();
  };

  const startStudy = (): void => {
    if (!dir || studyBusy) return;
    const identifier = studyId.trim();
    const paths = studyPaths;
    if (!identifier && paths.length === 0) {
      notify("warning", t("请填写 DOI / arXiv / URL，或选择本地论文文件"));
      return;
    }
    void (async () => {
      setStudyBusy(true);
      try {
        if (dir !== settings?.activeProjectPath) {
          await updateSettings({ activeProjectPath: dir });
        }
        const r =
          paths.length > 0
            ? await enqueueStudyPaper({ scope: "project", paths })
            : await enqueueStudyPaper({ scope: "project", identifier });
        if (!r.ok) {
          notify("warning", r.error ?? t("研读失败"));
          return;
        }
        notify(
          "info",
          paths.length > 0
            ? t("已加入研读队列：结构化后生成读后卡待确认")
            : t("已加入研读队列：拉取元数据后生成读后卡"),
        );
        setStudyId("");
        setStudyPaths([]);
        openStudyReader({
          paths: paths.length ? paths : undefined,
          identifier: paths.length ? undefined : identifier,
          jobId: r.jobId,
        });
      } finally {
        setStudyBusy(false);
      }
    })();
  };

  const canStart =
    seatMode === "chat"
      ? available.length > 0 && !!dir && !!kernel && (kernel !== "llm" || !!model)
      : seatMode === "workflow"
        ? !!dir && !!workflowName
        : !!dir && (!!studyId.trim() || studyPaths.length > 0);

  const openProviderSettings = (): void => {
    useStore.getState().openSettingsSection("providers");
  };

  // Welcome CTA 四态状态机（就绪清单）：
  // 1. 无项目 -> 2. 内核未装 -> 3. 无模型（直连模式）-> 4. 就绪（唯一实心 accent）
  // 清单第 3 步与主 CTA 共享同一个 stepModelReady 口径，杜绝自相矛盾。
  const stepProjectReady = Boolean(dir);
  const stepKernelReady = Boolean(kernel && available.some((k) => k.kernel === kernel));
  const stepModelReady = kernel !== "llm" ? true : Boolean(model);

  const chatCtaState: "no-project" | "no-kernel" | "no-provider" | "ready" = !stepProjectReady
    ? "no-project"
    : !stepKernelReady
      ? "no-kernel"
      : !stepModelReady
        ? "no-provider"
        : "ready";

  const isCtaReady = seatMode === "chat" ? chatCtaState === "ready" : canStart;

  return (
    <div className="welcome">
      <div className="welcome-card welcome-dialog" data-testid="welcome-compose">
        <div className="welcome-logo">
          <img src={logoUrl} alt="" width={44} height={44} />
        </div>
        <div className="welcome-dialog-head">
          <h1>{tr("开始会话")}</h1>
          <LanguageSelect className="select welcome-language" testId="welcome-language" />
        </div>

        <div className="welcome-dialog-body">
          {/* 继续：有历史才显现，空态不占位堆砌；默认约 3 条，可展开/收起 */}
          {recents.length > 0 ? (
            <>
              <div className="welcome-sec-title">{tr("继续")}</div>
              <div className="welcome-recents" data-testid="welcome-recents">
                {visibleRecents.map((r) => {
                  const v = kernelVisual(r.kernel);
                  const Icon = v.icon;
                  return (
                    <button
                      key={r.key}
                      className="welcome-recent-row"
                      title={`${r.cwd}\n${tr("点击")}${r.kind === "live" ? tr("继续该会话（含配置与对话记录）") : tr("恢复归档会话")}`}
                      onClick={() => (r.kind === "live" ? setActive(r.id) : void openArchive(r.id))}
                    >
                      <Icon size={13} style={{ color: v.color }} />
                      <span className="welcome-recent-title">{r.title}</span>
                      <span className="welcome-recent-meta">
                        {r.cwd.split("/").pop()} · {relTime(r.at)}
                        {r.kind === "archive" ? ` · ${tr("归档")}` : ""}
                      </span>
                    </button>
                  );
                })}
                {canToggleRecents ? (
                  <button
                    type="button"
                    className="welcome-recents-more"
                    data-testid="welcome-recents-toggle"
                    aria-expanded={recentsExpanded}
                    onClick={() => setRecentsExpanded((v) => !v)}
                  >
                    {recentsExpanded ? (
                      <>
                        <ChevronUp size={12} aria-hidden />
                        {tr("收起")}
                      </>
                    ) : (
                      <>
                        <ChevronDown size={12} aria-hidden />
                        {`${tr("更多")}（${recents.length - WELCOME_RECENTS_PREVIEW}）`}
                      </>
                    )}
                  </button>
                ) : null}
              </div>
              <div className="welcome-divider"><span>{tr("或自建会话")}</span></div>
            </>
          ) : null}

          <div className="welcome-form">
            {/* 首次启动三步就绪清单（项目 → 内核 → 模型套餐）；状态完全从现有 settings/kernels 派生 */}
            {/* 非会话模式下仍保留占位（visibility:hidden，不可聚焦/不可读），避免 tab 切换时整卡高度跳变、居中后 tab 条上下抖动 */}
            {!showColdStart && (
              <div
                className={`welcome-checklist${seatMode === "chat" ? "" : " is-parked"}`}
                data-testid="welcome-readiness-checklist"
                aria-label={tr("就绪检查")}
                aria-hidden={seatMode === "chat" ? undefined : true}
              >
                <button
                  type="button"
                  className={`welcome-check-step${stepProjectReady ? " is-done" : " is-pending"}`}
                  data-testid="welcome-check-project"
                  onClick={() => void pickFolder().then((d) => { if (d) setDir(d); })}
                >
                  <span className="welcome-check-top">
                    {stepProjectReady ? <Check size={12} aria-hidden /> : <Circle size={12} aria-hidden />}
                    <span className="welcome-check-label">{tr("项目目录")}</span>
                  </span>
                  <span className="welcome-check-state">
                    {stepProjectReady ? (dir.split("/").pop() || dir) : tr("待配置")}
                  </span>
                </button>
                <span
                  className={`welcome-check-step${stepKernelReady ? " is-done" : " is-pending"}`}
                  data-testid="welcome-check-kernel"
                >
                  <span className="welcome-check-top">
                    {stepKernelReady ? <Check size={12} aria-hidden /> : <Circle size={12} aria-hidden />}
                    <span className="welcome-check-label">{tr("内核")}</span>
                  </span>
                  <span className="welcome-check-state">
                    {stepKernelReady
                      ? tr(available.find((k) => k.kernel === kernel)?.label ?? String(kernel))
                      : tr("待配置")}
                  </span>
                </span>
                <button
                  type="button"
                  className={`welcome-check-step${stepModelReady ? " is-done" : " is-pending"}`}
                  data-testid="welcome-check-model"
                  onClick={openProviderSettings}
                >
                  <span className="welcome-check-top">
                    {stepModelReady ? <Check size={12} aria-hidden /> : <Circle size={12} aria-hidden />}
                    <span className="welcome-check-label">{tr("模型")}</span>
                  </span>
                  <span className="welcome-check-state">
                    {model ? model : stepModelReady ? tr("已就绪") : tr("待配置")}
                  </span>
                </button>
              </div>
            )}
            <label className="welcome-field">
              <span className="welcome-field-k">{tr("项目目录")}</span>
              <select
                className="select welcome-select"
                value={dir}
                title={dir || tr("选择项目目录")}
                onChange={(e) => setDir(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.path} value={p.path} title={p.path}>
                    {p.displayName
                      ? `${p.displayName}（${shortPath(p.path, 46)}）`
                      : p.path.split("/").pop() ?? p.path}
                  </option>
                ))}
                {dir && !projects.some((p) => p.path === dir) && <option value={dir}>{dir}</option>}
              </select>
              <button
                className="btn btn-ghost welcome-browse-btn"
                title={tr("浏览选择目录")}
                disabled={creating}
                onClick={() => void pickFolder().then((d) => { if (d) setDir(d); })}
              >
                <FolderOpen size={13} aria-hidden />
                {tr("浏览…")}
              </button>
            </label>

            {showColdStart ? (
              <ColdStartCard
                creating={creating}
                dir={dir}
                onLater={() => setColdStartDismissed(true)}
                onImported={(picked) => {
                  if (picked.cwd) setDir(picked.cwd);
                  setWorkflowScope(picked.scope);
                  setWorkflowName(picked.name);
                  setSeatMode("workflow");
                }}
              />
            ) : (
            <div className="welcome-seat" data-mode={seatMode}>
              <div
                className="welcome-seat-tabs welcome-mode-tabs"
                role="tablist"
                aria-label={tr("启动方式")}
                data-testid="welcome-mode-switch"
              >
                <button
                  type="button"
                  role="tab"
                  id="welcome-tab-chat"
                  aria-selected={seatMode === "chat"}
                  aria-controls="welcome-panel-chat"
                  className={`welcome-seat-tab welcome-mode-tab welcome-mode-tab--chat${seatMode === "chat" ? " active" : ""}`}
                  data-testid="welcome-mode-chat"
                  disabled={creating}
                  title={tr("对话模式：选择内核与模型新建会话。切换到「工作流」可选用 YAML 并启动。")}
                  onClick={() => setSeatMode("chat")}
                >
                  <MessageSquare size={15} strokeWidth={2} aria-hidden="true" />
                  <span className="welcome-mode-tab-copy">
                    <span className="welcome-mode-tab-label">{tr("会话")}</span>
                    <span className="welcome-mode-tab-sub">{tr("选内核与模型")}</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  id="welcome-tab-workflow"
                  aria-selected={seatMode === "workflow"}
                  aria-controls="welcome-panel-workflow"
                  className={`welcome-seat-tab welcome-mode-tab welcome-mode-tab--workflow${seatMode === "workflow" ? " active" : ""}`}
                  data-testid="welcome-mode-workflow"
                  disabled={creating}
                  title={tr("工作流模式：与对话模式二选一；启动后将开始运行工作流。")}
                  onClick={() => setSeatMode("workflow")}
                >
                  <Workflow size={15} strokeWidth={2} aria-hidden="true" />
                  <span className="welcome-mode-tab-copy">
                    <span className="welcome-mode-tab-label">{tr("工作流")}</span>
                    <span className="welcome-mode-tab-sub">{tr("选 YAML 并运行")}</span>
                  </span>
                </button>
                {studyModuleOn && (
                  <button
                    type="button"
                    role="tab"
                    id="welcome-tab-study"
                    aria-selected={seatMode === "study"}
                    aria-controls="welcome-panel-study"
                    className={`welcome-seat-tab welcome-mode-tab welcome-mode-tab--study${seatMode === "study" ? " active" : ""}`}
                    data-testid="welcome-mode-study"
                    disabled={creating || studyBusy}
                    title={tr("研读模式：粘贴 DOI/arXiv 或选择本地论文，入队后进入阅读器；不新建聊天会话。")}
                    onClick={() => setSeatMode("study")}
                  >
                    <BookMarked size={15} strokeWidth={2} aria-hidden="true" />
                    <span className="welcome-mode-tab-copy">
                      <span className="welcome-mode-tab-label">{tr("研读")}</span>
                      <span className="welcome-mode-tab-sub">{tr("论文入队到知识库")}</span>
                    </span>
                  </button>
                )}
              </div>

              {seatMode === "chat" ? (
                <div
                  role="tabpanel"
                  id="welcome-panel-chat"
                  aria-labelledby="welcome-tab-chat"
                  className="welcome-seat-panel welcome-seat-panel--chat"
                  data-testid="welcome-panel-chat"
                >
                  <p className="welcome-mode-hint" data-testid="welcome-mode-hint">
                    {tr("会话模式")}
                  </p>
                  <div className="welcome-field">
                    <span className="welcome-field-k">{tr("下一会话内核")}</span>
                    {probeDone && !externalCliReady && kernel !== "llm" && kernel !== "workflow" ? (
                      <p className="kernel-install-hint" data-testid="welcome-kernel-gap">
                        {tr("本机没有可用的编码内核时，先安装 pi：")} <code>{PI_INSTALL_CMD}</code>
                      </p>
                    ) : null}
                    {available.length > 0 ? (
                      <div className="welcome-kernel-select">
                        <KernelSelect
                          value={kernel}
                          onChange={(k) => setKernel(k)}
                          disabled={creating}
                          title={
                            kernel
                              ? (available.find((k) => k.kernel === kernel)?.hint ?? tr("下一会话将使用的内核"))
                              : tr("选择可用内核")
                          }
                        />
                      </div>
                    ) : (
                      <span className="welcome-field-note">
                        {kernels.length > 0 ? tr("未检测到已安装的内核") : tr("检测内核中…")}
                      </span>
                    )}
                  </div>
                  {/* llm/pi 始终露出模型行（可空态）；其余仅在有目录项时显现 */}
                  {modelOptions.length > 0 || kernel === "llm" || kernel === "pi" ? (
                    <label className="welcome-field">
                      <span className="welcome-field-k">{tr("模型")}</span>
                      {modelOptions.length > 0 ? (
                        <select className="select welcome-select" value={model} onChange={(e) => setModel(e.target.value)}>
                          {kernel !== "llm" && kernel !== "pi" && (
                            <option value="">{tr("默认模型")}</option>
                          )}
                          {modelOptions.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.id}
                              {m.context ? ` · ${(m.context / 1000).toFixed(0)}k` : ""}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <button
                          type="button"
                          className="welcome-field-note welcome-field-link"
                          data-testid="welcome-configure-provider"
                          title={t("请先在设置「模型与套餐」启用 provider")}
                          onClick={openProviderSettings}
                        >
                          <Settings size={12} aria-hidden />
                          {tr("请先在设置中配置模型套餐")}
                        </button>
                      )}
                    </label>
                  ) : null}
                </div>
              ) : seatMode === "workflow" ? (
                <div
                  role="tabpanel"
                  id="welcome-panel-workflow"
                  aria-labelledby="welcome-tab-workflow"
                  className="welcome-seat-panel welcome-seat-panel--workflow"
                  data-testid="welcome-panel-workflow"
                >
                  <p className="welcome-mode-hint" data-testid="welcome-mode-hint">
                    {tr("工作流模式")}
                  </p>
                  <label className="welcome-field">
                    <span className="welcome-field-k">{tr("工作流")}</span>
                    {wfLoading ? (
                      <span className="welcome-field-note">{tr("加载中…")}</span>
                    ) : workflows.length > 0 ? (
                      <select
                        className="select welcome-select"
                        data-testid="welcome-workflow-select"
                        value={workflowName ? `${workflowScope}:${workflowName}` : ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (!v) {
                            setWorkflowName("");
                            setWorkflowScope("project");
                            return;
                          }
                          const colon = v.indexOf(":");
                          const scope = (colon > 0 ? v.slice(0, colon) : "project") as WorkflowScope;
                          const name = colon > 0 ? v.slice(colon + 1) : v;
                          setWorkflowScope(scope === "global" ? "global" : "project");
                          setWorkflowName(name);
                        }}
                      >
                        <option value="">{tr("选择工作流（项目库 / 全局库）")}</option>
                        {workflows.some((w) => w.scope === "project") && (
                          <optgroup label={tr("本项目工作流")}>
                            {workflows
                              .filter((w) => w.scope === "project")
                              .map((w) => (
                                <option key={`project:${w.name}`} value={`project:${w.name}`}>
                                  {w.name}
                                </option>
                              ))}
                          </optgroup>
                        )}
                        {workflows.some((w) => w.scope === "global") && (
                          <optgroup label={tr("全局工作流")}>
                            {workflows
                              .filter((w) => w.scope === "global")
                              .map((w) => (
                                <option key={`global:${w.name}`} value={`global:${w.name}`}>
                                  {w.name}
                                  {tr("（全局）")}
                                </option>
                              ))}
                          </optgroup>
                        )}
                      </select>
                    ) : (
                      <span className="welcome-field-note" title={dir ? `${dir}/.vca/workflows` : undefined}>
                        {dir
                          ? tr("暂无项目或全局工作流")
                          : tr("请先选择项目目录")}
                      </span>
                    )}
                  </label>
                  <label className="welcome-field welcome-field--multiline">
                    <span className="welcome-field-k">{tr("任务")}</span>
                    <textarea
                      className="input welcome-prompt-input"
                      rows={3}
                      placeholder={tr("可选：任务描述")}
                      value={workflowPrompt}
                      disabled={creating}
                      data-testid="welcome-workflow-prompt"
                      onChange={(e) => setWorkflowPrompt(e.target.value)}
                    />
                  </label>
                  <label
                    className="welcome-field welcome-headless"
                    data-testid="welcome-workflow-headless"
                    title={tr("后台运行（不切换当前视图）")}
                  >
                    <input
                      type="checkbox"
                      checked={workflowHeadless}
                      disabled={creating}
                      onChange={(e) => setWorkflowHeadless(e.target.checked)}
                    />
                    <span className="welcome-field-k">{tr("后台运行")}</span>
                  </label>
                </div>
              ) : (
                <div
                  role="tabpanel"
                  id="welcome-panel-study"
                  aria-labelledby="welcome-tab-study"
                  className="welcome-seat-panel welcome-seat-panel--study"
                  data-testid="welcome-panel-study"
                >
                  <p className="welcome-mode-hint" data-testid="welcome-mode-hint">
                    {tr("研读模式")}
                  </p>
                  <label className="welcome-field">
                    <span className="welcome-field-k">{tr("DOI / arXiv / URL")}</span>
                    <input
                      className="input welcome-select"
                      data-testid="welcome-study-id"
                      placeholder={tr("例如 10.xxxx/… 或 2301.00001")}
                      value={studyId}
                      disabled={creating || studyBusy}
                      onChange={(e) => setStudyId(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && canStart && !studyBusy) startStudy();
                      }}
                    />
                  </label>
                  <div className="welcome-field">
                    <span className="welcome-field-k">{tr("或本地论文")}</span>
                    <input
                      ref={studyInputRef}
                      type="file"
                      accept=".md,.markdown,.txt,.text,.html,.htm,.pdf"
                      multiple
                      hidden
                      data-testid="welcome-study-input"
                      onChange={(e) => startStudyFiles(e.target.files)}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost"
                      data-testid="welcome-study-pick-file"
                      disabled={creating || studyBusy || !dir}
                      onClick={() => studyInputRef.current?.click()}
                    >
                      <FileUp size={13} aria-hidden />
                      {tr("选择文件并研读")}
                    </button>
                    <span className="welcome-field-note">{tr("入队后进入阅读器；不新建聊天")}</span>
                  </div>
                </div>
              )}
            </div>
            )}
          </div>
        </div>

        <div className="welcome-dialog-actions">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="welcome-open-help"
            disabled={creating}
            onClick={onOpenHelp}
          >
            <CircleHelp size={13} aria-hidden />
            {tr("使用帮助")}
          </button>
          {!showColdStart && (
          <button
            type="button"
            className={`btn btn-primary${isCtaReady ? " btn-cta-solid" : ""} welcome-start-btn welcome-start-btn--${seatMode}`}
            data-testid="welcome-confirm-start"
            data-cta-state={seatMode === "chat" ? chatCtaState : isCtaReady ? "ready" : "pending"}
            disabled={(seatMode !== "chat" && !canStart) || creating || studyBusy}
            onClick={() => {
              if (seatMode === "chat") {
                if (chatCtaState === "no-project") {
                  void pickFolder().then((d) => { if (d) setDir(d); });
                } else if (chatCtaState === "no-kernel") {
                  void navigator.clipboard?.writeText(PI_INSTALL_CMD);
                  notify("info", tr("已复制"));
                } else if (chatCtaState === "no-provider") {
                  openProviderSettings();
                } else {
                  startChat();
                }
              } else if (seatMode === "workflow") startWorkflow();
              else startStudy();
            }}
          >
            {creating || studyBusy ? (
              tr("创建中…")
            ) : seatMode === "chat" ? (
              chatCtaState === "no-project" ? (
                <>
                  <FolderOpen size={14} strokeWidth={2} aria-hidden="true" />
                  {tr("选择项目目录")}
                </>
              ) : chatCtaState === "no-kernel" ? (
                <>
                  <Copy size={14} strokeWidth={2} aria-hidden="true" />
                  {tr("复制命令")}
                </>
              ) : chatCtaState === "no-provider" ? (
                <>
                  <Settings size={14} strokeWidth={2} aria-hidden="true" />
                  {tr("请先在设置中配置模型套餐")}
                </>
              ) : (
                <>
                  <MessageSquare size={14} strokeWidth={2} aria-hidden="true" />
                  {tr("开始会话")}
                </>
              )
            ) : seatMode === "workflow" ? (
              <>
                <Workflow size={14} strokeWidth={2} aria-hidden="true" />
                {tr("启动工作流")}
              </>
            ) : (
              <>
                <BookMarked size={14} strokeWidth={2} aria-hidden="true" />
                {tr("开始研读")}
              </>
            )}
          </button>
          )}
        </div>
      </div>
    </div>
  );
}
