import { useCallback, useEffect, useState } from "react";
import { Laptop } from "lucide-react";
import { useStore } from "../store";
import { CollapsibleCard } from "./CollapsibleCard";
import type { AwfNodeStatus } from "../../shared/ipc";
import { NODE_CAPABILITY_KEYS } from "../../shared/workflow-settings";
import { translateNotice, useLocale, useTranslation } from "../i18n";

/**
 * 工作流「节点配置」：把本 VAS 注册为 AWF 桌面执行节点。
 * 渲染端不直连平台；经 IPC 调主进程（token 不进 settings）。
 */
const CAP_LABELS: Record<string, string> = {
  task: "task",
  llm: "llm",
  coding: "coding",
  review: "review",
  analysis: "analysis",
  writing: "writing",
  general: "general",
};

export function AwfNodePanel() {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const [status, setStatus] = useState<AwfNodeStatus | null>(null);
  const [name, setName] = useState(t("VAS 本机"));
  const [caps, setCaps] = useState<string[]>(["task", "coding"]);
  const [concurrency, setConcurrency] = useState(1);
  const [advertise, setAdvertise] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const applyStatus = useCallback(
    (s: AwfNodeStatus) => {
      setStatus(s);
      setName(s.name || t("VAS 本机"));
      setCaps(s.capabilities.length ? s.capabilities : ["task", "coding"]);
      setConcurrency(s.concurrency || 1);
      setAdvertise(s.advertisePalette);
    },
    [t],
  );

  const refresh = useCallback(async () => {
    if (!bridge?.awfNode) return;
    const s = await bridge.awfNode({ action: "status" });
    applyStatus(s);
  }, [bridge, applyStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const toggleCap = (key: string) => {
    setCaps((prev) => (prev.includes(key) ? prev.filter((c) => c !== key) : [...prev, key]));
  };

  const start = async () => {
    if (!bridge?.awfNode) return;
    if (caps.length === 0) {
      setMsg(t("请至少选择一种能力倾向"));
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const s = await bridge.awfNode({
        action: "start",
        name,
        capabilities: caps,
        concurrency,
        advertisePalette: advertise,
      });
      applyStatus(s);
      setMsg(s.lastError ? s.lastError : s.online || s.enabled ? t("已向平台注册并开始对接") : t("已保存"));
      if (s.needsRelogin && bridge.settingsGet) {
        const next = await bridge.settingsGet();
        useStore.setState({ settings: next });
        void useStore.getState().refreshAwfAuth();
      }
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!bridge?.awfNode) return;
    setBusy(true);
    setMsg(null);
    try {
      applyStatus(await bridge.awfNode({ action: "stop" }));
      setMsg(t("已停止对接（平台上的执行器记录仍保留）"));
    } finally {
      setBusy(false);
    }
  };

  const openRelogin = async () => {
    setBusy(true);
    setMsg(null);
    try {
      if (bridge?.awfAuth) await useStore.getState().logoutAwfAuth();
      useStore.setState({
        workflowOpen: true,
        workflowStudioPage: "market",
        awfMarketForceAuth: true,
        marketOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        settingsOpen: false,
      });
    } finally {
      setBusy(false);
    }
  };

  if (!bridge?.awfNode) return null;

  const online = Boolean(status?.online);
  const enabled = Boolean(status?.enabled);
  const needsRelogin = Boolean(
    status?.needsRelogin ||
      (status?.lastError && /无效令牌|请先登录|unauthorized|invalid\s*token/i.test(status.lastError)) ||
      (msg && /无效令牌|请先登录|unauthorized|invalid\s*token/i.test(msg)),
  );
  const meta = [
    status?.executorId ? `#${status.executorId}` : null,
    status?.tokenFingerprint ?? null,
    status?.lastHeartbeatAt ? t("心跳 {0}").replace("{0}", String(status.lastHeartbeatAt)) : null,
  ].filter(Boolean);

  return (
    <CollapsibleCard
      icon={Laptop}
      title={t("AWF 桌面节点")}
      desc={
        <>
          
          {t("注册为本机 executor；")}<code>executor: desktop</code>  {t("的 task 按能力绑定认领。需先在市场登录。")}
        </>
      }
      summary={
        meta.length > 0
          ? meta.join(" · ")
          : online
            ? t("在线对接")
            : enabled
              ? t("已启用")
              : t("未注册")
      }
      aside={
        <span className={`awf-node-pill ${online ? "on" : enabled ? "idle" : "off"}`}>
          {online ? t("在线对接") : enabled ? t("已启用") : t("未注册")}
        </span>
      }
    >

      <div className="awf-node-form">
        <div className="awf-node-row">
          <label className="awf-node-label" htmlFor="awf-node-name">
            
            {t("名称")}
          </label>
          <input
            id="awf-node-name"
            className="input awf-node-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
            autoComplete="off"
          />
          <label className="awf-node-label awf-node-label-narrow" htmlFor="awf-node-conc">
            
            {t("并发")}
          </label>
          <input
            id="awf-node-conc"
            className="input awf-node-conc"
            type="number"
            min={1}
            max={32}
            title={t("同时认领上限 1–32")}
            value={concurrency}
            disabled={busy}
            onChange={(e) => setConcurrency(Math.max(1, Math.min(32, Number(e.target.value) || 1)))}
          />
        </div>

        <div className="awf-node-row">
          <span className="awf-node-label">{t("能力")}</span>
          <div className="awf-node-caps" role="group" aria-label={t("能力倾向")}>
            {NODE_CAPABILITY_KEYS.map((key) => {
              const on = caps.includes(key);
              return (
                <button
                  key={key}
                  type="button"
                  className={`awf-node-chip${on ? " on" : ""}`}
                  aria-pressed={on}
                  disabled={busy}
                  title={key === "task" ? t("代码/代理任务") : key === "llm" ? t("补全") : key}
                  onClick={() => toggleCap(key)}
                >
                  {CAP_LABELS[key] ?? key}
                </button>
              );
            })}
          </div>
        </div>

        <label className="awf-node-check">
          <input
            type="checkbox"
            checked={advertise}
            disabled={busy}
            onChange={(e) => setAdvertise(e.target.checked)}
          />
          <span>
            
            {t("挂到平台调色板（")}<code>vas-desktop</code>）
          </span>
        </label>
      </div>

      {meta.length > 0 ? <p className="awf-node-meta">{meta.join(" · ")}</p> : null}
      {status?.lastError && status.lastError !== msg ? (
        <p className="awf-node-msg err">{translateNotice(locale, status.lastError)}</p>
      ) : null}
      {msg ? <p className={`awf-node-msg${status?.lastError && msg === status.lastError ? " err" : ""}`}>{translateNotice(locale, msg)}</p> : null}

      <div className="awf-node-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void start()}>
          {busy ? t("对接中…") : enabled ? t("重新注册") : t("注册并对接")}
        </button>
        {needsRelogin ? (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            data-testid="awf-node-relogin"
            onClick={() => void openRelogin()}
          >
            {t("重新登录")}
          </button>
        ) : null}
        <button type="button" className="btn btn-sm" disabled={busy || !enabled} onClick={() => void stop()}>
          
          {t("停止")}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()}>
          
          {t("刷新")}
        </button>
      </div>
    </CollapsibleCard>
  );
}
