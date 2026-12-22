import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  resolveWorkflowUserPrompt,
  useStore,
  type SessionState,
  type WorkflowRunView,
} from "../store";
import { useTranslation } from "../i18n";
import { WorkflowRunArtifacts } from "./WorkflowRunArtifacts";
import { WorkflowRunDiagnose } from "./WorkflowRunDiagnose";
import { WorkflowRunDelivery, WorkflowFollowUps } from "./WorkflowRunDelivery";
import { WorkflowRunNarrative } from "./WorkflowRunNarrative";
import { parseTranscriptEvents } from "../../shared/workflow-run-diagnostic";
import type { NarrativeTranscriptEvent } from "../../shared/workflow-run-narrative";

const RUN_STATUS_LABEL: Record<string, string> = {
  pending: "待运行",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  awaiting_gate: "等待审批",
  awaiting_input: "等待输入",
};

/** zustand 选择器勿用 `?? []`（每次新引用会触发无限重渲染） */
const EMPTY_GATES: NonNullable<SessionState["workflow"]["gates"]> = [];

function MainRunCard({
  run,
  sessionId,
  cwd,
  readonly = false,
}: {
  run: WorkflowRunView;
  sessionId: string;
  cwd?: string;
  /** 归档/已关闭：不展示中止（无活动内核） */
  readonly?: boolean;
}) {
  const t = useTranslation();
  const abortWorkflow = useStore((s) => s.abortWorkflow);
  const prepareWorkflowReask = useStore((s) => s.prepareWorkflowReask);
  const bridge = useStore((s) => s.bridge);
  const gates = useStore((s) => s.sessions[sessionId]?.workflow.gates) ?? EMPTY_GATES;
  const focus = useStore((s) => s.workflowStepFocus);
  const focusWorkflowRun = useStore((s) => s.focusWorkflowRun);
  const [aborting, setAborting] = useState(false);
  const [reasking, setReasking] = useState(false);
  const [transcript, setTranscript] = useState<NarrativeTranscriptEvent[]>([]);
  const [pickedSource, setPickedSource] = useState<string | null>(null);
  const [openAiSignal, setOpenAiSignal] = useState(0);
  const canAbort =
    !readonly &&
    (run.status === "running" || run.status === "awaiting_gate" || run.status === "awaiting_input" || run.status === "pending");
  const reaskPrompt = resolveWorkflowUserPrompt(undefined, run.params);
  const canReask = Boolean(run.workflowName?.trim() || reaskPrompt);
  const reviewText = typeof run.shared.review === "string" ? run.shared.review : "";
  const reviewKernel =
    typeof run.shared.review_kernel === "string" ? run.shared.review_kernel : "";
  const reviewModel =
    typeof run.shared.review_model === "string" ? run.shared.review_model : "";
  const sharedKeys = Object.keys(run.shared).filter(
    (k) => !["vision_append", "review", "review_kernel", "review_model"].includes(k),
  );
  const vision = typeof run.shared.vision_append === "string" ? run.shared.vision_append : "";
  const selectedStepId = focus?.sessionId === sessionId && focus.runId === run.runId ? focus.stepId : null;

  useEffect(() => {
    if (!cwd || !bridge?.workflowTranscriptGet) return;
    let cancelled = false;
    const load = async () => {
      const r = await bridge.workflowTranscriptGet!({ cwd, runId: run.runId, limit: 400 });
      if (cancelled || !r.ok) return;
      setTranscript(parseTranscriptEvents(r.lines));
    };
    void load();
    const live = run.status === "running" || run.status === "awaiting_gate" || run.status === "awaiting_input";
    const timer = live ? window.setInterval(() => void load(), 1500) : undefined;
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
    };
  }, [bridge, cwd, run.runId, run.status]);

  const stepTypeById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const id of run.order) {
      const st = run.steps[id];
      if (st?.stepType) map[id] = st.stepType;
    }
    return map;
  }, [run]);

  return (
    <section className="wf-main-run" data-testid={`wf-main-run-${run.runId}`}>
      <header className="wf-main-run-head">
        <button
          type="button"
          className="wf-main-run-name wf-main-run-focus"
          data-testid={`wf-run-focus-${run.runId}`}
          title={t("在右侧拓扑图中查看此运行")}
          onClick={() => focusWorkflowRun({ sessionId, runId: run.runId })}
        >
          {run.workflowName ?? run.runId}
        </button>
        <span className={`wf-main-status st-${run.status}`}>
          {t(RUN_STATUS_LABEL[run.status] ?? run.status)}
        </span>
        {canReask && (
          <button
            type="button"
            className="btn btn-ghost wf-main-reask-btn"
            disabled={reasking}
            title={t("再次提问：回填并选用原工作流，提交将产生新运行")}
            aria-label={t("再次提问")}
            data-testid={`wf-reask-run-${run.runId}`}
            onClick={() => {
              setReasking(true);
              void prepareWorkflowReask({
                sessionId,
                prompt: reaskPrompt || (run.workflowName ?? run.runId),
                runId: run.runId,
              }).finally(() => setReasking(false));
            }}
          >
            <RefreshCw size={12} /> {reasking ? t("启动中…") : t("再次提问")}
          </button>
        )}
        {canAbort && (
          <button
            type="button"
            className="btn btn-ghost wf-main-abort-btn"
            disabled={aborting}
            title={t("中止此 Run")}
            onClick={() => {
              setAborting(true);
              void abortWorkflow(sessionId, run.runId).finally(() => setAborting(false));
            }}
          >
            {aborting ? t("中止中…") : t("中止")}
          </button>
        )}
      </header>
      <WorkflowRunDiagnose
        run={run}
        sessionId={sessionId}
        cwd={cwd}
        pickedSource={pickedSource}
        openAiSignal={openAiSignal}
        onClearPickedSource={() => setPickedSource(null)}
      />
      {run.error && <div className="wf-main-run-error">{run.error}</div>}
      <WorkflowRunNarrative
        run={run}
        transcript={transcript}
        gates={gates}
        stepTypeById={stepTypeById}
        selectedStepId={selectedStepId}
        onSelectStep={(stepId) =>
          focusWorkflowRun({
            sessionId,
            runId: run.runId,
            stepId,
            follow: stepId ? "pinned" : "auto",
          })
        }
        onUseAsDiagnostic={(markdown) => {
          setPickedSource(markdown);
          setOpenAiSignal((n) => n + 1);
        }}
      />
      <WorkflowRunArtifacts run={run} sessionId={sessionId} cwd={cwd} />
      <WorkflowRunDelivery run={run} sessionId={sessionId} cwd={cwd} />
      <WorkflowFollowUps run={run} sessionId={sessionId} />
      {(vision || reviewText || sharedKeys.length > 0) && (
        <div className="wf-main-shared">
          <div className="wf-main-shared-title">
            Shared Vision <span className="wf-main-shared-count">{run.sharedUpdates} {t("次更新")}</span>
          </div>
          {reviewText && (
            <div
              className="wf-main-shared-review"
              data-testid={`wf-review-chip-${run.runId}`}
              title={reviewText.slice(0, 2_000)}
            >
              <span className="wf-main-shared-review-label">{t("评审结果")}</span>
              <code>
                {reviewKernel || t("内核")}
                {reviewModel ? ` · ${reviewModel}` : ""}
              </code>
              <span className="wf-main-shared-review-summary">
                {reviewText.replace(/\s+/g, " ").trim().slice(0, 160)}
              </span>
            </div>
          )}
          {vision && <pre className="wf-main-shared-vision">{vision}</pre>}
          {sharedKeys.length > 0 && (
            <div className="wf-main-shared-grid">
              {sharedKeys.map((k) => (
                <div key={k} className="wf-main-shared-item" title={k}>
                  <span className="wf-main-shared-key">{k}</span>
                  <code>{JSON.stringify(run.shared[k])}</code>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function WorkflowRunCard({
  run,
  sessionId,
  cwd,
  readonly,
}: {
  run: WorkflowRunView;
  sessionId: string;
  cwd?: string;
  readonly?: boolean;
}) {
  return <MainRunCard run={run} sessionId={sessionId} cwd={cwd} readonly={readonly} />;
}

/**
 * 常规输出区（ChatView）内的工作流 Run 区段：执行解释记录。
 * 按 runOrder 首见序排列（最新在最下）。拓扑图在右侧全局栏。
 * @deprecated 对话区已改为按时间线内联 WorkflowRunCard；保留供单测与兼容。
 */
export function WorkflowRunSection({ session }: { session: SessionState }) {
  const t = useTranslation();
  const wf = session.workflow;
  const readonly = Boolean(session.meta.archived || session.closed);
  const runs = useMemo(
    () => (wf ? wf.runOrder.map((id) => wf.runs[id]).filter(Boolean) : []),
    [wf],
  );
  if (runs.length === 0) return null;

  return (
    <div className="wf-main" data-testid="wf-main">
      <div className="wf-main-title">{t("工作流运行")}</div>
      {runs.map((r) => (
        <MainRunCard
          key={r.runId}
          run={r}
          sessionId={session.meta.sessionId}
          cwd={session.meta.cwd}
          readonly={readonly}
        />
      ))}
    </div>
  );
}
