import { Check, Link2, SlidersHorizontal, X } from "lucide-react";
import { useTranslation } from "../../i18n";
import { requestConfirm } from "../ui/ConfirmHost";
import type { DomainBindProposal } from "../../../shared/domain-bind-suggest";
import type { UiTuneSettings } from "../../../shared/ui-tune";
import type { VasSubAgent, VasSubAgentProposal } from "../../../shared/vas-agent-subagents";
import { TAB_ICON } from "./constants";

export function VasAgentProposals({
  proposal,
  tuneProposal,
  subAgentProposal,
  busy,
  onApplyProposal,
  onDismissProposal,
  onApplyTuneProposal,
  onDismissTuneProposal,
  onApplySubAgentProposal,
  onDismissSubAgentProposal,
}: {
  proposal: DomainBindProposal | null;
  tuneProposal: UiTuneSettings | null;
  subAgentProposal: VasSubAgentProposal | null;
  busy: boolean;
  onApplyProposal: (overwrite: boolean) => Promise<void>;
  onDismissProposal: () => void;
  onApplyTuneProposal: () => Promise<void>;
  onDismissTuneProposal: () => void;
  onApplySubAgentProposal: () => Promise<void>;
  onDismissSubAgentProposal: () => void;
}) {
  const t = useTranslation();

  return (
    <>
      {proposal && (
        <div className="vas-agent-proposal" data-testid="vas-agent-proposal">
          <div className="vas-agent-proposal-head">
            {t("绑定提案")} · {proposal.domainId} · {proposal.bindings.length} {t("条")}
          </div>
          <ul>
            {proposal.bindings.slice(0, 12).map((b) => (
              <li key={`${b.capability}@${b.difficulty}`}>
                <code>
                  {b.capability}@{b.difficulty ?? "standard"}
                </code>{" "}
                → {(b.models ?? [])[0] ?? "—"}
              </li>
            ))}
          </ul>
          <div className="vas-agent-proposal-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              title={t("仅填充空槽")}
              onClick={() => void onApplyProposal(false)}
            >
              <Check size={TAB_ICON} aria-hidden /> {t("仅填充空槽")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              title={t("覆盖写入")}
              onClick={() => {
                void (async () => {
                  if (await requestConfirm({ message: t("将覆盖已有绑定槽，确定继续？"), danger: true })) {
                    void onApplyProposal(true);
                  }
                })();
              }}
            >
              <Link2 size={TAB_ICON} aria-hidden /> {t("覆盖写入")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              title={t("忽略")}
              onClick={onDismissProposal}
            >
              <X size={TAB_ICON} aria-hidden /> {t("忽略")}
            </button>
          </div>
        </div>
      )}

      {tuneProposal && (
        <div className="vas-agent-proposal" data-testid="vas-agent-tune-proposal">
          <div className="vas-agent-proposal-head">{t("界面微调提案")}</div>
          <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 11.5 }}>
            {JSON.stringify(tuneProposal, null, 2)}
          </pre>
          <div className="vas-agent-proposal-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              title={t("应用微调")}
              onClick={() => void onApplyTuneProposal()}
            >
              <SlidersHorizontal size={TAB_ICON} aria-hidden /> {t("应用微调")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              title={t("忽略")}
              onClick={onDismissTuneProposal}
            >
              <X size={TAB_ICON} aria-hidden /> {t("忽略")}
            </button>
          </div>
        </div>
      )}

      {subAgentProposal && (
        <div className="vas-agent-proposal" data-testid="vas-agent-subagent-proposal">
          <div className="vas-agent-proposal-head">
            {t("子代理提案")} · {subAgentProposal.subAgents.length} {t("条")}
          </div>
          <ul>
            {subAgentProposal.subAgents.slice(0, 12).map((s: VasSubAgent) => (
              <li key={s.id}>
                {s.icon ? `${s.icon} ` : ""}
                <strong>{s.name}</strong>
                {s.role || (s.tags ?? [])[0] ? (
                  <span className="muted"> · {s.role || (s.tags ?? [])[0]}</span>
                ) : null}
                {s.preferredModel || s.preferredModels?.[0] ? (
                  <code style={{ marginLeft: 6 }}>
                    {s.preferredModel || s.preferredModels?.[0]}
                  </code>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="vas-agent-proposal-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              data-testid="vas-agent-subagent-apply"
              title={t("确认写回")}
              onClick={() => void onApplySubAgentProposal()}
            >
              <Check size={TAB_ICON} aria-hidden /> {t("确认写回")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              title={t("忽略")}
              onClick={onDismissSubAgentProposal}
            >
              <X size={TAB_ICON} aria-hidden /> {t("忽略")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
