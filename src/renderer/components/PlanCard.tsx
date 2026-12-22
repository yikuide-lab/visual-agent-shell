import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronRight, ClipboardList, CircleDashed, Loader } from "lucide-react";
import type { PlanEntry } from "../../shared/protocol";
import { useTranslation } from "../i18n";

const STATUS_ICON: Record<PlanEntry["status"], typeof Check> = {
  completed: Check,
  in_progress: Loader,
  pending: CircleDashed,
};

export function PlanCard({ plan }: { plan: PlanEntry[] }) {
  const t = useTranslation();
  const done = plan.filter((p) => p.status === "completed").length;
  const allCompleted = plan.length > 0 && done === plan.length;
  const [expanded, setExpanded] = useState(!allCompleted);

  useEffect(() => {
    setExpanded(!allCompleted);
  }, [allCompleted, plan.length]);

  if (plan.length === 0) return null;
  return (
    <div className={`plan-card${allCompleted ? " is-complete" : ""}`}>
      <button
        type="button"
        className="plan-head"
        aria-expanded={expanded}
        title={expanded ? t("收起计划") : t("展开计划")}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="plan-title">
          <ClipboardList size={14} /> {t("计划")}
        </span>
        <span className="plan-progress">
          {done}/{plan.length}
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
      </button>
      {expanded && (
        <ul className="plan-list">
          {plan.map((p, i) => {
            const StatusIcon = STATUS_ICON[p.status];
            return (
              <li key={i} className={`plan-entry status-${p.status}`}>
                <span className="plan-icon">
                  <StatusIcon size={13} />
                </span>
                <span className="plan-content">{p.content}</span>
                {p.status !== "completed" && (
                  <span className={`plan-priority p-${p.priority}`}>
                    {p.priority === "high"
                      ? t("高")
                      : p.priority === "medium"
                        ? t("中")
                        : p.priority === "low"
                          ? t("低")
                          : p.priority}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
