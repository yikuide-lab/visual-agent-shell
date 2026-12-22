import { useEffect, useMemo, useState } from "react";
import { useStore, type WorkflowRunView } from "../store";
import { useTranslation } from "../i18n";
import { copyText } from "../clipboard";
import {
  buildDiagnosisPrompt,
  buildRunDiagnosticMarkdown,
  parseTranscriptEvents,
  withWorkflowIdentity,
  workflowNameFromYaml,
} from "../../shared/workflow-run-diagnostic";
import {
  buildBreakpointResumePlan,
  listWorkflowYamlStepIds,
} from "../../shared/workflow-breakpoint-resume";
import { buildIssueResumeHint } from "../../shared/collab-scope";
import type { WorkflowModelRoute } from "../../shared/workflow-settings";
import { ModelRouteSelect } from "./ModelRouteSelect";

/** AI 诊断执行阶段：未开始 → 诊断中 → 诊断完成（方可应用修复） */
export type AiDiagnosePhase = "idle" | "running" | "done";

export function WorkflowRunDiagnose({
  run,
  sessionId,
  cwd,
  pickedSource,
  openAiSignal,
  onClearPickedSource,
}: {
  run: WorkflowRunView;
  sessionId: string;
  cwd?: string;
  pickedSource?: string | null;
  openAiSignal?: number;
  onClearPickedSource?: () => void;
}) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const startArmedWorkflow = useStore((s) => s.startArmedWorkflow);
  const gates = useStore((s) => s.sessions[sessionId]?.workflow.gates ?? []);
  const providers = useStore((s) => s.settings?.providers);
  const vasDefaultModel = useStore((s) => s.settings?.vasAgent?.defaultModel);
  const [reportOpen, setReportOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPhase, setAiPhase] = useState<AiDiagnosePhase>("idle");
  const [md, setMd] = useState("");
  const [draftYaml, setDraftYaml] = useState<string | null>(null);
  const [busy, setBusy] = useState<"report" | "apply" | "rerun" | "resume" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [applied, setApplied] = useState(false);
  const [issueResumeHint, setIssueResumeHint] = useState<string | null>(null);
  const [modelRoutes, setModelRoutes] = useState<WorkflowModelRoute[]>([]);
  const [diagnoseModel, setDiagnoseModel] = useState("");
  const [usedModel, setUsedModel] = useState<string | null>(null);
  const projectIssues = useStore((s) => s.projectIssues);

  useEffect(() => {
    if (!bridge?.workflowModelRoutes) {
      setModelRoutes([]);
      return;
    }
    let cancelled = false;
    void bridge.workflowModelRoutes().then((r) => {
      if (cancelled) return;
      const next = r.routes ?? [];
      setModelRoutes(next);
      setDiagnoseModel((prev) => {
        if (prev && next.some((x) => x.value === prev)) return prev;
        if (vasDefaultModel && next.some((x) => x.value === vasDefaultModel)) return vasDefaultModel;
        return next[0]?.value ?? "";
      });
    });
    return () => {
      cancelled = true;
    };
  }, [bridge, providers, vasDefaultModel]);

  useEffect(() => {
    if (!bridge?.workflowTaskref) {
      setIssueResumeHint(null);
      return;
    }
    let cancelled = false;
    void bridge.workflowTaskref({ action: "find", runId: run.runId }).then((r) => {
      if (cancelled || !r.ok) return;
      const issueId = r.ref?.issueId;
      if (!issueId) {
        setIssueResumeHint(null);
        return;
      }
      const status = projectIssues?.issues.find((i) => i.id === issueId)?.status;
      const hint = buildIssueResumeHint({ issueId, issueStatus: status, runId: run.runId });
      setIssueResumeHint(hint?.message ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [bridge, run.runId, projectIssues]);

  const resumePlan = useMemo(
    () =>
      buildBreakpointResumePlan({
        fromRunId: run.runId,
        order: run.order,
        steps: run.steps,
        shared: run.shared,
        newStepIds: draftYaml ? listWorkflowYamlStepIds(draftYaml) : run.order,
      }),
    [run, draftYaml],
  );

  const phaseLabel =
    aiPhase === "idle" ? t("未开始") : aiPhase === "running" ? t("诊断中") : t("诊断完成");

  const collectMarkdown = async (): Promise<string> => {
    if (pickedSource?.trim()) return pickedSource;
    let events = parseTranscriptEvents([]);
    if (cwd && bridge?.workflowTranscriptGet) {
      const tr = await bridge.workflowTranscriptGet({ cwd, runId: run.runId, limit: 400 });
      if (tr.ok) events = parseTranscriptEvents(tr.lines);
    }
    return buildRunDiagnosticMarkdown({
      run,
      transcript: events,
      gates,
    });
  };

  const openReport = async () => {
    setError(null);
    setBusy("report");
    setReportOpen(true);
    setAiOpen(false);
    try {
      setMd(await collectMarkdown());
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(null);
    }
  };

  /** 打开确认对话框，不立即调用设计模型 */
  const openAiConfirm = () => {
    setError(null);
    setDraftYaml(null);
    setApplied(false);
    setMd("");
    setUsedModel(null);
    setAiPhase("idle");
    setAiOpen(true);
    setReportOpen(false);
  };

  const runAiDiagnose = async () => {
    if (aiPhase === "running") return;
    if (!diagnoseModel.trim()) {
      setError(t("请选择诊断所用模型"));
      return;
    }
    setError(null);
    setDraftYaml(null);
    setApplied(false);
    setUsedModel(null);
    setAiPhase("running");
    try {
      const diagnostic = await collectMarkdown();
      setMd(diagnostic);
      if (!bridge?.workflowDesign) {
        setError(t("当前版本不支持工作流设计"));
        setAiPhase("idle");
        return;
      }
      const name = run.workflowName;
      let yaml: string | undefined;
      if (cwd && name && bridge.workflowFileRead) {
        const file = await bridge.workflowFileRead({ cwd, name });
        if (file.ok) yaml = file.content;
      }
      const prompt = buildDiagnosisPrompt({
        workflowName: name ?? run.runId,
        runId: run.runId,
        diagnosticMarkdown: diagnostic,
      });
      const designed = await bridge.workflowDesign({
        prompt,
        yaml,
        mode: yaml ? "modify" : "create",
        model: diagnoseModel.trim(),
      });
      if (designed.model) setUsedModel(designed.model);
      else setUsedModel(diagnoseModel.trim());
      if (!designed.ok || !designed.yaml) {
        setError(designed.error ?? t("生成失败"));
        setAiPhase("idle");
        return;
      }
      setDraftYaml(designed.yaml);
      setAiPhase("done");
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
      setAiPhase("idle");
    }
  };

  useEffect(() => {
    if (!openAiSignal) return;
    openAiConfirm();
  }, [openAiSignal]);

  const copyMd = async () => {
    try {
      const ok = await copyText(md);
      if (!ok) {
        setError(t("复制失败"));
        return;
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(t("复制失败"));
    }
  };

  const downloadMd = () => {
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `run-${run.runId}-diagnostic.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const applyYaml = async () => {
    if (aiPhase !== "done" || !draftYaml) return;
    const name = run.workflowName ?? workflowNameFromYaml(draftYaml);
    if (!name) {
      setError(t("缺少工作流名称，无法应用"));
      return;
    }
    if (!cwd || !bridge?.workflowFileSave) {
      setError(t("缺少项目目录，无法保存 YAML"));
      return;
    }
    setBusy("apply");
    setError(null);
    try {
      const existing = await bridge.workflowFileRead?.({ cwd, name });
      const uidMatch = existing?.content?.match(/^\s*uid:\s*(.+)\s*$/m);
      let uid: string | undefined;
      if (uidMatch) {
        const raw = uidMatch[1]!.trim().replace(/^["']|["']$/g, "");
        uid = raw || undefined;
      }
      const pinned = withWorkflowIdentity(draftYaml, { name, uid });
      const saved = await bridge.workflowFileSave({ cwd, name, content: pinned });
      if (!saved.ok) {
        setError(saved.error ?? t("保存失败：{0}").replace("{0}", ""));
        return;
      }
      setApplied(true);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(null);
    }
  };

  const launch = async (mode: "resume" | "rerun"): Promise<void> => {
    const name = run.workflowName;
    if (!name || !cwd) {
      setError(t("缺少工作流名称，无法应用"));
      return;
    }
    setBusy(mode === "resume" ? "resume" : "rerun");
    setError(null);
    try {
      const started = await startArmedWorkflow({
        workflowName: name,
        cwd,
        params: run.params,
        ...(mode === "resume" && resumePlan.seed ? { resume: resumePlan.seed } : {}),
      });
      if (started.needsInput) {
        setAiOpen(false);
        setReportOpen(false);
        setAiPhase("idle");
        return;
      }
      if (!started.ok) {
        setError(started.error ?? t("启动失败：{0}").replace("{0}", ""));
        return;
      }
      setAiOpen(false);
      setReportOpen(false);
      setAiPhase("idle");
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(null);
    }
  };

  const closeDialog = () => {
    if (aiPhase === "running") return;
    setReportOpen(false);
    setAiOpen(false);
    setAiPhase("idle");
  };

  const canApply = aiPhase === "done" && Boolean(draftYaml) && busy === null;

  return (
    <>
      <div className="wf-diagnose-actions">
        <button
          type="button"
          className="btn btn-ghost"
          data-testid={`wf-run-diagnostic-${run.runId}`}
          onClick={() => void openReport()}
        >
          {t("诊断报告")}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          data-testid={`wf-run-ai-diagnose-${run.runId}`}
          onClick={openAiConfirm}
        >
          {t("AI 诊断")}
        </button>
      </div>

      {(reportOpen || aiOpen) && (
        <div
          className="wf-diagnose-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={aiOpen ? t("AI 诊断工作流") : t("诊断报告")}
        >
          <div className="wf-diagnose-card">
            <h3>{aiOpen ? t("AI 诊断工作流") : t("诊断报告")}</h3>
            {aiOpen && (
              <>
                <p className="wf-diagnose-hint">
                  {t("将调用设计模型分析本次运行并生成修复 YAML，确认后才会开始诊断。应用修复须等诊断完成。")}
                </p>
                <div
                  className="wf-diagnose-model"
                  data-testid={`wf-diagnose-model-${run.runId}`}
                  style={{ marginBottom: 8 }}
                >
                  <label className="muted" style={{ display: "block", marginBottom: 4 }}>
                    {t("诊断所用模型")}
                  </label>
                  <ModelRouteSelect
                    value={diagnoseModel}
                    routes={modelRoutes}
                    onChange={setDiagnoseModel}
                    disabled={aiPhase === "running" || modelRoutes.length === 0}
                    ariaLabel={t("诊断所用模型")}
                    allowUnknown
                  />
                  {modelRoutes.length === 0 && (
                    <p className="wf-diagnose-hint" style={{ marginTop: 4 }}>
                      {t("无启用的 LLM 套餐，请先在设置中添加并启用 provider")}
                    </p>
                  )}
                </div>
                <p
                  className={`wf-diagnose-phase phase-${aiPhase}`}
                  data-testid={`wf-diagnose-phase-${run.runId}`}
                  data-phase={aiPhase}
                >
                  {t("执行状态")}：{phaseLabel}
                  {usedModel
                    ? ` · ${t("诊断模型：{0}").replace("{0}", usedModel)}`
                    : diagnoseModel
                      ? ` · ${t("将使用：{0}").replace("{0}", diagnoseModel)}`
                      : ""}
                </p>
              </>
            )}
            {pickedSource?.trim() && (
              <p className="wf-diagnose-hint" data-testid={`wf-diagnose-picked-src-${run.runId}`}>
                {t("将使用所选执行记录作为诊断来源。")}
                {onClearPickedSource && (
                  <button type="button" className="btn btn-ghost" onClick={onClearPickedSource}>
                    {t("改用完整报告")}
                  </button>
                )}
              </p>
            )}
            {busy === "report" && <p className="wf-diagnose-busy">{t("正在生成诊断…")}</p>}
            {aiPhase === "running" && (
              <p className="wf-diagnose-busy" data-testid={`wf-diagnose-running-${run.runId}`}>
                {t("正在分析运行并生成修复 YAML…")}
              </p>
            )}
            {busy === "apply" && <p className="wf-diagnose-busy">{t("保存中…")}</p>}
            {busy === "rerun" && <p className="wf-diagnose-busy">{t("生成并运行中…")}</p>}
            {busy === "resume" && <p className="wf-diagnose-busy">{t("断点续跑中…")}</p>}
            {error && <p className="wf-run-error">{error}</p>}
            {md && (
              <details className="wf-diagnose-context" open={!aiOpen || aiPhase === "done"}>
                <summary>{t("诊断上下文")}</summary>
                <div className="wf-diagnose-toolbar">
                  <button type="button" className="btn btn-ghost" onClick={() => void copyMd()}>
                    {copied ? t("已复制") : t("复制")}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={downloadMd}>
                    {t("下载 Markdown")}
                  </button>
                </div>
                <pre className="wf-diagnose-pre">{md}</pre>
              </details>
            )}
            {aiOpen && aiPhase === "done" && draftYaml && (
              <details className="wf-diagnose-context" open>
                <summary>YAML</summary>
                <pre className="wf-diagnose-pre">{draftYaml}</pre>
              </details>
            )}
            {applied && (
              <div className="wf-diagnose-ok">
                <p>{t("已应用修复 YAML。请选择断点续跑或重新跑。")}</p>
                {resumePlan.canResume ? (
                  <p className="wf-diagnose-hint">
                    {t("将从失败步骤「{0}」继续，已成功步骤会跳过。").replace("{0}", String(resumePlan.retryStepId))}
                  </p>
                ) : (
                  <p className="wf-diagnose-hint">
                    {resumePlan.reason === "missing-retry-step"
                      ? t("无法断点续跑：失败步骤已不在新工作流中，请重新跑。")
                      : t("无法断点续跑：没有失败步骤。")}
                  </p>
                )}
                {issueResumeHint && (
                  <p
                    className="wf-diagnose-hint"
                    data-testid={`wf-diagnose-issue-hint-${run.runId}`}
                    role="status"
                  >
                    {issueResumeHint}
                  </p>
                )}
              </div>
            )}
            <div className="wf-diagnose-footer">
              {aiOpen && aiPhase === "idle" && (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid={`wf-diagnose-confirm-${run.runId}`}
                  disabled={!diagnoseModel.trim() || modelRoutes.length === 0}
                  title={
                    !diagnoseModel.trim() || modelRoutes.length === 0
                      ? t("请选择诊断所用模型")
                      : undefined
                  }
                  onClick={() => void runAiDiagnose()}
                >
                  {t("确认开始诊断")}
                </button>
              )}
              {aiOpen && aiPhase === "done" && (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid={`wf-diagnose-apply-${run.runId}`}
                  disabled={!canApply}
                  title={!canApply ? t("请先完成诊断后再应用修复") : undefined}
                  onClick={() => void applyYaml()}
                >
                  {t("应用修复 YAML")}
                </button>
              )}
              {aiOpen && applied && resumePlan.canResume && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy !== null}
                  data-testid={`wf-diagnose-resume-${run.runId}`}
                  onClick={() => void launch("resume")}
                >
                  {t("断点续跑")}
                </button>
              )}
              {aiOpen && applied && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy !== null}
                  data-testid={`wf-diagnose-rerun-${run.runId}`}
                  onClick={() => void launch("rerun")}
                >
                  {t("重新跑")}
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                disabled={aiPhase === "running"}
                onClick={closeDialog}
              >
                {t("关闭")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
