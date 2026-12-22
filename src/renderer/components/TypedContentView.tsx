import { Code2, Eye, FileDown, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n";
import { ensureKatex, isKatexReady, looksLikeMath, renderMarkdown } from "../markdown";
import { tryParseJsonValue, type TextContentType } from "../../shared/content-type-detect";
import type { OutputExportFormat } from "../../shared/output-preview";
import { notifyApp, useStore } from "../store";

/** 富文本预览截断上限（markdown / pretty JSON）。 */
export const RICH_PREVIEW_MAX = 12_000;

/** Raw 紧凑展示截断；`max` 为 null/undefined/≤0 时不截断。 */
export function clipRaw(text: string, max?: number | null): string {
  if (max == null || max <= 0 || text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

type ViewChrome = {
  /** 用于 data-testid 后缀（如字段名或 delivery-text）。 */
  id: string;
  /** 外层 class；默认与结构化产出行一致。 */
  className?: string;
  /** Raw 模式下的文本截断长度；省略则不截断。 */
  rawClipMax?: number | null;
  /** 工作流用户问题（导出时写入正文并推导标题）。 */
  question?: string;
  /** 导出标题回落（无 question 可推导时）。 */
  exportTitle?: string;
};

const EXPORT_FORMATS: { format: OutputExportFormat; labelKey: string }[] = [
  { format: "md", labelKey: "导出 Markdown" },
  { format: "html", labelKey: "导出 HTML" },
  { format: "pdf", labelKey: "导出 PDF" },
  { format: "png", labelKey: "导出图片" },
];

/** 按内容类型渲染字符串；可切 Raw（仅组件内 state）。 */
export function TypedTextContent({
  id,
  text,
  contentType,
  className = "wf-artifact-json-value",
  rawClipMax = 400,
  question,
  exportTitle,
}: ViewChrome & { text: string; contentType: TextContentType }) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const openOutputPreview = useStore((s) => s.openOutputPreview);
  const openOutputPreviewPath = useStore((s) => s.openOutputPreviewPath);
  const [raw, setRaw] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const rich = contentType === "json" || contentType === "markdown";

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuOpen]);

  const openInternalPreview = async () => {
    if (contentType !== "markdown") return;
    const { deriveReportTitle } = await import("../output-export");
    openOutputPreview({
      kind: "markdown",
      title: deriveReportTitle(question, exportTitle?.trim() || id),
      content: text,
    });
  };

  const runExport = async (format: OutputExportFormat) => {
    if (contentType !== "markdown" || exporting) return;
    setExporting(true);
    setMenuOpen(false);
    try {
      const { deriveReportTitle, exportWorkflowTextOutput } = await import("../output-export");
      const r = await exportWorkflowTextOutput({
        fallbackTitle: exportTitle?.trim() || id,
        question,
        markdown: text,
        format,
        bridge,
      });
      if (!r.ok) {
        if (r.canceled) return;
        notifyApp("error", `导出失败：${r.error ?? ""}`);
        return;
      }
      const previewTitle = r.preview?.title || deriveReportTitle(question, exportTitle?.trim() || id);
      if (r.path) {
        notifyApp("info", `已导出：${r.path}`);
        // PDF/PNG 预览需从磁盘读 dataUrl
        if (format === "pdf" || format === "png") {
          await openOutputPreviewPath(r.path, previewTitle);
        } else if (r.preview) {
          openOutputPreview(r.preview);
        }
      } else {
        notifyApp("info", "已导出");
        if (r.preview && (format === "md" || format === "html")) {
          openOutputPreview(r.preview);
        }
      }
    } catch (err) {
      notifyApp("error", `导出失败：${String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const prettyJson = useMemo(() => {
    if (contentType !== "json") return null;
    const parsed = tryParseJsonValue(text);
    if (parsed === undefined) return null;
    return JSON.stringify(parsed, null, 2);
  }, [contentType, text]);

  const [katexGen, setKatexGen] = useState(0);
  const katexReadyRef = useRef(isKatexReady());
  useEffect(() => {
    if (contentType !== "markdown" || raw || !looksLikeMath(text)) return;
    if (isKatexReady()) {
      if (!katexReadyRef.current) {
        katexReadyRef.current = true;
        setKatexGen((g) => g + 1);
      }
      return;
    }
    let alive = true;
    void ensureKatex().then(() => {
      if (!alive) return;
      katexReadyRef.current = true;
      setKatexGen((g) => g + 1);
    });
    return () => {
      alive = false;
    };
  }, [contentType, raw, text]);

  const mdHtml = useMemo(() => {
    void katexGen;
    if (contentType !== "markdown" || raw) return "";
    const src = text.length > RICH_PREVIEW_MAX ? `${text.slice(0, RICH_PREVIEW_MAX)}\n\n…` : text;
    return renderMarkdown(src);
  }, [contentType, raw, text, katexGen]);

  const body = (() => {
    if (raw || !rich) {
      return (
        <span className="wf-artifact-json-plain" title={text}>
          {clipRaw(text, rawClipMax)}
        </span>
      );
    }
    if (contentType === "json" && prettyJson) {
      return (
        <pre className="wf-artifact-json-pretty" title={text}>
          {prettyJson.length > RICH_PREVIEW_MAX
            ? `${prettyJson.slice(0, RICH_PREVIEW_MAX)}…`
            : prettyJson}
        </pre>
      );
    }
    if (contentType === "markdown") {
      return (
        <div
          className="wf-artifact-md"
          data-testid={`wf-artifact-md-${id}`}
          dangerouslySetInnerHTML={{ __html: mdHtml }}
        />
      );
    }
    return (
      <span className="wf-artifact-json-plain" title={text}>
        {clipRaw(text, rawClipMax)}
      </span>
    );
  })();

  return (
    <div
      className={`${className}${rich ? " is-rich" : ""}`}
      data-content-type={contentType}
      data-raw={raw ? "1" : "0"}
    >
      {body}
      {contentType === "markdown" && (
        <>
          <button
            type="button"
            className="btn btn-ghost btn-icon wf-artifact-preview"
            title={t("内部打开")}
            aria-label={t("内部打开")}
            data-testid={`wf-artifact-preview-${id}`}
            onClick={openInternalPreview}
          >
            <Eye size={12} aria-hidden />
          </button>
          <div className="wf-artifact-export-wrap" ref={menuRef}>
            <button
              type="button"
              className="btn btn-ghost btn-icon wf-artifact-export-html"
              title={t("导出")}
              aria-label={t("导出")}
              aria-expanded={menuOpen}
              data-testid={`wf-artifact-export-html-${id}`}
              disabled={exporting}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <FileDown size={12} aria-hidden />
            </button>
            {menuOpen && (
              <div className="wf-artifact-export-menu" role="menu" data-testid={`wf-artifact-export-menu-${id}`}>
                {EXPORT_FORMATS.map(({ format, labelKey }) => (
                  <button
                    key={format}
                    type="button"
                    role="menuitem"
                    className="wf-artifact-export-item"
                    data-testid={`wf-artifact-export-${format}-${id}`}
                    disabled={exporting}
                    onClick={() => void runExport(format)}
                  >
                    {t(labelKey)}
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      {rich && (
        <button
          type="button"
          className="btn btn-ghost btn-icon wf-artifact-view-toggle"
          title={raw ? t("渲染") : t("Raw")}
          aria-label={raw ? t("渲染") : t("Raw")}
          aria-pressed={raw}
          data-testid={`wf-artifact-view-toggle-${id}`}
          onClick={() => setRaw((v) => !v)}
        >
          {raw ? <Sparkles size={12} aria-hidden /> : <Code2 size={12} aria-hidden />}
        </button>
      )}
    </div>
  );
}

/** 非字符串值：pretty JSON + Raw 紧凑串。 */
export function TypedJsonContent({
  id,
  value,
  className = "wf-artifact-json-value",
  rawClipMax = 400,
}: ViewChrome & { value: unknown }) {
  const t = useTranslation();
  const [raw, setRaw] = useState(false);
  const compact = useMemo(() => JSON.stringify(value), [value]);
  const pretty = useMemo(() => JSON.stringify(value, null, 2), [value]);
  return (
    <div
      className={`${className} is-rich`}
      data-content-type="json"
      data-raw={raw ? "1" : "0"}
    >
      {raw ? (
        <span className="wf-artifact-json-plain" title={compact}>
          {clipRaw(compact, rawClipMax)}
        </span>
      ) : (
        <pre className="wf-artifact-json-pretty" title={compact}>
          {pretty.length > RICH_PREVIEW_MAX ? `${pretty.slice(0, RICH_PREVIEW_MAX)}…` : pretty}
        </pre>
      )}
      <button
        type="button"
        className="btn btn-ghost btn-icon wf-artifact-view-toggle"
        title={raw ? t("渲染") : t("Raw")}
        aria-label={raw ? t("渲染") : t("Raw")}
        aria-pressed={raw}
        data-testid={`wf-artifact-view-toggle-${id}`}
        onClick={() => setRaw((v) => !v)}
      >
        {raw ? <Sparkles size={12} aria-hidden /> : <Code2 size={12} aria-hidden />}
      </button>
    </div>
  );
}
