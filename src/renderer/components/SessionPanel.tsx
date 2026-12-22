import { useEffect, useMemo, useState } from "react";
import {
  useStore,
  usagePercent,
  capsNeedRestart,
  sessionCapList,
  effectiveSessionCaps,
  type SessionPanelTab,
  type SessionState,
} from "../store";
import { Gauge, History, RotateCcw, Server, Sparkles, X, RefreshCw } from "lucide-react";
import { relTime } from "./SessionGroups";
import { shortPath } from "./TopBar";
import { useLocale, useTranslation } from "../i18n";
import { formatShortcut } from "../shortcuts";
import { requestConfirm } from "./ui/ConfirmHost";
import { PanelResizer, useResizableWidth } from "./Resizable";
import type { EffortLevel } from "../../shared/protocol";
import { EFFORT_ORDER } from "../../shared/effort-map";
import { kernelInjectsSkills } from "../../shared/skills-inject";
import { ResourceGrantEditor } from "./ResourceGrantEditor";
import { buildSessionCapsPatch } from "../resource-grant-caps";
import type { ResourceKindRules } from "../../shared/resource-registry";

/**
 * 会话能力面板：右侧三 tab——
 * Context（会话上下文摘要）/ MCP / Skills（checkbox 精细控制本会话可用项）。
 *
 * 语义：勾选写会话级白名单（settings.sessionCaps[sessionId]），缺省 = 跟随全局。
 * 变更在「下次启动内核」时生效：MCP 走启动注入过滤，skills 走启动参数。
 * 运行中的内核不受影响，面板提供「重启内核生效」按钮。
 */

const TABS: { id: SessionPanelTab; label: string; icon: typeof Gauge }[] = [
  { id: "context", label: "Context", icon: Gauge },
  { id: "history", label: "历史", icon: History },
  { id: "mcp", label: "MCP", icon: Server },
  { id: "skills", label: "Skills", icon: Sparkles },
];

export function SessionPanel() {
  const tr = useTranslation();
  const [panelWidth, setPanelWidth] = useResizableWidth("sessionPanel", 320, 240, 760);
  const open = useStore((s) => s.sessionPanelOpen);
  const tab = useStore((s) => s.sessionPanelTab);
  const setTab = useStore((s) => s.setSessionPanelTab);
  const toggle = useStore((s) => s.toggleSessionPanel);
  const activeSessionId = useStore((s) => s.activeSessionId);
  // 订阅收窄：只订活动会话对象
  const session = useStore((s) => (activeSessionId ? s.sessions[activeSessionId] : undefined));

  const skillCount = useStore((s) => s.skillItems.length);
  const refreshSkills = useStore((s) => s.refreshSkills);
  useEffect(() => {
    if (!open || tab !== "skills" || !activeSessionId || skillCount > 0) return;
    void refreshSkills(session?.meta.cwd);
  }, [open, tab, activeSessionId, skillCount, refreshSkills, session?.meta.cwd]);

  // 历史轻视图：打开 tab 时补一次检查点（回合结束/回滚也会刷新）
  const refreshCheckpoints = useStore((s) => s.refreshCheckpoints);
  useEffect(() => {
    if (!open || !activeSessionId || tab !== "history") return;
    void refreshCheckpoints(activeSessionId);
  }, [open, activeSessionId, tab, refreshCheckpoints]);

  if (!open) return null;

  return (
    <aside className="session-panel" style={{ width: panelWidth }} aria-label={tr("会话能力面板")}>
      <PanelResizer
        width={panelWidth}
        setWidth={setPanelWidth}
        side="right"
        min={240}
        max={760}
        defaultWidth={320}
        label={`Resize ${tr("会话能力面板")}`}
      />
      <div className="drawer-head">
        <span className="file-panel-title">
          <Gauge size={14} /> {tr("会话")}
        </span>
        <span className="file-panel-actions">
          <button type="button" className="btn btn-ghost btn-icon" title={`${tr("关闭面板")} (${formatShortcut("mod+I")})`} onClick={toggle}>
            <X size={14} />
          </button>
        </span>
      </div>
      <nav className="settings-tabs session-panel-tabs" role="tablist">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={`settings-tab ${tab === id ? "active" : ""}`}
            onClick={() => setTab(id)}
          >
            <Icon size={11} /> {tr(label)}
          </button>
        ))}
      </nav>
      {!session || !activeSessionId ? (
        <div className="file-panel-empty">{tr("无活动会话")}</div>
      ) : tab === "context" ? (
        <ContextTab session={session} />
      ) : tab === "history" ? (
        <HistoryTab session={session} />
      ) : tab === "mcp" ? (
        <McpTab sessionId={activeSessionId} />
      ) : (
        <SkillsTab sessionId={activeSessionId} cwd={session.meta.cwd} kernel={session.meta.kernel} />
      )}
    </aside>
  );
}

