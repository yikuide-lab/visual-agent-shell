import { useEffect, useMemo, useRef, useState } from "react";
import {
  useStore,
  isWorkflowSessionKernel,
  sessionAttention,
  sessionWorthArchiving,
} from "../store";
import type { ArchivedSessionSummary } from "../../shared/ipc";
import type { KernelId } from "../../shared/protocol";
import { kernelDisplayName } from "../../shared/kernels";
import { formatShortcutsInText } from "../shortcuts";
import { requestConfirm } from "./ui/ConfirmHost";
import {
  Archive,
  ArrowDownUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  History,
  Layers,
  MessageSquare,
  Pin,
  RefreshCw,
  Search,
  Workflow,
} from "lucide-react";
import { useLocale, useTranslation, type Language } from "../i18n";
import { workspaceIssueLabel } from "../i18n-workspace";

/**
 * 会话分组视图：
 * - 单行图标工具栏：筛选输入 + 分组 + 排序 + 项目筛选 + 归档筛选 + 展开/收起全部
 * - 分组：不分组（平铺）/ 按时间（今天/昨天/近 7 天/更早）/ 按项目；组头可折叠
 * - 项目与归档是「筛选」维度（icon 表达，非文字下拉）
 * - 归档会话与活跃会话同视图（归档徽标 + 日期/条数）
 * - 活跃/只读已打开的会话不再与归档列表重复；工作流用 Workflow 图标区分
 */

type GroupBy = "none" | "time" | "project";
type SortBy = "active" | "created" | "title";

const GROUP_LABEL: Record<GroupBy, string> = { none: "不分组", time: "按时间", project: "按项目" };
const SORT_LABEL: Record<SortBy, string> = { active: "最近活跃", created: "最新创建", title: "标题" };

interface DisplayItem {
  key: string;
  kind: "live" | "archive";
  sessionId: string;
  title: string;
  /** 项目维度目录（隔离会话也归到原项目） */
  cwd: string;
  /** 会话实际使用的目录（worktree / LayerFS 挂载点；passthrough 时与 cwd 相同） */
  effectiveCwd?: string;
  createdAt: number;
  lastActiveAt: number;
  archivedAt?: number;
  itemCount?: number;
  pinned?: boolean;
  kernel?: KernelId | string;
  workflow?: boolean;
}

interface Group {
  key: string;
  label: string;
  items: DisplayItem[];
}

const TIME_GROUPS = ["今天", "昨天", "近 7 天", "更早"] as const;

/** 时间桶（纯函数，可直测）：今天/昨天按自然日，其余按天数窗口。 */
export function timeBucket(ts: number, now = Date.now()): (typeof TIME_GROUPS)[number] {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const today0 = d.getTime();
  if (ts >= today0) return "今天";
  if (ts >= today0 - 86_400_000) return "昨天";
  if (ts >= today0 - 7 * 86_400_000) return "近 7 天";
  return "更早";
}

function projectLabel(cwd: string, displayNames: Record<string, string>): string {
  return displayNames[cwd] ?? cwd.split("/").pop() ?? cwd;
}

function kernelBadgeName(
  kernel: KernelId | string | undefined,
  kernels: readonly { kernel: string; label?: string }[],
  t: (s: string) => string,
): string | null {
  if (!kernel) return null;
  const label = kernelDisplayName(kernel, kernels);
  return label ? t(label) : null;
}

/** 相对时间（行尾元信息）：刚刚 / N 分钟前 / N 小时前 / 昨天 / N 天前 / 日期。 */
export function relTime(ts: number, now = Date.now(), locale: Language = "zh-CN"): string {
  const diff = now - ts;
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (diff < 60_000) return relative.format(0, "second");
  if (diff < 3_600_000) return relative.format(-Math.floor(diff / 60_000), "minute");
  if (diff < 86_400_000) return relative.format(-Math.floor(diff / 3_600_000), "hour");
  if (diff < 7 * 86_400_000) return relative.format(-Math.floor(diff / 86_400_000), "day");
  const d = new Date(ts);
  return d.toLocaleDateString(locale, { month: "numeric", day: "numeric" });
}

