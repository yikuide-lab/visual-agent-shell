import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, MessageSquarePlus, Network, NotebookPen, RefreshCw, X } from "lucide-react";
import { useTranslation } from "../../i18n";
import { ensureKatex, KATEX_PHYSICS_MACROS } from "../../markdown";
import { sanitizeLatex } from "../../../shared/study-attachments";
import {
  STUDY_VISUAL_TARGET_LABEL,
  STUDY_VISUAL_VIEW_LABEL,
  isStudyVisualStale,
  parseVisualSource,
  studyVisualToText,
  viewsForTarget,
  visualLocationLabel,
  visualNodeDepths,
  type StudyVisualResult,
  type StudyVisualTarget,
  type StudyVisualView,
} from "../../../shared/study-visual";

export type StudyVisualJob =
  | { status: "running"; target: StudyVisualTarget; view: StudyVisualView; requestId: string }
  | { status: "failed"; target: StudyVisualTarget; view: StudyVisualView; error: string; fallbackText?: string }
  | { status: "canceled"; target: StudyVisualTarget; view: StudyVisualView };

export type StudyVisualSourceRef = { page: number; blockId?: string; quote?: string };

type Props = {
  target: StudyVisualTarget | null;
  view: StudyVisualView | null;
  result: StudyVisualResult | null;
  job: StudyVisualJob | null;
  /** 当前对象的原文指纹，用于判断缓存是否过期 */
  currentFingerprint?: string;
  onViewChange: (view: StudyVisualView) => void;
  onRegenerate: () => void;
  onCancel: () => void;
  onDocumentVisual: () => void;
  onJump: (ref: StudyVisualSourceRef) => void;
  onHoverSource: (ref: StudyVisualSourceRef | null) => void;
  onSaveToNote: (text: string) => void;
  onAskAssist: (text: string) => void;
  onCopied: () => void;
};

function KatexText({ tex, display = false }: { tex: string; display?: boolean }): React.JSX.Element {
  const [html, setHtml] = useState<string | null>(null);
  const clean = useMemo(() => sanitizeLatex(tex.replace(/^\$+|\$+$/g, "")), [tex]);
  useEffect(() => {
    setHtml(null);
    if (!clean) return;
    let alive = true;
    void ensureKatex()
      .then((katex) => {
        if (!alive) return;
        try {
          setHtml(
            katex.renderToString(clean, {
              displayMode: display,
              throwOnError: true,
              trust: false,
              output: "html",
              macros: { ...KATEX_PHYSICS_MACROS },
            }),
          );
        } catch {
          setHtml(null);
        }
      })
      .catch(() => alive && setHtml(null));
    return () => {
      alive = false;
    };
  }, [clean, display]);
  if (html) return <span className="study-visual-tex" dangerouslySetInnerHTML={{ __html: html }} />;
  return <span className="study-visual-tex">{tex}</span>;
}

type EdgeLine = { key: string; d: string; inferred: boolean; label: string; x: number; y: number };

