import { useEffect, useMemo, useRef, useState } from "react";
import { notifyApp, useStore } from "../store";
import { requestConfirm } from "./ui/ConfirmHost";
import type { SessionState } from "../store";
import {
  Archive,
  Bell,
  BookMarked,
  Bot,
  Check,
  Copy,
  FileCode2,
  FileDown,
  FolderOpen,
  Gauge,
  GitBranch,
  LayoutGrid,
  Map,
  Maximize2,
  Minimize2,
  NotebookPen,
  PackageCheck,
  Pencil,
  Pin,
  PinOff,
  ScrollText,
  Share2,
  ShieldCheck,
  SquareTerminal,
  Trash2,
} from "lucide-react";
import { relTime } from "./SessionGroups";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import { formatShortcut } from "../shortcuts";
import { workspaceProjectPath } from "../../shared/workspace";
import { workspaceIssueLabel } from "../i18n-workspace";
import { LearningProgressChip } from "./LearningProgressChip";
import { hasStudyContext } from "../../shared/study-reader";

/** 长路径缩短（纯函数，可直测）：保头保尾 + 中间省略，总长不超过 max。 */
export function shortPath(p: string, max = 34): string {
  if (p.length <= max) return p;
  let tail = p.slice(-Math.max(12, Math.ceil(max * 0.55)));
  // 尽量让尾段从 "/" 边界开始（如 /visual-agent-shell），避免切在目录名中间
  const slash = tail.indexOf("/");
  if (slash > 0 && slash <= 5) tail = tail.slice(slash);
  const head = p.slice(0, Math.max(4, max - tail.length - 1));
  return `${head}…${tail}`;
}

/** 展示标题：剥掉历史版本遗留的「内核 · 」前缀（内核已在右侧选择器展示）。 */
export function displayTitle(title: string, kernel: string): string {
  const prefix = `${kernel} · `;
  return title.startsWith(prefix) ? title.slice(prefix.length) : title;
}

/** 目录图标 → 悬浮项目卡：项目名/路径/分支/最近活动/活动统计。 */
function ProjectCard({ cwd, displayName }: { cwd: string; displayName: string }) {
  const tr = useTranslation();
  const locale = useLocale();
  const sessions = useStore((s) => s.sessions);
  const sessionOrder = useStore((s) => s.sessionOrder);
  const archives = useStore((s) => s.archives);
  const bridge = useStore((s) => s.bridge);
  const [branch, setBranch] = useState<string | null | undefined>(undefined); // undefined=加载中

  useEffect(() => {
    let alive = true;
    setBranch(undefined);
    if (!bridge || typeof bridge.projectGitInfo !== "function") {
      setBranch(null);
      return;
    }
    void bridge.projectGitInfo({ cwd }).then((r) => {
      if (alive) setBranch(r.ok ? (r.branch ?? null) : null);
    });
    return () => {
      alive = false;
    };
  }, [cwd, bridge]);

  const stats = useMemo(() => {
    const live = sessionOrder
      .map((id) => sessions[id])
      .filter((s): s is NonNullable<typeof s> => !!s && workspaceProjectPath(s.meta) === cwd);
    const arch = archives.filter((a) => (a.projectCwd ?? a.cwd) === cwd);
    const lastActive = Math.max(
      0,
      ...live.map((s) => s.meta.lastActiveAt),
      ...arch.map((a) => a.lastActiveAt || a.archivedAt),
    );
    const messages = live.reduce((n, s) => n + s.items.length, 0);
    return { live: live.length, arch: arch.length, messages, lastActive };
  }, [sessions, sessionOrder, archives, cwd]);

  return (
    <div className="proj-card" role="tooltip">
      <div className="proj-card-name" title={cwd}>
        {displayName}
      </div>
      <div className="proj-card-path" title={cwd}>
        {shortPath(cwd, 52)}
      </div>
      <div className="proj-card-row">
        <GitBranch size={11} />
        <span>{branch === undefined ? tr("读取分支…") : branch ?? tr("非 git 仓库")}</span>
      </div>
      <div className="proj-card-row">
        <span className="proj-card-k">{tr("最近活动")}</span>
        <span>{stats.lastActive > 0 ? relTime(stats.lastActive, Date.now(), locale) : "—"}</span> {/* eslint-disable-line react-hooks/purity */}
      </div>
      <div className="proj-card-row">
        <span className="proj-card-k">{tr("活动统计")}</span>
        <span>
          {stats.live} {tr("个会话")} · {stats.arch} {tr("归档")} · {stats.messages} {tr("条消息")}
        </span>
      </div>
    </div>
  );
}

