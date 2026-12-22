import { useCallback, useEffect, useState } from "react";
import { useStore } from "../store";
import { requestConfirm } from "./ui/ConfirmHost";
import {
  ON_FAILURE_POLICIES,
  SCRIPT_POLICIES,
  defaultWorkflowSettings,
  physicalBindingFingerprint,
  pruneUnavailableBindingModels,
  type WorkflowModelRoute,
  type WorkflowOnFailurePolicy,
  type WorkflowScriptPolicy,
  type WorkflowSettings,
} from "../../shared/workflow-settings";
import { pruneUnavailableModelProfileRoutes } from "../../shared/model-profiles";
import { AwfNodePanel } from "./AwfNodePanel";
import { AwfVasAgentPanel } from "./AwfVasAgentPanel";
import { DiscoveryPolicyPanel } from "./DiscoveryPolicyPanel";
import { ModelCapabilityTagsPanel } from "./ModelCapabilityTagsPanel";
import { NotifierSettingsCard } from "./NotifierSettingsCard";
import { WorkflowRouteBindingsCard } from "./WorkflowRouteBindingsCard";
import { IntentRoutesCard } from "./IntentRoutesCard";
import type { WorkflowOpenAiHttpStatus } from "../../shared/ipc";
import type { WorkflowOpenAiCallRecord } from "../../shared/workflow-openai-calls";
import {
  Archive,
  CalendarClock,
  FileCode2,
  Globe,
  LifeBuoy,
  Plug,
  Repeat,
  Route,
  SlidersHorizontal,
  Tags,
  Bell,
  type LucideIcon,
} from "lucide-react";
import { CollapsibleCard } from "./CollapsibleCard";
import { translateNotice, useLocale, useTranslation } from "../i18n";

type MachineSectionId = "routes" | "intents" | "tags" | "access" | "policy";