/** 数值行（label + value 右对齐）。 */
function Row({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="ctx-row" title={title ?? `${label}：${value}`}>
      <span className="ctx-row-k">{label}</span>
      <span className="ctx-row-v">{value}</span>
    </div>
  );
}

/** token 数缩写（12.3k / 1.2M）。 */
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 时长（毫秒 → 「x 分 y 秒」/「x 小时」）。 */
function fmtDuration(ms: number, tr: (source: string) => string): string {
  if (ms < 1000) return `<1 ${tr("秒")}`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} ${tr("秒")}`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} ${tr("分")} ${s % 60} ${tr("秒")}`;
  return `${Math.floor(m / 60)} ${tr("小时")} ${m % 60} ${tr("分")}`;
}

/** Context tab：会话上下文摘要（全部由 store 已有数据派生，零额外 IPC）。 */
function ContextTab({ session }: { session: SessionState }) {
  const tr = useTranslation();
  const locale = useLocale();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const capsApplied = useStore((s) => s.capsApplied[session.meta.sessionId]);
  const caps = settings?.sessionCaps?.[session.meta.sessionId];
  const sessionId = session.meta.sessionId;
  const effort = settings?.sessionBudget?.[sessionId]?.effort ?? "";
  const sessionTokenLimit = settings?.sessionBudget?.[sessionId]?.sessionTokenLimit;

  const pct = usagePercent(session);
  const used = session.usage?.usedTokens ?? 0;
  const win = session.usage?.contextWindow ?? 0;
  const turns = session.items.filter((it) => it.kind === "user").length;
  const planDone = session.plan.filter((p) => p.status === "completed").length;
  const wfRuns = session.workflow.runOrder.length;
  const wfGates = session.workflow.gates.length;
  const mcpServers = settings?.mcpServers ?? {};
  const mcpCatalog = useStore((s) => s.mcpCatalog);
  const mcpNames = [
    ...new Set([
      ...Object.keys(mcpServers).filter((n) => mcpServers[n].enabled),
      ...mcpCatalog.filter((i) => i.server.enabled).map((i) => i.name),
    ]),
  ];
  const mcpOn = effectiveSessionCaps(settings, session.meta.sessionId, "mcp", mcpNames);
  const capsPending = capsNeedRestart(capsApplied, caps);
  const mins = Math.max(0, session.meta.lastActiveAt - session.meta.createdAt);

  return (
    <div className="session-panel-body">
      <div className="ctx-sec-title">{tr("上下文")}</div>
      {pct === null ? (
        <div className="ctx-empty">{tr("内核未上报上下文用量")}</div>
      ) : (
        <>
          <div className="ctx-usage">
            <span className="ctx-usage-num">
              {fmtTokens(used)} / {fmtTokens(win)}
            </span>
            <span className="ctx-usage-pct">{pct}%</span>
          </div>
          <div className="ctx-bar" title={tr("上下文已用 {pct}%").replace("{pct}", String(pct))}>
            <div className="ctx-bar-fill" style={{ width: `${pct}%` }} />
          </div>
        </>
      )}

      <div className="ctx-sec-title">{tr("规模")}</div>
      <Row label={tr("回合")} value={`${turns}`} />
      <Row label={tr("消息")} value={`${session.items.length}`} />
      <Row label={tr("工具调用")} value={`${session.toolOrder.length}`} />
      <Row
        label={tr("计划")}
        value={session.plan.length > 0 ? `${planDone}/${session.plan.length}` : tr("无")}
      />
      <Row label={tr("检查点")} value={`${session.checkpoints.length}`} />
      <Row
        label={tr("待授权")}
        value={`${session.permissions.length}`}
        title={session.permissions.length > 0 ? tr("有等待确认的权限请求") : undefined}
      />
      <Row label={tr("工作流")} value={wfRuns > 0 ? `${wfRuns} run${wfGates > 0 ? ` · ${wfGates} ${tr("待审批")}` : ""}` : tr("无")} />

      <div className="ctx-sec-title">{tr("会话")}</div>
      <Row label={tr("内核")} value={session.meta.kernel} />
      <Row label={tr("模型")} value={session.currentModel ?? tr("默认")} />
      <Row label={tr("模式")} value={session.currentMode ?? tr("默认")} />
      <div className="ctx-row" title={tr("努力档位（effort）")}>
        <span className="ctx-row-k">{tr("Effort")}</span>
        <select
          className="select welcome-select ctx-effort-select"
          value={effort}
          aria-label={tr("努力档位（effort）")}
          onChange={(e) => {
            const v = e.target.value as EffortLevel | "";
            void (async () => {
              const sessionBudget = { ...(settings?.sessionBudget ?? {}) };
              const prev = sessionBudget[sessionId] ?? {};
              if (!v) {
                const next = { ...prev };
                delete next.effort;
                if (
                  next.turnBudgetMs === undefined &&
                  next.sessionTokenLimit === undefined &&
                  next.effort === undefined
                ) {
                  delete sessionBudget[sessionId];
                } else {
                  sessionBudget[sessionId] = next;
                }
              } else {
                sessionBudget[sessionId] = { ...prev, effort: v };
              }
              await updateSettings({ sessionBudget });
            })();
          }}
        >
          <option value="">{tr("默认")}</option>
          {EFFORT_ORDER.map((lv) => (
            <option key={lv} value={lv}>
              {lv}
            </option>
          ))}
        </select>
      </div>
      <div className="ctx-row" title={tr("本会话上下文 token 上限（本地估算）")}>
        <span className="ctx-row-k">{tr("Token 上限")}</span>
        <input
          className="input"
          type="number"
          min={0}
          step={1000}
          placeholder={tr("不限制")}
          style={{ width: 100 }}
          value={sessionTokenLimit ?? ""}
          aria-label={tr("本会话上下文 token 上限（本地估算）")}
          onChange={(e) => {
            const n = Number(e.target.value);
            void (async () => {
              const sessionBudget = { ...(settings?.sessionBudget ?? {}) };
              const prev = sessionBudget[sessionId] ?? {};
              const next = { ...prev };
              if (Number.isFinite(n) && n > 0) next.sessionTokenLimit = Math.floor(n);
              else delete next.sessionTokenLimit;
              if (
                next.turnBudgetMs === undefined &&
                next.sessionTokenLimit === undefined &&
                next.effort === undefined
              ) {
                delete sessionBudget[sessionId];
              } else {
                sessionBudget[sessionId] = next;
              }
              await updateSettings({ sessionBudget });
            })();
          }}
        />
      </div>
      <Row label={tr("项目（面板行）")} value={shortPath(session.meta.cwd, 30)} title={session.meta.cwd} />
      <Row label={tr("已进行")} value={fmtDuration(mins, tr)} />
      <Row label={tr("最近活动")} value={relTime(session.meta.lastActiveAt, Date.now(), locale)} /> {/* eslint-disable-line react-hooks/purity */}

      <div className="ctx-sec-title">{tr("本会话能力")}</div>
      <Row
        label="MCP"
        value={`${mcpOn.length}/${mcpNames.length} ${tr("启用")}`}
        title={mcpOn.length > 0 ? mcpOn.join("、") : tr("本会话不注入任何 MCP")}
      />
      {caps?.skills ? (
        <Row label="Skills" value={`${caps.skills.length} ${tr("项")}`} />
      ) : (
        <Row label="Skills" value={tr("跟随全局")} />
      )}
      {capsPending && (
        <div className="ctx-pending" role="status">
          {tr("勾选已变更，重启内核后生效")}
        </div>
      )}

      {/* 资源授权：与 MCP/Skills 同一块「本会话能力」面，不另起 tab（code-standards §4 避免同能力双轨）。
          session 层规则走 buildSessionCapsPatch —— 注意 sessionCaps 在 SettingsStore 是**整对象替换**，
          直接塞片段会抹掉其它会话的 caps。 */}
      <ResourceGrantEditor
        scope="session"
        rules={caps?.resources}
        onChange={(next: ResourceKindRules | undefined) => {
          const patch = buildSessionCapsPatch(settings?.sessionCaps as Record<string, unknown> | undefined, sessionId, next);
          void updateSettings({ sessionCaps: patch as never });
        }}
      />
    </div>
  );
}

