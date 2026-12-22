import { useEffect, useMemo } from "react";
import { useStore, type WorkflowRunView } from "../store";
import { Map, PenLine, X } from "lucide-react";
import { useTranslation } from "../i18n";
import { liveFollowStepId } from "../../shared/workflow-nav";
import { PanelResizer, useResizableWidth } from "./Resizable";
import { WorkflowBirdseye } from "./WorkflowBirdseye";

const RUN_STATUS_LABEL: Record<string, string> = {
  pending: "待运行",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  awaiting_gate: "等待审批",
  awaiting_input: "等待输入",
};

/**
 * 流程拓扑：当前会话最新（或焦点）Run 的工作流图。
 * embedded=true 时嵌入工作室「运行」页；否则为会话右侧 dock（受 workflowTopologyOpen 控制）。
 */
export function WorkflowPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const t = useTranslation();
  const activeSessionId = useStore((s) => s.activeSessionId);
  const session = useStore((s) => (activeSessionId ? s.sessions[activeSessionId] : undefined));
  const focus = useStore((s) => s.workflowStepFocus);
  const setWorkflowStepFocus = useStore((s) => s.setWorkflowStepFocus);
  const focusWorkflowRun = useStore((s) => s.focusWorkflowRun);
  const openWorkflowDesigner = useStore((s) => s.openWorkflowDesigner);
  const workflowOpen = useStore((s) => s.workflowOpen);
  const topologyOpen = useStore((s) => s.workflowTopologyOpen);
  const toggleWorkflowTopology = useStore((s) => s.toggleWorkflowTopology);
  const wf = session?.workflow;
  const runs = useMemo(
    () => (wf ? wf.runOrder.map((id) => wf.runs[id]).filter(Boolean) : []),
    [wf],
  );
  const focusedRun: WorkflowRunView | undefined =
    (focus?.sessionId === activeSessionId && focus.runId ? wf?.runs[focus.runId] : undefined) ??
    runs[runs.length - 1];
  const [panelWidth, setPanelWidth] = useResizableWidth("workflowPanel", 380, 280, 720);
  const selectedStepId =
    focusedRun && focus?.sessionId === activeSessionId && focus.runId === focusedRun.runId
      ? focus.stepId
      : null;
  const pendingGateStepId = focusedRun
    ? (wf?.gates.find((g) => g.runId === focusedRun.runId)?.stepId ?? null)
    : null;

  useEffect(() => {
    if (!activeSessionId || !focusedRun) return;
    const pinned =
      focus?.follow === "pinned" &&
      focus.sessionId === activeSessionId &&
      focus.runId === focusedRun.runId &&
      !!focus.stepId;
    if (pinned) return;
    const statuses: Record<string, (typeof focusedRun.steps)[string]["status"] | undefined> = {};
    for (const id of focusedRun.order) statuses[id] = focusedRun.steps[id]?.status;
    const auto = liveFollowStepId(focusedRun.order, statuses, pendingGateStepId);
    if (!auto) return;
    if (
      focus?.sessionId === activeSessionId &&
      focus.runId === focusedRun.runId &&
      focus.stepId === auto &&
      focus.follow !== "pinned"
    ) {
      return;
    }
    setWorkflowStepFocus({
      sessionId: activeSessionId,
      runId: focusedRun.runId,
      stepId: auto,
      follow: "auto",
    });
  }, [activeSessionId, focus, focusedRun, pendingGateStepId, setWorkflowStepFocus]);

  if (!embedded) {
    // 工作室全屏时不叠右 dock；无开关 / 无 Run 时隐藏
    if (workflowOpen || !topologyOpen || !activeSessionId || !focusedRun) return null;
  }

  if (!activeSessionId || !focusedRun) {
    if (!embedded) return null;
    return (
      <div className="wf-run-studio-empty" data-testid="wf-run-studio">
        <Map size={20} aria-hidden />
        <p className="muted">
          {activeSessionId
            ? t("当前会话尚无 Run。可在设计页保存并运行，或从 Composer 武装启动。")
            : t("先打开或新建会话，运行工作流后即可在此查看拓扑。")}
        </p>
      </div>
    );
  }

  const body = (
    <>
      <div className="drawer-head">
        <span className="file-panel-title">
          <Map size={14} /> {t("流程拓扑图")}
        </span>
        <span className={`wf-status st-${focusedRun.status}`}>
          {t(RUN_STATUS_LABEL[focusedRun.status] ?? focusedRun.status)}
        </span>
        {focusedRun.workflowName && (
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            data-testid="wf-panel-open-design"
            title={t("在工作室设计页打开此工作流")}
            aria-label={t("设计")}
            onClick={() =>
              openWorkflowDesigner({
                name: focusedRun.workflowName,
                stepId: selectedStepId,
                layer: "cdm",
              })
            }
          >
            <PenLine size={13} />
          </button>
        )}
        {!embedded && (
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            data-testid="wf-topology-close"
            title={t("隐藏拓扑图")}
            aria-label={t("关闭")}
            onClick={() => toggleWorkflowTopology()}
          >
            <X size={13} />
          </button>
        )}
      </div>
      <div className="wf-global-bird-body">
        <div className="wf-global-bird-name" title={focusedRun.runId}>
          {focusedRun.workflowName ?? focusedRun.runId}
        </div>
        {runs.length > 1 && (
          <div className="wf-global-bird-runs" role="tablist" aria-label={t("运行")}>
            {runs.map((r) => (
              <button
                key={r.runId}
                type="button"
                className={`btn btn-ghost wf-global-bird-run${r.runId === focusedRun.runId ? " is-on" : ""}`}
                onClick={() =>
                  focusWorkflowRun({
                    sessionId: activeSessionId,
                    runId: r.runId,
                    stepId: null,
                    follow: "auto",
                  })
                }
              >
                {r.workflowName ?? r.runId.slice(0, 8)}
              </button>
            ))}
          </div>
        )}
        <WorkflowBirdseye
          run={focusedRun}
          selectedStepId={selectedStepId}
          onSelectStep={(stepId) => {
            const unpin = stepId === selectedStepId && focus?.follow === "pinned";
            focusWorkflowRun({
              sessionId: activeSessionId,
              runId: focusedRun.runId,
              stepId: unpin ? null : stepId,
              follow: unpin ? "auto" : "pinned",
            });
          }}
        />
      </div>
    </>
  );

  if (embedded) {
    return (
      <div className="workflow-panel wf-run-studio" data-testid="wf-run-studio" aria-label={t("流程拓扑图")}>
        {body}
      </div>
    );
  }

  return (
    <aside
      className="workflow-panel wf-global-bird"
      style={{ width: panelWidth }}
      aria-label={t("流程拓扑图")}
      data-testid="wf-topology-dock"
    >
      <PanelResizer
        width={panelWidth}
        setWidth={setPanelWidth}
        side="right"
        min={280}
        max={720}
        defaultWidth={380}
        label={`Resize ${t("流程拓扑图")}`}
      />
      {body}
    </aside>
  );
}
