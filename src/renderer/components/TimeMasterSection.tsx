import { useEffect, useRef, useState } from "react";
import { Check, Play, Plus, Sparkles, Timer, Trash2, X } from "lucide-react";
import { useStore } from "../store";
import { useLocale, useTranslation } from "../i18n";
import {
  describeResetCountdown,
  isQuotaWasteRisk,
  providerModelBill,
  quotaStatuses,
  quotaWindowStart,
  remainingTokens,
} from "../../shared/quota";
import type { ProviderEntry } from "../../shared/providers";
import { pickBestModelRoute } from "../../shared/time-master-route";
import type { WorkflowModelRoute } from "../../shared/workflow-settings";
import { ModelRouteSelect } from "./ModelRouteSelect";

/**
 * 套餐与额度（驾驶舱区块，settings.ui.timeMaster !== false 时挂载）：
 * - 套餐卡：有效期 + 额度窗口用量（本地账本估算，标注口径）
 * - 预定义任务：schedule=manual 的自动化规则（永不自动触发，与项目关联）
 * - AI 编排：选择已录入套餐下的可用模型，汇总快照新建编排会话
 */

const fmtTokens = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n);

/** 自动编排节流：12 小时内最多一次 */
const AUTO_PLAN_THROTTLE_MS = 12 * 3_600_000;
/** 自动触发：预定义任务距上次运行 ≥20 小时才再跑 */
const AUTO_RUN_MIN_INTERVAL_MS = 20 * 3_600_000;
/** 套餐临期阈值：≤3 天视为告急 */
const PLAN_EXPIRING_SOON_MS = 3 * 86_400_000;
/** 额度告急阈值：用量占比 ≥90% */
const QUOTA_CRITICAL_RATIO = 0.9;

/** 套餐是否处于「临期 / 额度告急」状态（自动编排的触发条件，纯函数可直测）。 */
export function planNeedsAttention(entry: ProviderEntry, ledger: import("../../shared/ipc").UsageLedgerEntry[], now: Date): boolean {
  const plan = entry.plan;
  if (!plan) return false;
  if (plan.expiresAt && plan.expiresAt > now.getTime() && plan.expiresAt - now.getTime() <= PLAN_EXPIRING_SOON_MS) return true;
  return quotaStatuses(ledger, entry.id, plan.quota ?? [], now, {
    sinceMs: plan.startedAt,
  }).some((s) => s.ratio >= QUOTA_CRITICAL_RATIO);
}