function WorkflowOpenAiHttpPanel() {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const [st, setSt] = useState<WorkflowOpenAiHttpStatus | null>(null);
  const [calls, setCalls] = useState<WorkflowOpenAiCallRecord[]>([]);
  const [port, setPort] = useState(8787);
  const [token, setToken] = useState("");
  const [middlewareJson, setMiddlewareJson] = useState("[]");
  const [mwError, setMwError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!bridge?.workflowOpenAiHttp) return;
    const next = await bridge.workflowOpenAiHttp({ action: "status" });
    if (!("listening" in next)) return;
    setSt(next);
    setPort(next.port || 8787);
    if (next.token) setToken(next.token);
    setMiddlewareJson(JSON.stringify(next.middleware ?? [], null, 2));
    setMwError("");
  }, [bridge]);

  const refreshCalls = useCallback(async () => {
    if (!bridge?.workflowOpenAiHttp) return;
    const next = await bridge.workflowOpenAiHttp({ action: "calls" });
    if ("calls" in next) setCalls(next.calls);
  }, [bridge]);

  useEffect(() => {
    void refresh();
    void refreshCalls();
  }, [refresh, refreshCalls]);

  if (!bridge?.workflowOpenAiHttp) return null;

  const parseMiddleware = (): unknown[] | null => {
    try {
      const parsed = JSON.parse(middlewareJson || "[]") as unknown;
      if (!Array.isArray(parsed)) {
        setMwError(t("中间件须为 JSON 数组"));
        return null;
      }
      setMwError("");
      return parsed;
    } catch {
      setMwError(t("中间件 JSON 无效"));
      return null;
    }
  };

  const apply = async (enabled: boolean) => {
    const middleware = parseMiddleware();
    if (middleware === null) return;
    setBusy(true);
    try {
      const next = await bridge.workflowOpenAiHttp!({
        action: "apply",
        enabled,
        port,
        token: token.trim() || undefined,
        middleware: middleware as import("../../shared/llm-gateway-middleware").LlmGatewayMiddleware[],
      });
      if (!("listening" in next)) return;
      setSt(next);
      setPort(next.actualPort ?? next.port ?? port);
      if (next.token) setToken(next.token);
      setMiddlewareJson(JSON.stringify(next.middleware ?? [], null, 2));
      await refreshCalls();
    } finally {
      setBusy(false);
    }
  };

  const listening = Boolean(st?.listening);

  return (
    <CollapsibleCard
      icon={Globe}
      title={t("LLM 统一出口")}
      defaultOpen={false}
      desc={
        <>
          {t("本机")} <code>/v1/chat/completions</code> · <code>/v1/messages</code>{" "}
          {t("接到工作流 LLM 路由；支持中间件。默认关闭，仅 127.0.0.1，需 Bearer 或 x-api-key。")}
        </>
      }
      summary={listening && st?.baseUrl ? st.baseUrl : t("默认关闭 · 仅 127.0.0.1 · 需 Bearer")}
      aside={
        <span className={`awf-node-pill ${listening ? "on" : st?.enabled ? "idle" : "off"}`}>
          {listening ? t("监听中") : st?.enabled ? t("已启用") : t("关闭")}
        </span>
      }
    >
      <div className="awf-node-form">
        <div className="awf-node-row">
          <label className="awf-node-label" htmlFor="wf-oai-port">
            {t("端口")}
          </label>
          <input
            id="wf-oai-port"
            className="input awf-node-conc"
            type="number"
            min={0}
            max={65535}
            value={port}
            disabled={busy}
            onChange={(e) => setPort(Math.max(0, Math.min(65535, Number(e.target.value) || 0)))}
          />
          <label className="awf-node-label" htmlFor="wf-oai-token">
            Bearer
          </label>
          <input
            id="wf-oai-token"
            className="input awf-node-name"
            type="password"
            autoComplete="off"
            placeholder={t("留空则启用时自动生成")}
            value={token}
            disabled={busy}
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        {st?.baseUrl && (
          <div className="awf-node-meta">
            {st.baseUrl}/chat/completions · {st.baseUrl}/messages
          </div>
        )}
        <label className="awf-node-label" htmlFor="wf-oai-mw">
          {t("中间件（JSON）")}
        </label>
        <textarea
          id="wf-oai-mw"
          className="input input-mono"
          rows={6}
          data-testid="llm-gateway-middleware"
          spellCheck={false}
          disabled={busy}
          value={middlewareJson}
          placeholder={`[\n  { "kind": "model-map", "map": { "gpt-4o": "coding" } },\n  { "kind": "param-override", "maxTokens": 2048 },\n  { "kind": "word-guard", "blocklist": ["secret"] }\n]`}
          onChange={(e) => setMiddlewareJson(e.target.value)}
        />
        <div className="awf-node-meta muted">
          {t("支持 model-map / param-override / word-guard；保存时随启用一并写入。")}
        </div>
        {mwError ? <div className="awf-node-msg err">{mwError}</div> : null}
        {st?.lastError && <div className="awf-node-msg err">{st.lastError}</div>}
        <div className="awf-node-actions">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void apply(true)}>
            {busy ? "…" : listening ? t("重新应用") : t("启用并监听")}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !listening} onClick={() => void apply(false)}>
            {t("停止")}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refreshCalls()}>
            {t("刷新调用记录")}
          </button>
        </div>
        <div className="awf-node-meta">{t("调用记录")}</div>
        {calls.length === 0 ? (
          <div className="awf-node-msg" data-testid="wf-oai-calls-empty">
            {t("暂无 OpenAI 出口调用（含 stream 标记）")}
          </div>
        ) : (
          <ul className="wf-oai-calls" data-testid="wf-oai-calls">
            {calls.slice(0, 30).map((c) => (
              <li key={`${c.ts}-${c.status}-${c.model ?? ""}`}>
                <code>{c.stream ? t("流式") : t("非流式")}</code>
                <span>{c.model ?? "—"}</span>
                <span>{c.status}</span>
                <span>{c.durationMs}ms</span>
                {c.error ? <span className="awf-node-msg err">{c.error}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </CollapsibleCard>
  );
}

/**
 * 节点级工作流设置：能力→模型绑定、失败策略、scriptPolicy、保留策略。
 * 嵌入侧栏「工作流」主视图；落盘经 IPC → userData/workflow/settings.json。
 */
export function WorkflowSettingsSection() {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const notify = useStore((s) => s.notify);
  const bumpWorkflowSettings = useStore((s) => s.bumpWorkflowSettings);
  const updateSettings = useStore((s) => s.updateSettings);
  const appSettings = useStore((s) => s.settings);
  const awfAuth = useStore((s) => s.awfAuth);
  const refreshAwfAuth = useStore((s) => s.refreshAwfAuth);
  const setWorkflowMachineDirty = useStore((s) => s.setWorkflowMachineDirty);
  const setWorkflowMachineLeaveHandler = useStore((s) => s.setWorkflowMachineLeaveHandler);
  const [draft, setDraft] = useState<WorkflowSettings>(defaultWorkflowSettings);
  const [savedSnapshot, setSavedSnapshot] = useState<WorkflowSettings>(() =>
    defaultWorkflowSettings(),
  );
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(defaultWorkflowSettings()));
  const [savedFingerprint, setSavedFingerprint] = useState(() =>
    physicalBindingFingerprint(defaultWorkflowSettings()),
  );
  const [routes, setRoutes] = useState<WorkflowModelRoute[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [section, setSection] = useState<MachineSectionId>("routes");

  const dirty = JSON.stringify(draft) !== savedJson;

  const sections: { id: MachineSectionId; label: string; icon: LucideIcon }[] = [
    { id: "routes", label: t("路由绑定"), icon: Route },
    { id: "intents", label: t("意图与难度"), icon: Globe },
    { id: "tags", label: t("模型标签"), icon: Tags },
    { id: "access", label: t("节点接入"), icon: Plug },
    { id: "policy", label: t("策略与通知"), icon: SlidersHorizontal },
  ];

  const adoptSaved = useCallback((settings: WorkflowSettings) => {
    setDraft(settings);
    setSavedSnapshot(settings);
    setSavedJson(JSON.stringify(settings));
    setSavedFingerprint(physicalBindingFingerprint(settings));
  }, []);

  const load = useCallback(async () => {
    if (!bridge?.workflowSettingsGet) return;
    setLoading(true);
    setError("");
    try {
      const [settings, routeResult] = await Promise.all([
        bridge.workflowSettingsGet(),
        bridge.workflowModelRoutes?.() ?? Promise.resolve({ routes: [] as WorkflowModelRoute[] }),
      ]);
      adoptSaved(settings);
      setRoutes(routeResult.routes);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setLoading(false);
    }
  }, [bridge, adoptSaved]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (section === "access" && awfAuth === null) {
      void refreshAwfAuth();
    }
  }, [section, awfAuth, refreshAwfAuth]);

  useEffect(() => {
    setWorkflowMachineDirty(dirty);
    return () => setWorkflowMachineDirty(false);
  }, [dirty, setWorkflowMachineDirty]);

  const refreshPhysicalPwf = useCallback(async () => {
    if (!bridge?.workflowSettingsGet) {
      bumpWorkflowSettings();
      notify("info", t("无失效路由，已重载运行视图"));
      setMessage(t("已通知设计器刷新运行视图。项目 YAML 未改动。"));
      return;
    }
    try {
      const routeResult =
        (await bridge.workflowModelRoutes?.()) ?? { routes: [] as WorkflowModelRoute[] };
      setRoutes(routeResult.routes);
      const allowed = new Set(routeResult.routes.map((r) => r.value));

      // 以当前草稿为准清理（含未保存改动）；有剔除或指纹变化则落盘
      const { settings: prunedDraft, removed } = pruneUnavailableBindingModels(draft, allowed);
      const nextFingerprint = physicalBindingFingerprint(prunedDraft);
      const diskNeedsWrite =
        removed.length > 0 || nextFingerprint !== savedFingerprint;

      if (diskNeedsWrite && bridge.workflowSettingsSet) {
        const saved = await bridge.workflowSettingsSet(prunedDraft);
        adoptSaved(saved);
      } else {
        setDraft(prunedDraft);
      }

      // 各模型方案草稿若仍含失效路由，一并剔除，避免下次切方案写回
      if (removed.length > 0 && appSettings?.modelProfiles) {
        const prunedProfiles = pruneUnavailableModelProfileRoutes(
          appSettings.modelProfiles,
          allowed,
        );
        if (prunedProfiles.changed && prunedProfiles.modelProfiles) {
          await updateSettings({ modelProfiles: prunedProfiles.modelProfiles });
        }
      }

      bumpWorkflowSettings();
      if (removed.length > 0) {
        notify(
          "info",
          t("已剔除 {0} 条失效路由并刷新运行视图").replace("{0}", String(removed.length)),
        );
        setMessage(
          t("已剔除 {0} 条失效路由并刷新运行视图").replace("{0}", String(removed.length)) +
            " " +
            t("已通知设计器刷新运行视图。项目 YAML 未改动。"),
        );
      } else {
        notify("info", t("无失效路由，已重载运行视图"));
        setMessage(t("已通知设计器刷新运行视图。项目 YAML 未改动。"));
      }
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    }
  }, [
    bridge,
    draft,
    savedFingerprint,
    adoptSaved,
    bumpWorkflowSettings,
    notify,
    t,
    appSettings,
    updateSettings,
  ]);

  /** promptRefresh：手动保存时询问是否刷新运行视图；离页保存时跳过二次 confirm。 */
  const save = useCallback(
    async (opts?: { promptRefresh?: boolean }): Promise<boolean> => {
      if (!bridge?.workflowSettingsSet) return false;
      const promptRefresh = opts?.promptRefresh !== false;
      setSaving(true);
      setError("");
      setMessage("");
      try {
        const bindingChanged =
          physicalBindingFingerprint(draft) !== savedFingerprint;
        const saved = await bridge.workflowSettingsSet(draft);
        adoptSaved(saved);
        setMessage(t("已保存。新开会话的工作流内核将读取最新设置。"));
        if (bindingChanged) {
          if (promptRefresh) {
            const ok = await requestConfirm(
              t("能力与模型绑定已更新。\n\n运行视图是对本机绑定的解析结果（不会改写项目 YAML）。是否立即刷新全部运行视图？"),
            );
            if (ok) void refreshPhysicalPwf();
            else
              setMessage(
                t("已保存。可在下方手动「刷新运行视图」，或到项目库的运行视图中刷新绑定。"),
              );
          } else {
            // 离页保存：不打断离开流；静默刷新运行视图
            void refreshPhysicalPwf();
          }
        }
        return true;
      } catch (err) {
        setError(String((err as Error)?.message ?? err));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [bridge, draft, savedFingerprint, t, refreshPhysicalPwf, adoptSaved],
  );

  const discard = useCallback(() => {
    setDraft(savedSnapshot);
    setError("");
    setMessage(
      t("已丢弃未保存的工作流设置草稿。若曾用「AI 建立领域」写入本机目录，目录条目不会回滚。"),
    );
  }, [savedSnapshot, t]);

  useEffect(() => {
    setWorkflowMachineLeaveHandler({
      save: () => save({ promptRefresh: false }),
      discard,
    });
    return () => setWorkflowMachineLeaveHandler(null);
  }, [setWorkflowMachineLeaveHandler, save, discard]);

  if (loading) {
    return (
      <section className="settings-section">
        <p className="setting-desc">{t("加载工作流设置…")}</p>
      </section>
    );
  }

  return (
    <section className="settings-section wf-machine-page">
      {dirty ? (
        <div className="wf-machine-dirty-bar" data-testid="wf-machine-dirty-bar" role="status">
          <div className="wf-machine-dirty-text">
            <strong>{t("有未保存的工作流设置")}</strong>
            <span>{t("改动仅在草稿中，运行仍用磁盘上的配置。保存后对新会话生效。")}</span>
          </div>
          <div className="wf-machine-dirty-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving}
              data-testid="wf-machine-dirty-save"
              onClick={() => void save()}
            >
              {saving ? t("保存中…") : t("保存工作流设置")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={saving}
              data-testid="wf-machine-dirty-discard"
              onClick={discard}
            >
              {t("丢弃改动")}
            </button>
          </div>
        </div>
      ) : null}
      <nav className="wf-machine-nav" aria-label={t("节点配置分区")} data-testid="wf-machine-nav">
        {sections.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`wf-machine-nav-item${section === id ? " is-active" : ""}`}
            data-testid={`wf-machine-tab-${id}`}
            aria-current={section === id ? "page" : undefined}
            onClick={() => setSection(id)}
          >
            <Icon size={14} aria-hidden />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <div className="wf-machine-stage" data-testid="wf-machine-grid">
        {section === "routes" ? (
          <div className="wf-machine-pane" data-testid="wf-machine-pane-routes">
            <p className="wf-machine-pane-lead">
              {t("核心：领域 → 难度 → 角色 → 模型。改动写入草稿，保存后对新会话生效。")}
            </p>
            <WorkflowRouteBindingsCard
              draft={draft}
              setDraft={setDraft}
              routes={routes}
              onRefreshPhysical={refreshPhysicalPwf}
            />
          </div>
        ) : null}

        {section === "intents" ? (
          <div className="wf-machine-pane" data-testid="wf-machine-pane-intents">
            <p className="wf-machine-pane-lead">
              {t("按意图档案选择难度与模型路由；可在输入栏手动点选，或开启关键词自动探测。")}
            </p>
            <IntentRoutesCard />
          </div>
        ) : null}

        {section === "tags" ? (
          <div className="wf-machine-pane" data-testid="wf-machine-pane-tags">
            <p className="wf-machine-pane-lead">
              {t("能力是模型侧多标签，用于过滤与建议；不进入路由主键。")}
            </p>
            <ModelCapabilityTagsPanel />
          </div>
        ) : null}

        {section === "access" ? (
          <div className="wf-machine-pane wf-machine-pane-stack" data-testid="wf-machine-pane-access">
            <p className="wf-machine-pane-lead">
              {t("将本机接入 AWF、配置资源发现可发现性，或开启本机 LLM 统一出口。")}
            </p>
            <div className="wf-machine-awf-group" data-testid="awf-account-and-nodes">
              <div className="wf-machine-awf-group-head">
                <div className="wf-machine-awf-group-title">
                  <strong>{t("AWF 账户与节点")}</strong>
                  <span className="muted">
                    {awfAuth?.hasSession
                      ? t("已登录 AWF：{0}").replace(
                          "{0}",
                          String(awfAuth.displayName || awfAuth.email || awfAuth.tokenFingerprint || ""),
                        )
                      : t("未登录 AWF 账户")}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  data-testid="awf-open-market-auth"
                  onClick={() =>
                    useStore.setState({
                      workflowOpen: true,
                      workflowStudioPage: "market",
                      awfMarketForceAuth: !awfAuth?.hasSession,
                      marketOpen: false,
                      dashboardOpen: false,
                      kernelHubOpen: false,
                      settingsOpen: false,
                    })
                  }
                >
                  {awfAuth?.hasSession ? t("管理 AWF 账户") : t("前往市场登录")}
                </button>
              </div>
              <AwfNodePanel />
              <AwfVasAgentPanel />
            </div>
            <DiscoveryPolicyPanel />
            <WorkflowOpenAiHttpPanel />
          </div>
        ) : null}

        {section === "policy" ? (
          <div className="wf-machine-pane wf-machine-pane-stack" data-testid="wf-machine-pane-policy">
            <p className="wf-machine-pane-lead">{t("运行默认策略、保留上限与通知器。")}</p>
            <CollapsibleCard
              className="wf-policy-card"
              icon={SlidersHorizontal}
              title={t("运行策略与保留")}
              defaultOpen
              desc={t("步骤省略 retries / on_failure 时的默认值、script 沙箱策略与 Run 保留上限。")}
              summary={t("重试 {0} · {1} · 保留 {2} Run / {3} 天")
                .replace("{0}", String(draft.defaultRetries))
                .replace("{1}", String(draft.defaultOnFailure))
                .replace("{2}", String(draft.maxRetainedRuns ?? 200))
                .replace("{3}", String(draft.maxRunAgeDays ?? 30))}
            >
              <div className="wf-policy-grid" data-testid="wf-policy-grid">
                <div className="wf-policy-field">
                  <label className="setting-name" htmlFor="wf-policy-retries">
                    <span className="setting-icon"><Repeat size={14} /></span>{t("默认重试次数")}
                  </label>
                  <input
                    id="wf-policy-retries"
                    className="input"
                    type="number"
                    min={0}
                    max={20}
                    value={draft.defaultRetries}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        defaultRetries: Math.max(0, Math.min(20, Number(e.target.value) || 0)),
                      })
                    }
                  />
                  <div className="setting-desc">{t("步骤省略 retries 时的额外尝试次数（不含首次）。")}</div>
                </div>
                <div className="wf-policy-field">
                  <label className="setting-name" htmlFor="wf-policy-on-failure">
                    <span className="setting-icon"><LifeBuoy size={14} /></span>{t("默认失败策略")}
                  </label>
                  <select
                    id="wf-policy-on-failure"
                    className="input"
                    value={draft.defaultOnFailure}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        defaultOnFailure: e.target.value as WorkflowOnFailurePolicy,
                      })
                    }
                  >
                    {ON_FAILURE_POLICIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <div className="setting-desc">{t("步骤省略 on_failure 时应用。heal 会用本机能力绑定调用 LLM 修补失败步骤后重试一次。")}</div>
                </div>
                <div className="wf-policy-field">
                  <label className="setting-name" htmlFor="wf-policy-script">
                    <span className="setting-icon"><FileCode2 size={14} /></span>{t("脚本策略")}
                  </label>
                  <select
                    id="wf-policy-script"
                    className="input"
                    value={draft.scriptPolicy ?? "workspace-only"}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        scriptPolicy: e.target.value as WorkflowScriptPolicy,
                      })
                    }
                  >
                    {SCRIPT_POLICIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <div className="setting-desc">{t("script 步骤 cwd 沙箱：workspace-only 推荐。")}</div>
                </div>
                <div className="wf-policy-field">
                  <label className="setting-name" htmlFor="wf-policy-max-runs">
                    <span className="setting-icon"><Archive size={14} /></span>{t("最多保留 Run 数")}
                  </label>
                  <input
                    id="wf-policy-max-runs"
                    className="input"
                    type="number"
                    min={0}
                    value={draft.maxRetainedRuns ?? 200}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        maxRetainedRuns: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                  <div className="setting-desc">{t("0 = 不限（引擎侧 purge 时生效）。")}</div>
                </div>
                <div className="wf-policy-field">
                  <label className="setting-name" htmlFor="wf-policy-max-age">
                    <span className="setting-icon"><CalendarClock size={14} /></span>{t("Run 最长保留天数")}
                  </label>
                  <input
                    id="wf-policy-max-age"
                    className="input"
                    type="number"
                    min={0}
                    value={draft.maxRunAgeDays ?? 30}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        maxRunAgeDays: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                  <div className="setting-desc">{t("0 = 不限。")}</div>
                </div>
              </div>
            </CollapsibleCard>
            <div className="wf-machine-notifier-wrap">
              <div className="wf-machine-pane-subhead">
                <Bell size={14} aria-hidden />
                <span>{t("通知器")}</span>
              </div>
              <NotifierSettingsCard />
            </div>
          </div>
        ) : null}
      </div>

      {error && <div className="setting-desc error">{translateNotice(locale, error)}</div>}
      {message && <div className="setting-desc">{translateNotice(locale, message)}</div>}

      <div className="section-toolbar wf-machine-toolbar">
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || !dirty}
          data-testid="wf-machine-save"
          onClick={() => void save()}
        >
          {saving ? t("保存中…") : t("保存工作流设置")}
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={saving}
          onClick={() => {
            void (async () => {
              if (dirty && !(await requestConfirm({ message: t("有未保存改动，确定重新加载并丢弃？"), danger: true }))) return;
              void load();
            })();
          }}
        >
          {t("重新加载")}
        </button>
      </div>
    </section>
  );
}
