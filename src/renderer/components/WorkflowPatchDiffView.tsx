import type { WorkflowPatchDiff, WorkflowPatchLogEntry } from "../../shared/workflow-supervisor-config";
import { formatPatchDiffSummary } from "../../shared/workflow-supervisor-config";
import { useTranslation } from "../i18n";

/** 单条改图 diff：+/−/~ 芯片。 */
export function WorkflowPatchDiffChips({
  diff,
  compact,
}: {
  diff?: WorkflowPatchDiff;
  compact?: boolean;
}) {
  const t = useTranslation();
  if (!diff) return null;
  const supersede = diff.supersede ?? [];
  const empty =
    !diff.add.length && !diff.remove.length && !diff.rewrite.length && supersede.length === 0;
  if (empty) return null;
  return (
    <span
      className={`wf-patch-diff${compact ? " compact" : ""}`}
      data-testid="wf-patch-diff"
      title={formatPatchDiffSummary(diff)}
    >
      {diff.add.map((id) => (
        <span key={`a-${id}`} className="wf-patch-chip add" title={t("改图新增")}>
          +{id}
        </span>
      ))}
      {diff.remove.map((id) => (
        <span key={`r-${id}`} className="wf-patch-chip remove" title={t("改图删除")}>
          −{id}
        </span>
      ))}
      {diff.rewrite.map((id) => (
        <span key={`w-${id}`} className="wf-patch-chip rewrite" title={t("改图改写")}>
          ~{id}
        </span>
      ))}
      {supersede.map((id) => (
        <span key={`s-${id}`} className="wf-patch-chip supersede" title={t("改图退役")}>
          †{id}
        </span>
      ))}
    </span>
  );
}

/** 鸟瞰 / 叙事旁：最近若干条监督者改图。 */
export function WorkflowPatchLogList({
  entries,
  limit = 5,
}: {
  entries?: WorkflowPatchLogEntry[];
  limit?: number;
}) {
  const t = useTranslation();
  const list = (entries ?? []).slice(-limit).reverse();
  if (list.length === 0) return null;
  return (
    <ul className="wf-patch-log" data-testid="wf-patch-log">
      {list.map((p) => (
        <li key={p.at} className="wf-patch-log-item">
          <span className="wf-patch-log-label">{t("监督者改图")}</span>
          {p.rationale && <span className="wf-patch-log-rationale">{p.rationale}</span>}
          <WorkflowPatchDiffChips diff={p.diff} compact />
        </li>
      ))}
    </ul>
  );
}
