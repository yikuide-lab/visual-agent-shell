import { useEffect, useMemo, useRef, useState } from "react";
import type { ConceptualStep } from "../../shared/workflow-cdm";
import {
  edgeAnchors,
  layoutBirdseyeGraph,
  readStoredBirdseyeLayoutMode,
  resolveBirdseyeFlow,
  scrollViewportToNode,
  writeStoredBirdseyeLayoutMode,
  type BirdseyeLayoutMode,
  type BirdseyeViewport,
} from "../../shared/workflow-birdseye-layout";
import {
  focusNeighborhood,
  navVisibleIds,
  relatedWorkflowDesignTargets,
  type NavMode,
} from "../../shared/workflow-nav";
import type { WorkflowStepStatus } from "../../shared/protocol";
import {
  DYNAMIC_MODE_LABEL_KEYS,
  type WorkflowDynamicMode,
} from "../../shared/workflow-supervisor-config";
import { useStore, type WorkflowRunView, type WorkflowStepView } from "../store";
import { useTranslation } from "../i18n";
import { GraphZoomControls, useWheelZoom } from "./GraphZoom";
import { WorkflowGraphNodeChrome } from "./WorkflowGraphNodeChrome";
import { WorkflowPatchDiffChips, WorkflowPatchLogList } from "./WorkflowPatchDiffView";

function DynamicModeChip({ mode }: { mode?: WorkflowDynamicMode }) {
  const t = useTranslation();
  if (mode !== "conventional" && mode !== "seedless") return null;
  return (
    <span
      className={`wf-birdseye-mode-chip${mode === "seedless" ? " is-seedless" : ""}`}
      data-testid="wf-birdseye-dynamic-mode"
      data-mode={mode}
      title={t("模式在设计保存与 Run 启动时快照写入；运行中修改不会影响当前 Run，需重启或续跑后生效。")}
    >
      {t(DYNAMIC_MODE_LABEL_KEYS[mode])}
    </span>
  );
}

function stepsFromRun(run: WorkflowRunView): ConceptualStep[] {
  return run.order
    .map((id) => {
      const st = run.steps[id];
      if (!st) return null;
      return {
        id,
        type: st.stepType ?? "task",
        deps: st.deps ?? [],
        ...(st.role ? { role: st.role } : {}),
        ...(st.capability ? { capability: st.capability } : {}),
        ...(st.model ? { model: st.model } : st.modelRoute ? { model: st.modelRoute } : {}),
      } satisfies ConceptualStep;
    })
    .filter((s): s is ConceptualStep => !!s);
}

function stepMeta(run: WorkflowRunView, id: string): WorkflowStepView | undefined {
  return run.steps[id];
}

function statusesFromRun(run: WorkflowRunView): Record<string, WorkflowStepStatus | undefined> {
  const out: Record<string, WorkflowStepStatus | undefined> = {};
  for (const id of run.order) {
    out[id] = run.steps[id]?.status;
  }
  return out;
}

/**
 * 运行态拓扑：全景 / 焦点导航。
 * 布局可自动（竖长栏走纵向）或手工锁定横向/纵向，点击节点跳到执行解释。
 */
