import { useEffect, useState, type ReactNode } from "react";
import { useStore, usagePercent, type SessionState } from "../store";
import { sessionNeedsAttention } from "../store-helpers";
import type { BdInteractionInfo, BdIssueInfo, SystemMetricsSnapshot } from "../../shared/ipc";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Coins,
  Cpu,
  Gauge,
  LayoutGrid,
  ListTodo,
  MessageSquare,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { KernelHubDeepLink } from "./KernelHub";
import { WorkspaceSection } from "./WorkspaceSection";
import { AutomationSection } from "./AutomationSection";
import { TimeMasterSection } from "./TimeMasterSection";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import { formatShortcutsInText } from "../shortcuts";
import { kernelDisplayName } from "../../shared/kernels";
import { DogfoodBoard } from "./DogfoodBoard";
import { SurfaceRegionControl } from "./SurfaceRegionControl";

/**
 * 全局驾驶舱：会话&进度管理 + 系统性能监控 + 项目任务管控 + AI 管家巡检。
 * 鸟瞰数据三路：会话进度（store 直读）、系统/内核指标（system:metrics 3s 轮询）、
 * 项目任务（bd 查询，手动刷新）。
 */

const METRICS_INTERVAL_MS = 3000;

export function CockpitPanel() {
  const t = useTranslation();
  const locale = useLocale();
  const sessionOrder = useStore((s) => s.sessionOrder);
  const sessions = useStore((s) => s.sessions);
  const archives = useStore((s) => s.archives);
  const setActive = useStore((s) => s.setActive);
  const toggleDashboard = useStore((s) => s.toggleDashboard);
  const refreshMetrics = useStore((s) => s.refreshSystemMetrics);
  const refreshIssues = useStore((s) => s.refreshProjectIssues);
  const runStewardScan = useStore((s) => s.runStewardScan);
  const stewardHistory = useStore((s) => s.stewardHistory);
  const metrics = useStore((s) => s.systemMetrics);
  const issues = useStore((s) => s.projectIssues);
  const issuesLoading = useStore((s) => s.issuesLoading);
  const creating = useStore((s) => s.creating);
  const quotaPanelOn = useStore((s) => s.settings?.ui.timeMaster !== false);
  const dogfoodOn = useStore((s) => s.settings?.ui.dogfoodMetrics === true);
  const stewardOn = useStore((s) => s.settings?.ui.stewardScan === true);
  const bridge = useStore((s) => s.bridge);
  const [cpSurfaces, setCpSurfaces] = useState<
    Array<{ kind: string; enabled: boolean; running: boolean; detail?: string }>
  >([]);
  type CockpitTab = "now" | "all" | "sessions" | "usage" | "tasks" | "system";
  const [cockpitTab, setCockpitTabState] = useState<CockpitTab>(() => {
    try {
      const saved = localStorage.getItem("vas.cockpitTab") as CockpitTab | null;
      if (saved && ["now", "all", "sessions", "usage", "tasks", "system"].includes(saved)) return saved;
    } catch {
      /* ignore */
    }
    return "now";
  });
  const setCockpitTab = (tab: CockpitTab) => {
    setCockpitTabState(tab);
    try {
      localStorage.setItem("vas.cockpitTab", tab);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      toggleDashboard();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleDashboard]);

  useEffect(() => {
    // 挂载即拉一次；指标此后按 3s 轮询（任务数据手动/开关时刷新）
    void refreshMetrics();
    void refreshIssues();
    const timer = setInterval(() => void refreshMetrics(), METRICS_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refreshMetrics, refreshIssues]);

  useEffect(() => {
    let cancelled = false;
    const pull = async () => {
      if (!bridge?.controlPlane) return;
      try {
        const r = (await bridge.controlPlane({ action: "status" })) as {
          surfaces?: Array<{ kind: string; enabled: boolean; running: boolean; detail?: string }>;
        };
        if (!cancelled && Array.isArray(r.surfaces)) setCpSurfaces(r.surfaces);
      } catch {
        /* ignore */
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), 10_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [bridge]);

  return (
    <div className="cockpit" data-testid="cockpit">
      <header className="cockpit-head">
        <h2>
          <Gauge size={16} />  {t("驾驶舱")}
        </h2>
        <div className="cockpit-actions">
          <button
            className="btn btn-ghost"
            disabled={issuesLoading}
            title={t("重新查询项目任务（bd list --json）")}
            onClick={() => void refreshIssues()}
          >
            <RefreshCw size={13} /> {issuesLoading ? t("查询中…") : t("刷新任务")}
          </button>
          {stewardOn && (
            <button
              className="btn btn-ghost"
              disabled={creating}
              title={t("汇总当前状态，新建分析会话并给出建议")}
              onClick={() => void runStewardScan()}
            >
              <Sparkles size={13} /> {creating ? t("创建中…") : t("AI 检查")}
            </button>
          )}
          <SurfaceRegionControl surface="dashboard" />
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={formatShortcutsInText(t("关闭驾驶舱 (⌘D)"))}
            aria-label={formatShortcutsInText(t("关闭驾驶舱 (⌘D)"))}
            onClick={toggleDashboard}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <div className="cockpit-body">
        {/* 顶部 4 KPI 指标卡（仅在全部/系统视图展示，避免「此刻」单列呈控制台感） */}
        {cockpitTab !== "now" && (
        <div className="cockpit-kpi-grid" data-testid="cockpit-kpi-grid">
          <div className="cockpit-kpi-card">
            <span className="cockpit-kpi-lbl">{t("活跃会话")}</span>
            <span className="cockpit-kpi-val">{sessionOrder.length}</span>
          </div>
          <div className="cockpit-kpi-card">
            <span className="cockpit-kpi-lbl">{t("待处理任务")}</span>
            <span className="cockpit-kpi-val">
              {issues?.issues ? `${issues.issues.filter((i) => i.status !== "closed").length}/${issues.issues.length}` : "—"}
            </span>
          </div>
          <div className="cockpit-kpi-card">
            <span className="cockpit-kpi-lbl">{t("1分钟系统负载")}</span>
            <span className="cockpit-kpi-val">
              {metrics?.loadavg && !Number.isNaN(metrics.loadavg[0]) ? metrics.loadavg[0].toFixed(2) : "—"}
            </span>
          </div>
          <div className="cockpit-kpi-card">
            <span className="cockpit-kpi-lbl">{t("内存使用")}</span>
            <span className="cockpit-kpi-val">
              {metrics?.memTotal && metrics?.memFree && !Number.isNaN(metrics.memTotal) && !Number.isNaN(metrics.memFree)
                ? `${((metrics.memTotal - metrics.memFree) / 1024 ** 3).toFixed(1)} GB`
                : "—"}
            </span>
          </div>
        </div>
        )}

        {/* 驾驶舱标签页 */}
        <div className="cockpit-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            className={`cockpit-tab${cockpitTab === "now" ? " active" : ""}`}
            aria-selected={cockpitTab === "now"}
            data-testid="cockpit-tab-now"
            onClick={() => setCockpitTab("now")}
          >
            <Activity size={12} aria-hidden />
            {t("此刻")}
          </button>
          <button
            type="button"
            role="tab"
            className={`cockpit-tab${cockpitTab === "all" ? " active" : ""}`}
            aria-selected={cockpitTab === "all"}
            data-testid="cockpit-tab-all"
            onClick={() => setCockpitTab("all")}
          >
            <LayoutGrid size={12} aria-hidden />
            {t("全部")}
          </button>
          <button
            type="button"
            role="tab"
            className={`cockpit-tab${cockpitTab === "sessions" ? " active" : ""}`}
            aria-selected={cockpitTab === "sessions"}
            onClick={() => setCockpitTab("sessions")}
          >
            <MessageSquare size={12} aria-hidden />
            {t("活跃会话")}
          </button>
          <button
            type="button"
            role="tab"
            className={`cockpit-tab${cockpitTab === "usage" ? " active" : ""}`}
            aria-selected={cockpitTab === "usage"}
            onClick={() => setCockpitTab("usage")}
          >
            <Coins size={12} aria-hidden />
            {t("用量与成本")}
          </button>
          <button
            type="button"
            role="tab"
            className={`cockpit-tab${cockpitTab === "tasks" ? " active" : ""}`}
            aria-selected={cockpitTab === "tasks"}
            onClick={() => setCockpitTab("tasks")}
          >
            <ListTodo size={12} aria-hidden />
            {t("待处理任务")}
          </button>
          <button
            type="button"
            role="tab"
            className={`cockpit-tab${cockpitTab === "system" ? " active" : ""}`}
            aria-selected={cockpitTab === "system"}
            onClick={() => setCockpitTab("system")}
          >
            <Cpu size={12} aria-hidden />
            {t("系统资源")}
          </button>
        </div>

        {cockpitTab === "now" && (
          <div className="cockpit-now-list" data-testid="cockpit-now-view">
            {(() => {
              const allSessions = sessionOrder.map((id) => sessions[id]).filter((s): s is SessionState => !!s);
              const attention = allSessions.filter(sessionNeedsAttention);
              const running = allSessions.filter((s) => s.busy && !attention.includes(s));
              if (attention.length === 0 && running.length === 0) {
                return <div className="cockpit-empty">{formatShortcutsInText(t("暂无活跃会话（⌘N 新建）"))}</div>;
              }
              return (
                <>
                  {attention.length > 0 && (
                    <div className="cockpit-now-group" data-testid="cockpit-now-attention">
                      <div className="cockpit-now-group-head">
                        <span className="dot warn" aria-hidden />
                        <span>{t("需要处理")}</span>
                        <span className="cockpit-now-group-count">{attention.length}</span>
                      </div>
                      <div className="cockpit-cards">
                        {attention.map((s) => (
                          <SessionCard key={s.meta.sessionId} session={s} onOpen={() => setActive(s.meta.sessionId)} />
                        ))}
                      </div>
                    </div>
                  )}
                  {running.length > 0 && (
                    <div className="cockpit-now-group" data-testid="cockpit-now-running">
                      <div className="cockpit-now-group-head">
                        <span className="dot busy" aria-hidden />
                        <span>{t("运行中")}</span>
                        <span className="cockpit-now-group-count">{running.length}</span>
                      </div>
                      <div className="cockpit-cards">
                        {running.map((s) => (
                          <SessionCard key={s.meta.sessionId} session={s} onOpen={() => setActive(s.meta.sessionId)} />
                        ))}
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}

        {/* 主驾驶位：两列网格逐行对齐（会话/巡检 · 用量/任务 · 自动化/文件） */}
        <div className="cockpit-grid">
          {(cockpitTab === "all" || cockpitTab === "sessions") && (
            <CockpitSection
              id="sessions"
              title={t("会话与进度")}
              count={<span className="cockpit-count">{t("活跃")} {sessionOrder.length}  {t("· 归档")} {archives.length}</span>}
            >
              {sessionOrder.length === 0 && <div className="cockpit-empty">{formatShortcutsInText(t("暂无活跃会话（⌘N 新建）"))}</div>}
              <div className="cockpit-cards">
                {sessionOrder.map((id) => {
                  const s = sessions[id];
                  if (!s) return null;
                  return <SessionCard key={id} session={s} onOpen={() => setActive(id)} />;
                })}
              </div>
            </CockpitSection>
          )}

          {(cockpitTab === "all" || cockpitTab === "sessions") && (
            <CockpitSection
              id="steward"
              title={t("AI 健康检查")}
              count={
                <span className="cockpit-count">
                  {stewardHistory.length > 0 ? t("{0} 次记录").replace("{0}", String(stewardHistory.length)) : t("尚未检查")}
                </span>
              }
            >
              {cpSurfaces.length > 0 && (
                <div className="cockpit-feed" data-testid="steward-cp-surfaces" style={{ marginBottom: 8 }}>
                  {cpSurfaces.map((s) => (
                    <div key={s.kind} className="cockpit-feed-item">
                      <span className="cockpit-feed-actor">{s.kind}</span>
                      <span className="cockpit-feed-text">
                        {s.running
                          ? t("运行中")
                          : s.enabled
                            ? s.kind === "mcp" || s.kind === "agent"
                              ? t("已启用·等待 API")
                              : t("已启用·未运行")
                            : t("关闭")}
                        {s.detail ? ` · ${s.detail}` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {stewardHistory.length === 0 ? (
                <div className="cockpit-empty">{t("点击「AI 检查」开始，或开启定时检查（每 10 分钟）")}</div>
              ) : (
                <div className="cockpit-feed">
                  {stewardHistory
                    .slice()
                    .reverse()
                    .map((h, i) => (
                      <div key={i} className="cockpit-feed-item">
                        <span className="cockpit-feed-actor">{t("管家")}</span>
                        <span className="cockpit-feed-text">{h.summary}</span>
                        <span className="cockpit-feed-ts">{new Date(h.ts).toLocaleString(locale)}</span>
                      </div>
                    ))}
                </div>
              )}
            </CockpitSection>
          )}

          {(cockpitTab === "all" || cockpitTab === "usage") && (
            <CockpitSection id="usage" compact title={t("用量与成本")} count={<span className="cockpit-count">{t("按内核聚合")}</span>}>
              <UsageBoard sessions={Object.values(sessions)} />
            </CockpitSection>
          )}

          {dogfoodOn && (cockpitTab === "all" || cockpitTab === "system") && (
            <CockpitSection
              id="dogfood"
              compact
              title={t("本机指标")}
              count={<span className="cockpit-count">{t("延迟 · 返工 · 崩溃")}</span>}
            >
              <DogfoodBoard />
            </CockpitSection>
          )}

          {(cockpitTab === "all" || cockpitTab === "tasks") && (
            <CockpitSection
              id="tasks"
              title={t("项目任务")}
              count={
                issues?.projectDir ? (
                  <span className="cockpit-count" title={issues.projectDir}>
                    {issues.projectDir.split("/").pop()}
                  </span>
                ) : undefined
              }
            >
              <ProjectBoard issues={issues} loading={issuesLoading} />
            </CockpitSection>
          )}

          {(cockpitTab === "all" || cockpitTab === "tasks") && (
            <CockpitSection id="automation" title={t("自动化中心")} count={<span className="cockpit-count">{t("定时任务")}</span>}>
              <AutomationSection />
            </CockpitSection>
          )}

          {quotaPanelOn && (cockpitTab === "all" || cockpitTab === "usage") && (
            <CockpitSection id="timemaster" title={t("套餐与额度")} count={<span className="cockpit-count">{t("套餐 · 额度 · 编排")}</span>}>
              <TimeMasterSection />
            </CockpitSection>
          )}

          {(cockpitTab === "all" || cockpitTab === "system") && (
            <CockpitSection id="files" compact title={t("文件活动")} count={<span className="cockpit-count">{t("最近写入")}</span>}>
              <FileActivityFeed sessions={Object.values(sessions)} />
            </CockpitSection>
          )}
        </div>

        {/* 次要：资源与主机 —— 窄屏单列，宽屏双列 */}
        {(cockpitTab === "all" || cockpitTab === "system") && (
          <div className="cockpit-grid cockpit-grid-secondary">
            <CockpitSection id="system" title={t("系统监控")}>
              <SystemMonitor metrics={metrics} />
            </CockpitSection>
            <CockpitSection id="workspace" title={t("工作区")} count={<span className="cockpit-count">{t("存储管理")}</span>}>
              <WorkspaceSection />
            </CockpitSection>
          </div>
        )}

        {cockpitTab === "all" && (
          <div className="cockpit-more">
            <div className="cockpit-collapse cockpit-kernel-link">
              <h3>{t("内核与实验")}</h3>
              <p className="settings-hint">{t("能力画像、业界对照与 A/B 已迁入内核中心；此处保留用量摘要与深链。")}</p>
              <KernelHubDeepLink />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 驾驶舱子面板：标题栏带卷起/展开开关，折叠状态持久化到 settings.ui.cockpitCollapsed。
 * 卷起时只留标题行（含计数徽标），节约纵向空间。
 */
function CockpitSection({
  id,
  title,
  count,
  compact,
  children,
}: {
  id: string;
  title: ReactNode;
  count?: ReactNode;
  compact?: boolean;
  children: ReactNode;
}) {
  const t = useTranslation();
  const collapsed = useStore((s) => (s.settings?.ui.cockpitCollapsed ?? []).includes(id));
  const toggle = (): void => {
    const { settings, updateSettings } = useStore.getState();
    if (!settings) return;
    const cur = settings.ui.cockpitCollapsed ?? [];
    const next = collapsed ? cur.filter((x) => x !== id) : [...cur, id];
    void updateSettings({ ui: { ...settings.ui, cockpitCollapsed: next } });
  };
  return (
    <section className={`cockpit-panel ${compact ? "compact" : ""} ${collapsed ? "collapsed" : ""}`} data-section={id}>
      <h3>
        <button
          className="cockpit-panel-toggle"
          title={collapsed ? t("展开面板") : t("卷起面板")}
          aria-expanded={!collapsed}
          onClick={toggle}
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </button>
        {title}
        {count}
      </h3>
      {!collapsed && children}
    </section>
  );
}

function SessionCard({ session: s, onOpen }: { session: SessionState; onOpen: () => void }) {
  const t = useTranslation();
  const planTotal = s.plan.length;
  const planDone = s.plan.filter((p) => p.status === "completed").length;
  const turns = s.items.filter((it) => it.kind === "user").length;
  const latestRun = s.workflow.runOrder.at(-1);
  const runStatus = latestRun ? s.workflow.runs[latestRun]?.status : undefined;
  const hasError = s.notices.some((n) => n.level === "error");
  const dot = s.permissions.length || s.busy ? "busy" : hasError ? "error" : s.closed ? "off" : s.items.length > 0 ? "ok" : "idle";
  return (
    <button className="cockpit-card" onClick={onOpen} title={t("打开会话")}>
      <div className="cockpit-card-head">
        <span className={`dot ${dot}`} />
        <span className="cockpit-card-title">{s.meta.title}</span>
        <span className="kernel-proto-badge">{t(kernelDisplayName(s.meta.kernel, useStore.getState().kernels))}</span>
      </div>
      <div className="cockpit-card-stats">
        <span>{turns}  {t("回合")}</span>
        <span>{s.toolOrder.length}  {t("工具")}</span>
        {s.permissions.length > 0 && <span className="cockpit-warn">{t("待授权")} {s.permissions.length}</span>}
        {s.workflow.gates.length > 0 && <span className="cockpit-warn">{t("审批")} {s.workflow.gates.length}</span>}
        {runStatus && <span>Run: {runStatus}</span>}
        {s.checkpoints.length > 0 && <span>{t("检查点")} {s.checkpoints.length}</span>}
        {s.closed && <span className="cockpit-muted">{t("已结束")}</span>}
      </div>
      {planTotal > 0 && (
        <div className="cockpit-plan">
          <div className="cockpit-plan-bar">
            <div className="cockpit-plan-fill" style={{ width: `${Math.round((planDone / planTotal) * 100)}%` }} />
          </div>
          <span className="cockpit-plan-text">
            
            {t("计划")} {planDone}/{planTotal}
          </span>
        </div>
      )}
    </button>
  );
}

/** 用量与成本看板——按内核聚合各会话上下文用量与估算成本。 */
function UsageBoard({ sessions }: { sessions: SessionState[] }) {
  const t = useTranslation();
  const withUsage = sessions.filter((s) => s.usage?.usedTokens);
  if (withUsage.length === 0) {
    return <div className="cockpit-empty">{t("暂无用量数据，会话运行后自动统计")}</div>;
  }
  // 按内核聚合
  const byKernel = new Map<string, { tokens: number; sessions: number; pct: number }>();
  for (const s of withUsage) {
    const k = s.meta.kernel;
    const cur = byKernel.get(k) ?? { tokens: 0, sessions: 0, pct: 0 };
    cur.tokens += s.usage!.usedTokens;
    cur.sessions += 1;
    const p = usagePercent(s);
    if (p !== null) cur.pct = Math.max(cur.pct, p);
    byKernel.set(k, cur);
  }
  return (
    <div className="cockpit-usage-board">
      {Array.from(byKernel.entries()).map(([kernel, d]) => (
        <div key={kernel} className="cockpit-stat">
          <span className="cockpit-stat-num">{(d.tokens / 1000).toFixed(1)}k</span>
          <span className="cockpit-stat-label">{kernel}</span>
          <span className="cockpit-usage-sub">
            {d.sessions}  {t("个会话")}{d.pct > 0 ? t(" · 峰值 {0}%").replace("{0}", String(d.pct)) : ""}
          </span>
        </div>
      ))}
    </div>
  );
}

function SystemMonitor({ metrics }: { metrics: SystemMetricsSnapshot | null }) {
  const t = useTranslation();
  if (!metrics) return <div className="cockpit-empty">{t("指标采样中…")}</div>;
  // 数值护栏：上游字段缺失/异常时显示 —，绝不上屏 NaN
  const finite = (v: number | undefined): v is number => typeof v === "number" && Number.isFinite(v);
  const usedGB = finite(metrics.memTotal) && finite(metrics.memFree) ? (metrics.memTotal - metrics.memFree) / 1024 ** 3 : NaN;
  const totalGB = finite(metrics.memTotal) ? metrics.memTotal / 1024 ** 3 : NaN;
  const pct = finite(usedGB) && finite(totalGB) && totalGB > 0 ? Math.round((usedGB / totalGB) * 100) : 0;
  return (
    <div className="cockpit-monitor">
      <div className="cockpit-kv">
        <div className="cockpit-kv-item">
          <span className="cockpit-kv-label">{t("系统负载（1/5/15m）")}</span>
          <span className="cockpit-kv-value">{metrics.loadavg.map((l) => (Number.isFinite(l) ? l.toFixed(2) : "—")).join(" / ")}</span>
        </div>
        <div className="cockpit-kv-item">
          <span className="cockpit-kv-label">{t("内存")}</span>
          <div className="cockpit-plan-bar wide">
            <div className="cockpit-plan-fill" style={{ width: `${pct}%` }} />
          </div>
          <span className="cockpit-kv-value">
            {finite(usedGB) && finite(totalGB) ? `${usedGB.toFixed(1)} / ${totalGB.toFixed(1)} GB（${pct}%）` : "—"}
          </span>
        </div>
      </div>
      <div className="cockpit-tables">
        <table className="cockpit-table">
          <thead>
            <tr>
              <th>{t("内核进程")}</th>
              <th>pid</th>
              <th>CPU%</th>
              <th>{t("内存")}</th>
            </tr>
          </thead>
          <tbody>
            {metrics.kernels.length === 0 && (
              <tr>
                <td colSpan={4} className="cockpit-muted">
                  
                  {t("无内核子进程")}
                </td>
              </tr>
            )}
            {metrics.kernels.map((k) => (
              <tr key={k.sessionId}>
                <td>{k.kernel}</td>
                <td>{k.pid}</td>
                <td>{finite(k.cpu) ? k.cpu.toFixed(1) : "—"}</td>
                <td>{finite(k.rssKB) ? `${(k.rssKB / 1024).toFixed(0)} MB` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="cockpit-table">
          <thead>
            <tr>
              <th>{t("应用进程")}</th>
              <th>CPU%</th>
              <th>{t("内存")}</th>
            </tr>
          </thead>
          <tbody>
            {metrics.app.slice(0, 6).map((a) => (
              <tr key={a.pid}>
                <td>{a.type}</td>
                <td>{finite(a.cpu) ? a.cpu.toFixed(1) : "—"}</td>
                <td>{finite(a.memory) ? `${(a.memory / 1024 ** 2).toFixed(0)} MB` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function isIssueInProgress(status: string): boolean {
  return status === "in-progress" || status === "in_progress";
}

function isIssueClosed(status: string): boolean {
  return status === "closed";
}

function sortIssuesByPrioThenUpdated(a: BdIssueInfo, b: BdIssueInfo): number {
  return a.priority - b.priority || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
}

function ProjectIssueRow({ issue }: { issue: BdIssueInfo }) {
  return (
    <div className="cockpit-issue" title={issue.id}>
      <span className={`cockpit-prio p${issue.priority}`}>P{issue.priority}</span>
      <span className="cockpit-issue-title">{issue.title}</span>
    </div>
  );
}

function ProjectTaskCol({
  testId,
  title,
  count,
  items,
  empty,
}: {
  testId: string;
  title: string;
  count: number;
  items: BdIssueInfo[];
  empty: string;
}) {
  return (
    <div className="cockpit-task-col" data-testid={testId}>
      <div className="cockpit-task-col-head">
        <span>{title}</span>
        <span className="cockpit-task-col-count">{count}</span>
      </div>
      <div className="cockpit-issue-list">
        {items.length === 0 ? (
          <div className="cockpit-empty">{empty}</div>
        ) : (
          items.map((i) => <ProjectIssueRow key={i.id} issue={i} />)
        )}
      </div>
    </div>
  );
}

function ProjectBoard({
  issues,
  loading,
}: {
  issues: ReturnType<typeof useStore.getState>["projectIssues"];
  loading: boolean;
}) {
  const t = useTranslation();
  const locale = useLocale();
  if (loading && !issues) return <div className="cockpit-empty">{t("任务查询中…")}</div>;
  if (!issues) return <div className="cockpit-empty">{t("尚未查询")}</div>;
  if (!issues.ok) {
    return <div className="cockpit-empty">{translateNotice(locale, issues.error ?? t("任务数据不可用"))}</div>;
  }
  const total = issues.issues.length;
  const closedList = issues.issues.filter((i) => isIssueClosed(i.status));
  const inProgressList = issues.issues.filter((i) => isIssueInProgress(i.status));
  const todoList = issues.issues.filter((i) => !isIssueClosed(i.status) && !isIssueInProgress(i.status));
  const closed = closedList.length;
  const open = total - closed;
  const pct = total > 0 ? Math.round((closed / total) * 100) : 0;
  const prio = (p: number): number => issues.issues.filter((i) => i.priority === p && i.status !== "closed").length;
  const todoSorted = todoList.slice().sort(sortIssuesByPrioThenUpdated);
  const inProgressSorted = inProgressList.slice().sort(sortIssuesByPrioThenUpdated);
  const closedRecent = closedList
    .slice()
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || sortIssuesByPrioThenUpdated(a, b))
    .slice(0, 8);
  return (
    <div className="cockpit-project">
      <div className="cockpit-stats">
        <div className="cockpit-stat">
          <span className="cockpit-stat-num">{open}</span>
          <span className="cockpit-stat-label">{t("未关闭")}</span>
        </div>
        <div className="cockpit-stat">
          <span className="cockpit-stat-num">{inProgressList.length}</span>
          <span className="cockpit-stat-label">{t("进行中")}</span>
        </div>
        <div className="cockpit-stat">
          <span className="cockpit-stat-num">{closed}</span>
          <span className="cockpit-stat-label">{t("已关闭")}</span>
        </div>
        <div className="cockpit-stat">
          <span className="cockpit-stat-num">{prio(1)}</span>
          <span className="cockpit-stat-label">P1</span>
        </div>
        <div className="cockpit-stat">
          <span className="cockpit-stat-num">{prio(2)}</span>
          <span className="cockpit-stat-label">P2</span>
        </div>
        <div className="cockpit-stat">
          <span className="cockpit-stat-num">{prio(3)}</span>
          <span className="cockpit-stat-label">P3</span>
        </div>
      </div>
      {total === 0 ? (
        <div className="cockpit-empty">{t("没有未关闭任务 🎉")}</div>
      ) : (
        <>
          <div className="cockpit-task-progress" data-testid="cockpit-task-progress">
            <div className="cockpit-task-progress-head">
              <span>{t("任务进度")}</span>
              <span className="cockpit-task-progress-meta">
                {t("完成率")} {closed}/{total} · {t("{0}%").replace("{0}", String(pct))}
              </span>
            </div>
            <div className="cockpit-plan-bar wide">
              <div className="cockpit-plan-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <div className="cockpit-task-cols">
            <ProjectTaskCol
              testId="cockpit-task-col-todo"
              title={t("待办")}
              count={todoSorted.length}
              items={todoSorted}
              empty={t("无待办")}
            />
            <ProjectTaskCol
              testId="cockpit-task-col-in-progress"
              title={t("进行中")}
              count={inProgressSorted.length}
              items={inProgressSorted}
              empty={t("无进行中")}
            />
            <ProjectTaskCol
              testId="cockpit-task-col-done"
              title={t("已完成")}
              count={closed}
              items={closedRecent}
              empty={t("无已完成")}
            />
          </div>
        </>
      )}
      <div className="cockpit-project-cols">
        <div className="cockpit-feed">
          <div className="cockpit-feed-title">{t("最近动态")}</div>
          {issues.interactions.length === 0 && <div className="cockpit-empty">{t("无动态")}</div>}
          {issues.interactions.map((a: BdInteractionInfo, idx: number) => (
            <div key={idx} className="cockpit-feed-item">
              <span className="cockpit-feed-actor">{a.actor}</span>
              <span>
                {a.issueId}  {t("的")} {a.field}：{a.from ?? "?"} → {a.to ?? "?"}
              </span>
              <span className="cockpit-feed-ts">{a.ts ? a.ts.replace("T", " ").slice(5, 16) : ""}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 文件活动流——从各会话的 checkpoint manifest + 工具卡提取最近文件写入。 */
function FileActivityFeed({ sessions }: { sessions: SessionState[] }) {
  const t = useTranslation();
  const locale = useLocale();
  const acts: { ts: number; kernel: string; path: string; kind: string }[] = [];
  for (const s of sessions) {
    for (const cp of s.checkpoints) {
      for (const f of cp.files) {
        acts.push({ ts: cp.ts, kernel: s.meta.kernel, path: f.path, kind: f.kind });
      }
    }
    for (const toolId of s.toolOrder) {
      const t = s.tools[toolId];
      if (!t || t.kind !== "edit") continue;
      for (const loc of t.locations ?? []) {
        acts.push({ ts: t.updatedAt, kernel: s.meta.kernel, path: loc.path, kind: "edit" });
      }
    }
  }
  acts.sort((a, b) => b.ts - a.ts);
  if (acts.length === 0) {
    return <div className="cockpit-empty">{t("暂无文件活动（需要内核写入文件）")}</div>;
  }
  return (
    <div className="cockpit-feed" style={{ maxHeight: 180 }}>
      {acts.slice(0, 12).map((a: { ts: number; kernel: string; path: string; kind: string }, i: number) => (
        <div key={i} className="cockpit-feed-item cockpit-file-item">
          <span>{a.kind === "snapshot" ? "📸" : a.kind === "created" ? "✨" : "✏️"}</span>
          <span className="cockpit-feed-actor">{a.kernel}</span>
          <span className="cockpit-feed-path">
            {a.path}
          </span>
          <span className="cockpit-feed-ts">{new Date(a.ts).toLocaleTimeString(locale)}</span>
        </div>
      ))}
    </div>
  );
}

