import type { ReactNode } from "react";
import { BookMarked, FilePen, GitBranch, ListTodo, Plug, ShieldCheck, Sparkles, Terminal } from "lucide-react";
import type { WorkflowStepStatus } from "../../shared/protocol";
import { buildGraphNodeCopy, type GraphNodeCopyInput, type GraphStepType } from "../../shared/workflow-graph-node";

const TYPE_ICON: Record<GraphStepType | "other", typeof Sparkles> = {
  llm: Sparkles,
  doc_edit: FilePen,
  task: ListTodo,
  script: Terminal,
  approval: ShieldCheck,
  sub_workflow: GitBranch,
  use: Plug,
  knowledge: BookMarked,
  other: ListTodo,
};

export interface WorkflowGraphNodeChromeProps extends GraphNodeCopyInput {
  x: number;
  y: number;
  width: number;
  height: number;
  selected?: boolean;
  error?: boolean;
  status?: WorkflowStepStatus;
  /** 额外 class（如 on-path / is-focus） */
  className?: string;
  testId?: string;
  onClick?: () => void;
  children?: ReactNode;
  /** 设计画布连线柄等叠加层 */
  overlays?: ReactNode;
}

/** SVG 节点外壳：类型色条 + 图标 + 标题/副标题/provider 徽章。 */
export function WorkflowGraphNodeChrome(props: WorkflowGraphNodeChromeProps) {
  const copy = buildGraphNodeCopy(props);
  const Icon = TYPE_ICON[copy.meta.type];
  const statusClass = props.status ? `s-${props.status}` : "";
  const selected = !!props.selected;
  const classes = [
    "wf-graph-node",
    copy.meta.className,
    statusClass,
    selected ? "is-selected" : "",
    props.error ? "is-error" : "",
    props.className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  const hitClasses = ["wf-graph-node-hit", selected ? "is-selected" : ""].filter(Boolean).join(" ");

  const padX = 8;
  const iconBox = 16;
  const textX = padX + 6 + iconBox + 6;
  const lines = 1 + (copy.subtitle ? 1 : 0) + (copy.provider ? 1 : 0);
  const titleY = lines === 1 ? props.height / 2 + 4 : 15;
  const subY = copy.provider ? 29 : 33;
  const provY = 43;
  const iconY = lines === 1 ? (props.height - iconBox) / 2 : 11;

  return (
    <g
      transform={`translate(${props.x},${props.y})`}
      className={hitClasses}
      data-testid={props.testId}
      data-selected={selected ? "true" : undefined}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick?.();
      }}
      role={props.onClick ? "button" : undefined}
      tabIndex={props.onClick ? 0 : undefined}
      onKeyDown={
        props.onClick
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                props.onClick?.();
              }
            }
          : undefined
      }
      style={{ cursor: props.onClick ? "pointer" : undefined }}
    >
      <title>{copy.tip}</title>
      {selected && (
        <rect
          className="wf-graph-node-select-aura"
          x={-4}
          y={-4}
          width={props.width + 8}
          height={props.height + 8}
          rx={11}
          data-testid={props.testId ? `${props.testId}-select-aura` : undefined}
        />
      )}
      {(props.status === "running" || props.status === "queued") && (
        <rect
          className={`wf-graph-node-aura s-${props.status}`}
          x={-2.5}
          y={-2.5}
          width={props.width + 5}
          height={props.height + 5}
          rx={10}
        />
      )}
      <rect width={props.width} height={props.height} rx={8} className={classes} />
      <rect
        className={`wf-graph-node-stripe ${copy.meta.className}`}
        x={0}
        y={0}
        width={4}
        height={props.height}
        rx={2}
      />
      {props.status === "succeeded" && (
        <circle className="wf-graph-node-ok-pip" cx={props.width - 8} cy={8} r={3.6} />
      )}
      <foreignObject
        x={padX + 4}
        y={iconY}
        width={iconBox}
        height={iconBox}
        style={{ pointerEvents: "none", overflow: "visible" }}
      >
        <div className={`wf-graph-node-icon ${copy.meta.className}`}>
          <Icon size={13} strokeWidth={2} aria-hidden />
        </div>
      </foreignObject>
      <text x={textX} y={titleY} className="wf-graph-node-title">
        {copy.title}
      </text>
      {copy.subtitle ? (
        <text x={textX} y={subY} className="wf-graph-node-sub">
          {copy.subtitle}
        </text>
      ) : null}
      {copy.provider ? (
        <g transform={`translate(${textX}, ${provY - 9})`}>
          <rect
            className="wf-graph-node-prov-bg"
            x={-3}
            y={0}
            rx={3}
            width={Math.min(props.width - textX - 6, copy.provider.length * 6.2 + 8)}
            height={12}
          />
          <text x={1} y={9} className="wf-graph-node-prov">
            {copy.provider}
          </text>
        </g>
      ) : null}
      {props.overlays}
      {props.children}
    </g>
  );
}