/** 按节点在页面中的实际位置绘制关系连线，连线沿节点右侧弯曲。 */
function EdgeOverlay({
  containerRef,
  edges,
  revision,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  edges: ReadonlyArray<{ from: string; to: string; label: string; basis: string }>;
  revision: string;
}): React.JSX.Element | null {
  const [lines, setLines] = useState<EdgeLine[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // 父元素的 ref 在布局阶段结束时才挂上，因此放到提交之后的 effect 中测量
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const measure = (): void => {
      const base = root.getBoundingClientRect();
      const pos = new Map<string, { x: number; y: number; right: number }>();
      root.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => {
        const r = el.getBoundingClientRect();
        pos.set(el.dataset.nodeId ?? "", {
          x: r.left - base.left,
          y: r.top - base.top + r.height / 2,
          right: r.right - base.left,
        });
      });
      const next: EdgeLine[] = [];
      edges.forEach((e, i) => {
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        if (!a || !b || e.from === e.to) return;
        const lane = 10 + (i % 4) * 6;
        const x1 = a.right;
        const x2 = b.right;
        const bend = Math.min(base.width - 2, Math.max(x1, x2) + lane);
        next.push({
          key: `${e.from}-${e.to}-${i}`,
          d: `M ${x1} ${a.y} C ${bend} ${a.y}, ${bend} ${b.y}, ${x2 + 3} ${b.y}`,
          inferred: e.basis !== "stated",
          label: e.label,
          x: bend,
          y: (a.y + b.y) / 2,
        });
      });
      // 测量结果未变化时保留原状态，避免每次渲染都触发新的更新
      setLines((prev) =>
        prev.length === next.length &&
        prev.every((p, i) => {
          const n = next[i]!;
          return p.key === n.key && p.d === n.d && p.inferred === n.inferred && p.label === n.label && p.x === n.x && p.y === n.y;
        })
          ? prev
          : next,
      );
      setSize((prev) => (prev.w === base.width && prev.h === base.height ? prev : { w: base.width, h: base.height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => ro.disconnect();
  }, [containerRef, edges, revision]);
  if (lines.length === 0) return null;
  return (
    <svg
      className="study-visual-edge-layer"
      data-testid="study-visual-edge-layer"
      width={size.w}
      height={size.h}
      viewBox={`0 0 ${Math.max(1, size.w)} ${Math.max(1, size.h)}`}
      aria-hidden
    >
      <defs>
        <marker id="study-visual-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 0 0 L 8 4 L 0 8 z" />
        </marker>
      </defs>
      {lines.map((l) => (
        <g key={l.key} className={l.inferred ? "inferred" : ""}>
          <path d={l.d} markerEnd="url(#study-visual-arrow)" />
        </g>
      ))}
    </svg>
  );
}

function looksLikeTex(s: string): boolean {
  return /\\[a-zA-Z]+|[_^]\{?|[=<>]/.test(s);
}

function SourceButton({
  source,
  quote,
  onJump,
  onHoverSource,
}: {
  source?: string;
  quote?: string;
  onJump: Props["onJump"];
  onHoverSource: Props["onHoverSource"];
}): React.JSX.Element | null {
  const ref = parseVisualSource(source);
  if (!ref || !source) return null;
  const payload = { ...ref, ...(quote ? { quote } : {}) };
  return (
    <button
      type="button"
      className="study-visual-source"
      data-testid="study-visual-source"
      onClick={(e) => {
        e.stopPropagation();
        onJump(payload);
      }}
      onMouseEnter={() => onHoverSource(payload)}
      onMouseLeave={() => onHoverSource(null)}
      onFocus={() => onHoverSource(payload)}
      onBlur={() => onHoverSource(null)}
    >
      [{source}]
    </button>
  );
}

export function StudyVisualPanel(props: Props): React.JSX.Element {
  const t = useTranslation();
  const {
    target,
    view,
    result,
    job,
    currentFingerprint,
    onViewChange,
    onRegenerate,
    onCancel,
    onDocumentVisual,
    onJump,
    onHoverSource,
    onSaveToNote,
    onAskAssist,
    onCopied,
  } = props;
  const [showSecondary, setShowSecondary] = useState(false);
  const graphRef = useRef<HTMLDivElement | null>(null);

  const jobMatches = Boolean(job && target && job.target.id === target.id && job.target.docKey === target.docKey && (!view || job.view === view));
  const running = jobMatches && job?.status === "running";
  const stale = result ? isStudyVisualStale(result, currentFingerprint) : false;
  const depths = useMemo(() => (result ? visualNodeDepths(result) : new Map<string, number>()), [result]);
  const hasSecondary = Boolean(result?.nodes.some((n) => n.secondary));
  const visibleNodes = useMemo(
    () => (result ? result.nodes.filter((n) => showSecondary || !n.secondary) : []),
    [result, showSecondary],
  );
  const visibleIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => (result ? result.edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to)) : []),
    [result, visibleIds],
  );
  const labelById = useMemo(() => new Map((result?.nodes ?? []).map((n) => [n.id, n.label])), [result]);
  const groups = useMemo(() => {
    const names: string[] = [];
    for (const n of visibleNodes) if (n.group && !names.includes(n.group)) names.push(n.group);
    return names;
  }, [visibleNodes]);
  const hierarchical = result?.view === "outline" || result?.view === "outline-points";
  const grouped = (result?.view === "contrast" || result?.view === "table-comparison") && groups.length >= 2;

  useEffect(() => {
    setShowSecondary(false);
  }, [result?.target.id, result?.view, result?.createdAt]);

  if (!target) {
    return (
      <div className="study-visual" data-testid="study-visual-panel">
        <p className="muted small" data-testid="study-visual-empty">
          {t("在正文中选择段落、公式或图表后点击「图解」，或使用「全文图解」。")}
        </p>
        <button type="button" className="btn btn-primary btn-sm" data-testid="study-visual-empty-document" onClick={onDocumentVisual}>
          <Network size={13} aria-hidden />
          {t("全文图解")}
        </button>
      </div>
    );
  }

  const activeView = view ?? result?.view ?? viewsForTarget(target.kind)[0]!;
  const where = visualLocationLabel(target.pages);
  const allowedViews = viewsForTarget(target.kind);

  const jumpNode = (source: string | undefined, quote: string | undefined, fallbackPage: number): void => {
    const ref = parseVisualSource(source);
    if (ref) onJump({ ...ref, ...(quote ? { quote } : {}) });
    else if (fallbackPage > 0) onJump({ page: fallbackPage, ...(quote ? { quote } : {}) });
  };
  const hover = (source: string | undefined, quote?: string): void => {
    const ref = parseVisualSource(source);
    onHoverSource(ref ? { ...ref, ...(quote ? { quote } : {}) } : null);
  };

  const renderNode = (n: (typeof visibleNodes)[number], index: number): React.JSX.Element => {
    const inferred = n.basis === "inferred";
    const depth = hierarchical ? depths.get(n.id) ?? 0 : 0;
    const canJump = Boolean(parseVisualSource(n.source)) || target.pages[0] > 0;
    return (
      <li
        key={n.id}
        className="study-visual-node-item"
        data-indent={depth}
        data-depth={depth}
      >
        {index > 0 && !hierarchical && !grouped ? <span className="study-visual-connector" aria-hidden /> : null}
        <div
          className={`study-visual-node${inferred || n.basis === "unmarked" ? " inferred" : ""}${n.secondary ? " secondary" : ""}`}
          data-testid="study-visual-node"
          data-node-id={n.id}
          onMouseEnter={() => hover(n.source, n.sourceQuote)}
          onMouseLeave={() => onHoverSource(null)}
        >
          <button
            type="button"
            className="study-visual-node-main"
            disabled={!canJump}
            title={canJump ? t("跳到原文") : undefined}
            onClick={() => jumpNode(n.source, n.sourceQuote ?? n.label, target.pages[0])}
            onFocus={() => hover(n.source, n.sourceQuote)}
            onBlur={() => onHoverSource(null)}
          >
            <span className="study-visual-node-head">
              {n.group && !grouped ? <span className="study-visual-group-tag">{n.group}</span> : null}
              <strong>{n.label}</strong>
              {inferred ? <span className="study-visual-inferred">{t("推断")}</span> : null}
            {n.basis === "unmarked" ? <span className="study-visual-inferred">{t("未标明")}</span> : null}
            </span>
            {n.detail ? <span className="study-visual-node-detail">{n.detail}</span> : null}
          </button>
          <SourceButton source={n.source} quote={n.sourceQuote} onJump={onJump} onHoverSource={onHoverSource} />
        </div>
      </li>
    );
  };

  const textVersion = result ? studyVisualToText(result) : "";

  return (
    <div className="study-visual" data-testid="study-visual-panel">
      <div className="study-visual-head">
        <span className="study-visual-target" data-testid="study-visual-target">
          <Network size={12} aria-hidden />
          {t(STUDY_VISUAL_TARGET_LABEL[target.kind])}
          {where ? ` · ${where}` : ""}
        </span>
        {target.label && target.kind !== "document" ? (
          <span className="muted small study-visual-target-label" title={target.label}>
            {target.label}
          </span>
        ) : null}
      </div>

      {allowedViews.length > 1 ? (
        <div className="study-visual-views" role="group" aria-label={t("图型")}>
          {allowedViews.map((v) => (
            <button
              key={v}
              type="button"
              className={`btn btn-ghost btn-sm${v === activeView ? " active" : ""}`}
              aria-pressed={v === activeView}
              data-testid={`study-visual-view-${v}`}
              disabled={running}
              onClick={() => onViewChange(v)}
            >
              {t(STUDY_VISUAL_VIEW_LABEL[v])}
            </button>
          ))}
        </div>
      ) : (
        <span className="muted small">{t(STUDY_VISUAL_VIEW_LABEL[activeView])}</span>
      )}

      {running ? (
        <div className="study-visual-status" data-testid="study-visual-running" role="status" aria-live="polite">
          <span className="small">{t("正在生成图解…")}</span>
          <button type="button" className="btn btn-ghost btn-sm" data-testid="study-visual-cancel" onClick={onCancel}>
            <X size={12} aria-hidden />
            {t("取消")}
          </button>
        </div>
      ) : null}

      {jobMatches && job?.status === "failed" && !running ? (
        <div className="study-visual-status study-visual-error" data-testid="study-visual-failed" role="alert">
          <span className="small">
            {job.fallbackText ? t("图解格式不合格，未绘制。") : t("图解生成失败")}
            {job.error ? ` · ${t(job.error)}` : ""}
          </span>
          {job.fallbackText ? (
            <p className="study-visual-fallback" data-testid="study-visual-fallback">
              {job.fallbackText}
            </p>
          ) : null}
          <button type="button" className="btn btn-sm" data-testid="study-visual-retry" onClick={onRegenerate}>
            <RefreshCw size={12} aria-hidden />
            {job.fallbackText ? t("重新生成") : t("重试")}
          </button>
        </div>
      ) : null}

      {jobMatches && job?.status === "canceled" && !running ? (
        <div className="study-visual-status" data-testid="study-visual-canceled">
          <span className="small">{t("已取消生成")}</span>
          <button type="button" className="btn btn-sm" data-testid="study-visual-retry" onClick={onRegenerate}>
            <RefreshCw size={12} aria-hidden />
            {t("重试")}
          </button>
        </div>
      ) : null}

      {result && result.view === activeView ? (
        <div className="study-visual-result" data-testid="study-visual-result">
          {stale ? (
            <div className="study-visual-stale" data-testid="study-visual-stale">
              <span className="small">{t("原文已更新")}</span>
              <button type="button" className="btn btn-sm" onClick={onRegenerate}>
                <RefreshCw size={12} aria-hidden />
                {t("重新生成")}
              </button>
            </div>
          ) : null}
          <p className="study-visual-summary" data-testid="study-visual-summary">
            {result.summary}
          </p>

          {result.target.kind === "formula" && result.target.latex ? (
            <div className="study-visual-formula" data-testid="study-visual-formula">
              <KatexText tex={result.target.latex} display />
            </div>
          ) : null}

          <div className="study-visual-canvas" ref={graphRef} data-has-edges={result.edges.length > 0}>
          {result.edges.length > 0 ? (
            <EdgeOverlay
              containerRef={graphRef}
              edges={visibleEdges}
              revision={`${result.createdAt}:${showSecondary}:${visibleNodes.length}:${grouped}`}
            />
          ) : null}
          {grouped ? (
            <div className="study-visual-groups" data-testid="study-visual-groups" data-columns={Math.min(groups.length, 3)}>
              {groups.map((g) => (
                <div key={g} className="study-visual-group">
                  <div className="study-visual-group-title">{g}</div>
                  <ol className="study-visual-nodes">
                    {visibleNodes.filter((n) => n.group === g).map((n, i) => renderNode(n, i))}
                  </ol>
                </div>
              ))}
              {visibleNodes.some((n) => !n.group) ? (
                <ol className="study-visual-nodes study-visual-group-rest">
                  {visibleNodes.filter((n) => !n.group).map((n, i) => renderNode(n, i))}
                </ol>
              ) : null}
            </div>
          ) : visibleNodes.length > 0 ? (
            <div className="study-visual-graph">
              <svg className="study-visual-spine" aria-hidden width="8" height="100%" preserveAspectRatio="none">
                <line x1="4" y1="0" x2="4" y2="100%" />
              </svg>
              <ol className="study-visual-nodes" data-testid="study-visual-nodes">
                {visibleNodes.map((n, i) => renderNode(n, i))}
              </ol>
            </div>
          ) : null}
          </div>

          {hasSecondary ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="study-visual-toggle-secondary"
              aria-expanded={showSecondary}
              onClick={() => setShowSecondary((v) => !v)}
            >
              {showSecondary ? t("收起次要节点") : t("展开次要节点")}
            </button>
          ) : null}

          {result.symbols.length > 0 ? (
            <table className="study-visual-symbols" data-testid="study-visual-symbols">
              <thead>
                <tr>
                  <th>{t("符号")}</th>
                  <th>{t("含义")}</th>
                  <th>{t("作用")}</th>
                </tr>
              </thead>
              <tbody>
                {result.symbols.map((s, i) => (
                  <tr
                    key={`${s.symbol}-${i}`}
                    className={s.basis === "inferred" || s.basis === "unmarked" ? "inferred" : ""}
                    data-testid="study-visual-symbol"
                    onMouseEnter={() => hover(s.source)}
                    onMouseLeave={() => onHoverSource(null)}
                  >
                    <td>
                      <button
                        type="button"
                        className="study-visual-inline-jump"
                        title={t("跳到原文")}
                        onClick={() => jumpNode(s.source, undefined, target.pages[0])}
                      >
                        <KatexText tex={s.symbol} />
                      </button>
                    </td>
                    <td>
                      {s.meaning}
                      {s.range ? <span className="muted"> · {s.range}</span> : null}
                      {s.basis === "inferred" ? <span className="study-visual-inferred">{t("推断")}</span> : null}
                      {s.basis === "unmarked" ? <span className="study-visual-inferred">{t("未标明")}</span> : null}{" "}
                      <SourceButton source={s.source} onJump={onJump} onHoverSource={onHoverSource} />
                    </td>
                    <td>{s.role ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {result.steps.length > 0 ? (
            <ol className="study-visual-steps" data-testid="study-visual-steps">
              {result.steps.map((s, i) => (
                <li
                  key={i}
                  onMouseEnter={() => hover(s.source)}
                  onMouseLeave={() => onHoverSource(null)}
                >
                  <button
                    type="button"
                    className="study-visual-inline-jump"
                    title={t("跳到原文")}
                    onClick={() => jumpNode(s.source, undefined, target.pages[0])}
                  >
                    {looksLikeTex(s.expression) ? <KatexText tex={s.expression} display /> : <span>{s.expression}</span>}
                  </button>
                  {s.reason ? <span className="study-visual-node-detail">{s.reason}</span> : null}{" "}
                  <SourceButton source={s.source} onJump={onJump} onHoverSource={onHoverSource} />
                </li>
              ))}
            </ol>
          ) : null}

          {result.edges.some((e) => visibleIds.has(e.from) && visibleIds.has(e.to)) ? (
            <div className="study-visual-edges" data-testid="study-visual-edges">
              <div className="study-rail-section-title">{t("关系")}</div>
              <ul>
                {result.edges
                  .filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to))
                  .map((e, i) => (
                    <li key={i} className={e.basis === "inferred" || e.basis === "unmarked" ? "inferred" : ""}>
                      <span>
                        {labelById.get(e.from)} <span aria-hidden>→</span> {labelById.get(e.to)}
                        {e.label ? `（${e.label}）` : ""}
                      </span>
                      {e.basis === "inferred" ? <span className="study-visual-inferred">{t("推断")}</span> : null}
                      {e.basis === "unmarked" ? <span className="study-visual-inferred">{t("未标明")}</span> : null}
                      <SourceButton source={e.source} onJump={onJump} onHoverSource={onHoverSource} />
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}

          {result.uncertainties.length > 0 ? (
            <div className="study-visual-uncertain" data-testid="study-visual-uncertainties">
              <div className="study-rail-section-title">{t("不确定项")}</div>
              <ul>
                {result.uncertainties.map((u, i) => (
                  <li key={i}>{u}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="study-visual-actions">
            {!running && !stale ? (
              <button type="button" className="btn btn-ghost btn-sm" data-testid="study-visual-regenerate" onClick={onRegenerate}>
                <RefreshCw size={12} aria-hidden />
                {t("重新生成")}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="study-visual-copy"
              onClick={() => {
                void navigator.clipboard?.writeText(textVersion).then(onCopied, () => undefined);
              }}
            >
              <Copy size={12} aria-hidden />
              {t("复制文字版")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="study-visual-save-note"
              onClick={() => onSaveToNote(textVersion)}
            >
              <NotebookPen size={12} aria-hidden />
              {t("存入笔记")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="study-visual-ask"
              onClick={() =>
                onAskAssist(
                  `${t("请继续讲解这份图解所对应的原文，并回答我的追问：")}\n\n${textVersion}`,
                )
              }
            >
              <MessageSquarePlus size={12} aria-hidden />
              {t("在助读中继续问")}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