/** TopBar 图标下拉（任务菜单 / 面板切换共用）：外点/Escape 关闭，右对齐弹层。 */
function TopDropdown({
  icon: Icon,
  title,
  on,
  children,
}: {
  icon: typeof Bot;
  title: string;
  on?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="topbar-hover-wrap" ref={ref}>
      <button
        className={`topbar-icon-btn ${on ? "on" : ""}`}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon size={13} />
      </button>
      {open && (
        <div className="sg-dd topbar-dd" role="menu" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

/** 面板/动作菜单行：前置图标 + 文案，open 态右侧打勾。 */
function ActionMenuItem({
  icon: RowIcon,
  label,
  tip,
  active,
  disabled,
  onRun,
}: {
  icon?: typeof Bot;
  label: string;
  tip?: string;
  active?: boolean;
  disabled?: boolean;
  onRun: () => void;
}) {
  return (
    <button
      className={`sg-dd-item topbar-dd-item ${active ? "cur" : ""}`}
      role="menuitem"
      title={tip}
      disabled={disabled}
      onClick={onRun}
    >
      <span className="sg-dd-check">
        {RowIcon ? <RowIcon size={11} /> : null}
      </span>
      <span className="sg-dd-text">{label}</span>
      {active && (
        <span className="topbar-dd-mark">
          <Check size={11} />
        </span>
      )}
    </button>
  );
}

export function TopBar({ session }: { session?: SessionState }) {
  const t = useTranslation();
  const tr = useTranslation();
  const locale = useLocale();
  const exportActiveSession = useStore((s) => s.exportActiveSession);
  const exportActiveSessionHtml = useStore((s) => s.exportActiveSessionHtml);
  const closeSession = useStore((s) => s.closeSession);
  const renameSession = useStore((s) => s.renameSession);
  const toggleSessionPin = useStore((s) => s.toggleSessionPin);
  const openInFileManager = useStore((s) => s.openInFileManager);
  const openExternalTerminal = useStore((s) => s.openExternalTerminal);
  const toggleFilePanel = useStore((s) => s.toggleFilePanel);
  const toggleTerminal = useStore((s) => s.toggleTerminal);
  const toggleNotes = useStore((s) => s.toggleNotes);
  const toggleKnowledge = useStore((s) => s.toggleKnowledge);
  const knowledgeOpen = useStore((s) => s.knowledgeOpen);
  const toggleSessionPanel = useStore((s) => s.toggleSessionPanel);
  const toggleResultPanel = useStore((s) => s.toggleResultPanel);
  const resultPanelOpen = useStore((s) => s.resultPanelOpen);
  const toggleWorkflowTopology = useStore((s) => s.toggleWorkflowTopology);
  const workflowTopologyOpen = useStore((s) => s.workflowTopologyOpen);
  const toggleRawLog = useStore((s) => s.toggleRawLog);
  const filePanelOpen = useStore((s) => s.filePanelOpen);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const notesOpen = useStore((s) => s.notesOpen);
  const sessionPanelOpen = useStore((s) => s.sessionPanelOpen);
  const rawLogOpen = useStore((s) => s.rawLogOpen);
  const vasAgentOpen = useStore((s) => s.vasAgentOpen);
  const toggleVasAgent = useStore((s) => s.toggleVasAgent);
  const windowMaximized = useStore((s) => s.windowMaximized);
  const toggleWindowMaximize = useStore((s) => s.toggleWindowMaximize);
  const studyHomeOpen = useStore((s) => s.studyHomeOpen);
  const studyReader = useStore((s) => s.studyReader);
  const returnToStudyReader = useStore((s) => s.returnToStudyReader);
  const showReturnStudy = !studyHomeOpen && hasStudyContext(studyReader);
  const pinnedList = useStore((s) => s.settings?.pinnedSessions);
  const settings = useStore((s) => s.settings);
  const settingsProjects = useStore((s) => s.settings?.recentProjects);
  const noticeLog = useStore((s) => s.noticeLog);
  const markAllNoticesRead = useStore((s) => s.markAllNoticesRead);
  const clearNoticeLog = useStore((s) => s.clearNoticeLog);
  const bridge = useStore((s) => s.bridge);
  const workflowOpen = useStore((s) => s.workflowOpen);
  const dashboardOpen = useStore((s) => s.dashboardOpen);
  const kernelHubOpen = useStore((s) => s.kernelHubOpen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const surfaceTitle = workflowOpen
    ? tr("工作流")
    : dashboardOpen
      ? tr("驾驶舱")
      : kernelHubOpen
        ? tr("内核中心")
        : settingsOpen
          ? tr("设置")
          : null;

  // 项目卡（hover 延迟开关）与重命名编辑态；任务菜单/面板菜单由 TopDropdown 自管
  const [cardOpen, setCardOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);
  const hoverTimers = useRef<{ open?: ReturnType<typeof setTimeout>; close?: ReturnType<typeof setTimeout> }>({});
const titleRef = useRef<HTMLSpanElement>(null);
  // 通知中心：铃�下拉；外点/Escape 关闭，打开即全部标记已读
  useEffect(() => {
    if (!bellOpen) return;
    const onDown = (e: MouseEvent): void => {
      if (!bellRef.current?.contains(e.target as Node)) setBellOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setBellOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [bellOpen]);

  if (!session) {
    return (
      <header className="topbar">
        <span className="topbar-title">{surfaceTitle ?? "Visual Agent Shell"}</span>
        <div className="topbar-right">
          {showReturnStudy ? (
            <button
              type="button"
              className="topbar-action-btn"
              data-testid="topbar-return-study"
              onClick={() => returnToStudyReader()}
              title={t("返回研读")}
            >
              <BookMarked size={13} aria-hidden />
              <span>{t("返回研读")}</span>
            </button>
          ) : null}
          <LearningProgressChip />
          {/* 无会话态保留窗口控制（面板入口依赖会话，分享无对象） */}
          <button
            className="topbar-action-btn"
            onClick={toggleWindowMaximize}
            title={tr(windowMaximized ? t("还原窗口") : t("最大化窗口"))}
            aria-label={tr(windowMaximized ? t("还原窗口") : t("最大化窗口"))}
          >
            {windowMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </header>
    );
  }

  const sessionDot: "ok" | "busy" | "off" | "error" = session.closed
    ? "off"
    : session.busy || session.permissions.length > 0
      ? "busy"
      : session.notices.some((n) => n.level === "error")
        ? "error"
        : "ok";
  const pending = session.permissions.length;
  const sessionStatusLabel = session.meta.archived
    ? tr("归档")
    : session.closed
      ? tr("已结束")
      : session.busy
        ? tr("运行中")
        : sessionDot === "error"
          ? tr("异常")
          : tr("空闲");
  const statusTip = `${tr("状态：")}${sessionStatusLabel}${pending > 0 ? ` · ${pending} ${tr("个待授权")}` : ""}`;

  const cwd = session.meta.cwd;
  const projectCwd = workspaceProjectPath(session.meta);
  const projectName =
    settingsProjects?.find((p) => p.path === projectCwd)?.displayName ?? projectCwd.split(/[\\/]/).pop() ?? projectCwd;
  const pinned = pinnedList?.includes(session.meta.sessionId) ?? false;
  const title = displayTitle(session.meta.title, session.meta.kernel);

  const openCard = (): void => {
    clearTimeout(hoverTimers.current.close);
    if (!cardOpen) hoverTimers.current.open = setTimeout(() => setCardOpen(true), 250);
  };
  const closeCard = (): void => {
    clearTimeout(hoverTimers.current.open);
    hoverTimers.current.close = setTimeout(() => setCardOpen(false), 150);
  };
  const startRename = (): void => {
    setDraft(session.meta.title);
    setEditing(true);
  };
  const commitRename = (): void => {
    setEditing(false);
    if (draft.trim() && draft.trim() !== session.meta.title) {
      renameSession(session.meta.sessionId, draft);
    }
  };

  const menuItems: { icon: typeof Pin; label: string; run: () => void; disabled?: boolean }[] = [
    {
      icon: pinned ? PinOff : Pin,
      label: tr(pinned ? t("取消置顶") : t("置顶会话")),
      run: () => toggleSessionPin(session.meta.sessionId),
    },
    { icon: Pencil, label: tr("重命名会话"), run: startRename },
    {
      icon: Archive,
      label: tr("归档会话"),
      run: () => {
        void (async () => {
          if (
            !(await requestConfirm({
              message: tr("确认关闭会话「{0}」？进行中的任务会被中断；会话移入归档，可随时恢复。").replace(
                "{0}",
                session.meta.title,
              ),
              danger: true,
            }))
          ) {
            return;
          }
          void closeSession(session.meta.sessionId);
        })();
      },
      disabled: session.meta.archived,
    },
    { icon: FolderOpen, label: tr("在文件浏览器中打开"), run: () => openInFileManager(cwd) },
    { icon: SquareTerminal, label: tr("在 Shell 中打开"), run: () => openExternalTerminal(cwd) },
    {
      icon: Copy,
      label: tr("复制路径"),
      run: () => void navigator.clipboard?.writeText(cwd),
    },
    {
      icon: Share2,
      label: tr("分享 / 导出会话为 Markdown"),
      run: exportActiveSession,
      disabled: session.meta.archived,
    },
    {
      icon: FileDown,
      label: tr("分享 / 导出会话为 HTML"),
      run: () => void exportActiveSessionHtml(),
      disabled: session.meta.archived,
    },
  ];

  const wsInfo = session.meta.workspace;
  if (wsInfo?.backend === "git-worktree" && !session.meta.archived) {
    menuItems.push({
      icon: GitBranch,
      label: tr("合并回主工作区"),
      // 回合进行中合并会把半成品提交进分支：先等回合结束
      disabled: session.busy || session.permissions.length > 0,
      run: () => {
        if (!bridge) return;
        notifyApp("info", tr("合并中…"));
        void bridge.workspaceMerge(session.meta.sessionId).then((r) => {
          if (r.ok) {
            notifyApp("info", tr("合并成功（分支 {0}）").replace("{0}", r.branch ?? ""));
          } else {
            const detail = workspaceIssueLabel(tr, r.errorCode ? { code: r.errorCode, detail: r.error } : undefined);
            notifyApp("error", `${tr("合并失败")} · ${detail}`);
          }
        });
      },
    });
  }
  if (wsInfo?.backend === "layerfs" && !session.meta.archived) {
    menuItems.push({
      icon: PackageCheck,
      label: tr("提交 LayerFS 状态"),
      disabled: session.busy || session.permissions.length > 0,
      run: () => {
        if (!bridge) return;
        void bridge.workspaceCommit(session.meta.sessionId).then((r) => {
          if (r.ok) notifyApp("info", tr("已提交到 LayerFS 分支"));
          else notifyApp("error", `${tr("提交失败")} · ${workspaceIssueLabel(tr, r.error)}`);
        });
      },
    });
    menuItems.push({
      icon: PackageCheck,
      label: tr("查看 LayerFS 冲突"),
      disabled: session.busy || session.permissions.length > 0,
      run: () => {
        if (!bridge?.workspaceConflicts) return;
        void bridge.workspaceConflicts(session.meta.sessionId).then((r) => {
          if (r.ok) {
            const body = (r.text ?? "").trim() || tr("（无冲突条目）");
            notifyApp("info", `${tr("LayerFS 冲突")}\n${body.slice(0, 800)}`);
          } else {
            notifyApp("error", `${tr("无法列出冲突")} · ${workspaceIssueLabel(tr, r.error)}`);
          }
        });
      },
    });
    menuItems.push({
      icon: PackageCheck,
      label: tr("发布到 LayerStack"),
      disabled: session.busy || session.permissions.length > 0,
      run: () => {
        if (!bridge?.workspacePublish) return;
        notifyApp("info", tr("发布中…"));
        void bridge.workspacePublish(session.meta.sessionId).then((r) => {
          if (r.ok) {
            notifyApp("info", tr("已发布为新 Layer"));
          } else {
            notifyApp("error", `${tr("发布失败")} · ${workspaceIssueLabel(tr, r.error)}`);
          }
        });
      },
    });
  }

  return (
    <header className="topbar">
      {/* 单行信息带：目录图标(悬浮项目卡) · 标题(自动摘要/可重命名) · 任务菜单 · 沙箱图标 · 状态点 */}
      <div className="topbar-left">
        <div
          className="topbar-hover-wrap"
          onMouseEnter={openCard}
          onMouseLeave={closeCard}
        >
          <button
            className="topbar-icon-btn"
            title={t("项目：{0}").replace("{0}", String(projectName))}
            aria-label={t("项目：{0}").replace("{0}", String(projectName))}
            onClick={() => setCardOpen((v) => !v)}
          >
            <FolderOpen size={13} />
          </button>
          {cardOpen && <ProjectCard cwd={cwd} displayName={projectName} />}
        </div>
        {editing ? (
          <input
            className="input topbar-title-input"
            value={draft}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              if (e.key === "Escape") setEditing(false);
            }}
            onFocus={(e) => e.currentTarget.select()}
          />
        ) : (
          <span className="topbar-title" ref={titleRef} title={surfaceTitle ?? session.meta.title}>
            {surfaceTitle ?? title}
            {!surfaceTitle && pinned && <Pin size={10} className="topbar-pin-mark" />}
          </span>
        )}
        <TopDropdown icon={Bot} title={tr("会话任务菜单")}>
          {menuItems.map((it) => (
            <ActionMenuItem
              key={it.label}
              icon={it.icon}
              label={it.label}
              disabled={it.disabled}
              onRun={it.run}
            />
          ))}
        </TopDropdown>
        <span
          className="topbar-badge topbar-badge-icon"
          title={t("沙箱：经壳的文件读写限制在会话目录内；内核以白名单程序启动（设置 → 安全与数据）")}
          aria-label={t("沙箱")}
        >
          <ShieldCheck size={11} />
        </span>
        <span className={`topbar-status-pill st-${sessionDot}`} title={statusTip} aria-label={statusTip}>
          <span className="dot" />
        </span>
      </div>
      <div className="topbar-right">
        {showReturnStudy ? (
          <button
            type="button"
            className="topbar-action-btn"
            data-testid="topbar-return-study"
            onClick={() => returnToStudyReader()}
            title={t("返回研读")}
          >
            <BookMarked size={13} aria-hidden />
            <span>{t("返回研读")}</span>
          </button>
        ) : null}
        <LearningProgressChip />
        {/* 内核/模型/模式选择已移入 Composer 底部芯片行（与上下文/权限同区） */}
        <div className="topbar-actions">
          {/* 通知中心：有历史通知才出现；未读徽标，点开即读 */}
          {noticeLog.length > 0 && (
            <div className="topbar-hover-wrap" ref={bellRef}>
              <button
                className="topbar-icon-btn topbar-bell"
                title={`${tr("通知中心")}（${tr("未读")} ${noticeLog.filter((n) => !n.read).length}）`}
                aria-label={tr("通知中心")}
                onClick={() => {
                  setBellOpen((v) => !v);
                  if (!bellOpen) markAllNoticesRead();
                }}
              >
                <Bell size={13} />
                {noticeLog.some((n) => !n.read) && (
                  <span className="topbar-bell-badge">
                    {(() => {
                      const c = noticeLog.filter((n) => !n.read).length;
                      return c > 9 ? "9+" : String(c);
                    })()}
                  </span>
                )}
              </button>
              {bellOpen && (
                <div className="sg-dd topbar-dd notice-dd" role="menu">
                  <div className="notice-dd-title">{tr("通知")}</div>
                  <div className="notice-dd-list">
                    {noticeLog
                      .slice()
                      .reverse()
                      .map((n) => (
                        <div key={n.id} className={`notice-dd-row ${n.read ? "" : "unread"}`}>
                          <span className={`notice-dd-dot l-${n.level}`} />
                          <span className="notice-dd-msg" title={translateNotice(locale, n.message)}>
                            {translateNotice(locale, n.message)}
                          </span>
                          <span className="notice-dd-ts">{relTime(n.ts, Date.now(), locale)}</span> {/* eslint-disable-line react-hooks/purity */}
                        </div>
                      ))}
                  </div>
                  <div className="notice-dd-foot">
                    <span className="notice-dd-hint">{tr("通知条数秒后自动收起，此处保留最近 20 条")}</span>
                    <button className="btn btn-ghost btn-icon" title={tr("清空通知")} onClick={clearNoticeLog}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {/* 语言切换已收敛至设置与欢迎页，顶栏不再重复占独立按钮 */}
          <TopDropdown
            icon={LayoutGrid}
            title={tr("切换面板")}
            on={filePanelOpen || terminalOpen || notesOpen || knowledgeOpen || sessionPanelOpen || rawLogOpen || resultPanelOpen || workflowTopologyOpen || vasAgentOpen}
          >
            <ActionMenuItem icon={Bot} label={tr("VAS Agent（壳层助手）")} tip={formatShortcut("mod+U")} active={vasAgentOpen} onRun={toggleVasAgent} />
            <ActionMenuItem icon={FileCode2} label={tr("文件面板菜单")} tip={formatShortcut("mod+B")} active={filePanelOpen} onRun={toggleFilePanel} />
            <ActionMenuItem icon={Gauge} label={tr("会话能力")} tip={`Context / MCP / Skills · ${formatShortcut("mod+I")}`} active={sessionPanelOpen} onRun={toggleSessionPanel} />
            <ActionMenuItem icon={PackageCheck} label={tr("会话结果")} tip={tr("产出文件 / 预览地址 / 总结为 Skill")} active={resultPanelOpen} onRun={toggleResultPanel} />
            <ActionMenuItem icon={Map} label={tr("流程拓扑图")} tip={tr("运行态鸟瞰 / 动态改图")} active={workflowTopologyOpen} onRun={toggleWorkflowTopology} />
            <ActionMenuItem icon={SquareTerminal} label={tr("命令窗口")} tip={formatShortcut("mod+`")} active={terminalOpen} onRun={toggleTerminal} />
            <ActionMenuItem icon={NotebookPen} label={tr("项目笔记")} tip={t(".vca/notes/ 跨会话共享")} active={notesOpen} onRun={toggleNotes} />
            {settings?.ui.knowledgeModule === true && (
              <ActionMenuItem icon={BookMarked} label={tr("知识库")} tip={t("项目/全局知识文档，讨论咨询可注入")} active={knowledgeOpen} onRun={toggleKnowledge} />
            )}
            <ActionMenuItem icon={ScrollText} label={tr("内核调试日志")} tip={formatShortcut("mod+J")} active={rawLogOpen} onRun={toggleRawLog} />
          </TopDropdown>
          <button
            className="topbar-action-btn"
            onClick={toggleWindowMaximize}
            title={tr(windowMaximized ? t("还原窗口") : t("最大化窗口"))}
            aria-label={tr(windowMaximized ? t("还原窗口") : t("最大化窗口"))}
          >
            {windowMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>
    </header>
  );
}
