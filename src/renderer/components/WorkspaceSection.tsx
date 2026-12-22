import { useCallback, useEffect, useState } from "react";
import { useStore } from "../store";
import { requestConfirm } from "./ui/ConfirmHost";
import type { WorkspaceStats, StorageCategory, TrashEntry } from "../../shared/ipc";
import { HardDrive, Trash2, RefreshCw, RotateCcw, ArchiveRestore, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useLocale, useTranslation } from "../i18n";

/** 回收站明细在驾驶舱折叠面板持久化列表（settings.ui.cockpitCollapsed）中的 id */
const TRASH_SECTION_ID = "workspace-trash";

/** 切换某面板 id 的卷起状态（与 CockpitSection 同一份持久化列表） */
function toggleCockpitCollapsed(id: string, collapsed: boolean): void {
  const { settings, updateSettings } = useStore.getState();
  if (!settings) return;
  const cur = settings.ui.cockpitCollapsed ?? [];
  const next = collapsed ? cur.filter((x) => x !== id) : [...cur, id];
  void updateSettings({ ui: { ...settings.ui, cockpitCollapsed: next } });
}

/** 工作区管理：存储统计卡 + 环形淘汰 + 回收站（恢复/永久删除）。 */
export function WorkspaceSection() {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const [stats, setStats] = useState<WorkspaceStats | null>(null);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    if (!bridge) return;
    try {
      const [s, t] = await Promise.all([bridge.workspaceStats(), bridge.trashList()]);
      setStats(s);
      setTrash(t.entries);
    } catch { /* 保持旧数据 */ }
  }, [bridge]);

  useEffect(() => { void refresh(); }, [refresh]);

  const clear = async (category: "archives" | "checkpoints" | "auditLog"): Promise<void> => {
    if (!bridge || busy) return;
    const label = category === "archives" ? t("会话归档") : category === "checkpoints" ? t("检查点") : t("审计日志");
    const hint = category === "archives" ? t("内容会移入回收站，可恢复。") : t("该操作不可撤销。");
    if (!(await requestConfirm({ message: t("确认清空「{0}」？{1}").replace("{0}", String(label)).replace("{1}", String(hint)), danger: true }))) return;
    setBusy(true);
    try {
      await bridge.workspaceClear({ category });
      await refresh();
    } finally { setBusy(false); }
  };

  const prune = async (): Promise<void> => {
    if (!bridge || busy) return;
    setBusy(true);
    try {
      await bridge.workspacePrune();
      await refresh();
    } finally { setBusy(false); }
  };

  const restore = async (sessionId: string): Promise<void> => {
    if (!bridge || busy) return;
    setBusy(true);
    try {
      await bridge.trashRestore(sessionId);
      await refresh();
      // 恢复回归档区：侧栏「会话与历史」的归档列表不随事件流更新，主动刷新
      void useStore.getState().refreshArchives();
    } finally { setBusy(false); }
  };

  const purge = async (sessionId?: string): Promise<void> => {
    if (!bridge || busy) return;
    if (!(await requestConfirm({ message: sessionId ? t("确认永久删除该条目？该操作不可恢复。") : t("确认永久删除回收站全部条目？该操作不可恢复。"), danger: true }))) return;
    setBusy(true);
    try {
      await bridge.trashPurge(sessionId);
      await refresh();
      void useStore.getState().refreshArchives();
    } finally { setBusy(false); }
  };

  if (!stats) return <div className="cockpit-empty">{t("统计加载中…")}</div>;

  return (
    <div className="workspace-section">
      <div className="workspace-cards">
        <StorageCard cat={stats.archives} onClear={() => void clear("archives")} busy={busy} />
        <StorageCard cat={stats.checkpoints} onClear={() => void clear("checkpoints")} busy={busy} />
        <StorageCard cat={stats.auditLog} onClear={() => void clear("auditLog")} busy={busy} />
        <TrashCard
          cat={stats.trash}
          busy={busy}
          nowTs={stats.sampledAt}
          onPurgeAll={trash.length > 0 ? () => void purge() : undefined}
          onOpen={() => {
            // 「查看回收站」：若明细处于卷起状态则先展开再滚动定位
            toggleCockpitCollapsed(TRASH_SECTION_ID, true);
            document.getElementById("trash-list")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }}
        />
      </div>
      <div className="workspace-summary">
        <span className="workspace-total">
          <HardDrive size={12} />  {t("总占用")} {(stats.totalBytes / 1024 / 1024).toFixed(1)} MB
        </span>
        <button className="btn btn-ghost" disabled={busy} onClick={() => void prune()}>
          <RefreshCw size={12} />  {t("清理超限")}
        </button>
      </div>
      <TrashList entries={trash} busy={busy} onRestore={restore} onPurge={purge} />
    </div>
  );
}

