import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Eye, ExternalLink, FileText, Link2 } from "lucide-react";
import { useTranslation } from "../i18n";
import { copyText } from "../clipboard";
import { notifyApp, resolveWorkflowUserPrompt, useStore, type WorkflowRunView } from "../store";
import { detectTextContentType } from "../../shared/content-type-detect";
import { previewKindFromPath } from "../../shared/output-preview";
import {
  buildWorkflowDelivery,
  buildWorkflowFollowUps,
  type WorkflowDelivery,
} from "../../shared/workflow-run-delivery";
import { TypedJsonContent, TypedTextContent } from "./TypedContentView";

function formatJsonSummary(data: unknown): string {
  try {
    return JSON.stringify(data, null, 2);
  } catch {
    return String(data);
  }
}

function absReportPath(cwd: string | undefined, reportPath: string): string | null {
  if (!cwd) return null;
  if (reportPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(reportPath)) return reportPath;
  return `${cwd.replace(/\/+$/, "")}/${reportPath.replace(/^\.\//, "")}`;
}

export function WorkflowRunDelivery({
  run,
  sessionId,
  cwd,
}: {
  run: WorkflowRunView;
  sessionId?: string;
  cwd?: string;
}) {
  const t = useTranslation();
  const openFileAt = useStore((s) => s.openFileAt);
  const openOutputPreviewPath = useStore((s) => s.openOutputPreviewPath);
  const bridge = useStore((s) => s.bridge);
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const question = useMemo(
    () => resolveWorkflowUserPrompt(undefined, run.params),
    [run.params],
  );
  const delivery = useMemo(
    () =>
      buildWorkflowDelivery({
        order: run.order,
        steps: run.steps,
        workflowName: run.workflowName,
      }),
    [run.order, run.steps, run.workflowName],
  );

  if (!delivery) return null;
  if (run.status !== "completed" && run.status !== "failed") return null;

  const absPath = run.reportPath ? absReportPath(cwd, run.reportPath) : null;
  const reportPreviewKind = absPath ? previewKindFromPath(absPath) : null;

  const openReportInternal = () => {
    if (!absPath || !reportPreviewKind) return;
    void openOutputPreviewPath(absPath, run.reportPath ?? absPath);
  };

  const openReportSystem = () => {
    if (!run.reportPath) return;
    const abs = absPath;
    if (abs && bridge?.shellOpenFile) {
      void bridge.shellOpenFile({ path: abs }).then((r) => {
        if (!r.ok && sessionId) openFileAt(sessionId, run.reportPath!);
      });
      return;
    }
    if (sessionId) openFileAt(sessionId, run.reportPath);
  };

  const openReport = () => {
    if (reportPreviewKind && absPath) {
      openReportInternal();
      return;
    }
    openReportSystem();
  };

  const copyReportPath = () => {
    const p = absPath ?? run.reportPath;
    if (!p) return;
    void copyText(p).then((ok) => {
      if (!ok) {
        notifyApp("error", t("复制失败"));
        return;
      }
      setPathCopied(true);
      notifyApp("info", t("路径已复制"));
      window.setTimeout(() => setPathCopied(false), 1200);
    });
  };

  return (
    <section
      className="wf-delivery"
      data-testid={`wf-delivery-${run.runId}`}
      aria-label={t("交付结果")}
    >
      <header className="wf-delivery-head">
        <button
          type="button"
          className="wf-delivery-toggle"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span className="wf-delivery-badge">{t("交付结果")}</span>
          <span className="wf-delivery-title" title={delivery.stepId}>
            {delivery.title}
            <span className="wf-delivery-step"> · {delivery.stepId}</span>
          </span>
        </button>
        {run.reportPath && (
          <>
            {reportPreviewKind && absPath ? (
              <button
                type="button"
                className="btn btn-ghost wf-delivery-open"
                title={t("内部打开")}
                aria-label={t("内部打开")}
                data-testid={`wf-delivery-preview-${run.runId}`}
                onClick={openReportInternal}
              >
                <Eye size={12} />
                <span>{t("内部打开")}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost wf-delivery-open"
              title={reportPreviewKind ? t("用系统默认应用打开") : t("打开分析报告")}
              aria-label={reportPreviewKind ? t("用系统默认应用打开") : t("打开分析报告")}
              data-testid={`wf-delivery-open-${run.runId}`}
              onClick={reportPreviewKind ? openReportSystem : openReport}
            >
              <FileText size={12} />
              <span>{t("打开报告")}</span>
              <ExternalLink size={11} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("复制路径")}
              aria-label={t("复制路径")}
              data-testid={`wf-delivery-copy-path-${run.runId}`}
              onClick={copyReportPath}
            >
              {pathCopied ? <Check size={12} /> : <Link2 size={12} />}
            </button>
          </>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          title={t("复制内容")}
          aria-label={t("复制内容")}
          data-testid={`wf-delivery-copy-content-${run.runId}`}
          onClick={() => {
            const body = [
              delivery.jsonSummary ? formatJsonSummary(delivery.jsonSummary) : "",
              delivery.text,
            ]
              .filter(Boolean)
              .join("\n\n");
            void copyText(body).then((ok) => {
              if (!ok) return;
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      </header>
      {run.reportPath && (
        <div className="wf-delivery-report-path" title={absPath ?? run.reportPath}>
          {t("分析报告")}：
          <button type="button" className="wf-delivery-report-link" onClick={openReport}>
            {run.reportPath}
          </button>
        </div>
      )}
      {open && (
        <div className="wf-delivery-body">
          {delivery.jsonSummary != null && (
            <div className="wf-delivery-block" data-testid={`wf-delivery-json-${run.runId}`}>
              <TypedJsonContent
                id={`delivery-json-${run.runId}`}
                value={delivery.jsonSummary}
                rawClipMax={null}
              />
            </div>
          )}
          {delivery.text.trim() ? (
            <div className="wf-delivery-block" data-testid={`wf-delivery-text-${run.runId}`}>
              <TypedTextContent
                id={`delivery-text-${run.runId}`}
                text={delivery.text}
                contentType={detectTextContentType(delivery.text)}
                rawClipMax={null}
                question={question}
                exportTitle={delivery.title || run.workflowName}
              />
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function WorkflowFollowUps({
  run,
  sessionId,
}: {
  run: WorkflowRunView;
  sessionId: string;
}) {
  const t = useTranslation();
  const runWorkflowFollowUp = useStore((s) => s.runWorkflowFollowUp);
  const [starting, setStarting] = useState<string | null>(null);
  const delivery = useMemo((): WorkflowDelivery | null => {
    if (run.status !== "completed" && run.status !== "failed") return null;
    return buildWorkflowDelivery({
      order: run.order,
      steps: run.steps,
      workflowName: run.workflowName,
    });
  }, [run.order, run.steps, run.workflowName, run.status]);
  const problem = useMemo(
    () => resolveWorkflowUserPrompt(undefined, run.params),
    [run.params],
  );
  const suggestions = useMemo(() => {
    if (run.status !== "completed" && run.status !== "failed") return [];
    return buildWorkflowFollowUps({
      problem,
      delivery,
      workflowName: run.workflowName,
      status: run.status,
    });
  }, [delivery, problem, run.status, run.workflowName]);

  if (suggestions.length === 0) return null;

  return (
    <div className="wf-followups" data-testid={`wf-followups-${run.runId}`}>
      <div className="wf-followups-title">{t("接下来可以问")}</div>
      <div className="wf-followups-list">
        {suggestions.map((q) => (
          <button
            key={q}
            type="button"
            className="wf-followup-chip"
            title={t("按能力绑定启动跟进：{0}").replace("{0}", q)}
            data-testid={`wf-followup-${run.runId}`}
            disabled={starting !== null}
            onClick={() => {
              setStarting(q);
              void runWorkflowFollowUp(sessionId, run.runId, q).finally(() => setStarting(null));
            }}
          >
            {starting === q ? t("启动中…") : q}
          </button>
        ))}
      </div>
    </div>
  );
}
