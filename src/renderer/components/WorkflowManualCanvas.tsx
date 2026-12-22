import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  FilePen,
  GitBranch,
  ListTodo,
  Plug,
  BookMarked,
  ShieldCheck,
  Sparkles,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import type { ConceptualStep } from "../../shared/workflow-cdm";
import { layerOf, physicalRouteForStep, stepHasPhysicalOverrides } from "../../shared/workflow-cdm";
import {
  CANVAS_DND_TYPE,
  PALETTE_STEP_TYPES,
  PALETTE_TYPE_LABEL,
  hitTestNode,
  isPaletteStepType,
  type PaletteStepType,
} from "../../shared/workflow-canvas";
import { edgeKey } from "../../shared/workflow-canvas";
import type { WorkflowSettings } from "../../shared/workflow-settings";
import {
  CAPABILITY_TOOL_DND_TYPE,
  type CapabilityToolCatalogSnapshot,
  type CapabilityToolEntry,
} from "../../shared/capability-tool-catalog";
import type { DropCompatLevel } from "../../shared/workflow-tool-compat";
import { useTranslation } from "../i18n";
import { CapabilityToolPalette } from "./CapabilityToolPalette";
import { GraphZoomControls, useWheelZoom } from "./GraphZoom";
import { WorkflowGraphNodeChrome } from "./WorkflowGraphNodeChrome";

type LayerView = "cdm" | "pdm";

const PALETTE_ICONS: Record<PaletteStepType, LucideIcon> = {
  script: Terminal,
  task: ListTodo,
  agent: Bot,
  llm: Sparkles,
  doc_edit: FilePen,
  approval: ShieldCheck,
  sub_workflow: GitBranch,
  use: Plug,
  knowledge: BookMarked,
};

