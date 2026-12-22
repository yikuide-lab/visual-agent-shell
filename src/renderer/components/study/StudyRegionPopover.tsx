import { useEffect, useState } from "react";
import { useTranslation } from "../../i18n";
import { ensureKatex, KATEX_PHYSICS_MACROS } from "../../markdown";
import {
  ATTACHMENT_KIND_LABEL,
  findLatestLatexReply,
  type StudyAttachment,
} from "../../../shared/study-attachments";

type Props = {
  att: StudyAttachment;
  at: { x: number; y: number };
  /** 已采纳的 LaTeX（公式）。 */
  latex?: string;
  /** 当前助读会话条目，用于发现可采纳的 ```latex 回复。 */
  items: ReadonlyArray<{ kind: string; text: string }>;
  /** 公式渲染失败时回退展示的原图（按需裁切）。 */
  getCrop: () => Promise<string | null>;
  onExplain: () => void;
  onVisual: () => void;
  onFormulaRequest: () => void;
  onAdopt: (latex: string) => void;
  onClose: () => void;
};

/** 图表/表格/公式的点击菜单：解释（此时才送原图）；公式可转 LaTeX、KaTeX 渲染，失败回退原图并可重试。 */
export function StudyRegionPopover(props: Props): React.JSX.Element {
  const t = useTranslation();
  const { att, at, latex, items, getCrop, onExplain, onVisual, onFormulaRequest, onAdopt, onClose } = props;
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [crop, setCrop] = useState<string | null>(null);

  const proposal = att.kind === "formula" ? findLatestLatexReply(items) : null;
  const canAdopt = Boolean(proposal && proposal !== latex);

  // KaTeX 渲染：trust:false + throwOnError，失败即回退
  useEffect(() => {
    setHtml(null);
    setFailed(false);
    if (att.kind !== "formula" || !latex) return;
    let alive = true;
    void ensureKatex()
      .then((katex) => {
        if (!alive) return;
        try {
          setHtml(
            katex.renderToString(latex, {
              displayMode: true,
              throwOnError: true,
              trust: false,
              output: "html",
              macros: { ...KATEX_PHYSICS_MACROS },
            }),
          );
        } catch {
          setFailed(true);
        }
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [att.kind, latex]);

  // 没有可渲染的 LaTeX（或渲染失败）时，回退展示原图
  const needFallback = att.kind === "formula" && (!latex || failed);
  useEffect(() => {
    if (!needFallback) return;
    let alive = true;
    void getCrop().then((u) => alive && setCrop(u));
    return () => {
      alive = false;
    };
  }, [needFallback, getCrop]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const left = Math.max(8, Math.min(at.x, window.innerWidth - 380));
  const top = Math.max(8, Math.min(at.y + 8, window.innerHeight - 220));
  const kind = t(ATTACHMENT_KIND_LABEL[att.kind]);

  return (
    <>
      <div className="study-region-mask" style={{ position: "fixed", inset: 0, zIndex: 1099 }} onClick={onClose} />
      <div className="study-region-popover" style={{ left, top }} data-testid="study-region-popover" role="menu">
        <strong className="small">
          {kind} · p{att.page}
        </strong>
        {att.caption ? <span className="muted small">{att.caption}</span> : null}

        {att.kind === "formula" && latex && html && !failed ? (
          <div
            className="study-region-formula"
            data-testid="study-region-formula"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : null}
        {needFallback && crop ? (
          <img className="study-region-formula-fallback" data-testid="study-region-fallback" src={crop} alt={kind} />
        ) : null}
        {att.kind === "formula" && latex && failed ? (
          <span className="small study-translate-error" data-testid="study-region-render-failed">
            {t("公式渲染失败，已显示原图")}
          </span>
        ) : null}

        <button type="button" className="btn btn-sm" data-testid="study-region-explain" onClick={() => { onExplain(); onClose(); }}>
          {t(`解释这个${ATTACHMENT_KIND_LABEL[att.kind]}`)}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="study-region-visual"
          title={
            att.kind === "formula"
              ? t("用符号拆解图解读这个公式")
              : att.kind === "figure"
                ? t("用读图结构解读这张插图")
                : t("用对照图解读这张表格")
          }
          onClick={() => { onVisual(); onClose(); }}
        >
          {t("图解")}
        </button>
        {att.kind === "formula" ? (
          <>
            <button type="button" className="btn btn-sm" data-testid="study-region-latex" onClick={() => { onFormulaRequest(); onClose(); }}>
              {latex && failed ? t("重试公式") : t("转为 LaTeX")}
            </button>
            {canAdopt && proposal ? (
              <button type="button" className="btn btn-sm btn-primary" data-testid="study-region-adopt" onClick={() => { onAdopt(proposal); }}>
                {t("采纳助读的 LaTeX")}
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}
