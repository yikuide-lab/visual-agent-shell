import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Columns2, Languages, Rows3, Upload, X } from "lucide-react";
import { useTranslation } from "../../i18n";
import { STUDY_TRANSLATIONS_CHANGED_EVENT } from "../../../shared/study-translate";
import {
  buildBilingualTranslatePrompt,
  buildReflowBlocksFromMarkdown,
  findReflowBlockForPage,
  mergeBilingualTranslations,
  parseBilingualTranslationResponse,
  readStudyTranslations,
  type StudyReflowBlock,
  writeStudyTranslations,
} from "../../../shared/study-reader";

type Props = {
  docKey: string;
  markdown: string;
  currentPage: number;
  activeBlockId?: string | null;
  onActiveBlockChange?: (blockId: string, page: number) => void;
  onJumpPdfPage?: (page: number) => void;
  onTranslateInSession?: (prompt: string) => void;
};

export function StudyBilingualReflowPane({
  docKey,
  markdown,
  currentPage,
  activeBlockId,
  onActiveBlockChange,
  onJumpPdfPage,
  onTranslateInSession,
}: Props) {
  const t = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const syncedOnMountRef = useRef(false);
  const [layout, setLayout] = useState<"interleaved" | "side-by-side">("interleaved");
  const [translations, setTranslations] = useState<Record<string, string>>(() =>
    readStudyTranslations(docKey),
  );
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);

  // 后台翻译任务逐批写入译文后刷新（手改中的块不受影响：写入只补缺失块）
  useEffect(() => {
    const onChanged = (e: Event): void => {
      if ((e as CustomEvent<{ docKey?: string }>).detail?.docKey === docKey) {
        setTranslations(readStudyTranslations(docKey));
      }
    };
    window.addEventListener(STUDY_TRANSLATIONS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(STUDY_TRANSLATIONS_CHANGED_EVENT, onChanged);
  }, [docKey]);

  useEffect(() => {
    setTranslations(readStudyTranslations(docKey));
    setEditingId(null);
    syncedOnMountRef.current = false;
  }, [docKey]);

  const blocks: StudyReflowBlock[] = useMemo(() => {
    const base = buildReflowBlocksFromMarkdown(markdown);
    return mergeBilingualTranslations(base, translations);
  }, [markdown, translations]);

  // 切入双语重排时按 currentPage + activeBlockId 定位到对应块
  useEffect(() => {
    if (syncedOnMountRef.current || blocks.length === 0) return;
    const targetId = findReflowBlockForPage(blocks, currentPage, activeBlockId);
    if (!targetId) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-reflow-id="${targetId}"]`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "auto", block: "start" });
    }
    syncedOnMountRef.current = true;
  }, [blocks, currentPage, activeBlockId]);

  // 滚动重排区时反向同步当前块与页码
  useEffect(() => {
    const host = listRef.current;
    if (!host || !onActiveBlockChange) return;
    const onScroll = (): void => {
      const els = host.querySelectorAll<HTMLElement>("[data-reflow-id]");
      if (!els.length) return;
      const topY = host.scrollTop + 24;
      let bestEl: HTMLElement | null = null;
      els.forEach((el) => {
        if (el.offsetTop <= topY) bestEl = el;
      });
      const chosen = bestEl ?? els[0]!;
      const id = chosen.dataset.reflowId;
      const page = Number(chosen.dataset.reflowPage);
      if (id && page >= 1) onActiveBlockChange(id, page);
    };
    host.addEventListener("scroll", onScroll, { passive: true });
    return () => host.removeEventListener("scroll", onScroll);
  }, [onActiveBlockChange, blocks.length]);

  const updateTranslation = (id: string, value: string): void => {
    const next = { ...translations };
    if (value.trim()) next[id] = value.trim();
    else delete next[id];
    setTranslations(next);
    writeStudyTranslations(docKey, next);
  };

  const applyBatchImport = (): void => {
    const parsed = parseBilingualTranslationResponse(importText);
    if (Object.keys(parsed).length === 0) return;
    const next = { ...translations, ...parsed };
    setTranslations(next);
    writeStudyTranslations(docKey, next);
    setImportText("");
    setImportOpen(false);
  };

  const triggerPageTranslate = (): void => {
    if (!onTranslateInSession) return;
    const pageBlocks = blocks.filter((b) => b.page === currentPage);
    const target = pageBlocks.length > 0 ? pageBlocks : blocks.slice(0, 12);
    if (target.length === 0) return;
    onTranslateInSession(buildBilingualTranslatePrompt(target));
  };

  return (
    <div className="study-reflow-pane" data-testid="study-reflow-pane">
      <div className="study-reflow-toolbar">
        <button
          type="button"
          className={`btn btn-ghost btn-sm${layout === "interleaved" ? " active" : ""}`}
          aria-pressed={layout === "interleaved"}
          onClick={() => setLayout("interleaved")}
          title={t("交错双语")}
        >
          <Rows3 size={13} aria-hidden />
          {t("交错双语")}
        </button>
        <button
          type="button"
          className={`btn btn-ghost btn-sm${layout === "side-by-side" ? " active" : ""}`}
          aria-pressed={layout === "side-by-side"}
          onClick={() => setLayout("side-by-side")}
          title={t("左右双栏")}
        >
          <Columns2 size={13} aria-hidden />
          {t("左右双栏")}
        </button>
        {onTranslateInSession && blocks.length > 0 ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={triggerPageTranslate}
            data-testid="study-reflow-translate-btn"
          >
            <Languages size={13} aria-hidden />
            {t("会话翻译本页")}
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setImportOpen((v) => !v)}
          data-testid="study-reflow-import-toggle"
        >
          <Upload size={13} aria-hidden />
          {t("导入译文")}
        </button>
      </div>

      {importOpen ? (
        <div className="study-reflow-import">
          <textarea
            className="input"
            rows={4}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={t("粘贴 JSON 译文数组或 [p1-b0] 译文行…")}
            data-testid="study-reflow-import-input"
          />
          <div className="study-reflow-import-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={applyBatchImport}
              data-testid="study-reflow-import-apply"
            >
              <Check size={12} aria-hidden />
              {t("应用译文")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setImportOpen(false)}
            >
              <X size={12} aria-hidden />
              {t("取消")}
            </button>
          </div>
        </div>
      ) : null}

      <div ref={listRef} className={`study-reflow-body layout-${layout}`}>
        {blocks.length === 0 ? (
          <p className="muted small">
            {t("正文尚未就绪；后台解析完成后即可使用双语重排。")}
          </p>
        ) : (
          blocks.map((b) => (
            <article
              key={b.id}
              className={`study-reflow-block${b.kind === "heading" ? " is-heading" : ""}`}
              data-reflow-id={b.id}
              data-reflow-page={b.page}
            >
              <div className="study-reflow-meta">
                <button
                  type="button"
                  className="study-reflow-page-badge"
                  onClick={() => onJumpPdfPage?.(b.page)}
                  title={t("跳回原版页")}
                >
                  {b.id}
                </button>
              </div>
              <div className="study-reflow-columns">
                <div className="study-reflow-src">{b.source}</div>
                <div className="study-reflow-dst">
                  {editingId === b.id ? (
                    <textarea
                      className="input"
                      rows={3}
                      defaultValue={b.translation ?? ""}
                      autoFocus
                      onBlur={(e) => {
                        updateTranslation(b.id, e.target.value);
                        setEditingId(null);
                      }}
                    />
                  ) : (
                    <div
                      className={`study-reflow-tr-text${b.translation ? "" : " muted small"}`}
                      onClick={() => setEditingId(b.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setEditingId(b.id);
                      }}
                    >
                      {b.translation || t("点击补充或粘贴译文…")}
                    </div>
                  )}
                </div>
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  );
}
