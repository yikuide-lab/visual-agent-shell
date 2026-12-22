import { useCallback, useState } from "react";
import { useStore } from "../store";
import {
  Archive,
  Folder,
  FolderOpen,
  GitFork,
  MessageSquare,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  X,
  SquareTerminal,
} from "lucide-react";
import { SessionStarter } from "./SessionStarter";
import { SessionGroups } from "./SessionGroups";
import { PanelResizer, useResizableWidth } from "./Resizable";
import { useTranslation } from "../i18n";
import { useKernelPickerState } from "../hooks/useKernelPickerState";
import { workspaceProjectPath } from "../../shared/workspace";
import { requestConfirm } from "./ui/ConfirmHost";

export function Sidebar() {
  const t = useTranslation();
  const tr = useTranslation();
  const settings = useStore((s) => s.settings);
  const sessions = useStore((s) => s.sessions);
  const sessionOrder = useStore((s) => s.sessionOrder);
  const creating = useStore((s) => s.creating);
  const setActive = useStore((s) => s.setActive);
  const createSession = useStore((s) => s.createSession);
  const closeSession = useStore((s) => s.closeSession);
  const pickFolder = useStore((s) => s.pickFolder);
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed);
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed);
  const openExternalTerminal = useStore((s) => s.openExternalTerminal);
  const picker = useKernelPickerState();
  // 右键菜单状态
  const [ctxMenu, setCtxMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const [sidebarWidth, setSidebarWidth] = useResizableWidth("sidebar", 280, 200, 560);

  const availableKernels = picker.available;
  const effectiveKernel = picker.kernel;
  const currentProject = settings?.activeProjectPath ?? settings?.recentProjects[0]?.path ?? "";
  const effectiveLlmModel = picker.llmModel;

  const startSession = (opts?: { templateId?: string }) => {
    if (!effectiveKernel) return;
    const model = effectiveKernel === "llm" ? effectiveLlmModel || undefined : undefined;
    if (effectiveKernel === "llm" && !model) {
      useStore.getState().toggleSettings();
      return;
    }
    if (!currentProject) {
      void pickFolder().then((dir) => {
        if (dir) void createSession({ kernel: effectiveKernel, cwd: dir, model, templateId: opts?.templateId });
      });
      return;
    }
    void createSession({ kernel: effectiveKernel, cwd: currentProject, model, templateId: opts?.templateId });
  };

  /** 切换项目：激活该项目下最近的会话（点击回调，不在渲染期执行） */
  const handleProjectClick = useCallback(
    (path: string) => {
      // 先落会话视图：无论点击的是否当前项目，都要退出 workflow/dashboard 等
      // 占满主列的视图，并切到该项目最近活跃的会话（无会话则回占位态）。
      const sessionsInProject = sessionOrder
        .filter((id) => { const m = sessions[id]?.meta; return !!m && workspaceProjectPath(m) === path; })
        .sort(
          (a, b) => (sessions[b]?.meta.lastActiveAt ?? 0) - (sessions[a]?.meta.lastActiveAt ?? 0),
        );
      const target = sessionsInProject[0] ?? null;
      if (target) {
        // setActive 命中会话时顺带收起设置/市场/驾驶舱/工作流视图
        setActive(target);
      } else {
        // 项目无会话：setActive(null) 按约定不收起视图，这里显式复位
        useStore.setState({
          activeSessionId: null,
          settingsOpen: false,
          marketOpen: false,
          dashboardOpen: false,
          kernelHubOpen: false,
          workflowOpen: false,
        });
      }
      if (path === currentProject) return;
      // 仅更新 currentProject 指针 + 重排列表，但不移动卡片位置——
      // lastOpenedAt 仅作排序提示，不作为「跳回第一个」的触发源
      const updated = [
        ...(settings?.recentProjects ?? []).map((x) =>
          x.path === path ? { ...x, lastOpenedAt: Date.now() } : x,
        ),
      ];
      // unread 清除 + 显式选中指针并入同一次设置写
      const proj = updated.find((x) => x.path === path);
      if (proj?.unread) proj.unread = false;
      useStore.getState().updateSettings({ activeProjectPath: path, recentProjects: updated });
    },
    [currentProject, settings, sessionOrder, sessions, setActive],
  );

  /** 更新单条项目属性（displayName/icon/unread/pinned） */
  const patchProject = useCallback(
    (path: string, patch: Record<string, unknown>) => {
      useStore.getState().updateSettings({
        recentProjects: (settings?.recentProjects ?? []).map((x) =>
          x.path === path ? { ...x, ...patch } : x,
        ),
      });
    },
    [settings],
  );

  /** 移除项目 */
  const removeProject = useCallback(
    (path: string) => {
      useStore.getState().updateSettings({
        recentProjects: (settings?.recentProjects ?? []).filter((x) => x.path !== path),
      });
    },
    [settings],
  );

  /** 归档项目下所有会话 */
  const archiveProjectSessions = useCallback(
    (path: string) => {
      const ids = sessionOrder.filter((id) => {
        const m = sessions[id]?.meta;
        return !!m && !sessions[id]?.closed && workspaceProjectPath(m) === path;
      });
      if (ids.length === 0) return;
      void requestConfirm({
        message: t("确认归档该项目下全部 {0} 个活跃会话？会话移入归档，可随时恢复。").replace(
          "{0}",
          String(ids.length),
        ),
        danger: true,
      }).then((ok) => {
        if (!ok) return;
        for (const id of ids) void closeSession(id);
      });
    },
    [sessionOrder, sessions, closeSession, t],
  );

  return (
    <aside
      className={`sidebar${sidebarCollapsed ? " is-collapsed" : ""}`}
      style={sidebarCollapsed ? undefined : { width: sidebarWidth }}
      data-testid="app-sidebar"
      aria-expanded={!sidebarCollapsed}
      onClick={() => { setCtxMenu(null); setRenaming(null); }}
    >
      {!sidebarCollapsed && (
        <PanelResizer
          width={sidebarWidth}
          setWidth={setSidebarWidth}
          side="left"
          min={200}
          max={560}
          defaultWidth={280}
          label="Resize sidebar"
        />
      )}
      {!sidebarCollapsed && (
        <div className="sidebar-brand">
          <span className="brand-name">VAS</span>
          <span className="brand-sub">{tr("工作区")}</span>
          <button
            type="button"
            className="btn btn-ghost btn-icon sidebar-collapse-btn"
            title={tr("收起侧栏")}
            aria-label={tr("收起侧栏")}
            data-testid="sidebar-collapse-toggle"
            onClick={(e) => {
              e.stopPropagation();
              toggleSidebarCollapsed();
            }}
          >
            <PanelLeftClose size={14} />
          </button>
        </div>
      )}

      {!sidebarCollapsed && (
      <>
      {/* 会话启动器三合一（新建 + 目录 + 内核，取代分散的三处选择） */}
      <SessionStarter
        effectiveKernel={effectiveKernel}
        onStart={startSession}
        creating={creating}
        availableKernels={availableKernels}
        llmModel={effectiveLlmModel}
      />

      {/* 仅在已有最近项目时展示快速切换卡片；空态由上方 SessionStarter 承担唯一项目选择器，避免重复 */}
      {(settings?.recentProjects ?? []).length > 0 && (
      <section className="sidebar-section">
        <h3><FolderOpen size={11} /> {tr("项目（侧栏）")}</h3>
        {(settings?.recentProjects ?? [])
          .slice()
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            return 0; // 保持稳定顺序（不按 lastOpenedAt 排序，避免点击后跳位）
          })
          .slice(0, 6)
          .map((p) => {
            const name = p.displayName ?? p.path.split("/").pop() ?? p.path;
            const isActive = p.path === currentProject;
            const activeSessions = sessionOrder.filter((id) => {
              const m = sessions[id]?.meta;
              return !!m && workspaceProjectPath(m) === p.path;
            }).length;
            const icon = p.icon ?? undefined;
            return (
              <div
                key={p.path}
                role="button"
                tabIndex={0}
                className={`project-card ${isActive ? "active" : ""} ${p.pinned ? "pinned" : ""} ${p.unread ? "unread" : ""}`}
                onClick={() => handleProjectClick(p.path)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  handleProjectClick(p.path);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtxMenu({ path: p.path, x: e.clientX, y: e.clientY });
                }}
                title={p.path}
              >
                {renaming === p.path ? (
                  <input
                    className="input input-mono project-rename-input"
                    autoFocus
                    defaultValue={name}
                    onBlur={() => setRenaming(null)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        patchProject(p.path, { displayName: (e.target as HTMLInputElement).value });
                        setRenaming(null);
                      }
                      if (e.key === "Escape") setRenaming(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <>
                    {icon ? (
                      <span className="project-card-emoji" style={{ fontSize: 18 }}>{icon}</span>
                    ) : (
                      <Folder size={18} className={`project-card-icon ${activeSessions > 0 ? "has-sessions" : ""}`} />
                    )}
                    <div className="project-card-info">
                      <span className="project-card-name">
                        {p.unread && <span className="project-unread-dot" />}
                        {name}
                      </span>
                      <span className="project-card-path">{p.path}</span>
                    </div>
                    {activeSessions > 0 && (
                      <span className="project-card-badge" title={`${activeSessions} ${tr("个活跃会话")}`}>
                        {activeSessions}
                      </span>
                    )}
                    <button
                      className={`project-card-pin ${p.pinned ? "pinned" : ""}`}
                      title={tr(p.pinned ? t("取消置顶") : t("置顶"))}
                      onClick={(e) => {
                        e.stopPropagation();
                        patchProject(p.path, { pinned: !p.pinned });
                      }}
                    >
                      {p.pinned ? <PinOff size={11} /> : <Pin size={11} />}
                    </button>
                    <button
                      className="project-card-remove"
                      title={tr("从列表移除（不删除文件）")}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeProject(p.path);
                      }}
                    >
                      <X size={11} />
                    </button>
                  </>
                )}
              </div>
            );
          })}
      </section>
      )}

      {/* 分组视图（时间/项目 · 折叠/展开全部 · 筛选排序 · 归档并入） */}
      <SessionGroups />
      </>
      )}

      {ctxMenu && (() => {
        const proj = (settings?.recentProjects ?? []).find((x) => x.path === ctxMenu.path);
        if (!proj) return null;
        const pinned = !!proj.pinned;
        const unread = !!proj.unread;
        const projName = proj.displayName ?? proj.path.split("/").pop() ?? proj.path;
        const menuItem = (label: string, icon: React.ReactNode, onClick: () => void): React.ReactNode => (
          <button key={label} className="ctx-menu-item" onClick={() => { onClick(); setCtxMenu(null); }}>
            {icon} {label}
          </button>
        );
        return (
          <>
            <div style={{ position: "fixed", inset: 0, zIndex: 99 }} onClick={() => setCtxMenu(null)} onContextMenu={(e) => { e.preventDefault(); setCtxMenu(null); }} />
            <div className="ctx-menu" style={{ left: ctxMenu.x, top: ctxMenu.y }}>
              <div className="ctx-menu-title" title={ctxMenu.path}>{projName}</div>
              {menuItem(
                pinned ? t("取消置顶") : t("置顶"),
                pinned ? <PinOff size={12} /> : <Pin size={12} />,
                () => patchProject(ctxMenu.path, { pinned: !pinned }),
              )}
              {menuItem(
                unread ? t("标为已读") : t("标记未读"),
                <MessageSquare size={12} />,
                () => patchProject(ctxMenu.path, { unread: !unread }),
              )}
              {menuItem(
                t("重命名"),
                <Pencil size={12} />,
                () => { setRenaming(ctxMenu.path); },
              )}
              {menuItem(
                proj.icon ? t("更改图标") : t("设置图标"),
                <span style={{ fontSize: 13, width: 14, textAlign: "center" }}>{proj.icon ?? "📁"}</span>,
                () => {
                  const icons = ["📁", "📂", "📦", "🔧", "🎨", "📊", "🚀", "💡", "🔬", "⚙️", "🌐", "💻"];
                  const cur = icons.indexOf(proj.icon ?? "");
                  patchProject(ctxMenu.path, { icon: icons[(cur + 1) % icons.length] });
                },
              )}
              {menuItem(
                t("在终端中打开"),
                <SquareTerminal size={12} />,
                () => openExternalTerminal(ctxMenu.path),
              )}
              <div className="ctx-menu-sep" />
              {menuItem(
                t("Fork（复制路径）"),
                <GitFork size={12} />,
                () => navigator.clipboard.writeText(ctxMenu.path),
              )}
              {menuItem(
                t("Copy（复制名称）"),
                <span style={{ fontSize: 12, width: 14, textAlign: "center" }}>📋</span>,
                () => navigator.clipboard.writeText(proj.displayName ?? ctxMenu.path.split("/").pop() ?? ""),
              )}
              <div className="ctx-menu-sep" />
              {menuItem(
                t("归档全部会话"),
                <Archive size={12} />,
                () => archiveProjectSessions(ctxMenu.path),
              )}
              {menuItem(
                t("从列表移除"),
                <X size={12} />,
                () => removeProject(ctxMenu.path),
              )}
            </div>
          </>
        );
      })()}
    </aside>
  );
}
