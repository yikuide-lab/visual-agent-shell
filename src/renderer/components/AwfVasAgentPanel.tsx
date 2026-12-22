import { useCallback, useEffect, useState } from "react";
import { Bot } from "lucide-react";
import { useStore } from "../store";
import { CollapsibleCard } from "./CollapsibleCard";
import type { AwfVasAgentStatus } from "../../shared/ipc";
import { translateNotice, useLocale, useTranslation } from "../i18n";

/**
 * VAS 配对为 AWF 私有团队的离线 Agent 执行器：
 * 通过一次性配对码（或 `awf://pair?code=...`）建立 30 天 Agent 会话，轮询领取讨论任务并用本机模型路由执行。
 */
export function AwfVasAgentPanel() {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const [status, setStatus] = useState<AwfVasAgentStatus | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!bridge?.awfVasAgent) return;
    const next = await bridge.awfVasAgent({ action: "status" });
    setStatus(next);
  }, [bridge]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!bridge?.awfVasAgent) return null;

  const pair = async () => {
    if (!code.trim()) {
      setMsg(t("请输入配对码或 awf://pair?code=... 载荷"));
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const next = await bridge.awfVasAgent!({ action: "pair", code: code.trim() });
      setStatus(next);
      if (next.paired && !next.lastError) {
        setCode("");
        setMsg(t("已配对并上线接收团队讨论任务"));
      } else if (next.lastError) {
        setMsg(next.lastError);
      }
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const next = await bridge.awfVasAgent!({ action: "start" });
      setStatus(next);
      setMsg(next.lastError ?? (next.online ? t("已上线接收团队讨论任务") : t("已启动")));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const next = await bridge.awfVasAgent!({ action: "stop" });
      setStatus(next);
      setMsg(t("已暂停领取讨论任务（保留配对会话）"));
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const next = await bridge.awfVasAgent!({ action: "logout" });
      setStatus(next);
      setMsg(t("已退出并撤销本机 Agent 会话"));
    } finally {
      setBusy(false);
    }
  };

  const online = Boolean(status?.online);
  const paired = Boolean(status?.paired);
  const meta = [
    status?.agentName ? `${status.agentName}${status.agentRole ? ` (${status.agentRole})` : ""}` : null,
    status?.tokenFingerprint ?? null,
    status?.lastHeartbeatAt ? t("心跳 {0}").replace("{0}", String(status.lastHeartbeatAt)) : null,
    status?.lastTaskAt ? t("最近任务 {0}").replace("{0}", String(status.lastTaskAt)) : null,
  ].filter(Boolean);

  return (
    <CollapsibleCard
      icon={Bot}
      title={t("AWF 离线节点 / 团队 Agent")}
      desc={t("使用移动端或 Web 端生成的一次性配对码，将本机接入私有团队讨论任务队列。")}
      summary={
        meta.length > 0
          ? meta.join(" · ")
          : online
            ? t("在线待命")
            : paired
              ? t("已配对")
              : t("未配对")
      }
      aside={
        <span className={`awf-node-pill ${online ? "on" : paired ? "idle" : "off"}`}>
          {online ? t("在线待命") : paired ? t("已暂停") : t("未配对")}
        </span>
      }
    >
      <div className="awf-node-form">
        <div className="awf-node-row">
          <label className="awf-node-label awf-node-label-wide" htmlFor="awf-vas-pairing-code">
            {t("配对码")}
          </label>
          <input
            id="awf-vas-pairing-code"
            className="input awf-node-name awf-node-code"
            value={code}
            placeholder={t("XXXX-XXXX-XXXX-XXXX 或 awf://pair?code=...")}
            disabled={busy}
            autoComplete="off"
            onChange={(e) => setCode(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            data-testid="awf-vas-pair-submit"
            onClick={() => void pair()}
          >
            {busy ? t("配对中…") : paired ? t("重新配对") : t("配对并上线")}
          </button>
        </div>
      </div>

      {meta.length > 0 ? <p className="awf-node-meta">{meta.join(" · ")}</p> : null}
      {status?.lastError && status.lastError !== msg ? (
        <p className="awf-node-msg err">{translateNotice(locale, status.lastError)}</p>
      ) : null}
      {msg ? (
        <p className={`awf-node-msg${status?.lastError && msg === status.lastError ? " err" : ""}`}>
          {translateNotice(locale, msg)}
        </p>
      ) : null}

      <div className="awf-node-actions">
        {paired && !online ? (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void start()}>
            {t("恢复上线")}
          </button>
        ) : null}
        {online ? (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void stop()}>
            {t("暂停")}
          </button>
        ) : null}
        {paired ? (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void logout()}>
            {t("解除配对")}
          </button>
        ) : null}
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()}>
          {t("刷新")}
        </button>
      </div>
    </CollapsibleCard>
  );
}
