import { useMemo, useState } from "react";
import { useTranslation } from "../../i18n";
import {
  collapseDiff,
  diffStats,
  findLatestRevisionProposal,
  planRevision,
} from "../../../shared/study-revision";
import type { RevisionPlan } from "../../../shared/study-revision";

export type StudyRevisionPanelProps = {
  /** 当前解析稿正文（展示 diff 时的基线）。 */
  body: string;
  /** 当前助读会话的消息条目；只在其中查找 assistant 的 ```revision 提议。 */
  items: ReadonlyArray<{ kind: string; text: string }>;
  /** 确认保存：由调用方做「基线版本」校验并落库；返回是否成功。 */
  onConfirm: (plan: Extract<RevisionPlan, { ok: true }>) => Promise<boolean>;
  /** 让助读提出修订（预填提示词）。 */
  onRequestProposal: () => void;
  onClose: () => void;
};

/** 解析稿修订：展示 AI 提议的本地 diff，用户确认后才保存。内容一律按纯文本渲染。 */
export function StudyRevisionPanel(props: StudyRevisionPanelProps): React.JSX.Element {
  const t = useTranslation();
  const { body, items, onConfirm, onRequestProposal, onClose } = props;
  const [busy, setBusy] = useState(false);

  const proposal = useMemo(() => findLatestRevisionProposal(items), [items]);
  const plan = useMemo(() => (proposal ? planRevision(body, proposal.edits) : null), [proposal, body]);
  const view = useMemo(() => (plan?.ok ? collapseDiff(plan.diff, 2) : []), [plan]);
  const stats = useMemo(() => (plan?.ok ? diffStats(plan.diff) : null), [plan]);

  const confirm = async (): Promise<void> => {
    if (!plan?.ok || busy) return;
    setBusy(true);
    try {
      if (await onConfirm(plan)) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="study-revision-mask" data-testid="study-revision-panel" role="dialog" aria-modal="true">
      <div className="study-revision-box">
        <header className="study-revision-head">
          <strong>{t("修订解析稿")}</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} data-testid="study-revision-close">
            {t("关闭")}
          </button>
        </header>
        <p className="muted small">
          {t("助读只提出修改建议；在此查看本地差异，确认后才会保存。已确认的解析稿不会被重新解析覆盖。")}
        </p>

        {!proposal ? (
          <div className="study-revision-empty" data-testid="study-revision-empty">
            <p>{t("当前助读会话里还没有修订提议。")}</p>
            <button type="button" className="btn btn-sm" onClick={onRequestProposal} data-testid="study-revision-request">
              {t("让助读提出修订")}
            </button>
          </div>
        ) : plan && !plan.ok ? (
          <p className="study-revision-error" role="alert" data-testid="study-revision-error">
            {t("提议无法应用")}：{plan.error}
          </p>
        ) : plan?.ok ? (
          <>
            {proposal.reason ? <p className="small">{proposal.reason}</p> : null}
            <p className="muted small" data-testid="study-revision-stats">
              {t("修改处数")} {plan.applied} · +{stats?.added ?? 0} −{stats?.removed ?? 0}
            </p>
            <pre className="study-revision-diff" data-testid="study-revision-diff">
              {view.map((r, i) =>
                r.type === "gap" ? (
                  <div key={i} className="study-revision-row gap">
                    {`… ${r.hidden} ${t("行未改动")} …`}
                  </div>
                ) : (
                  <div key={i} className={`study-revision-row ${r.type}`}>
                    <span className="mark">{r.type === "add" ? "+" : r.type === "del" ? "−" : " "}</span>
                    {r.text}
                  </div>
                ),
              )}
            </pre>
            <footer className="study-revision-foot">
              <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
                {t("取消")}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => void confirm()}
                data-testid="study-revision-confirm"
              >
                {t("确认并保存")}
              </button>
            </footer>
          </>
        ) : null}
      </div>
    </div>
  );
}
