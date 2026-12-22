import { useRef } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import type { WorkflowPreflightIssue } from "../workflow-preflight";
import { renderReasonParts } from "../../shared/route-suggest";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

/**
 * CWF→PWF 引擎校验未通过时的问题清单（勿与「自由流会话启动前置」混淆）。
 * 列出概念/物理两阶段结果；问题行可点击定位到设计器步骤，亦可整体「去修复」。
 */
export function WorkflowPreflightModal() {
  const t = useTranslation();
  const preflight = useStore((s) => s.workflowPreflight);
  const dismiss = useStore((s) => s.dismissWorkflowPreflight);
  const retry = useStore((s) => s.retryArmedWorkflow);
  const openTarget = useStore((s) => s.openWorkflowPreflightTarget);
  const modalRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(modalRef, Boolean(preflight));

  if (!preflight) return null;
  const { report } = preflight;
  const conceptIssues = report.issues.filter((i) => i.phase === "concept");
  const physicalIssues = report.issues.filter((i) => i.phase === "physical");

  const section = (title: string, ok: boolean, issues: WorkflowPreflightIssue[]) => (
    <div className="wf-preflight-section">
      <div className={`wf-preflight-head ${ok ? "ok" : "bad"}`}>
        {ok ? <CircleCheck size={14} /> : <TriangleAlert size={14} />}
        <span>{title}</span>
        <span className="muted">
          {ok ? t("通过") : t("{0} 个问题").replace("{0}", String(issues.length))}
        </span>
      </div>
      {!ok && (
        <ul className="wf-preflight-list">
          {issues.map((issue, idx) => {
            const clickable = Boolean(issue.stepId);
            // 概念/物理阶段优先用 messageParts（引擎英文已在 VAS 侧映射为中文模板）；
            // 无结构化片段时回落 t(message)（YAML 为空等静态键）。
            const text = issue.messageParts?.length
              ? renderReasonParts(issue.messageParts, t)
              : t(issue.message);
            const body = (
              <>
                <code>{issue.path}</code>
                {issue.stepId && <span className="wf-preflight-step">{issue.stepId}</span>}
                <span>{text}</span>
              </>
            );
            return (
              <li key={`${issue.path}-${idx}`} className={`wf-preflight-item ${issue.severity}`}>
                {clickable ? (
                  <button
                    type="button"
                    className="wf-preflight-item-btn"
                    onClick={() => openTarget(issue.stepId)}
                    title={t("在设计器中打开此步骤")}
                  >
                    {body}
                  </button>
                ) : (
                  body
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  return (
    <div className="modal-mask" role="presentation" onClick={dismiss}>
      <div
        ref={modalRef}
        className="modal wf-preflight-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-preflight-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="wf-preflight-title">
          {t("工作流启动前校验")} · {preflight.workflowName}
        </h3>
        <p className="setting-desc">{t("校验未通过：修复以下问题后再运行。")}</p>
        {section(t("概念工作流（CWF）"), report.conceptOk, conceptIssues)}
        {section(t("物理工作流（PWF）"), report.physicalOk, physicalIssues)}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={dismiss}>
            {t("取消")}
          </button>
          <button type="button" className="btn btn-ghost" onClick={retry}>
            {t("重新校验并运行")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => openTarget()}>
            {t("去修复 / 重新设计")}
          </button>
        </div>
      </div>
    </div>
  );
}
