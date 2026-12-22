import { useEffect, useState } from "react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { sanitizePeerId, type DiscoveryPeerRef } from "../../shared/discovery-policy";

export interface DiscoveryAspWizardModalProps {
  open: boolean;
  onClose: () => void;
  /** 用户确认后回传要合并的 peer（不自动落盘） */
  onSeedPeers: (peers: DiscoveryPeerRef[]) => void;
}

type AspMode = "in-process" | "disconnected" | "external";

/**
 * ASP external TLS 配对向导 → 种子 Discovery ACL。
 * 只桥接身份进名单；不把 ASP 当 vas-resource 传输面。确认前不写盘。
 */
export function DiscoveryAspWizardModal({ open, onClose, onSeedPeers }: DiscoveryAspWizardModalProps) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const [step, setStep] = useState(0);
  const [aspMode, setAspMode] = useState<AspMode>("external");
  const [aspEndpoint, setAspEndpoint] = useState("tls://127.0.0.1:8443");
  const [peerId, setPeerId] = useState("");
  const [peerNote, setPeerNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [aspOk, setAspOk] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setAspMode("external");
    setAspEndpoint("tls://127.0.0.1:8443");
    setPeerId("");
    setPeerNote("");
    setBusy(false);
    setError("");
    setAspOk(false);
  }, [open]);

  if (!open) return null;

  const applyAsp = async () => {
    if (!bridge?.workflowCollab) {
      setError(t("协作总线不可用"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = (await bridge.workflowCollab({
        op: "asp.setMode",
        aspMode,
        aspEndpoint: aspMode === "external" ? aspEndpoint : undefined,
      })) as { ok?: boolean; error?: string; asp?: { mode?: string; lastError?: string } };
      if (r && "error" in r && r.error) {
        setError(String(r.error));
        setAspOk(false);
        return;
      }
      if (r?.asp?.lastError) {
        setError(r.asp.lastError);
        setAspOk(false);
        return;
      }
      setAspOk(true);
      setStep(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setAspOk(false);
    } finally {
      setBusy(false);
    }
  };

  const confirmSeed = () => {
    setError("");
    const id = sanitizePeerId(peerId);
    if (!id) {
      setError(t("peer id 非法（字母/数字/._-，≤64）"));
      return;
    }
    const note = peerNote.trim().slice(0, 120);
    onSeedPeers([note ? { id, note } : { id }]);
    onClose();
  };

  return (
    <div className="learning-lesson-modal" role="dialog" aria-label={t("ASP 发现向导")} data-testid="discovery-asp-wizard">
      <div className="learning-lesson-modal-card">
        <div className="drawer-head">
          <span className="file-panel-title">{t("ASP 发现向导")}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
            {t("关闭")}
          </button>
        </div>
        <p className="result-empty">
          {t("经 ASP external（TLS）配对后，将对方 peer id 种子进发现白/黑名单。确认前不写盘；ASP 仅作协作总线，不替代 vas-resource。")}
        </p>

        {step === 0 ? (
          <div className="awf-node-form">
            <div className="awf-node-row">
              <label className="awf-node-label" htmlFor="disc-asp-mode">
                {t("ASP 模式")}
              </label>
              <select
                id="disc-asp-mode"
                className="input"
                value={aspMode}
                disabled={busy}
                onChange={(e) => setAspMode(e.target.value as AspMode)}
                data-testid="discovery-asp-mode"
              >
                <option value="external">{t("外部 TLS")}</option>
                <option value="in-process">{t("进程内")}</option>
                <option value="disconnected">{t("断开")}</option>
              </select>
            </div>
            <div className="awf-node-row">
              <label className="awf-node-label" htmlFor="disc-asp-ep">
                {t("Endpoint")}
              </label>
              <input
                id="disc-asp-ep"
                className="input input-mono"
                value={aspEndpoint}
                disabled={busy || aspMode !== "external"}
                onChange={(e) => setAspEndpoint(e.target.value)}
                placeholder="tls://host:8443"
                data-testid="discovery-asp-endpoint"
              />
            </div>
            {error ? <p className="awf-node-msg err">{error}</p> : null}
            <div className="awf-node-actions">
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={onClose}>
                {t("取消")}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                data-testid="discovery-asp-apply"
                onClick={() => void applyAsp()}
              >
                {busy ? t("连接中…") : t("应用并继续")}
              </button>
            </div>
          </div>
        ) : (
          <div className="awf-node-form">
            {aspOk ? <p className="awf-node-msg">{t("ASP 模式已更新")}</p> : null}
            <div className="awf-node-row">
              <label className="awf-node-label" htmlFor="disc-asp-peer">
                {t("对端 peer id")}
              </label>
              <input
                id="disc-asp-peer"
                className="input input-mono"
                value={peerId}
                disabled={busy}
                onChange={(e) => setPeerId(e.target.value)}
                placeholder="peer-abc123"
                data-testid="discovery-asp-peer"
              />
            </div>
            <div className="awf-node-row">
              <label className="awf-node-label" htmlFor="disc-asp-note">
                {t("备注（可选）")}
              </label>
              <input
                id="disc-asp-note"
                className="input"
                value={peerNote}
                disabled={busy}
                onChange={(e) => setPeerNote(e.target.value)}
                placeholder="asp-pair"
              />
            </div>
            {error ? <p className="awf-node-msg err">{error}</p> : null}
            <div className="awf-node-actions">
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setStep(0)}>
                {t("上一步")}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || !peerId.trim()}
                data-testid="discovery-asp-seed"
                onClick={confirmSeed}
              >
                {t("加入名单草稿")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
