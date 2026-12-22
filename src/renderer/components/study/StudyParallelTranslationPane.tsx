import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Eye, Languages, Link2, Unlink2, Upload, X } from "lucide-react";
import { useTranslation } from "../../i18n";
import { STUDY_TRANSLATIONS_CHANGED_EVENT } from "../../../shared/study-translate";
import {
  buildBilingualTranslatePrompt,
  buildReflowBlocksFromMarkdown,
  groupReflowBlocksByPage,
  mergeBilingualTranslations,
  parseBilingualTranslationResponse,
  readStudyTranslations,
  type StudyParallelPageGroup,
  writeStudyTranslations,
} from "../../../shared/study-reader";

type Props = {
  docKey: string;
  markdown: string;
  currentPage: number;
  onJumpPdfPage?: (page: number) => void;
  onTranslateInSession?: (prompt: string) => void;
};

/**
 * 页内平行对照右栏（与左栏原版 PDF 按页同步）：
 * - 与 StudyBilingualReflowPane 共用同一份本地译文存储；
 * - 左栏翻页自动同步滚动到对应页译文，点击右栏页码/块锚点可反向跳左栏 PDF 页；
 * - 支持同步滚动开关、显示/隐藏原文对照、一键会话翻译本页、批量导入与行内编辑。
 */
export function StudyParallelTranslationPane({
  docKey,
  markdown,
  currentPage,
  onJumpPdfPage,
  onTranslateInSession,
}: Props) {
  const t = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [translations, setTranslations] = useState<Record<string, string>>(() =>
    readStudyTranslations(docKey),
  );
  const [syncScroll, setSyncScroll] = useState(true);
  const [showSource, setShowSource] = useState(false);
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
  }, [docKey]);

  const blocks = useMemo(() => {
    const base = buildReflowBlocksFromMarkdown(markdown);
    return mergeBilingualTranslations(base, translations);
  }, [markdown, translations]);

  const pageGroups: StudyParallelPageGroup[] = useMemo(
    () => groupReflowBlocksByPage(blocks),
    [blocks],
  );

  // 左栏 PDF 翻页时，右栏自动同步滚动到对应页的译文区
  useEffect(() => {
    if (!syncScroll || !scrollRef.current || pageGroups.length === 0) return;
    const el = scrollRef.current.querySelector<HTMLElement>(
      `[data-parallel-page="${currentPage}"]`,
    );
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [currentPage, syncScroll, pageGroups.length]);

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
    <div className="study-parallel-pane" data-testid="study-parallel-pane">
      <div className="study-reflow-toolbar">
        <button
          type="button"
          className={`btn btn-ghost btn-sm${syncScroll ? " active" : ""}`}
          aria-pressed={syncScroll}
          onClick={() => setSyncScroll((v) => !v)}
          data-testid="study-parallel-sync-toggle"
          title={t("同步翻页")}
        >
          {syncScroll ? <Link2 size={13} aria-hidden /> : <Unlink2 size={13} aria-hidden />}
          {t("同步翻页")}
        </button>
        <button
          type="button"
          className={`btn btn-ghost btn-sm${showSource ? " active" : ""}`}
          aria-pressed={showSource}
          onClick={() => setShowSource((v) => !v)}
        >
          <Eye size={13} aria-hidden />
          {t("显示原文")}
        </button>
        {onTranslateInSession && blocks.length > 0 ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={triggerPageTranslate}
            data-testid="study-parallel-translate-btn"
          >
            <Languages size={13} aria-hidden />
            {t("会话翻译本页")}
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setImportOpen((v) => !v)}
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
          />
          <div className="study-reflow-import-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={applyBatchImport}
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

      <div ref={scrollRef} className="study-parallel-scroll">
        {pageGroups.length === 0 ? (
          <p className="muted small">
            {t("正文尚未就绪；后台解析完成后即可使用平行对照译文。")}
          </p>
        ) : (
          pageGroups.map((group) => (
            <section
              key={group.page}
              className={`study-parallel-page${group.page === currentPage ? " is-current" : ""}`}
              data-parallel-page={group.page}
            >
              <header className="study-parallel-page-head">
                <button
                  type="button"
                  className="study-reflow-page-badge"
                  onClick={() => onJumpPdfPage?.(group.page)}
                  title={t("跳回原版页")}
                >
                  Page {group.page}
                </button>
              </header>
              {group.blocks.map((b) => (
                <article
                  key={b.id}
                  className={`study-parallel-block${b.kind === "heading" ? " is-heading" : ""}`}
                  data-parallel-block={b.id}
                >
                  {showSource ? (
                    <div className="study-parallel-src muted small">{b.source}</div>
                  ) : null}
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
                      {b.translation || (showSource ? t("点击补充或粘贴译文…") : b.source)}
                    </div>
                  )}
                </article>
              ))}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