/** 合并活跃与归档，并去掉已在侧栏打开的归档重复项（稳定 key / 排序用）。 */
export function mergeSessionDisplayItems(input: {
  live: DisplayItem[];
  archives: DisplayItem[];
}): DisplayItem[] {
  const liveIds = new Set(input.live.map((it) => it.sessionId));
  const arch = input.archives.filter((a) => !liveIds.has(a.sessionId));
  return [...input.live, ...arch];
}

/** 稳定排序：置顶 → 活跃优先于归档 → 所选字段 → sessionId。 */
export function compareSessionDisplayItems(a: DisplayItem, b: DisplayItem, sortBy: SortBy): number {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  if (a.kind !== b.kind) return a.kind === "live" ? -1 : 1;
  if (sortBy === "active") {
    const d = b.lastActiveAt - a.lastActiveAt;
    if (d !== 0) return d;
  } else if (sortBy === "created") {
    const d = b.createdAt - a.createdAt;
    if (d !== 0) return d;
  } else {
    const d = a.title.localeCompare(b.title);
    if (d !== 0) return d;
  }
  return a.sessionId.localeCompare(b.sessionId);
}

/** 工具栏图标菜单：按钮 + 右对齐下拉，选中项带 Check，外点/Escape 关闭。 */
function ToolMenu({
  icon: Icon,
  title,
  on,
  children,
}: {
  icon: typeof Layers;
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
    <div className="sg-menu-wrap" ref={ref}>
      <button
        className={`sg-tool ${on ? "on" : ""}`}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon size={12} />
      </button>
      {open && (
        <div className="sg-dd" role="menu" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

function MenuItem({ label, cur, onPick }: { label: string; cur: boolean; onPick: () => void }) {
  return (
    <button className={`sg-dd-item ${cur ? "cur" : ""}`} role="menuitem" onClick={onPick}>
      <span className="sg-dd-check">{cur && <Check size={11} />}</span>
      <span className="sg-dd-text">{label}</span>
    </button>
  );
}

function SessionKindIcon({
  workflow,
  archive,
}: {
  workflow?: boolean;
  archive?: boolean;
}) {
  const t = useTranslation();
  if (archive && workflow) {
    return (
      <span className="sg-kind" title={t("归档 · 工作流")}>
        <Workflow size={11} className="sg-kind-icon is-workflow" aria-hidden />
      </span>
    );
  }
  if (archive) {
    return (
      <span className="sg-kind" title={t("归档 · 对话")}>
        <History size={11} className="sg-kind-icon is-archive" aria-hidden />
      </span>
    );
  }
  if (workflow) {
    return (
      <span className="sg-kind" title={t("工作流会话")}>
        <Workflow size={11} className="sg-kind-icon is-workflow" aria-hidden />
      </span>
    );
  }
  return (
    <span className="sg-kind" title={t("对话会话")}>
      <MessageSquare size={11} className="sg-kind-icon is-chat" aria-hidden />
    </span>
  );
}

export function SessionGroups() {
  const t = useTranslation();
  const sessions = useStore((s) => s.sessions);
  const sessionOrder = useStore((s) => s.sessionOrder);
  const archives = useStore((s) => s.archives);
  const settings = useStore((s) => s.settings);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const pinnedSessions = useStore((s) => s.settings?.pinnedSessions);
  const setActive = useStore((s) => s.setActive);
  const closeSession = useStore((s) => s.closeSession);
  const openArchive = useStore((s) => s.openArchive);
  const deleteArchiveEntry = useStore((s) => s.deleteArchiveEntry);
  const refreshArchives = useStore((s) => s.refreshArchives);
  const archivesLoading = useStore((s) => s.archivesLoading);

  const [query, setQuery] = useState("");
  const [groupBy, setGroupBy] = useState<GroupBy>("time");
  const [sortBy, setSortBy] = useState<SortBy>("active");
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [archiveOnly, setArchiveOnly] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const displayNames = useMemo(() => {
    const m: Record<string, string> = {};
    for (const p of settings?.recentProjects ?? []) {
      if (p.displayName) m[p.path] = p.displayName;
    }
    return m;
  }, [settings?.recentProjects]);

  // 活跃 + 归档 → 统一展示项（已打开会话隐藏对应归档，避免同会话双行跳位）
  const items = useMemo<DisplayItem[]>(() => {
    const live: DisplayItem[] = sessionOrder
      .map((id) => sessions[id])
      .filter((s): s is NonNullable<typeof s> => !!s)
      .map((s) => ({
        key: `live-${s.meta.sessionId}`,
        kind: "live" as const,
        sessionId: s.meta.sessionId,
        title: s.meta.title,
        cwd: s.meta.workspace?.requestedCwd ?? s.meta.cwd,
        effectiveCwd: s.meta.cwd,
        createdAt: s.meta.createdAt,
        lastActiveAt: s.meta.lastActiveAt,
        pinned: pinnedSessions?.includes(s.meta.sessionId) ?? false,
        kernel: s.meta.kernel,
        workflow: isWorkflowSessionKernel(s.meta.kernel),
      }));
    const arch: DisplayItem[] = archives.map((a: ArchivedSessionSummary) => ({
      key: `arch-${a.sessionId}`,
      kind: "archive" as const,
      sessionId: a.sessionId,
      title: a.title,
      cwd: a.projectCwd ?? a.cwd,
      effectiveCwd: a.cwd,
      createdAt: a.createdAt,
      lastActiveAt: a.lastActiveAt || a.archivedAt,
      archivedAt: a.archivedAt,
      itemCount: a.itemCount,
      kernel: a.kernel,
      workflow: isWorkflowSessionKernel(a.kernel),
    }));
    return mergeSessionDisplayItems({ live, archives: arch });
  }, [sessionOrder, sessions, archives, pinnedSessions]);

  // 项目筛选候选（基于全部条目，不受当前筛选影响）
  const projectOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const it of items) if (!seen.has(it.cwd)) seen.set(it.cwd, projectLabel(it.cwd, displayNames));
    return [...seen.entries()].map(([cwd, label]) => ({ cwd, label }));
  }, [items, displayNames]);

  // 筛选（文本 → 项目 → 归档）→ 排序 → 分组（顺序敏感：排序先于分组，组间按组内最新活动）
  const groups = useMemo<Group[]>(() => {
    const q = query.trim().toLowerCase();
    let list = items;
    if (q) list = list.filter((it) => it.title.toLowerCase().includes(q) || it.cwd.toLowerCase().includes(q));
    if (projectFilter) list = list.filter((it) => it.cwd === projectFilter);
    if (archiveOnly) list = list.filter((it) => it.kind === "archive");
    const sorted = [...list].sort((a, b) => compareSessionDisplayItems(a, b, sortBy));
    if (groupBy === "none") return [{ key: "__flat__", label: "", items: sorted }];
    if (groupBy === "time") {
      const byKey = new Map<string, DisplayItem[]>();
      for (const label of TIME_GROUPS) byKey.set(label, []);
      for (const it of sorted) byKey.get(timeBucket(it.lastActiveAt))!.push(it);
      return TIME_GROUPS.filter((label) => (byKey.get(label) ?? []).length > 0).map((label) => ({
        key: label,
        label,
        items: byKey.get(label)!,
      }));
    }
    // 按项目：组间按组内最新活动降序
    const byProj = new Map<string, { label: string; items: DisplayItem[]; latest: number }>();
    for (const it of sorted) {
      const g = byProj.get(it.cwd) ?? { label: projectLabel(it.cwd, displayNames), items: [], latest: 0 };
      g.items.push(it);
      g.latest = Math.max(g.latest, it.lastActiveAt);
      byProj.set(it.cwd, g);
    }
    return [...byProj.entries()]
      .sort((a, b) => b[1].latest - a[1].latest || a[0].localeCompare(b[0]))
      .map(([cwd, g]) => ({ key: cwd, label: g.label, items: g.items }));
  }, [items, query, groupBy, sortBy, projectFilter, archiveOnly, displayNames]);

  const totalAfterFilter = groups.reduce((n, g) => n + g.items.length, 0);
  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed.has(g.key));
  const toggleGroup = (key: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderRow = (it: DisplayItem): React.ReactNode => (
    <SessionRow
      key={it.key}
      item={it}
      session={sessions[it.sessionId]}
      activeSessionId={activeSessionId}
      setActive={setActive}
      closeSession={closeSession}
      openArchive={openArchive}
      deleteArchiveEntry={deleteArchiveEntry}
      groupBy={groupBy}
      displayNames={displayNames}
    />
  );

  return (
    <section className="sidebar-section sessions-section">
      {/* 标题行：标题 + 暗色计数 + 手动刷新（归档列表不随事件流更新，回收站恢复等操作后可能过期） */}
      <div className="sg-head">
        <MessageSquare size={11} />
        <span className="sg-title">{t("会话与历史")}</span>
        <span className="sg-total">{totalAfterFilter}</span>
        <button
          className="btn btn-ghost btn-icon sg-refresh"
          title={t("刷新")}
          disabled={archivesLoading}
          onClick={() => void refreshArchives()}
        >
          <RefreshCw size={11} className={archivesLoading ? "spin" : undefined} />
        </button>
      </div>

      {items.length > 0 && (
        /* 单行图标工具栏：筛选 + 分组 + 排序 + 项目 + 归档 + 展开全部 */
        <div className="sg-toolbar">
          <div className="session-search-wrap sg-filter">
            <Search size={11} className="session-search-icon" />
            <input
              className="input session-search"
              placeholder={t("筛选")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <ToolMenu icon={Layers} title={`${t("分组：")}${t(GROUP_LABEL[groupBy])}`} on={groupBy !== "time"}>
            {(["time", "project", "none"] as const).map((g) => (
              <MenuItem key={g} label={t(GROUP_LABEL[g])} cur={groupBy === g} onPick={() => setGroupBy(g)} />
            ))}
          </ToolMenu>
          <ToolMenu icon={ArrowDownUp} title={`${t("排序：")}${t(SORT_LABEL[sortBy])}`} on={sortBy !== "active"}>
            {(["active", "created", "title"] as const).map((s) => (
              <MenuItem key={s} label={t(SORT_LABEL[s])} cur={sortBy === s} onPick={() => setSortBy(s)} />
            ))}
          </ToolMenu>
          {projectOptions.length > 1 && (
            <ToolMenu
              icon={Folder}
              title={projectFilter ? `${t("项目：")}${projectLabel(projectFilter, displayNames)}` : `${t("项目：")}${t("全部")}`}
              on={!!projectFilter}
            >
              <MenuItem
                label={t("全部项目")}
                cur={!projectFilter}
                onPick={() => setProjectFilter(null)}
              />
              {projectOptions.map((p) => (
                <MenuItem
                  key={p.cwd}
                  label={p.label}
                  cur={projectFilter === p.cwd}
                  onPick={() => setProjectFilter(p.cwd)}
                />
              ))}
            </ToolMenu>
          )}
          <button
            className={`sg-tool ${archiveOnly ? "on" : ""}`}
            title={t(archiveOnly ? t("仅看归档（点击显示全部）") : t("仅看归档"))}
            aria-label={t(archiveOnly ? t("仅看归档（点击显示全部）") : t("仅看归档"))}
            aria-pressed={archiveOnly}
            onClick={() => setArchiveOnly((v) => !v)}
          >
            <Archive size={12} />
          </button>
          {groupBy !== "none" && groups.length > 1 && (
            <button
              className="sg-tool"
              title={t(allCollapsed ? t("展开全部") : t("收起全部"))}
              aria-label={t(allCollapsed ? t("展开全部") : t("收起全部"))}
              onClick={() =>
                setCollapsed(allCollapsed ? new Set() : new Set(groups.map((g) => g.key)))
              }
            >
              {allCollapsed ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
            </button>
          )}
        </div>
      )}

      {items.length === 0 && <div className="empty-note">{formatShortcutsInText(t("暂无会话（⌘N 新建）"))}</div>}
      {items.length > 0 && totalAfterFilter === 0 && <div className="empty-note">{t("无匹配")}</div>}

      {groupBy === "none"
        ? groups[0]?.items.map(renderRow)
        : groups.map((g) => {
            const isCollapsed = collapsed.has(g.key);
            return (
              <div key={g.key} className="sg-group">
                <button
                  className="sg-group-head"
                  onClick={() => toggleGroup(g.key)}
                  title={groupBy === "project" ? g.key : undefined}
                >
                  {isCollapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                  <span className="sg-group-label">{groupBy === "time" ? t(g.label) : g.label}</span>
                  <span className="sg-group-count">{g.items.length}</span>
                </button>
                {!isCollapsed && g.items.map(renderRow)}
              </div>
            );
          })}
    </section>
  );
}

function SessionRow({
  item,
  session,
  activeSessionId,
  setActive,
  closeSession,
  openArchive,
  deleteArchiveEntry,
  groupBy,
  displayNames,
}: {
  item: DisplayItem;
  session?: import("../store").SessionState;
  activeSessionId: string | null;
  setActive: (id: string) => void;
  closeSession: (id: string) => Promise<void>;
  openArchive: (id: string) => Promise<void>;
  deleteArchiveEntry: (id: string) => Promise<void>;
  groupBy: GroupBy;
  displayNames: Record<string, string>;
}) {
  const t = useTranslation();
  const locale = useLocale();
  const kernels = useStore((s) => s.kernels);
  const archiveKernelLabel = kernelBadgeName(item.kernel, kernels, t);
  if (item.kind === "archive") {
    return (
      <div
        className={`session-item archive-item ${activeSessionId === item.sessionId ? "active" : ""}`}
        onClick={() => void openArchive(item.sessionId)}
        title={`${item.cwd}\n${t("归档于")} ${new Date(item.archivedAt ?? 0).toLocaleString(locale)}\n${t("点击查看对话记录")}`}
      >
        <SessionKindIcon workflow={item.workflow} archive />
        <span className="session-title">
          <span className="sg-badge">{t("归档")}</span>
          {item.workflow && <span className="sg-badge sg-badge-wf">{t("工作流")}</span>}
          {archiveKernelLabel && (
            <span
              className="sg-badge sg-badge-kernel"
              data-testid="session-kernel-badge"
              title={`${t("内核")}：${archiveKernelLabel}`}
            >
              {archiveKernelLabel}
            </span>
          )}
          {item.title}
        </span>
        <span className="sg-meta">
          {new Date(item.archivedAt ?? 0).toLocaleDateString(locale)} · {item.itemCount ?? 0} {t("条")}
        </span>
        <button
          className="session-close"
          title={t("移入回收站")}
          onClick={(e) => {
            e.stopPropagation();
            void deleteArchiveEntry(item.sessionId);
          }}
        >
          ×
        </button>
      </div>
    );
  }
  // 活跃会话：非项目分组时附项目名，项目分组时附相对活跃时间
  const s = session;
  if (!s) return null;
  const pending = s.permissions.length;
  const attention = sessionAttention(s);
  const hasError = attention.kind === "error";
  const isRunning = s.busy || pending > 0;
  const isActive = activeSessionId === item.sessionId;
  const workflow = item.workflow ?? isWorkflowSessionKernel(s.meta.kernel);
  const dot = attention.kind === "permission" ? "busy" : isRunning ? "busy" : hasError ? "error" : s.closed ? "off" : "ok";
  // 选中行始终显示状态点并点亮；空闲未选中仍用类型图标
  const showStatusDot = isActive || isRunning || pending > 0 || hasError || s.closed;
  const itemClass = [
    "session-item",
    isActive ? "active" : "",
    isRunning ? "is-running" : "",
    attention.needsAttention ? "needs-attention" : "",
    hasError && !isRunning ? "has-error" : "",
    s.closed ? "is-closed" : "",
    workflow ? "is-workflow" : "",
  ].filter(Boolean).join(" ");
  return (
    <div
      className={itemClass}
      onClick={() => setActive(item.sessionId)}
      title={
        pending
          ? t("有 {count} 个等待授权的请求").replace("{count}", String(pending))
          : hasError
            ? t("会话有错误")
            : item.effectiveCwd && item.effectiveCwd !== item.cwd
              ? `${item.cwd} → ${item.effectiveCwd}`
              : s.meta.cwd
      }
    >
      {showStatusDot ? (
        <span className={`dot ${dot}`} aria-hidden />
      ) : (
        <SessionKindIcon workflow={workflow} />
      )}
      <span className={`session-title ${s.closed ? "session-closed" : ""}`}>
        {item.pinned && <Pin size={9} className="sg-pin" />}
        {workflow && <span className="sg-badge sg-badge-wf">{t("工作流")}</span>}
        {(() => {
          const kLabel = kernelBadgeName(s.meta.kernel, kernels, t);
          return kLabel ? (
            <span
              className="sg-badge sg-badge-kernel"
              data-testid="session-kernel-badge"
              title={`${t("内核")}：${kLabel}`}
            >
              {kLabel}
            </span>
          ) : null;
        })()}
        {s.meta.workspace && (s.meta.workspace.backend !== "passthrough" || s.meta.workspace.degraded) && (
          <span
            className={`sg-badge ${s.meta.workspace.degraded ? "sg-badge-warn" : "sg-badge-ws"}`}
            title={
              s.meta.workspace.degraded
                ? `${t("隔离未生效，已回落共用目录")} · ${workspaceIssueLabel(t, s.meta.workspace.degraded.reason)}`
                : s.meta.workspace.backend === "git-worktree"
                  ? t("隔离工作树")
                  : t("LayerFS")
            }
          >
            {s.meta.workspace.degraded
              ? t("已降级")
              : s.meta.workspace.backend === "git-worktree"
                ? t("隔离")
                : "LF"}
          </span>
        )}
        {s.meta.title}
        {pending > 0 && (
          <span className="session-badge" title={t("等待授权")}>{pending}</span>
        )}
        {s.meta.role === "subagent" && (
          <span className="session-badge sub" title={t("子代理")}>{t("子")}</span>
        )}
      </span>
      <span className="sg-meta" title={groupBy !== "project" ? projectLabel(s.meta.cwd, displayNames) : undefined}>
        {relTime(item.lastActiveAt, Date.now(), locale)} {/* eslint-disable-line react-hooks/purity */}
      </span>
      <button
        className="session-close"
        title={t("关闭会话")}
        onClick={(e) => {
          e.stopPropagation();
          void (async () => {
            // 空会话直接丢弃：无可丢失内容，不弹确认、不归档
            if (sessionWorthArchiving(s)) {
              const ok = await requestConfirm({
                message: t("确认关闭会话「{0}」？进行中的任务会被中断；会话移入归档，可随时恢复。").replace(
                  "{0}",
                  s.meta.title,
                ),
                danger: true,
              });
              if (!ok) return;
            }
            void closeSession(item.sessionId);
          })();
        }}
      >
        ×
      </button>
    </div>
  );
}
