import { useCallback, useEffect, useState } from "react";
import { useStore } from "../store";
import { translate, translateNotice, type Language, useLocale, useTranslation } from "../i18n";
import type { AutomationRuleView, AutomationScheduleDto } from "../../shared/ipc";
import type { ScopedWorkflow, WorkflowScope } from "../../shared/workflow-scope";
import { CalendarClock, Check, Pencil, Play, Plus, Trash2, X } from "lucide-react";

/**
 * 自动化中心（驾驶舱）：定时执行工作流/提示词。
 * 模板应用 / dsh 导入已迁至「工作流」主视图的 WorkflowLibraryPanel。
 */

/** 每周调度的星期标签：用 Intl 取当前语言的星期名（0=周日，与 AutomationScheduleDto.weekday 对齐）。 */
function weekdayLabel(locale: string, weekday: number): string {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  return fmt.format(new Date(Date.UTC(2024, 0, 7 + weekday))); // 2024-01-07 是周日
}

function relTime(ts: number, locale: Language): string {
  const diff = ts - Date.now();
  if (diff <= 0) return translate(locale, "即将运行");
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return translate(locale, "{n} 分钟后").replace("{n}", String(mins));
  const hours = Math.round(mins / 60);
  if (hours < 48) return translate(locale, "{n} 小时后").replace("{n}", String(hours));
  return translate(locale, "{n} 天后").replace("{n}", String(Math.round(hours / 24)));
}