export function WorkflowBirdseye({
  run,
  selectedStepId,
  onSelectStep,
}: {
  run: WorkflowRunView;
  selectedStepId?: string | null;
  onSelectStep?: (stepId: string) => void;
}) {
  const t = useTranslation();
  const openWorkflowDesigner = useStore((s) => s.openWorkflowDesigner);
  const [mode, setMode] = useState<NavMode>("panorama");
  const [pinnedFocus, setPinnedFocus] = useState<string[]>([]);
  const [layoutMode, setLayoutMode] = useState<BirdseyeLayoutMode>(readStoredBirdseyeLayoutMode);
  const [viewport, setViewport] = useState<BirdseyeViewport>({ width: 0, height: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const steps = useMemo(() => stepsFromRun(run), [run]);
  const statuses = useMemo(() => statusesFromRun(run), [run]);
  const nav = useMemo(() => {
    const base = navVisibleIds(mode, steps, statuses);
    if (mode === "focus" && pinnedFocus.length > 0) {
      const nb = focusNeighborhood(steps, pinnedFocus);
      for (const id of base.path) nb.add(id);
      return { visible: nb, focus: pinnedFocus, path: base.path };
    }
    return base;
  }, [mode, steps, statuses, pinnedFocus]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [steps.length]);

  const flow = useMemo(() => resolveBirdseyeFlow(layoutMode, viewport), [layoutMode, viewport]);
  const layout = useMemo(() => {
    const visibleSteps = steps.filter((s) => nav.visible.has(s.id));
    return layoutBirdseyeGraph(visibleSteps, flow, viewport);
  }, [steps, nav.visible, flow, viewport]);

  const viewportRef = useRef<HTMLDivElement>(null);
  const navZoom = useWheelZoom(viewportRef, layout ? { w: layout.w, h: layout.h } : null, {
    min: 0.4,
    max: 2.5,
  });

  const prevFlow = useRef(flow);
  useEffect(() => {
    if (prevFlow.current === flow) return;
    prevFlow.current = flow;
    requestAnimationFrame(() => {
      const el = viewportRef.current;
      if (!el || el.clientWidth < 8 || el.clientHeight < 8) return;
      navZoom.fit();
    });
  }, [flow, navZoom]);

  // 活图生长：节点数变化时重新 fit
  const prevStepCount = useRef(steps.length);
  useEffect(() => {
    if (prevStepCount.current === steps.length) return;
    prevStepCount.current = steps.length;
    if (steps.length === 0) return;
    requestAnimationFrame(() => {
      const el = viewportRef.current;
      if (!el || el.clientWidth < 8 || el.clientHeight < 8) return;
      navZoom.fit();
    });
  }, [steps.length, navZoom]);

  // 仅高亮最近一次 patch（约 2.5s 内）的新增节点。
  // 不用 useMemo+Date.now：那会让高亮在无新 patch 时永不超时（memo 只随 patchLog 变）。
  // 改为 patch 变化时记录、2.5s 定时器到期清空（lastPatch 声明见下方渲染段）。
  const [freshAdds, setFreshAdds] = useState<Set<string>>(() => new Set<string>());

  const lastCentered = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedStepId) {
      lastCentered.current = null;
      return;
    }
    if (!layout) return;
    const pos = layout.positions.get(selectedStepId);
    const el = viewportRef.current;
    if (!pos || !el) return;
    const stamp = `${selectedStepId}@${pos.x},${pos.y},${navZoom.zoom}`;
    if (lastCentered.current === stamp) return;
    lastCentered.current = stamp;
    const next = scrollViewportToNode({
      nodeX: pos.x,
      nodeY: pos.y,
      nodeW: layout.NODE_W,
      nodeH: layout.NODE_H,
      zoom: navZoom.zoom,
      viewportW: el.clientWidth,
      viewportH: el.clientHeight,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      contentW: layout.w * navZoom.zoom,
      contentH: layout.h * navZoom.zoom,
    });
    el.scrollLeft = next.left;
    el.scrollTop = next.top;
  }, [selectedStepId, layout, navZoom.zoom]);

  const pathSet = useMemo(() => new Set(nav.path), [nav.path]);
  const focusSet = useMemo(() => new Set(nav.focus), [nav.focus]);
  const lastPatch = run.patchLog?.[run.patchLog.length - 1];
  useEffect(() => {
    if (!lastPatch?.diff?.add?.length) {
      setFreshAdds(new Set<string>());
      return;
    }
    setFreshAdds(new Set(lastPatch.diff.add));
    const timer = window.setTimeout(() => setFreshAdds(new Set<string>()), 2500);
    return () => window.clearTimeout(timer);
  }, [lastPatch]);
  const designTargets = useMemo(() => relatedWorkflowDesignTargets(run), [run]);

  const handleSelect = (stepId: string) => {
    if (mode === "focus") setPinnedFocus([stepId]);
    onSelectStep?.(stepId);
  };

  const setModeAndStore = (next: BirdseyeLayoutMode) => {
    setLayoutMode(next);
    writeStoredBirdseyeLayoutMode(next);
  };

  if (steps.length === 0) {
    return (
      <div className="wf-birdseye" data-testid={`wf-birdseye-${run.runId}`} data-empty="true">
        <div className="wf-birdseye-empty" data-testid="wf-birdseye-growing">
          <DynamicModeChip mode={run.dynamicMode} />
          <span className="wf-birdseye-empty-title">{t("监督者生长中…")}</span>
          <span>{t("空图等待监督者首包补丁")}</span>
          {lastPatch && (
            <span className="wf-birdseye-patch" title={lastPatch.rationale ?? t("监督者改图")}>
              {t("监督者")}
              {lastPatch.rationale ? `: ${lastPatch.rationale}` : ""}
              <WorkflowPatchDiffChips diff={lastPatch.diff} compact />
            </span>
          )}
        </div>
        {(run.patchLog?.length ?? 0) > 0 && <WorkflowPatchLogList entries={run.patchLog} limit={4} />}
      </div>
    );
  }

  return (
    <div className="wf-birdseye" data-testid={`wf-birdseye-${run.runId}`} data-flow={flow}>
      <div className="wf-birdseye-toolbar">
        <div className="wf-birdseye-toolbar-primary">
          <span className="wf-birdseye-label">{t("拓扑导航")}</span>
          <div className="wf-birdseye-modes" role="group" aria-label={t("导航模式")}>
            <button
              type="button"
              className={`btn btn-ghost wf-birdseye-mode${mode === "panorama" ? " active" : ""}`}
              data-testid="wf-nav-panorama"
              onClick={() => {
                setMode("panorama");
                setPinnedFocus([]);
              }}
            >
              {t("全景")}
            </button>
            <button
              type="button"
              className={`btn btn-ghost wf-birdseye-mode${mode === "focus" ? " active" : ""}`}
              data-testid="wf-nav-focus"
              onClick={() => setMode("focus")}
            >
              {t("当前路径")}
            </button>
          </div>
          <span className="wf-birdseye-sep" aria-hidden />
          <div className="wf-birdseye-modes" role="group" aria-label={t("图布局")}>
            <button
              type="button"
              className={`btn btn-ghost wf-birdseye-mode${layoutMode === "auto" ? " active" : ""}`}
              data-testid="wf-layout-auto"
              onClick={() => setModeAndStore("auto")}
            >
              {t("自动布局")}
            </button>
            <button
              type="button"
              className={`btn btn-ghost wf-birdseye-mode${layoutMode === "vertical" ? " active" : ""}`}
              data-testid="wf-layout-vertical"
              onClick={() => setModeAndStore("vertical")}
            >
              {t("纵向")}
            </button>
            <button
              type="button"
              className={`btn btn-ghost wf-birdseye-mode${layoutMode === "horizontal" ? " active" : ""}`}
              data-testid="wf-layout-horizontal"
              onClick={() => setModeAndStore("horizontal")}
            >
              {t("横向")}
            </button>
          </div>
        </div>
        <div className="wf-birdseye-toolbar-aside">
          <DynamicModeChip mode={run.dynamicMode} />
          {lastPatch && (
            <span className="wf-birdseye-patch" title={lastPatch.rationale ?? t("监督者改图")}>
              {t("监督者")}
              {lastPatch.rationale ? `: ${lastPatch.rationale}` : ""}
              <WorkflowPatchDiffChips diff={lastPatch.diff} compact />
            </span>
          )}
          {designTargets.length > 0 && (
            <div className="wf-birdseye-design" role="group" aria-label={t("相关工作流")}>
              {designTargets.map((target) => (
                <button
                  key={`${target.kind}:${target.name}`}
                  type="button"
                  className="btn btn-ghost wf-birdseye-design-btn"
                  data-testid={target.kind === "root" ? "wf-bird-open-design" : `wf-bird-open-design-sub-${target.name}`}
                  title={
                    target.kind === "root"
                      ? t("在独立设计窗口打开此工作流")
                      : t("在独立设计窗口打开子工作流")
                  }
                  onClick={() =>
                    openWorkflowDesigner({
                      name: target.name,
                      stepId: target.kind === "root" ? selectedStepId ?? null : null,
                      layer: "cdm",
                    })
                  }
                >
                  {target.kind === "root" ? t("设计") : t("子工作流")}
                  {` ${target.name}`}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {(run.patchLog?.length ?? 0) > 0 && <WorkflowPatchLogList entries={run.patchLog} limit={4} />}
      {layout && (
        <div className="wf-birdseye-viewport-wrap" ref={wrapRef}>
          <div className="wf-birdseye-viewport" ref={viewportRef}>
            <svg
              className={`wf-birdseye-svg${selectedStepId ? " has-step-selection" : ""}`}
              width={layout.w * navZoom.zoom}
              height={layout.h * navZoom.zoom}
              viewBox={`0 0 ${layout.w} ${layout.h}`}
              role="img"
              aria-label={t("工作流拓扑图")}
              data-testid="wf-birdseye-svg"
              data-flow={layout.flow}
              data-has-selection={selectedStepId ? "true" : undefined}
            >
            <defs>
              <marker
                id="wf-edge-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path
                  d="M 0 1.5 L 10 5 L 0 8.5 z"
                  fill="color-mix(in srgb, var(--text-1) 55%, var(--border))"
                />
              </marker>
            </defs>
            {layout.visibleSteps.flatMap((s) =>
              (s.deps ?? [])
                .filter((d) => layout.positions.has(d) && layout.positions.has(s.id))
                .map((d) => {
                  const a = layout.positions.get(d)!;
                  const b = layout.positions.get(s.id)!;
                  const onPath = pathSet.has(d) && pathSet.has(s.id);
                  const pts = edgeAnchors(layout.flow, a, b, layout.NODE_W, layout.NODE_H);
                  return (
                    <line
                      key={`${d}->${s.id}`}
                      {...pts}
                      className={`wf-birdseye-edge${onPath ? " on-path" : ""}`}
                      markerEnd="url(#wf-edge-arrow)"
                    />
                  );
                }),
            )}
            {layout.visibleSteps.map((s) => {
              const p = layout.positions.get(s.id)!;
              const st = statuses[s.id] ?? "pending";
              const meta = stepMeta(run, s.id);
              const extra = [
                pathSet.has(s.id) ? "on-path" : "",
                focusSet.has(s.id) ? "is-focus" : "",
                freshAdds.has(s.id) ? "is-fresh" : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <WorkflowGraphNodeChrome
                  key={s.id}
                  x={p.x}
                  y={p.y}
                  width={layout.NODE_W}
                  height={layout.NODE_H}
                  id={s.id}
                  type={s.type}
                  role={meta?.role ?? s.role}
                  capability={meta?.capability ?? s.capability}
                  model={meta?.model ?? s.model}
                  modelRoute={meta?.modelRoute}
                  status={st}
                  selected={selectedStepId === s.id}
                  className={extra}
                  testId={`wf-bird-node-${s.id}`}
                  onClick={onSelectStep ? () => handleSelect(s.id) : undefined}
                />
              );
            })}
          </svg>
          </div>
          <GraphZoomControls
            zoom={navZoom.zoom}
            zoomIn={navZoom.zoomIn}
            zoomOut={navZoom.zoomOut}
            reset={navZoom.reset}
            fit={navZoom.fit}
            storageKey="vas.wf-birdseye-zoom-controls.pos"
          />
        </div>
      )}
      {mode === "focus" && nav.focus.length > 0 && (
        <div className="wf-birdseye-focus-hint">
          {t("焦点")}: {nav.focus.join(", ")}
        </div>
      )}
    </div>
  );
}
