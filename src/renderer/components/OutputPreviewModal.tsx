import { useEffect, useMemo, useState } from "react";
import { Check, ExternalLink, Link2, X } from "lucide-react";
import { useTranslation } from "../i18n";
import { copyText } from "../clipboard";
import { ensureKatex, isKatexReady, looksLikeMath, renderMarkdown } from "../markdown";
import { useStore } from "../store";

/**
 * 工作流产出内部预览：markdown / html / pdf / image。
 * path 存在时可复制路径；系统打开为次要操作。
 */
export function OutputPreviewModal() {
  const t = useTranslation();
  const preview = useStore((s) => s.outputPreview);
  const close = useStore((s) => s.closeOutputPreview);
  const bridge = useStore((s) => s.bridge);
  const [copied, setCopied] = useState(false);
  const [katexGen, setKatexGen] = useState(0);

  useEffect(() => {
    setCopied(false);
  }, [preview?.path, preview?.title]);

  // pdf / image 若仅有 path，从主进程读入 dataUrl
  useEffect(() => {
    if (!preview?.path) return;
    if (preview.kind !== "pdf" && preview.kind !== "image") return;
    if (preview.content) return;
    if (!bridge?.exportReadPreview) return;
    let alive = true;
    void bridge.exportReadPreview({ path: preview.path }).then((r) => {
      if (!alive || !r.ok || !r.dataUrl) return;
      useStore.getState().openOutputPreview({
        ...preview,
        content: r.dataUrl,
      });
    });
    return () => {
      alive = false;
    };
  }, [preview, bridge]);

  useEffect(() => {
    if (!preview || preview.kind !== "markdown") return;
    if (!looksLikeMath(preview.content) || isKatexReady()) return;
    let alive = true;
    void ensureKatex().then(() => {
      if (alive) setKatexGen((g) => g + 1);
    });
    return () => {
      alive = false;
    };
  }, [preview]);

  const mdHtml = useMemo(() => {
    void katexGen;
    if (!preview || preview.kind !== "markdown") return "";
    return renderMarkdown(preview.content || "");
  }, [preview, katexGen]);

  if (!preview) return null;

  const copyPath = () => {
    if (!preview.path) return;
    void copyText(preview.path).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };

  const openSystem = () => {
    if (!preview.path || !bridge?.shellOpenFile) return;
    void bridge.shellOpenFile({ path: preview.path });
  };

  return (
    <div
      className="modal-mask"
      data-testid="output-preview-modal"
      onClick={close}
      role="presentation"
    >
      <div
        className="modal output-preview-modal"
        role="dialog"
        aria-label={t("内部预览")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="output-preview-head">
          <div className="output-preview-title" title={preview.title}>
            {preview.title}
            {preview.path ? (
              <span className="output-preview-path" title={preview.path}>
                {preview.path}
              </span>
            ) : null}
          </div>
          <div className="output-preview-actions">
            {preview.path ? (
              <>
                <button
                  type="button"
                  className="btn btn-ghost"
                  title={t("复制路径")}
                  aria-label={t("复制路径")}
                  data-testid="output-preview-copy-path"
                  onClick={copyPath}
                >
                  {copied ? <Check size={13} /> : <Link2 size={13} />}
                  <span>{copied ? t("已复制") : t("复制路径")}</span>
                </button>
                {bridge?.shellOpenFile ? (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    title={t("用系统默认应用打开")}
                    aria-label={t("用系统默认应用打开")}
                    data-testid="output-preview-system-open"
                    onClick={openSystem}
                  >
                    <ExternalLink size={13} />
                    <span>{t("系统打开")}</span>
                  </button>
                ) : null}
              </>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("关闭预览")}
              aria-label={t("关闭预览")}
              onClick={close}
            >
              <X size={14} />
            </button>
          </div>
        </div>
        <div className="output-preview-body" data-kind={preview.kind}>
          {preview.kind === "markdown" && (
            <div
              className="output-preview-md md-body"
              data-testid="output-preview-md"
              dangerouslySetInnerHTML={{ __html: mdHtml }}
            />
          )}
          {preview.kind === "html" && (
            <iframe
              className="output-preview-frame"
              title={preview.title}
              sandbox=""
              srcDoc={preview.content}
              data-testid="output-preview-html"
            />
          )}
          {preview.kind === "pdf" && preview.content && (
            <iframe
              className="output-preview-frame"
              title={preview.title}
              src={preview.content}
              data-testid="output-preview-pdf"
            />
          )}
          {preview.kind === "pdf" && !preview.content && preview.path && (
            <div className="output-preview-msg">
              {t("正在加载预览…")}
            </div>
          )}
          {preview.kind === "image" && preview.content && (
            <img
              className="output-preview-img"
              src={preview.content}
              alt={preview.title}
              data-testid="output-preview-image"
            />
          )}
          {preview.kind === "image" && !preview.content && (
            <div className="output-preview-msg">{t("无法显示图片")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
