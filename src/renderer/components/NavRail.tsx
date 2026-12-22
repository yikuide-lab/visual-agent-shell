import { useState } from "react";
import {
  BookMarked,
  BookOpen,
  Bot,
  Gauge,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Workflow,
} from "lucide-react";
import { useTranslation } from "../i18n";
import { formatShortcut } from "../shortcuts";
import { useStore } from "../store";
import { RIGHT_DOCKS_CLOSED, SHELL_SURFACES_CLOSED, sessionNeedsAttention } from "../store-helpers";
import { morphFocusOpensStudio } from "../../shared/shell-morph";
import { useResizableWidth } from "./Resizable";
import {
  personalityDisplayIcon,
  resolveActivePersonality,
} from "../../shared/vas-agent-personality";
import logoUrl from "../../../assets/logo.png";

const RAIL_LABELS_KEY = "vas.navRailExpanded";

function readRailExpanded(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(RAIL_LABELS_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * NavRail（外壳信息架构）：最左侧一级图标导航轨（支持展开文字标签）。
 * 一级入口：会话、工作流、研读、知识库、驾驶舱；底部：VAS Agent、设置。
 */
export function NavRail({ canExpandSidebar = false }: { canExpandSidebar?: boolean }) {
  const tr = useTranslation();
  const settingsOpen = useStore((s) => s.settingsOpen);
  const workflowOpen = useStore((s) => s.workflowOpen);
  const dashboardOpen = useStore((s) => s.dashboardOpen);
  const kernelHubOpen = useStore((s) => s.kernelHubOpen);
  const vasAgentOpen = useStore((s) => s.vasAgentOpen);
  const studyHomeOpen = useStore((s) => s.studyHomeOpen);
  const knowledgeOpen = useStore((s) => s.knowledgeOpen);
  const studyModuleOn = useStore((s) => s.settings?.ui.studyModule === true);
  const knowledgeModuleOn = useStore((s) => s.settings?.ui.knowledgeModule === true);
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed);
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed);
  const toggleSettings = useStore((s) => s.toggleSettings);
  const toggleWorkflow = useStore((s) => s.toggleWorkflow);
  const toggleDashboard = useStore((s) => s.toggleDashboard);
  const toggleVasAgent = useStore((s) => s.toggleVasAgent);
  const toggleKnowledge = useStore((s) => s.toggleKnowledge);
  const settings = useStore((s) => s.settings);
  const sessions = useStore((s) => s.sessions);
  const updateCheck = useStore((s) => s.updateCheck);
  const updateSeenVersion = useStore((s) => s.updateSeenVersion);
  const hasUpdate = Boolean(
    updateCheck &&
      (updateCheck.status === "available" || updateCheck.status === "forced") &&
      updateCheck.latest,
  );
  const showUpdateDot = Boolean(
    hasUpdate &&
      updateCheck?.latest &&
      (updateCheck.status === "forced" || updateSeenVersion !== updateCheck.latest.version),
  );
  const settingsLabel =
    hasUpdate && updateCheck?.latest
      ? `${tr("设置")} (${formatShortcut("mod+,")}) · ${tr("发现新版本 {0}").replace("{0}", updateCheck.latest.version)}`
      : `${tr("设置")} (${formatShortcut("mod+,")})`;
  const [railExpanded, setRailExpanded] = useState<boolean>(readRailExpanded);

  const toggleRailExpanded = () => {
    setRailExpanded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(RAIL_LABELS_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const pendingAttentionCount = Object.values(sessions).reduce(
    (acc, s) => acc + (s && sessionNeedsAttention(s) ? 1 : 0),
    0,
  );

  const vasAgentIcon = personalityDisplayIcon(
    resolveActivePersonality(
      settings?.vasAgent?.personalities,
      settings?.vasAgent?.activePersonalityId,
    ),
  );

  const [sidebarWidth] = useResizableWidth("sidebar", 280, 200, 560);
  const showFooterLabels = railExpanded || (!sidebarCollapsed && sidebarWidth >= 248);

  // KnowledgePanel 是右侧 dock 抽屉，不覆盖主列，因此不熄灭「会话」主视图高亮
  const isChatActive =
    !studyHomeOpen && !settingsOpen && !workflowOpen && !dashboardOpen && !kernelHubOpen;

  const openStudy = () => {
    useStore.setState({
      ...SHELL_SURFACES_CLOSED,
      ...RIGHT_DOCKS_CLOSED,
      studyHomeOpen: true,
      surfaceRegion: "full",
    });
  };

  const openChat = () => {
    const st = useStore.getState();
    const sid = st.activeSessionId;
    if (sid) {
      const morph = st.sessionMorph[sid];
      if (morph && morphFocusOpensStudio(morph.focus)) {
        st.setSessionMorphFocus(sid, "chat");
      }
    }
    const inStudy =
      st.studyHomeOpen ||
      Boolean(sid && st.studyReader.assistSessionIds?.includes(sid));
    if (inStudy) {
      st.leaveStudyToRegular();
    }
    useStore.setState({
      ...SHELL_SURFACES_CLOSED,
      ...RIGHT_DOCKS_CLOSED,
      surfaceRegion: "full",
    });
  };

  return (
    <nav
      className={`nav-rail${railExpanded ? " is-expanded" : ""}`}
      data-testid="nav-rail"
      aria-label={tr("主导航")}
    >
      <div className="nav-rail-brand" title="Visual Agent Shell">
        <img src={logoUrl} alt="VAS" width={28} height={28} />
        {railExpanded && <span className="nav-rail-brand-text">VAS</span>}
      </div>

      {canExpandSidebar && (
        <button
          type="button"
          className="nav-rail-item nav-rail-expand-sidebar"
          onClick={toggleSidebarCollapsed}
          title={tr("展开侧栏")}
          aria-label={tr("展开侧栏")}
          data-testid="sidebar-collapse-toggle"
        >
          <PanelLeftOpen size={18} />
          {railExpanded && <span className="nav-rail-label">{tr("展开侧栏")}</span>}
        </button>
      )}

      <div
        className={`nav-rail-group${!showFooterLabels ? " is-icon-only" : ""}`}
        data-testid="sidebar-nav"
        data-footer-mode={showFooterLabels ? "labeled" : "icon"}
      >
        <button
          type="button"
          className={`nav-rail-item ${isChatActive ? "active" : ""}`}
          onClick={openChat}
          title={tr("会话")}
          aria-label={tr("会话")}
          aria-pressed={isChatActive}
          data-testid="nav-rail-chat"
        >
          <MessageSquare size={18} />
          {showFooterLabels && <span className="nav-rail-label">{tr("会话")}</span>}
        </button>

        <button
          type="button"
          className={`nav-rail-item ${workflowOpen ? "active" : ""}`}
          onClick={toggleWorkflow}
          title={tr("工作流")}
          aria-label={tr("工作流")}
          aria-pressed={workflowOpen}
          data-testid="sidebar-footer-workflow"
        >
          <Workflow size={18} />
          {showFooterLabels && <span className="sidebar-footer-label nav-rail-label">{tr("工作流")}</span>}
        </button>

        {studyModuleOn && (
          <button
            type="button"
            className={`nav-rail-item ${studyHomeOpen ? "active" : ""}`}
            onClick={openStudy}
            title={tr("研读")}
            aria-label={tr("研读")}
            aria-pressed={studyHomeOpen}
            data-testid="nav-rail-study"
          >
            <BookOpen size={18} />
            {showFooterLabels && <span className="nav-rail-label">{tr("研读")}</span>}
          </button>
        )}

        {knowledgeModuleOn && (
          <button
            type="button"
            className={`nav-rail-item ${knowledgeOpen ? "active" : ""}`}
            onClick={toggleKnowledge}
            title={tr("知识库")}
            aria-label={tr("知识库")}
            aria-pressed={knowledgeOpen}
            data-testid="nav-rail-knowledge"
          >
            <BookMarked size={18} />
            {showFooterLabels && <span className="nav-rail-label">{tr("知识库")}</span>}
          </button>
        )}

        <button
          type="button"
          className={`nav-rail-item ${dashboardOpen ? "active" : ""}`}
          onClick={toggleDashboard}
          title={`${tr("驾驶舱")} (${formatShortcut("mod+D")})`}
          aria-label={tr("驾驶舱")}
          aria-pressed={dashboardOpen}
          data-testid="sidebar-footer-dashboard"
        >
          <Gauge size={18} />
          {pendingAttentionCount > 0 && (
            <span className="nav-rail-badge" data-testid="nav-rail-dashboard-badge">
              {pendingAttentionCount}
            </span>
          )}
          {showFooterLabels && <span className="sidebar-footer-label nav-rail-label">{tr("驾驶舱")}</span>}
        </button>
      </div>

      <div className="nav-rail-bottom">
        <button
          type="button"
          className={`nav-rail-item ${vasAgentOpen ? "active" : ""}`}
          onClick={toggleVasAgent}
          title={tr("VAS Agent（壳层助手）")}
          aria-label={tr("VAS Agent（壳层助手）")}
          aria-pressed={vasAgentOpen}
          data-testid="nav-rail-vas-agent"
        >
          {vasAgentIcon ? (
            <span className="vas-agent-personality-emoji" style={{ fontSize: 16 }} aria-hidden>
              {vasAgentIcon}
            </span>
          ) : (
            <Bot size={18} />
          )}
          {showFooterLabels && <span className="nav-rail-label">{tr("VAS Agent")}</span>}
        </button>

        <button
          type="button"
          className={`nav-rail-item ${settingsOpen ? "active" : ""}`}
          onClick={toggleSettings}
          title={settingsLabel}
          aria-label={settingsLabel}
          aria-pressed={settingsOpen}
          data-testid="sidebar-footer-settings"
        >
          <Settings size={18} />
          {showUpdateDot && (
            <span
              className={`nav-rail-update-dot${updateCheck?.status === "forced" ? " is-forced" : ""}`}
              data-testid="nav-rail-update-badge"
              aria-hidden
            />
          )}
          {railExpanded && <span className="nav-rail-label">{tr("设置")}</span>}
        </button>

        <button
          type="button"
          className="nav-rail-item nav-rail-labels-toggle"
          onClick={toggleRailExpanded}
          title={railExpanded ? tr("收起导航标签") : tr("展开导航标签")}
          aria-label={railExpanded ? tr("收起导航标签") : tr("展开导航标签")}
          aria-pressed={railExpanded}
          data-testid="nav-rail-labels-toggle"
        >
          {railExpanded ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        </button>
      </div>
    </nav>
  );
}