export function WorkflowManualCanvas({
  steps,
  view,
  settings,
  availableRouteValues,
  selectedId,
  onSelect,
  readOnly,
  stepErrorIds,
  edgeErrorKeys,
  onAddType,
  onConnect,
  onDisconnect,
  paletteCollapsed = false,
  onPaletteCollapsedChange,
  /** 属性面板遮挡边距（像素），选中时滚入可视区避开覆盖 */
  inspectorPad = { left: 0, right: 0 } as { left: number; right: number },
  /** 选中节点水平偏向（供浮动属性面板自动避让） */
  onSelectionBias,
  toolCatalog = null,
  toolCatalogLoading = false,
  toolDomains,
  workflowDomain,
  onRefreshTools,
  onAddTool,
  resolveDropLevel,
  suppressedDropCount = 0,
  onResetDropSuppressions,
}: {
  steps: ConceptualStep[];
  view: LayerView;
  settings: WorkflowSettings;
  /** 本机当前可用 provider/model；传入后运行视图跳过已下线路由 */
  availableRouteValues?: ReadonlySet<string> | readonly string[] | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  readOnly?: boolean;
  stepErrorIds?: readonly string[];
  edgeErrorKeys?: readonly string[];
  onAddType: (type: PaletteStepType) => void;
  onConnect: (sourceId: string, targetId: string) => boolean;
  onDisconnect: (sourceId: string, targetId: string) => void;
  paletteCollapsed?: boolean;
  onPaletteCollapsedChange?: (collapsed: boolean) => void;
  inspectorPad?: { left: number; right: number };
  onSelectionBias?: (bias: "left" | "right" | null) => void;
  /** 能力工具目录（模型 / MCP / 技能 / 工具 / 通知） */
  toolCatalog?: CapabilityToolCatalogSnapshot | null;
  toolCatalogLoading?: boolean;
  toolDomains?: readonly { id: string; title: string }[];
  workflowDomain?: string;
  onRefreshTools?: () => void;
  onAddTool?: (entry: CapabilityToolEntry, targetStepId?: string) => void;
  /** 拖拽悬停判定：返回 ok/warn/blocked 用于节点三色高亮。 */
  resolveDropLevel?: (entry: CapabilityToolEntry, targetStepId?: string) => DropCompatLevel;
  /** 「同种情况不再提示」已隐藏的条数；>0 时显示恢复入口 */
  suppressedDropCount?: number;
  onResetDropSuppressions?: () => void;
}) {
  const t = useTranslation();
  const tr = useTranslation();
  const typeLabel = useCallback((type: string) => {
    if (isPaletteStepType(type)) return tr(PALETTE_TYPE_LABEL[type]);
    return type;
  }, [tr]);

  const errorSteps = useMemo(() => new Set(stepErrorIds ?? []), [stepErrorIds]);
  const errorEdges = useMemo(() => new Set(edgeErrorKeys ?? []), [edgeErrorKeys]);
  const [linkSource, setLinkSource] = useState<string | null>(null);
  const [localPaletteCollapsed, setLocalPaletteCollapsed] = useState(false);
  const [paletteTab, setPaletteTab] = useState<"nodes" | "tools">("nodes");
  const [dragTool, setDragTool] = useState<CapabilityToolEntry | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dropLevel, setDropLevel] = useState<DropCompatLevel | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const paletteFolded = onPaletteCollapsedChange ? paletteCollapsed : localPaletteCollapsed;
  const setPaletteFolded = (next: boolean) => {
    if (onPaletteCollapsedChange) onPaletteCollapsedChange(next);
    else setLocalPaletteCollapsed(next);
  };

  const sizes = useMemo(() => {
    if (steps.length === 0) return null;
    const layers = layerOf(steps);
    const cols = new Map<number, ConceptualStep[]>();
    for (const s of steps) {
      const d = layers.get(s.id) ?? 0;
      (cols.get(d) ?? cols.set(d, []).get(d)!).push(s);
    }
    const maxCol = Math.max(...cols.keys());
    const maxRows = Math.max(...[...cols.values()].map((c) => c.length));
    const NODE_W = 188;
    const NODE_H = 64;
    const GAP_X = 48;
    const GAP_Y = 26;
    const w = (maxCol + 1) * (NODE_W + GAP_X) + GAP_X;
    const h = maxRows * (NODE_H + GAP_Y) + GAP_Y;
    const positions = new Map<string, { x: number; y: number }>();
    for (const [col, list] of cols) {
      list.forEach((s, i) => {
        positions.set(s.id, { x: GAP_X + col * (NODE_W + GAP_X), y: GAP_Y + i * (NODE_H + GAP_Y) });
      });
    }
    return { w, h, positions, NODE_W, NODE_H };
  }, [steps]);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasZoom = useWheelZoom(stageRef, sizes ? { w: sizes.w, h: sizes.h } : null, {
    min: 0.3,
    max: 2.5,
  });
  const ensureVisible = canvasZoom.ensureVisible;

  // 选中节点时：滚入可视区（避开右侧属性面板），并上报水平偏向供浮动面板避让
  useEffect(() => {
    if (!selectedId || !sizes) {
      onSelectionBias?.(null);
      return;
    }
    const pos = sizes.positions.get(selectedId);
    if (!pos) {
      onSelectionBias?.(null);
      return;
    }
    const bias: "left" | "right" = pos.x + sizes.NODE_W / 2 < sizes.w / 2 ? "left" : "right";
    onSelectionBias?.(bias);
    const padLeft = Math.max(24, inspectorPad.left);
    const padRight = Math.max(24, inspectorPad.right);
    const run = () =>
      ensureVisible(
        { x: pos.x, y: pos.y, w: sizes.NODE_W, h: sizes.NODE_H },
        { pad: 28, padLeft, padRight },
      );
    requestAnimationFrame(() => requestAnimationFrame(run));
  }, [selectedId, sizes, inspectorPad.left, inspectorPad.right, ensureVisible, onSelectionBias]);

  const finishLink = useCallback(
    (targetId: string) => {
      if (!linkSource || readOnly) {
        setLinkSource(null);
        return;
      }
      onConnect(linkSource, targetId);
      setLinkSource(null);
    },
    [linkSource, onConnect, readOnly],
  );

  const contentPoint = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const svg = svgRef.current;
      if (!svg) return null;
      const rect = svg.getBoundingClientRect();
      const zoom = canvasZoom.zoom || 1;
      return { x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom };
    },
    [canvasZoom.zoom],
  );

  const targetAt = useCallback(
    (clientX: number, clientY: number): string | null => {
      if (!sizes) return null;
      const point = contentPoint(clientX, clientY);
      if (!point) return null;
      return hitTestNode(sizes.positions, sizes.NODE_W, sizes.NODE_H, point);
    },
    [sizes, contentPoint],
  );

  const onDrop = (event: DragEvent) => {
    if (readOnly) return;
    event.preventDefault();
    setDropTargetId(null);
    setDropLevel(null);
    const toolRaw = event.dataTransfer.getData(CAPABILITY_TOOL_DND_TYPE);
    if (toolRaw) {
      try {
        const payload = JSON.parse(toolRaw) as CapabilityToolEntry;
        if (payload && typeof payload.id === "string") {
          onAddTool?.(payload, targetAt(event.clientX, event.clientY) ?? undefined);
        }
      } catch {
        /* 非法载荷：忽略，不写状态 */
      }
      setDragTool(null);
      return;
    }
    const type = event.dataTransfer.getData(CANVAS_DND_TYPE);
    if (isPaletteStepType(type)) onAddType(type);
  };

  return (
    <div className={`wf-canvas-shell${readOnly ? " is-readonly" : ""}${paletteFolded ? " palette-collapsed" : ""}`}>
      {!readOnly && (
        <aside className={`wf-canvas-palette${paletteFolded ? " is-collapsed" : ""}${paletteTab === "tools" && !paletteFolded ? " is-tools" : ""}`} aria-label={t("节点调色板")}>
          <div className="wf-canvas-palette-head">
            {!paletteFolded && <h4>{paletteTab === "nodes" ? t("节点") : t("能力工具")}</h4>}
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={paletteFolded ? t("展开节点栏") : t("向左卷起节点栏")}
              aria-label={paletteFolded ? t("展开节点栏") : t("向左卷起节点栏")}
              aria-expanded={!paletteFolded}
              data-testid="wf-palette-toggle"
              onClick={() => setPaletteFolded(!paletteFolded)}
            >
              {paletteFolded ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
            </button>
          </div>
          {!paletteFolded && (
            <div className="wf-canvas-palette-tabs" role="tablist" aria-label={t("节点调色板")}>
              <button
                type="button"
                role="tab"
                aria-selected={paletteTab === "nodes"}
                className={`wf-canvas-palette-tab${paletteTab === "nodes" ? " active" : ""}`}
                data-testid="wf-palette-tab-nodes"
                onClick={() => setPaletteTab("nodes")}
              >
                {t("节点")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={paletteTab === "tools"}
                className={`wf-canvas-palette-tab${paletteTab === "tools" ? " active" : ""}`}
                data-testid="wf-palette-tab-tools"
                onClick={() => setPaletteTab("tools")}
              >
                {t("能力工具")}
              </button>
            </div>
          )}
          {paletteFolded ? (
            <div className="wf-canvas-palette-list">
              {PALETTE_STEP_TYPES.map((type) => {
                const Icon = PALETTE_ICONS[type];
                return (
                  <button
                    key={type}
                    type="button"
                    className={`wf-canvas-palette-item type-${type}`}
                    data-testid={`wf-add-step-${type}`}
                    title={`${typeLabel(type)}（${type}）`}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData(CANVAS_DND_TYPE, type);
                      event.dataTransfer.effectAllowed = "copy";
                    }}
                  >
                    <span className="wf-canvas-palette-icon" aria-hidden>
                      <Icon size={14} />
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {!paletteFolded && paletteTab === "nodes" ? (
            <>
              <p className="wf-canvas-palette-hint">{tr("拖到画布添加；从右柄拖到左柄连依赖。")}</p>
              <div className="wf-canvas-palette-list">
                {PALETTE_STEP_TYPES.map((type) => {
                  const Icon = PALETTE_ICONS[type];
                  const label = typeLabel(type);
                  return (
                    <button
                      key={type}
                      type="button"
                      className={`wf-canvas-palette-item type-${type}`}
                      data-testid={`wf-add-step-${type}`}
                      title={`${label}（${type}）— ${tr("拖到画布添加；从右柄拖到左柄连依赖。")}`}
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.setData(CANVAS_DND_TYPE, type);
                        event.dataTransfer.effectAllowed = "copy";
                      }}
                    >
                      <span className="wf-canvas-palette-icon" aria-hidden>
                        <Icon size={14} />
                      </span>
                      {!paletteFolded && (
                        <span className="wf-canvas-palette-meta">
                          <span className="wf-canvas-palette-type">{type}</span>
                          <span>{label}</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
          {!paletteFolded && paletteTab === "tools" ? (
            <CapabilityToolPalette
              catalog={toolCatalog}
              loading={toolCatalogLoading}
              domains={toolDomains}
              workflowDomain={workflowDomain}
              onRefresh={onRefreshTools}
              onDragStart={setDragTool}
              onDragEnd={() => setDragTool(null)}
              onAdd={onAddTool}
            />
          ) : null}
          {!paletteFolded && dragTool ? (
            <p className="wf-canvas-palette-hint" role="status" data-testid="wf-tool-drag-hint">
              {t("拖到画布空白处新建节点，或拖到 LLM 节点上适配")}
            </p>
          ) : null}
          {!paletteFolded && paletteTab === "tools" && suppressedDropCount > 0 ? (
            <button
              type="button"
              className="wf-tool-chip wf-tool-suppressed"
              data-testid="wf-drop-suppression-reset"
              onClick={() => onResetDropSuppressions?.()}
            >
              {t("已隐藏的适配提示")} ({suppressedDropCount}) · {t("恢复")}
            </button>
          ) : null}
        </aside>
      )}
      <div
        className="wf-canvas-stage"
        ref={stageRef}
        data-testid="wf-canvas-stage"
        onDragOver={(event) => {
          if (readOnly) return;
          event.preventDefault();
          const types = event.dataTransfer?.types;
          const isTool = types ? Array.from(types).includes(CAPABILITY_TOOL_DND_TYPE) : false;
          if (!isTool) {
            event.dataTransfer.dropEffect = "copy";
            return;
          }
          const target = targetAt(event.clientX, event.clientY);
          setDropTargetId(target);
          const level = target && dragTool ? resolveDropLevel?.(dragTool, target) ?? null : null;
          setDropLevel(level);
          event.dataTransfer.dropEffect = target ? "link" : "copy";
        }}
        onDragLeave={() => {
          setDropTargetId(null);
          setDropLevel(null);
        }}
        onDrop={onDrop}
      >
        {!sizes ? (
          <div className="cockpit-empty">{tr("暂无步骤 — 从左侧拖入节点，或用上方「辅助设计」生成")}</div>
        ) : (
          <svg
            className="wf-dag"
            ref={svgRef}
            width={sizes.w * canvasZoom.zoom}
            height={sizes.h * canvasZoom.zoom}
            viewBox={`0 0 ${sizes.w} ${sizes.h}`}
            role="img"
            aria-label={view === "cdm" ? t("概念 DAG") : t("物理 DAG")}
            onClick={() => {
              if (!linkSource) onSelect(null);
              setLinkSource(null);
            }}
          >
            <defs>
              <marker
                id="wf-edge-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="color-mix(in srgb, var(--text-1) 55%, var(--border))" />
              </marker>
              <marker
                id="wf-edge-arrow-err"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--red)" />
              </marker>
            </defs>
            {steps.flatMap((s) =>
              s.deps.map((p) => {
                const from = sizes.positions.get(p);
                const to = sizes.positions.get(s.id);
                if (!from || !to) return null;
                const key = edgeKey(p, s.id);
                const bad = errorEdges.has(key);
                // 终点略缩进，避免箭头被节点遮住
                const x1 = from.x + sizes.NODE_W;
                const y1 = from.y + sizes.NODE_H / 2;
                const x2 = to.x;
                const y2 = to.y + sizes.NODE_H / 2;
                return (
                  <line
                    key={key}
                    className={`wf-dag-edge${bad ? " is-error" : ""}`}
                    data-graph-no-pan
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    markerEnd={bad ? "url(#wf-edge-arrow-err)" : "url(#wf-edge-arrow)"}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (readOnly) return;
                      onDisconnect(p, s.id);
                    }}
                  />
                );
              }),
            )}
            {steps.map((s) => {
              const pos = sizes.positions.get(s.id)!;
              const active = selectedId === s.id;
              const bad = errorSteps.has(s.id);
              // 概念图不展示 YAML 物理 model；运行视图按本机绑定解析（绑定优先于钉死）
              const route =
                view === "pdm"
                  ? physicalRouteForStep(s, settings, "standard", availableRouteValues)
                  : undefined;
              const llmLike = s.type === "llm" || s.type === "task";
              const capabilityLabel =
                view === "pdm" && llmLike && !route
                  ? t("未绑定")
                  : view === "cdm"
                    ? s.capability ?? s.role
                    : s.capability;
              const onHandleDown = (event: ReactPointerEvent, kind: "out" | "in") => {
                event.stopPropagation();
                if (readOnly) return;
                if (kind === "out") {
                  setLinkSource(s.id);
                  onSelect(s.id);
                  return;
                }
                if (linkSource) finishLink(s.id);
              };
              return (
                <WorkflowGraphNodeChrome
                  key={s.id}
                  x={pos.x}
                  y={pos.y}
                  width={sizes.NODE_W}
                  height={sizes.NODE_H}
                  id={s.id}
                  type={s.type}
                  role={s.role}
                  capability={capabilityLabel}
                  modelRoute={route}
                  kernel={s.kernel}
                  resource={s.resource}
                  query={s.query}
                  selected={active}
                  error={bad}
                  className={`wf-dag-node${bad ? " is-error" : ""}${
                    dropTargetId === s.id
                      ? dropLevel
                        ? ` is-drop-${dropLevel}`
                        : " is-drop-target"
                      : ""
                  }`}
                  testId={`wf-dag-node-${s.id}`}
                  onClick={() => {
                    if (linkSource) {
                      finishLink(s.id);
                      return;
                    }
                    onSelect(s.id);
                  }}
                  overlays={
                    <>
                      <circle
                        className="wf-dag-handle in"
                        data-graph-no-pan
                        cx={0}
                        cy={sizes.NODE_H / 2}
                        r={5}
                        fill={linkSource ? "var(--accent)" : "var(--bg-0, var(--bg-1))"}
                        stroke="var(--border)"
                        onClick={(event) => {
                          event.stopPropagation();
                          onHandleDown(event as unknown as ReactPointerEvent, "in");
                        }}
                      />
                      <circle
                        className="wf-dag-handle out"
                        data-graph-no-pan
                        cx={sizes.NODE_W}
                        cy={sizes.NODE_H / 2}
                        r={5}
                        fill={linkSource === s.id ? "var(--accent)" : "var(--bg-0, var(--bg-1))"}
                        stroke="var(--border)"
                        onClick={(event) => {
                          event.stopPropagation();
                          onHandleDown(event as unknown as ReactPointerEvent, "out");
                        }}
                      />
                      {view === "pdm" && stepHasPhysicalOverrides(s) && (
                        <text
                          x={sizes.NODE_W - 8}
                          y={12}
                          fontSize={9}
                          textAnchor="end"
                          fill="var(--accent)"
                          data-testid={`wf-pwf-node-override-${s.id}`}
                        >
                          {t("覆")}
                        </text>
                      )}
                    </>
                  }
                />
              );
            })}
          </svg>
        )}
        {linkSource && !readOnly && (
          <div className="wf-canvas-link-hint" role="status">
            
            {t("从")} {linkSource}  {t("连出：点目标节点左柄完成，点空白取消")}
          </div>
        )}
      </div>
      {sizes && (
        <GraphZoomControls
          zoom={canvasZoom.zoom}
          zoomIn={canvasZoom.zoomIn}
          zoomOut={canvasZoom.zoomOut}
          reset={canvasZoom.reset}
          fit={canvasZoom.fit}
          storageKey="vas.wf-design-zoom-controls.pos"
        />
      )}
    </div>
  );
}