function StorageCard({ cat, onClear, busy }: { cat: StorageCategory; onClear: () => void; busy: boolean }) {
  const t = useTranslation();
  const mb = cat.totalBytes / 1024 / 1024;
  const limitMB = cat.limitBytes ? cat.limitBytes / 1024 / 1024 : null;
  const pct = limitMB ? Math.min(100, Math.round((cat.totalBytes / cat.limitBytes!) * 100)) : 0;
  const level = pct >= 80 ? "danger" : pct >= 60 ? "warn" : "ok";
  return (
    <div className={`workspace-card w-${level}`}>
      <div className="workspace-card-head">
        <span className="workspace-card-label">{t(cat.label)}</span>
        <button className="btn btn-ghost btn-icon" title={t("清空{0}").replace("{0}", String(t(cat.label)))} disabled={busy} onClick={onClear}>
          <Trash2 size={12} />
        </button>
      </div>
      <div className="workspace-card-metrics">
        <span className="workspace-card-value">{mb < 1 ? `${(cat.totalBytes / 1024).toFixed(0)} KB` : `${mb.toFixed(1)} MB`}</span>
        <span className="workspace-card-sub">{cat.fileCount}  {t("个文件")}{limitMB ? t(" / {0} MB 上限").replace("{0}", String(limitMB.toFixed(0))) : ""}</span>
      </div>
      {limitMB && pct > 0 && (
        <div className="cockpit-plan-bar wide" title={t("已用 {0}% 配额").replace("{0}", String(pct))}>
          <div className={`cockpit-plan-fill f-${level}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

/** 回收站卡：无硬上限，只统计；清空需用户显式确认点击。 */
function TrashCard({
  cat,
  busy,
  nowTs,
  onPurgeAll,
  onOpen,
}: {
  cat: StorageCategory;
  busy: boolean;
  /** 统计快照时间（避免渲染期取 now） */
  nowTs: number;
  onPurgeAll?: () => void;
  onOpen: () => void;
}) {
  const t = useTranslation();
  const mb = cat.totalBytes / 1024 / 1024;
  const oldestDays = cat.oldestTs ? Math.max(0, Math.floor((nowTs - cat.oldestTs) / 86_400_000)) : null;
  const empty = cat.fileCount === 0;
  return (
    <div className={`workspace-card w-ok trash-card${empty ? " empty" : ""}`}>
      <div className="workspace-card-head">
        <span className="workspace-card-label">{t(cat.label)}</span>
        <button
          className="btn btn-ghost btn-icon"
          title={empty ? t("回收站为空") : t("永久删除全部（不可恢复）")}
          disabled={busy || empty}
          onClick={onPurgeAll}
        >
          <Trash2 size={12} />
        </button>
      </div>
      <div className="workspace-card-metrics">
        <span className="workspace-card-value">{empty ? t("空") : mb < 1 ? `${(cat.totalBytes / 1024).toFixed(0)} KB` : `${mb.toFixed(1)} MB`}</span>
        <span className="workspace-card-sub">
          {empty ? t("删除的归档会先到这里") : t("{0} 条{1}").replace("{0}", String(cat.fileCount)).replace("{1}", String(oldestDays !== null ? t(" · 最早 {0} 天前").replace("{0}", String(oldestDays)) : ""))}
        </span>
      </div>
      {!empty && (
        <button className="trash-open-btn" disabled={busy} onClick={onOpen}>
          <ArchiveRestore size={12} aria-hidden />
          {t("查看回收站")}
        </button>
      )}
    </div>
  );
}

/** 回收站明细：逐条恢复 / 永久删除；超过一页时分页展示，避免无限长单页。 */
const TRASH_PAGE_SIZE = 10;

function TrashList({
  entries,
  busy,
  onRestore,
  onPurge,
}: {
  entries: TrashEntry[];
  busy: boolean;
  onRestore: (sessionId: string) => void;
  onPurge: (sessionId?: string) => void;
}) {
  const t = useTranslation();
  const locale = useLocale();
  const [page, setPage] = useState(0);
  const collapsed = useStore((s) => (s.settings?.ui.cockpitCollapsed ?? []).includes(TRASH_SECTION_ID));
  const pageCount = Math.max(1, Math.ceil(entries.length / TRASH_PAGE_SIZE));
  const cur = Math.min(page, pageCount - 1);
  const pageEntries = entries.slice(cur * TRASH_PAGE_SIZE, (cur + 1) * TRASH_PAGE_SIZE);
  return (
    <div className={`trash-list ${collapsed ? "collapsed" : ""}`} id="trash-list">
      <div className="trash-list-head">
        <button
          className="cockpit-panel-toggle"
          title={collapsed ? t("展开面板") : t("卷起面板")}
          aria-expanded={!collapsed}
          onClick={() => toggleCockpitCollapsed(TRASH_SECTION_ID, collapsed)}
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </button>
        <span className="trash-list-title">
          <ArchiveRestore size={12} />  {t("回收站（")}{entries.length}{t("）· 不会自动删除")}
        </span>
        {entries.length > 0 && !collapsed && (
          <button className="btn btn-ghost" disabled={busy} onClick={() => onPurge()}>
            <Trash2 size={12} />  {t("清空回收站")}
          </button>
        )}
      </div>
      {collapsed ? null : entries.length === 0 ? (
        <div className="trash-list-empty">{t("回收站为空。删除或超限清理的归档会移入这里，可随时恢复。")}</div>
      ) : (
        <>
          {pageEntries.map((e) => (
            <div key={e.summary.sessionId} className="trash-row">
              <span className="trash-row-title" title={`${e.summary.title} · ${e.summary.cwd}`}>
                {e.summary.title || e.summary.sessionId}
              </span>
              <span className="trash-row-meta">
                {new Date(e.trashedAt).toLocaleString(locale)} · {e.summary.itemCount}  {t("条消息")}
              </span>
              <span className="trash-row-actions">
                <button
                  className="btn btn-ghost btn-icon"
                  title={t("恢复到归档")}
                  disabled={busy}
                  onClick={() => onRestore(e.summary.sessionId)}
                >
                  <RotateCcw size={12} />
                </button>
                <button
                  className="btn btn-ghost btn-icon danger"
                  title={t("永久删除（不可恢复）")}
                  disabled={busy}
                  onClick={() => onPurge(e.summary.sessionId)}
                >
                  <Trash2 size={12} />
                </button>
              </span>
            </div>
          ))}
          {pageCount > 1 && (
            <div className="trash-list-pager">
              <button className="btn btn-ghost" disabled={busy || cur === 0} onClick={() => setPage(cur - 1)}>
                <ChevronLeft size={12} aria-hidden />
                {t("上一页")}
              </button>
              <span className="trash-list-page-info">
                {t("第 {0} / {1} 页").replace("{0}", String(cur + 1)).replace("{1}", String(pageCount))}
              </span>
              <button className="btn btn-ghost" disabled={busy || cur >= pageCount - 1} onClick={() => setPage(cur + 1)}>
                {t("下一页")}
                <ChevronRight size={12} aria-hidden />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
