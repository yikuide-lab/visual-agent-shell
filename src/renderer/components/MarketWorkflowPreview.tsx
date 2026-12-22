import { useMemo, useState } from "react";
import * as YAML from "yaml";
import { extractConceptualSteps, type ConceptualStep } from "../../shared/workflow-cdm";
import { edgeAnchors, layoutBirdseyeGraph } from "../../shared/workflow-birdseye-layout";
import { useTranslation } from "../i18n";
import { WorkflowGraphNodeChrome } from "./WorkflowGraphNodeChrome";

const PREVIEW_KEYS = [
  "id",
  "type",
  "deps",
  "role",
  "capability",
  "model",
  "prompt",
  "run",
  "question",
  "options",
  "pass",
  "ref",
] as const;

function stepFields(step: ConceptualStep): Array<{ key: string; value: string }> {
  const raw = step as unknown as Record<string, unknown>;
  const out: Array<{ key: string; value: string }> = [];
  for (const key of PREVIEW_KEYS) {
    const v = raw[key];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v === "string") out.push({ key, value: v.length > 320 ? `${v.slice(0, 320)}…` : v });
    else if (Array.isArray(v)) out.push({ key, value: v.map(String).join(", ") });
    else out.push({ key, value: JSON.stringify(v) });
  }
  return out;
}

/** 市场详情只读 DAG：YAML → 概念步骤 → 鸟瞰横向排布；可点节点看属性。 */
export function MarketWorkflowPreview({
  yamlText,
  height = 280,
}: {
  yamlText: string;
  height?: number;
}) {
  const t = useTranslation();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const steps = useMemo(() => {
    try {
      return extractConceptualSteps(YAML.parse(yamlText));
    } catch {
      return [] as ConceptualStep[];
    }
  }, [yamlText]);

  const layout = useMemo(
    () => layoutBirdseyeGraph(steps, "horizontal", { width: 720, height }),
    [steps, height],
  );

  const selected = useMemo(
    () => (selectedId ? steps.find((s) => s.id === selectedId) ?? null : null),
    [steps, selectedId],
  );

  if (!layout || steps.length === 0) {
    return (
      <div className="market-wf-preview empty" role="status">
        {t("无法解析为工作流图")}
      </div>
    );
  }

  const svgH = Math.min(height, Math.max(160, layout.h + 16));

  return (
    <div className="market-wf-preview" data-testid="market-workflow-preview">
      <div className="market-wf-preview-canvas" style={{ height: svgH }}>
        <svg
          className="market-wf-preview-svg"
          width="100%"
          height={svgH}
          viewBox={`0 0 ${layout.w} ${layout.h}`}
          role="img"
          aria-label={t("工作流拓扑图")}
          preserveAspectRatio="xMidYMid meet"
        >
          {layout.visibleSteps.flatMap((s) =>
            (s.deps ?? [])
              .filter((d) => layout.positions.has(d) && layout.positions.has(s.id))
              .map((d) => {
                const a = layout.positions.get(d)!;
                const b = layout.positions.get(s.id)!;
                const pts = edgeAnchors(layout.flow, a, b, layout.NODE_W, layout.NODE_H);
                return <line key={`${d}->${s.id}`} {...pts} className="market-wf-preview-edge" />;
              }),
          )}
          {layout.visibleSteps.map((s) => {
            const p = layout.positions.get(s.id)!;
            return (
              <WorkflowGraphNodeChrome
                key={s.id}
                x={p.x}
                y={p.y}
                width={layout.NODE_W}
                height={layout.NODE_H}
                id={s.id}
                type={s.type}
                role={s.role}
                capability={s.capability}
                model={s.model}
                selected={selectedId === s.id}
                testId={`market-wf-node-${s.id}`}
                onClick={() => setSelectedId((cur) => (cur === s.id ? null : s.id))}
              />
            );
          })}
        </svg>
      </div>
      {selected ? (
        <aside className="market-wf-preview-props" data-testid="market-workflow-preview-props">
          <div className="market-wf-preview-props-head">
            <strong>{selected.id}</strong>
            <span className="badge badge-soft">{selected.type}</span>
          </div>
          <dl>
            {stepFields(selected).map(({ key, value }) => (
              <div key={key} className="market-wf-preview-prop">
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </aside>
      ) : (
        <p className="muted market-wf-preview-hint">{t("点击节点查看属性")}</p>
      )}
    </div>
  );
}