export function AutomationSection() {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const automations = useStore((s) => s.automations);
  const settings = useStore((s) => s.settings);
  const refresh = useStore((s) => s.refreshAutomations);
  const saveAutomation = useStore((s) => s.saveAutomation);
  const deleteAutomation = useStore((s) => s.deleteAutomation);
  const runNow = useStore((s) => s.runAutomationNow);
  const [editing, setEditing] = useState<AutomationRuleView | "new" | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void refresh(); }, [refresh]);

  const toggle = useCallback(
    (rule: AutomationRuleView) => {
      void saveAutomation({ ...rule, schedule: rule.schedule as AutomationScheduleDto, enabled: !rule.enabled });
    },
    [saveAutomation],
  );

  const run = async (ruleId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await runNow(ruleId);
    } finally { setBusy(false); }
  };

  if (!bridge) return null;
  const rules = automations?.rules ?? [];
  const history = automations?.history ?? [];

  return (
    <div className="automation-section">
      <div className="automation-toolbar">
        <span className="automation-summary">
          {rules.filter((r) => r.enabled).length}/{rules.length}  {t("启用 ·")} {history.filter((h) => h.status === "running").length}  {t("运行中")}
        </span>
        <button className="btn btn-ghost" onClick={() => setEditing("new")}>
          <Plus size={12} />  {t("新建自动化")}
        </button>
      </div>

      {rules.length === 0 && (
        <div className="cockpit-empty">
          
          {t("暂无自动化。新建定时工作流或提示词，交由内核按计划执行。")}
        </div>
      )}

      <div className="automation-rules">
        {rules.map((r) => (
          <div key={r.id} className={`automation-rule ${r.enabled ? "" : "disabled"}`}>
            <input
              type="checkbox"
              className="switch"
              checked={r.enabled}
              title={r.enabled ? t("停用") : t("启用")}
              onChange={() => toggle(r)}
            />
            <div className="automation-rule-main">
              <span className="automation-rule-name">
                {r.lastStatus && <span className={`dot ${r.lastStatus === "ok" ? "ok" : r.lastStatus === "failed" ? "error" : "busy"}`} />}
                {r.name}
              </span>
              <span className="automation-rule-sub" title={r.cwd}>
                {r.workflowName
                  ? `⚙ ${r.workflowName}${r.workflowScope === "global" ? ` ${t("（全局）")}` : ""}`
                  : t("💬 提示词")}{" "}
                · {r.cwd.split("/").pop()}
              </span>
            </div>
            <span
              className="automation-rule-schedule"
              title={
                r.schedule.kind === "manual"
                  ? t("仅手动运行，不参与定时调度")
                  : t("下次：{0}").replace("{0}", String(new Date(r.nextRunAt).toLocaleString(locale)))
              }
            >
              <CalendarClock size={11} /> {r.schedule.kind === "manual" ? r.scheduleText : `${r.scheduleText} · ${relTime(r.nextRunAt, locale)}`}
            </span>
            <span className="automation-rule-actions">
              <button className="btn btn-ghost btn-icon" title={t("立即运行")} disabled={busy} onClick={() => void run(r.id)}>
                <Play size={12} />
              </button>
              <button className="btn btn-ghost btn-icon" title={t("编辑")} onClick={() => setEditing(r)}>
                <Pencil size={12} />
              </button>
              <button className="btn btn-ghost btn-icon danger" title={t("删除")} onClick={() => void deleteAutomation(r.id)}>
                <Trash2 size={12} />
              </button>
            </span>
          </div>
        ))}
      </div>

      {history.length > 0 && (
        <div className="automation-history">
          <div className="automation-history-title">{t("运行历史")}</div>
            {[...history].reverse().slice(0, 8).map((h) => (
            <div key={h.id} className="cockpit-feed-item">
              <span className={`dot ${h.status === "ok" ? "ok" : h.status === "failed" ? "error" : "busy"}`} />
              <span className="automation-history-name">{h.ruleName}</span>
              <span className="cockpit-feed-ts">
                {new Date(h.startedAt).toLocaleString(locale)}
                {h.endedAt ? ` · ${((h.endedAt - h.startedAt) / 1000).toFixed(0)}s` : t(" · 运行中")}
                {h.error ? ` · ${h.error.slice(0, 60)}` : ""}
              </span>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <AutomationEditor
          initial={editing === "new" ? null : editing}
          projects={(settings?.recentProjects ?? []).map((p) => p.path)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function AutomationEditor({
  initial,
  projects,
  onClose,
}: {
  initial: AutomationRuleView | null;
  projects: string[];
  onClose: () => void;
}) {
  const t = useTranslation();
  const saveAutomation = useStore((s) => s.saveAutomation);
  const bridge = useStore((s) => s.bridge);
  const workflowLibraryTick = useStore((s) => s.workflowLibraryTick);
  const locale = useLocale();
  const [name, setName] = useState(initial?.name ?? "");
  const [cwd, setCwd] = useState(initial?.cwd ?? projects[0] ?? "");
  const [mode, setMode] = useState<"workflow" | "prompt">(initial?.workflowName ? "workflow" : "prompt");
  const [workflows, setWorkflows] = useState<ScopedWorkflow[]>([]);
  const [workflowScope, setWorkflowScope] = useState<WorkflowScope>(initial?.workflowScope ?? "project");
  const [workflowName, setWorkflowName] = useState(initial?.workflowName ?? "");
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [sched, setSched] = useState<AutomationScheduleDto>(
    (initial?.schedule as AutomationScheduleDto) ?? { kind: "daily", hour: 9, minute: 0 },
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  // 当前作用域下可选的工作流名（跳过 disabled；库面板仍展示全量）
  const scopedNames = workflows
    .filter((w) => w.scope === workflowScope && w.enabled !== false)
    .map((w) => w.name);

  useEffect(() => {
    if (!cwd || !bridge?.workflowScopedList) return;
    // 合并列表（项目库 + 全局库，项目优先 + 分区标注）：全局工作流可直接被定时任务引用
    void bridge.workflowScopedList({ cwd }).then((r) => setWorkflows(r.workflows ?? []));
  }, [cwd, bridge, workflowLibraryTick]);

  // 选中的名字若不在当前作用域列表里（同名遮蔽/库变了），回落到该作用域下同名项或清空
  useEffect(() => {
    if (mode !== "workflow" || !workflowName) return;
    const exists = workflows.some((w) => w.name === workflowName && w.scope === workflowScope);
    if (exists) return;
    const sameName = workflows.find((w) => w.name === workflowName);
    if (sameName && sameName.scope !== workflowScope) {
      setWorkflowScope(sameName.scope); // 项目优先那份遮蔽了全局，切到实际存在的作用域
      return;
    }
    setWorkflowName("");
  }, [mode, workflowName, workflowScope, workflows]);

  const submit = async (): Promise<void> => {
    setError("");
    if (!name.trim() || !cwd) {
      setError(t("名称与项目目录必填"));
      return;
    }
    if (mode === "workflow" && !workflowName) {
      setError(t("请选择工作流（或切换为提示词模式）"));
      return;
    }
    if (mode === "prompt" && !prompt.trim()) {
      setError(t("提示词不能为空"));
      return;
    }
    setSaving(true);
    try {
      const r = await saveAutomation({
        id: initial?.id,
        name: name.trim(),
        cwd,
        workflowName: mode === "workflow" ? workflowName : undefined,
        ...(mode === "workflow" && workflowScope === "global" ? { workflowScope } : {}),
        prompt: mode === "prompt" ? prompt.trim() : undefined,
        schedule: sched,
        enabled: initial?.enabled ?? true,
      });
      if (!r.ok) {
        setError(r.error ?? t("保存失败"));
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="automation-editor">
      <div className="automation-editor-head">
        <span>{initial ? t("编辑自动化") : t("新建自动化")}</span>
        <button className="btn btn-ghost btn-icon" onClick={onClose} title={t("关闭")}>
          <X size={13} />
        </button>
      </div>
      <div className="automation-form-row">
        <input
          className="input"
          placeholder={t("名称（如：每日构建报告）")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <select className="input" value={cwd} onChange={(e) => setCwd(e.target.value)} title={t("目标项目")}>
          {projects.length === 0 && <option value="">{t("（先在侧栏添加项目）")}</option>}
          {projects.map((p) => (
            <option key={p} value={p}>{p.split("/").pop() ?? p}</option>
          ))}
        </select>
      </div>
      <div className="automation-form-row">
        <select className="input" value={mode} onChange={(e) => setMode(e.target.value as "workflow" | "prompt")}>
          <option value="workflow">{t("工作流（项目库 / 全局库）")}</option>
          <option value="prompt">{t("提示词")}</option>
        </select>
        {mode === "workflow" ? (
          <>
            <select
              className="input"
              value={workflowScope}
              onChange={(e) => setWorkflowScope(e.target.value as WorkflowScope)}
              title={t("选择工作流来自哪个库")}
            >
              <option value="project">{t("本项目工作流")}</option>
              <option value="global">{t("全局工作流")}</option>
            </select>
            <select className="input" value={workflowName} onChange={(e) => setWorkflowName(e.target.value)}>
              <option value="">{t("选择工作流…（")}{scopedNames.length}  {t("个可用）")}</option>
              {scopedNames.map((w) => (
                <option key={w} value={w}>{w}</option>
              ))}
            </select>
          </>
        ) : (
          <input
            className="input input-mono"
            placeholder={t("每次运行发送的提示词")}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        )}
      </div>
      <div className="automation-form-row">
        <select
          className="input"
          value={sched.kind}
          onChange={(e) => {
            const kind = e.target.value as AutomationScheduleDto["kind"];
            setSched(
              kind === "interval"
                ? { kind, minutes: 60 }
                : kind === "daily"
                  ? { kind, hour: 9, minute: 0 }
                  : kind === "manual"
                    ? { kind }
                    : { kind, weekday: 1, hour: 9, minute: 0 },
            );
          }}
        >
          <option value="interval">{t("按间隔")}</option>
          <option value="daily">{t("每天")}</option>
          <option value="weekly">{t("每周")}</option>
          <option value="manual">{t("手动运行")}</option>
        </select>
        {sched.kind === "interval" && (
          <>
            <input
              className="input input-mono"
              type="number" min={1} max={10080}
              value={sched.minutes}
              onChange={(e) => setSched({ kind: "interval", minutes: Number(e.target.value) || 60 })}
            />
            <span className="automation-field-hint">{t("分钟")}</span>
          </>
        )}
        {sched.kind === "weekly" && (
          <select
            className="input"
            value={sched.weekday}
            onChange={(e) => setSched({ ...sched, weekday: Number(e.target.value) } as AutomationScheduleDto)}
          >
            {Array.from({ length: 7 }, (_, i) => (
              <option key={i} value={i}>{weekdayLabel(locale, i)}</option>
            ))}
          </select>
        )}
        {sched.kind !== "interval" && sched.kind !== "manual" && (
          <>
            <input
              className="input input-mono"
              type="number" min={0} max={23}
              value={(sched as { hour: number }).hour}
              onChange={(e) => setSched({ ...sched, hour: Number(e.target.value) || 0 } as AutomationScheduleDto)}
            />
            <span className="automation-field-hint">:</span>
            <input
              className="input input-mono"
              type="number" min={0} max={59}
              value={(sched as { minute: number }).minute}
              onChange={(e) => setSched({ ...sched, minute: Number(e.target.value) || 0 } as AutomationScheduleDto)}
            />
          </>
        )}
      </div>
      {error && <p className="automation-error">{translateNotice(locale, error)}</p>}
      <div className="automation-form-actions">
        <button className="btn btn-primary" disabled={saving} onClick={() => void submit()}>
          <Check size={12} aria-hidden />
          {saving ? t("保存中…") : t("保存")}
        </button>
        <button className="btn btn-ghost" onClick={onClose}>
          <X size={12} aria-hidden />
          {t("取消")}
        </button>
      </div>
    </div>
  );
}
