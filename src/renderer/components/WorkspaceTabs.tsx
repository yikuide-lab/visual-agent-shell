import { useRef, useState } from "react";
import { useStore } from "../store";
import { workspaceIdFromCwd } from "../../shared/shell";
import { GitBranch, Plus, Unlink, Bot, X } from "lucide-react";
import { useTranslation } from "../i18n";
import { sessionHasLiveWork } from "../session-live";
import type { SessionState } from "../store";
import {
  orderWorkspaceTabCloseIds,
  workspaceTabCloseTargets,
  type WorkspaceTabCloseAction,
} from "../workspace-tabs-close";

type TabCtxMenu = { sessionId: string; x: number; y: number };

function sessionNeedsForceConfirm(
  s: SessionState,
  sessions: Record<string, SessionState>,
): boolean {
  const childLive = Object.values(sessions).some(
    (c) =>
      c.meta.parentSessionId === s.meta.sessionId &&
      !c.closed &&
      !c.meta.archived &&
      sessionHasLiveWork(c),
  );
  return sessionHasLiveWork(s) || childLive;
}

/** 同一 workspace（cwd）下的会话页签 + 子代理操作。 */
export function WorkspaceTabs() {
  const t = useTranslation();
  const activeSessionId = useStore((s) => s.activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const sessionOrder = useStore((s) => s.sessionOrder);
  const setActive = useStore((s) => s.setActive);
  const spawnSubagent = useStore((s) => s.spawnSubagent);
  const detachSubagent = useStore((s) => s.detachSubagent);
  const closeSession = useStore((s) => s.closeSession);
  const creating = useStore((s) => s.creating);
  const [pendingClose, setPendingClose] = useState<SessionState[] | null>(null);
  const [ctxMenu, setCtxMenu] = useState<TabCtxMenu | null>(null);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());

  const active = activeSessionId ? sessions[activeSessionId] : undefined;
  if (!active) return null;
  const ws = active.meta.workspaceId ?? workspaceIdFromCwd(active.meta.cwd);
  const tabs = sessionOrder
    .map((id) => sessions[id])
    .filter((s): s is SessionState => !!s && (s.meta.workspaceId ?? workspaceIdFromCwd(s.meta.cwd)) === ws);

  const children = tabs.filter((s) => s.meta.parentSessionId === active.meta.sessionId);
  // 批量关闭确认中即使只剩 1 个页签也要继续挂载，否则对话框会随栏一起卸掉。
  const keepForPending = !!pendingClose?.length;
  if (tabs.length < 2 && active.meta.role !== "subagent" && !keepForPending) return null;

  const tabIds = tabs.map((s) => s.meta.sessionId);

  const runCloseIds = (ids: string[], force: boolean): void => {
    if (ids.length === 0) return;
    const parentById = new Map(ids.map((id) => [id, sessions[id]?.meta.parentSessionId] as const));
    const ordered = orderWorkspaceTabCloseIds(ids, parentById);
    for (const id of ordered) void closeSession(id, force ? { force: true } : undefined);
  };

  const requestCloseIds = (ids: string[]): void => {
    if (ids.length === 0) return;
    const unique = [...new Set(ids)];
    const live: SessionState[] = [];
    const idle: string[] = [];
    for (const id of unique) {
      const s = sessions[id];
      if (!s) continue;
      if (sessionNeedsForceConfirm(s, sessions)) live.push(s);
      else idle.push(id);
    }
    if (idle.length > 0) runCloseIds(idle, false);
    if (live.length > 0) {
      setPendingClose(live);
      return;
    }
  };

  const requestClose = (s: SessionState): void => {
    requestCloseIds([s.meta.sessionId]);
  };

  const requestCloseAction = (anchorId: string, action: WorkspaceTabCloseAction): void => {
    requestCloseIds(workspaceTabCloseTargets(tabIds, anchorId, action));
  };

  const ctxAnchor = ctxMenu ? tabs.find((s) => s.meta.sessionId === ctxMenu.sessionId) : undefined;
  const ctxIdx = ctxMenu ? tabIds.indexOf(ctxMenu.sessionId) : -1;
  const canCloseOthers = tabIds.length > 1;
  const canCloseRight = ctxIdx >= 0 && ctxIdx < tabIds.length - 1;
  const canCloseAll = tabIds.length > 0;

  return (
    <div className="ws-tabs" role="tablist" aria-label={t("工作区会话")}>
      {tabs.map((s) => {
        const sub = s.meta.role === "subagent";
        const selected = s.meta.sessionId === activeSessionId;
        return (
          <div
            key={s.meta.sessionId}
            ref={(node) => {
              if (node) tabRefs.current.set(s.meta.sessionId, node);
              else tabRefs.current.delete(s.meta.sessionId);
            }}
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={`ws-tab${selected ? " on" : ""}${sub ? " sub" : ""}`}
            data-testid={`ws-tab-${s.meta.sessionId}`}
            title={s.meta.title}
            onClick={() => {
              setCtxMenu(null);
              setActive(s.meta.sessionId);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setCtxMenu({ sessionId: s.meta.sessionId, x: e.clientX, y: e.clientY });
            }}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              const current = tabs.findIndex((tab) => tab.meta.sessionId === s.meta.sessionId);
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setActive(s.meta.sessionId);
                return;
              }
              let next = -1;
              if (e.key === "ArrowRight") next = (current + 1) % tabs.length;
              if (e.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length;
              if (e.key === "Home") next = 0;
              if (e.key === "End") next = tabs.length - 1;
              const nextId = next >= 0 ? tabs[next]?.meta.sessionId : undefined;
              if (!nextId) return;
              e.preventDefault();
              setActive(nextId);
              tabRefs.current.get(nextId)?.focus();
            }}
            onAuxClick={(e) => {
              if (e.button !== 1) return;
              e.preventDefault();
              requestClose(s);
            }}
          >
            {sub ? <Bot size={11} /> : <GitBranch size={11} />}
            <span>{s.meta.title}</span>
            {sessionHasLiveWork(s) ? <span className="ws-tab-dot" /> : null}
            <button
              type="button"
              className="ws-tab-close"
              data-testid={`ws-tab-close-${s.meta.sessionId}`}
              title={t("关闭会话")}
              aria-label={t("关闭会话")}
              onClick={(e) => {
                e.stopPropagation();
                requestClose(s);
              }}
            >
              <X size={11} />
            </button>
          </div>
        );
      })}
      <button
        className="ws-tab ws-tab-add"
        disabled={creating}
        title={t("在此工作区开子代理")}
        onClick={() => void spawnSubagent(active.meta.sessionId)}
      >
        <Plus size={12} />
      </button>
      {active.meta.role === "subagent" && (
        <button
          className="ws-tab ws-tab-add"
          title={t("脱离父会话")}
          onClick={() => void detachSubagent(active.meta.sessionId)}
        >
          <Unlink size={12} />
        </button>
      )}
      {children.length > 0 && (
        <span className="ws-sub-hint">
          {t("子代理")} {children.length}
        </span>
      )}
      {ctxMenu && ctxAnchor && (
        <>
          <div
            style={{ position: "fixed", inset: 0, zIndex: 99 }}
            data-testid="ws-tab-ctx-backdrop"
            onClick={() => setCtxMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxMenu(null);
            }}
          />
          <div
            className="ctx-menu"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
            data-testid="ws-tab-ctx-menu"
            role="menu"
          >
            <div className="ctx-menu-title" title={ctxAnchor.meta.title}>
              {ctxAnchor.meta.title}
            </div>
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              data-testid="ws-tab-ctx-close"
              onClick={() => {
                setCtxMenu(null);
                requestCloseAction(ctxMenu.sessionId, "close");
              }}
            >
              <X size={12} /> {t("关闭会话")}
            </button>
            <div className="ctx-menu-sep" />
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              data-testid="ws-tab-ctx-close-others"
              disabled={!canCloseOthers}
              onClick={() => {
                if (!canCloseOthers) return;
                setCtxMenu(null);
                requestCloseAction(ctxMenu.sessionId, "others");
              }}
            >
              {t("关闭其他")}
            </button>
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              data-testid="ws-tab-ctx-close-right"
              disabled={!canCloseRight}
              onClick={() => {
                if (!canCloseRight) return;
                setCtxMenu(null);
                requestCloseAction(ctxMenu.sessionId, "right");
              }}
            >
              {t("关闭右侧")}
            </button>
            <button
              type="button"
              className="ctx-menu-item"
              role="menuitem"
              data-testid="ws-tab-ctx-close-all"
              disabled={!canCloseAll}
              onClick={() => {
                if (!canCloseAll) return;
                setCtxMenu(null);
                requestCloseAction(ctxMenu.sessionId, "all");
              }}
            >
              {t("关闭全部")}
            </button>
          </div>
        </>
      )}
      {pendingClose && pendingClose.length > 0 && (
        <div
          className="tab-close-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tab-close-dialog-title"
          data-testid="ws-tab-close-confirm"
        >
          <div className="tab-close-card">
            <h3 id="tab-close-dialog-title">{t("会话仍在运行")}</h3>
            <p>
              {pendingClose.length === 1
                ? t("会话「{0}」仍在运行。强行关闭会中断当前任务（含子代理），会话将移入归档。").replace(
                    "{0}",
                    pendingClose[0]!.meta.title,
                  )
                : t(
                    "有 {0} 个会话仍在运行。强行关闭会中断当前任务（含子代理），会话将移入归档。",
                  ).replace("{0}", String(pendingClose.length))}
            </p>
            <div className="tab-close-footer">
              <button type="button" className="btn btn-ghost" onClick={() => setPendingClose(null)}>
                {t("取消关闭")}
              </button>
              <button
                type="button"
                className="btn"
                data-testid="ws-tab-force-close"
                onClick={() => {
                  const ids = pendingClose.map((s) => s.meta.sessionId);
                  setPendingClose(null);
                  runCloseIds(ids, true);
                }}
              >
                {t("强行关闭")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