/** MCP tab：checkbox 精细控制本会话可注入的 MCP 服务器。 */
function McpTab({ sessionId }: { sessionId: string }) {
  const tr = useTranslation();
  const settings = useStore((s) => s.settings);
  const catalog = useStore((s) => s.mcpCatalog);
  const refreshMcpCatalog = useStore((s) => s.refreshMcpCatalog);
  const toggleSessionMcp = useStore((s) => s.toggleSessionMcp);
  const resetSessionCap = useStore((s) => s.resetSessionCap);
  const applySessionCaps = useStore((s) => s.applySessionCaps);
  const capsApplied = useStore((s) => s.capsApplied[sessionId]);
  const creating = useStore((s) => s.creating);

  useEffect(() => {
    if (catalog.length === 0) void refreshMcpCatalog();
  }, [catalog.length, refreshMcpCatalog]);

  const settingsServers = settings?.mcpServers ?? {};
  const byName = new Map<string, { enabled: boolean; type: string; detail: string; origin: string }>();
  for (const [name, s] of Object.entries(settingsServers)) {
    byName.set(name, {
      enabled: s.enabled,
      type: s.type,
      detail: s.type === "stdio" ? [s.command, ...(s.args ?? [])].join(" ") : (s.url ?? ""),
      origin: s.source?.startsWith("plugin:") ? s.source : "settings",
    });
  }
  for (const item of catalog) {
    if (byName.has(item.name)) continue;
    const s = item.server;
    byName.set(item.name, {
      enabled: s.enabled,
      type: s.type,
      detail: s.type === "stdio" ? [s.command, ...(s.args ?? [])].join(" ") : (s.url ?? ""),
      origin: item.origin === "plugin" ? (s.source ?? "plugin") : "settings",
    });
  }
  const names = [...byName.keys()];
  const available = names.filter((n) => byName.get(n)?.enabled);
  const allow = sessionCapList(settings, sessionId, "mcp");
  const on = new Set(effectiveSessionCaps(settings, sessionId, "mcp", available));
  const pending = capsNeedRestart(capsApplied, settings?.sessionCaps?.[sessionId]);

  return (
    <div className="session-panel-body">
      <div className="cap-toolbar">
        <span className="cap-count">
          {on.size}/{available.length} {tr("启用")}
        </span>
        <button
          className="btn btn-ghost btn-icon"
          title={tr("该维度回到「跟随全局」")}
          disabled={allow === undefined}
          onClick={() => void resetSessionCap(sessionId, "mcp")}
        >
          <RotateCcw size={12} /> {tr("跟随全局")}
        </button>
      </div>
      {names.length === 0 ? (
        <div className="ctx-empty">{tr("未登记 MCP 服务器（设置 → MCP 添加，或启用带 MCP 的插件）")}</div>
      ) : (
        names.map((name) => {
          const s = byName.get(name)!;
          return (
            <label key={name} className={`cap-row ${on.has(name) ? "" : "off"}`}>
              <input
                type="checkbox"
                className="switch"
                checked={on.has(name)}
                disabled={!s.enabled}
                onChange={() => void toggleSessionMcp(sessionId, name)}
                title={
                  !s.enabled
                    ? tr("全局已禁用（需在设置 → MCP 启用后才能按会话控制）")
                    : on.has(name)
                      ? tr("本会话启用（点击禁用）")
                      : tr("本会话禁用（点击启用）")
                }
              />
              <span className="cap-row-main">
                <span className="cap-row-title">
                  <code>{name}</code>
                  <span className="badge badge-soft">{s.type}</span>
                  {s.origin !== "settings" && <span className="badge badge-soft">{s.origin}</span>}
                  {!s.enabled && <span className="badge">{tr("全局禁用")}</span>}
                </span>
                <span className="cap-row-sub">{s.detail}</span>
              </span>
            </label>
          );
        })
      )}
      <CapFooter pending={pending} busy={creating} onApply={() => void applySessionCaps(sessionId)} kind="MCP" />
      {allow !== undefined && (
        <p className="cap-note">
          {tr("已设本会话白名单：未勾选的（含插件 MCP）不会注入本会话。白名单只作用于本会话启动参数，不再改写用户级内核配置。")}
        </p>
      )}
    </div>
  );
}