export function TimeMasterSection() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const ledger = useStore((s) => s.usageLedger);
  const automations = useStore((s) => s.automations);
  const refreshUsageLedger = useStore((s) => s.refreshUsageLedger);
  const refreshAutomations = useStore((s) => s.refreshAutomations);
  const updateSettings = useStore((s) => s.updateSettings);
  const runTimeMasterPlan = useStore((s) => s.runTimeMasterPlan);
  const runAutomationNow = useStore((s) => s.runAutomationNow);
  /** 本次挂载内已自动触发过的任务（失败也不在同一挂载周期内重试，防循环） */
  const autoRanRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    void refreshUsageLedger();
    void refreshAutomations();
  }, [refreshUsageLedger, refreshAutomations]);

  const planned = Object.values(settings?.providers ?? {}).filter((p) => p.plan);
  const manualTasks = (automations?.rules ?? []).filter((r) => r.schedule.kind === "manual");

  // 自动编排：套餐临期（≤3 天）或任一额度 ≥90% 时生成工作计划（12h 节流，时间戳持久化）
  useEffect(() => {
    if (!settings?.ui.timeMasterAutoPlan || planned.length === 0) return;
    const last = settings.ui.timeMasterLastAutoPlanAt ?? 0;
    if (Date.now() - last < AUTO_PLAN_THROTTLE_MS) return;
    if (!planned.some((p) => planNeedsAttention(p, ledger ?? [], new Date()))) return;
    void updateSettings({ ui: { ...settings.ui, timeMasterLastAutoPlanAt: Date.now() } }).then(() =>
      runTimeMasterPlan({ route: "" }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅依赖触发条件；planned/ledger 快照取当前值即可
  }, [settings?.ui.timeMasterAutoPlan, settings?.ui.timeMasterLastAutoPlanAt, ledger, automations]);

  // 自动触发：预定义（manual）任务每日兜底执行一次；失败时换套餐新建会话重试
  useEffect(() => {
    if (!settings?.ui.timeMasterAutoRun) return;
    const now = Date.now();
    const due = manualTasks.filter(
      (r) => r.enabled && !autoRanRef.current.has(r.id) && (!r.lastRunAt || now - r.lastRunAt >= AUTO_RUN_MIN_INTERVAL_MS),
    );
    if (due.length === 0) return;
    for (const r of due) autoRanRef.current.add(r.id);
    void (async () => {
      for (const r of due) await runAutomationNow(r.id, { fallbackOnFail: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- manualTasks 由 automations 派生，避免重复触发
  }, [settings?.ui.timeMasterAutoRun, automations, runAutomationNow]);

  const setAuto = (key: "timeMasterAutoPlan" | "timeMasterAutoRun", value: boolean): void => {
    if (!settings) return;
    void updateSettings({ ui: { ...settings.ui, [key]: value } });
  };

  return (
    <div className="time-master">
      <div className="time-master-plans">
        {planned.length === 0 && (
          <div className="cockpit-empty">
            {t("暂无套餐配置：到「设置 → 模型与套餐」条目内添加有效期与额度规则。")}
          </div>
        )}
        {planned.map((p) => (
          <PlanCard key={p.id} entry={p} ledger={ledger ?? []} />
        ))}
      </div>
      <p className="time-master-note muted">
        {t("用量为本机账本估算（context.usage 累计口径），仅作预警，不作计费依据。")}
      </p>

      <div className="time-master-auto">
        <label className="awf-node-check">
          <input
            type="checkbox"
            checked={settings?.ui.timeMasterAutoPlan ?? false}
            onChange={(e) => setAuto("timeMasterAutoPlan", e.target.checked)}
          />
          <span>
            {t("自动生成任务计划")}
            <span className="muted"> — {t("套餐临期（≤3 天）或额度告急（≥90%）时自动编排工作计划，12 小时内最多一次。")}</span>
          </span>
        </label>
        <label className="awf-node-check">
          <input
            type="checkbox"
            checked={settings?.ui.timeMasterAutoRun ?? false}
            onChange={(e) => setAuto("timeMasterAutoRun", e.target.checked)}
          />
          <span>
            {t("自动触发预定义任务")}
            <span className="muted"> — {t("预定义任务每日自动运行一次（距上次运行超过 20 小时）；失败时改用健康套餐重试。")}</span>
          </span>
        </label>
      </div>

      <PredefinedTasks tasks={manualTasks} />
      <AiPlanner />
    </div>
  );
}

function PlanCard({ entry, ledger }: { entry: ProviderEntry; ledger: import("../../shared/ipc").UsageLedgerEntry[] }) {
  const t = useTranslation();
  const locale = useLocale();
  const plan = entry.plan!;
  const now = new Date();
  const fmtDate = (ms: number): string => new Date(ms).toLocaleDateString(locale);

  let validity: { text: string; tone: "ok" | "warn" | "error" | "muted" };
  if (plan.expiresAt && plan.expiresAt < now.getTime()) {
    validity = { text: t("已过期"), tone: "error" };
  } else if (plan.startedAt && plan.startedAt > now.getTime()) {
    validity = { text: t("未开始"), tone: "muted" };
  } else if (plan.expiresAt) {
    const days = Math.ceil((plan.expiresAt - now.getTime()) / 86_400_000);
    validity = {
      text: days <= 7 ? t("剩余 {n} 天（临近到期）").replace("{n}", String(days)) : t("剩余 {n} 天").replace("{n}", String(days)),
      tone: days <= 7 ? "warn" : "ok",
    };
  } else {
    validity = { text: t("长期有效"), tone: "muted" };
  }

  const statuses = quotaStatuses(ledger, entry.id, plan.quota ?? [], now, {
    sinceMs: plan.startedAt,
  });

  const quotaKindLabel = (kind: (typeof statuses)[number]["kind"]): string => {
    if (kind === "weekly") return t("自然周");
    if (kind === "monthly") return t("自然月");
    if (kind === "rolling5h") return t("滚动 5 小时");
    return t("长期 / 充值");
  };

  const resetCountdownText = (resetAt: number | null): string | null => {
    const cd = describeResetCountdown(resetAt, now);
    if (!cd) return null;
    if (cd.unit === "day") return t("约 {n} 天后重置").replace("{n}", String(cd.value));
    if (cd.unit === "hour") return t("约 {n} 小时后重置").replace("{n}", String(cd.value));
    return t("约 {n} 分钟后重置").replace("{n}", String(cd.value));
  };

  /** 账单窗口：优先周期额度；否则取第一条规则窗口。 */
  const billRule = (plan.quota ?? []).find((q) => q.kind === "weekly" || q.kind === "monthly")
    ?? (plan.quota ?? [])[0];
  const billRows = billRule
    ? providerModelBill(
        ledger,
        entry.id,
        quotaWindowStart(billRule.kind, now, { sinceMs: plan.startedAt }),
      ).slice(0, 5)
    : [];

  return (
    <div className="time-master-plan">
      <div className="time-master-plan-head">
        <span className="time-master-plan-name">{t(entry.name)}</span>
        <span className={`time-master-validity v-${validity.tone}`}>{validity.text}</span>
      </div>
      <div className="time-master-plan-sub muted">
        {plan.startedAt ? fmtDate(plan.startedAt) : "—"} ~ {plan.expiresAt ? fmtDate(plan.expiresAt) : "—"}
        {statuses.length === 0 ? ` · ${t("未配置额度规则")}` : ""}
      </div>
      {statuses.map((s, i) => {
        const pct = Math.min(100, Math.round(s.ratio * 100));
        const waste = isQuotaWasteRisk(s, now);
        const tone = s.ratio >= 1 ? "error" : s.ratio >= 0.8 ? "warn" : waste ? "warn" : "ok";
        const left = remainingTokens(s);
        const countdown = resetCountdownText(s.resetAt);
        return (
          <div className="time-master-quota-block" key={i}>
            <div className="time-master-quota">
              <span className="time-master-quota-kind">{quotaKindLabel(s.kind)}</span>
              <div className="cockpit-plan-bar wide">
                <div className={`cockpit-plan-fill q-${tone}`} style={{ width: `${pct}%` }} />
              </div>
              <span className={`time-master-quota-num q-${tone}`}>
                {fmtTokens(s.usedTokens)} / {fmtTokens(s.limitTokens)}
              </span>
              <span className="muted">
                {s.resetAt
                  ? t("{d} 重置").replace("{d}", fmtDate(s.resetAt))
                  : s.kind === "lifetime"
                    ? t("不重置（累计）")
                    : t("滑动窗口")}
              </span>
            </div>
            <div className="time-master-quota-meta muted">
              <span>{t("剩余 {n}").replace("{n}", fmtTokens(left))}</span>
              {countdown && <span>· {countdown}</span>}
            </div>
            {waste && (
              <div className="time-master-waste" role="status">
                {t("浪费风险：窗口即将重置，尚有大量未用额度")}
              </div>
            )}
          </div>
        );
      })}
      {billRows.length > 0 && (
        <div className="time-master-bill">
          <div className="time-master-bill-head muted">{t("本窗口按模型（估算）")}</div>
          {billRows.map((row) => (
            <div className="time-master-bill-row" key={row.model}>
              <span className="time-master-bill-model">{row.model}</span>
              <span className="time-master-bill-num">{fmtTokens(row.usedTokens)}</span>
              <span className="muted">
                {t("{n} 会话").replace("{n}", String(row.sessions))}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PredefinedTasks({ tasks }: { tasks: import("../../shared/ipc").AutomationRuleView[] }) {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const saveAutomation = useStore((s) => s.saveAutomation);
  const deleteAutomation = useStore((s) => s.deleteAutomation);
  const runNow = useStore((s) => s.runAutomationNow);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [cwd, setCwd] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const projects = (settings?.recentProjects ?? []).map((p) => p.path);

  const submit = async (): Promise<void> => {
    if (!name.trim() || !cwd || !prompt.trim() || busy) return;
    setBusy(true);
    try {
      const r = await saveAutomation({
        name: name.trim(),
        cwd,
        prompt: prompt.trim(),
        schedule: { kind: "manual" },
        enabled: true,
      });
      if (r.ok) {
        setAdding(false);
        setName("");
        setPrompt("");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="time-master-tasks">
      <div className="time-master-block-head">
        <span>{t("预定义任务（手动运行，与项目关联）")}</span>
        <button className="btn btn-ghost" onClick={() => setAdding(!adding)}>
          {adding ? <X size={12} /> : <Plus size={12} />} {adding ? t("取消") : t("新建")}
        </button>
      </div>
      {tasks.length === 0 && !adding && (
        <div className="cockpit-empty">{t("暂无预定义任务")}</div>
      )}
      {tasks.map((task) => (
        <div key={task.id} className="automation-rule">
          <div className="automation-rule-main">
            <span className="automation-rule-name">
              {task.lastStatus && (
                <span className={`dot ${task.lastStatus === "ok" ? "ok" : task.lastStatus === "failed" ? "error" : "busy"}`} />
              )}
              {task.name}
            </span>
            <span className="automation-rule-sub" title={task.cwd}>
              {task.cwd.split("/").pop()}
            </span>
          </div>
          <span className="automation-rule-actions">
            <button
              className="btn btn-ghost btn-icon"
              title={t("立即运行")}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void runNow(task.id).finally(() => setBusy(false));
              }}
            >
              <Play size={12} />
            </button>
            <button
              className="btn btn-ghost btn-icon danger"
              title={t("删除")}
              onClick={() => void deleteAutomation(task.id)}
            >
              <Trash2 size={12} />
            </button>
          </span>
        </div>
      ))}
      {adding && (
        <div className="automation-editor">
          <div className="automation-form-row">
            <input
              className="input"
              placeholder={t("任务名称（如：周五发布检查）")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <select className="input" value={cwd} onChange={(e) => setCwd(e.target.value)} title={t("关联项目")}>
              <option value="">{t("选择项目…")}</option>
              {projects.map((p) => (
                <option key={p} value={p}>{p.split("/").pop() ?? p}</option>
              ))}
            </select>
          </div>
          <textarea
            className="input input-mono"
            rows={3}
            placeholder={t("运行时发送的提示词")}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="automation-form-actions">
            <button
              className="btn btn-primary"
              disabled={busy || !name.trim() || !cwd || !prompt.trim()}
              onClick={() => void submit()}
            >
              <Check size={12} aria-hidden />
              {busy ? t("保存中…") : t("保存")}
            </button>
            <button className="btn btn-ghost" onClick={() => setAdding(false)}>
              <X size={12} aria-hidden />
              {t("取消")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function AiPlanner() {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const runTimeMasterPlan = useStore((s) => s.runTimeMasterPlan);
  const creating = useStore((s) => s.creating);
  const settings = useStore((s) => s.settings);
  const ledger = useStore((s) => s.usageLedger);
  const [routes, setRoutes] = useState<WorkflowModelRoute[]>([]);
  const [route, setRoute] = useState("");

  useEffect(() => {
    if (!bridge?.workflowModelRoutes) return;
    void bridge.workflowModelRoutes().then((r) => {
      setRoutes(r.routes);
      if (r.routes.length === 0) return;
      setRoute((cur) => {
        if (cur) return cur;
        const best = pickBestModelRoute(settings?.providers ?? {}, ledger ?? [], new Date());
        if (best && r.routes.some((x) => x.value === best)) return best;
        return r.routes[0].value;
      });
    }).catch(() => {});
  }, [bridge, settings?.providers, ledger]);

  return (
    <div className="time-master-planner">
      <div className="time-master-block-head">
        <span>
          <Sparkles size={12} /> {t("AI 工作计划编排")}
        </span>
      </div>
      <p className="time-master-note muted">
        {t("汇总套餐额度快照与预定义任务，新建会话给出「任务 → 套餐/内核 → 执行窗口」的排期建议。")}
      </p>
      <div className="time-master-planner-row">
        <ModelRouteSelect
          value={route}
          routes={routes}
          onChange={setRoute}
          ariaLabel={t("选择编排模型")}
        />
        <button
          className="btn btn-primary"
          disabled={creating || !route}
          title={t("按所选套餐对应的内核绑定新建编排会话")}
          onClick={() => void runTimeMasterPlan({ route })}
        >
          <Timer size={12} /> {creating ? t("创建中…") : t("编排工作计划")}
        </button>
      </div>
    </div>
  );
}