/** Skills tab：checkbox 精细控制本会话注入的 skills（pi / kimi / claude；其余 discover-only）。 */
function SkillsTab({
  sessionId,
  cwd,
  kernel,
}: {
  sessionId: string;
  cwd: string;
  kernel: string;
}) {
  const tr = useTranslation();
  const skills = useStore((s) => s.skillItems);
  const loading = useStore((s) => s.skillsLoading);
  const refreshSkills = useStore((s) => s.refreshSkills);
  const settings = useStore((s) => s.settings);
  const toggleSessionSkill = useStore((s) => s.toggleSessionSkill);
  const resetSessionCap = useStore((s) => s.resetSessionCap);
  const applySessionCaps = useStore((s) => s.applySessionCaps);
  const capsApplied = useStore((s) => s.capsApplied[sessionId]);
  const creating = useStore((s) => s.creating);
  const [query, setQuery] = useState("");
  const injects = kernelInjectsSkills(kernel);

  const ids = skills.filter((s) => s.enabled).map((s) => s.id);
  const allow = sessionCapList(settings, sessionId, "skills");
  const on = new Set(effectiveSessionCaps(settings, sessionId, "skills", ids));
  const pending = capsNeedRestart(capsApplied, settings?.sessionCaps?.[sessionId]);
  const q = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const filtered = q
      ? skills.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.id.toLowerCase().includes(q) ||
            (s.description ?? "").toLowerCase().includes(q) ||
            s.root.toLowerCase().includes(q),
        )
      : skills;
    const groups = new Map<string, typeof skills>();
    for (const s of filtered) {
      const key = s.root || s.source;
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [skills, q]);

  return (
    <div className="session-panel-body">
      {!injects && (
        <div className="ctx-empty" role="status">
          {tr("本内核未注入 Skills（仅发现可见）")}
        </div>
      )}
      <div className="cap-toolbar">
        <span className="cap-count">
          {on.size}/{ids.length} {tr("启用")}
        </span>
        <button
          className="btn btn-ghost btn-icon"
          title={tr("按当前项目目录重新扫描")}
          disabled={loading}
          onClick={() => void refreshSkills(cwd)}
        >
          <RefreshCw size={12} />
        </button>
        <button
          className="btn btn-ghost btn-icon"
          title={tr("该维度回到「跟随全局」")}
          disabled={allow === undefined}
          onClick={() => void resetSessionCap(sessionId, "skills")}
        >
          <RotateCcw size={12} /> {tr("跟随全局")}
        </button>
      </div>
      {skills.length > 0 && (
        <input
          className="input cap-filter"
          placeholder={tr("过滤 skills…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {skills.length === 0 ? (
        <div className="ctx-empty">{loading ? tr("扫描 skills 中…") : tr("未发现 skills")}</div>
      ) : visible.length === 0 ? (
        <div className="ctx-empty">{tr("无匹配项")}</div>
      ) : (
        visible.map(([root, list]) => (
          <div key={root} className="cap-group">
            <div className="cap-group-title" title={root}>
              {root.replace(/^\/home\/[^/]+/, "~")}
            </div>
            {list.map((s) => (
              <label key={s.id} className={`cap-row ${on.has(s.id) ? "" : "off"}`} title={s.id}>
                <input
                  type="checkbox"
                  className="switch"
                  checked={on.has(s.id)}
                  disabled={!s.enabled}
                  onChange={() => void toggleSessionSkill(sessionId, s.id)}
                />
                <span className="cap-row-main">
                  <span className="cap-row-title">
                    <span className="cap-name">{s.name}</span>
                    <span className="badge badge-soft">{s.source}</span>
                    {!s.enabled && <span className="badge">{tr("全局禁用")}</span>}
                  </span>
                  {s.description && <span className="cap-row-sub">{s.description}</span>}
                </span>
              </label>
            ))}
          </div>
        ))
      )}
      <CapFooter pending={pending} busy={creating} onApply={() => void applySessionCaps(sessionId)} kind="Skills" />
    </div>
  );
}

/** 底部生效提示 + 一键重启内核。 */
function CapFooter({
  pending,
  busy,
  onApply,
  kind,
}: {
  pending: boolean;
  busy: boolean;
  onApply: () => void;
  kind: string;
}) {
  const tr = useTranslation();
  return (
    <div className="cap-footer">
      <span className="cap-hint">
        {pending
          ? tr("{kind} 勾选已变更，重启内核后生效").replace("{kind}", kind)
          : tr("{kind} 在下次启动内核时注入").replace("{kind}", kind)}
      </span>
      <button className="btn btn-primary btn-icon" disabled={busy} onClick={onApply} title={tr("重启内核进程（保留内核侧会话），使当前选择生效")}>
        {tr("重启内核使设置生效")}
      </button>
    </div>
  );
}

/** 历史轻视图（期 2）：回合 → 写集 / 可回滚点 / 工具步。 */
function HistoryTab({ session }: { session: SessionState }) {
  const tr = useTranslation();
  const locale = useLocale();
  const rewindTo = useStore((s) => s.rewindTo);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const turns = [...session.checkpoints].sort((a, b) => b.turnNo - a.turnNo);

  const kindLabel = (kind: string): string =>
    kind === "snapshot" ? tr("快照") : kind === "created" ? tr("新建文件") : tr("不可恢复");

  const toggle = (turnNo: number): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(turnNo)) next.delete(turnNo);
      else next.add(turnNo);
      return next;
    });
  };

  const confirmRewind = async (turnNo: number): Promise<void> => {
    if (
      !(await requestConfirm({
        message: tr("回滚到第 {0} 回合发送前？对话将截断到该回合之前，内核上下文会重启。").replace(
          "{0}",
          String(turnNo),
        ),
        danger: true,
      }))
    ) {
      return;
    }
    void rewindTo(session.meta.sessionId, turnNo);
  };

  return (
    <div className="session-panel-body" data-testid="session-history">
      <div className="ctx-sec-title">{tr("历史")}</div>
      {turns.length === 0 && (
        <div className="ctx-empty">{tr("暂无检查点：本会话还没有经壳写入的文件")}</div>
      )}
      {turns.map((t) => {
        const restorable = t.files.filter((f) => f.kind !== "touched").length;
        const unrestorable = t.files.length - restorable;
        const open = expanded.has(t.turnNo);
        return (
          <div key={t.turnNo} className="ctx-hist-turn" data-turn={t.turnNo}>
            <button
              className="ctx-hist-head"
              onClick={() => toggle(t.turnNo)}
              title={tr("展开/收起")}
              aria-expanded={open}
            >
              <span className="ctx-row-k">#{t.turnNo}</span>
              <span className="ctx-row-v">{new Date(t.ts).toLocaleString(locale)}</span>
            </button>
            <div className="ctx-row">
              <span className="ctx-row-k">{tr("可恢复文件")}</span>
              <span className="ctx-row-v">{restorable}</span>
            </div>
            {unrestorable > 0 && (
              <div className="ctx-row">
                <span className="ctx-row-k">{tr("不可恢复文件")}</span>
                <span className="ctx-row-v">{unrestorable}</span>
              </div>
            )}
            <button
              className="btn btn-ghost btn-icon ctx-hist-rewind"
              disabled={session.busy}
              onClick={() => confirmRewind(t.turnNo)}
            >
              <RotateCcw size={12} /> {tr("回滚到该回合前")}
            </button>
            {open && (
              <div className="ctx-hist-detail">
                {t.files.map((f) => (
                  <div key={f.path} className="ctx-row">
                    <span className="ctx-hist-path" title={f.path}>
                      {f.path}
                    </span>
                    <span className="ctx-row-v">{kindLabel(f.kind)}</span>
                  </div>
                ))}
                <div className="ctx-sec-title">{tr("工具步")}</div>
                {t.steps && t.steps.length > 0 ? (
                  t.steps.map((step) => (
                    <div key={step.id} className="ctx-hist-step">
                      <div className="ctx-row">
                        <span className="ctx-row-k">{step.name ?? step.id}</span>
                        <span className="ctx-row-v">
                          {tr("文件数")} {step.files.length}
                        </span>
                      </div>
                      {step.files.map((f) => (
                        <div key={f.path} className="ctx-row">
                          <span className="ctx-hist-path" title={f.path}>
                            {f.path}
                          </span>
                          <span className="ctx-row-v">{kindLabel(f.kind)}</span>
                        </div>
                      ))}
                    </div>
                  ))
                ) : (
                  <div className="ctx-empty">{tr("无工具步记录（该回合写入未经工具事件）")}</div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
