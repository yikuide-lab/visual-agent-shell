import {
  AlignLeft,
  Braces,
  ExternalLink,
  Eye,
  FileText,
  Files,
  Globe,
  Hash,
  Link2,
  Route,
  type LucideIcon,
} from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "../i18n";
import { useStore, type WorkflowRunView } from "../store";
import { detectTextContentType } from "../../shared/content-type-detect";
import {
  extractWorkflowArtifacts,
  isLocalPreviewUrl,
  looksLikeFilePath,
  looksLikeUrl,
  type WorkflowArtifact,
} from "../../shared/workflow-run-artifacts";
import { TypedJsonContent, TypedTextContent, clipRaw } from "./TypedContentView";

/** Known structured-output keys → leading icon + i18n hint (fallback: raw key). */
const FIELD_META: Record<string, { icon: LucideIcon; label: string }> = {
  text: { icon: AlignLeft, label: "文本" },
  content: { icon: AlignLeft, label: "文本" },
  body: { icon: AlignLeft, label: "文本" },
  markdown: { icon: AlignLeft, label: "文本" },
  summary: { icon: AlignLeft, label: "摘要" },
  modelRoute: { icon: Route, label: "模型路由" },
  model: { icon: Route, label: "模型" },
  route: { icon: Route, label: "路由" },
  files: { icon: Files, label: "文件" },
  paths: { icon: Files, label: "文件" },
  url: { icon: Link2, label: "链接" },
  href: { icon: Link2, label: "链接" },
  link: { icon: Link2, label: "链接" },
  json: { icon: Braces, label: "JSON" },
  data: { icon: Braces, label: "JSON" },
};

function fieldMeta(key: string): { icon: LucideIcon; labelKey: string | null } {
  const hit = FIELD_META[key];
  if (hit) return { icon: hit.icon, labelKey: hit.label };
  if (/^\[\d+\]$/.test(key)) return { icon: Hash, labelKey: null };
  return { icon: Hash, labelKey: null };
}

function fileUrl(cwd: string | undefined, relPath: string): string | null {
  if (!cwd) return null;
  if (relPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(relPath)) return `file://${relPath}`;
  return `file://${cwd}/${relPath}`;
}

function ArtifactLinks({
  items,
  sessionId,
  cwd,
}: {
  items: WorkflowArtifact[];
  sessionId: string;
  cwd?: string;
}) {
  const t = useTranslation();
  const openFileAt = useStore((s) => s.openFileAt);
  const openUrl = useStore((s) => s.openUrl);
  const files = items.filter((a) => a.kind === "file");
  const urls = items.filter((a) => a.kind === "url");
  if (files.length === 0 && urls.length === 0) return null;
  return (
    <>
      {files.length > 0 && (
        <div className="wf-artifact-group">
          <div className="wf-artifact-label">{t("打开文件")}</div>
          {files.map((f) => (
            <div className="wf-artifact-row" key={`file:${f.value}`}>
              <FileText size={12} aria-hidden />
              <span className="wf-artifact-value" title={`${f.value} · ${f.source}`}>
                {f.value}
              </span>
              <span className="wf-artifact-src">{t("来自 {0}").replace("{0}", f.source)}</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title={t("预览")}
                onClick={() => openFileAt(sessionId, f.value)}
              >
                <Eye size={12} />
              </button>
              {/\.html?$/i.test(f.value) && fileUrl(cwd, f.value) && (
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={t("在浏览器打开")}
                  onClick={() => openUrl(fileUrl(cwd, f.value)!)}
                >
                  <Globe size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {urls.length > 0 && (
        <div className="wf-artifact-group">
          <div className="wf-artifact-label">{t("打开链接")}</div>
          {urls.map((u) => (
            <div className="wf-artifact-row" key={`url:${u.value}`}>
              <Globe size={12} aria-hidden />
              {isLocalPreviewUrl(u.value) && <span className="result-badge local">{t("本地预览")}</span>}
              <span className="wf-artifact-value" title={`${u.value} · ${u.source}`}>
                {u.value}
              </span>
              <span className="wf-artifact-src">{t("来自 {0}").replace("{0}", u.source)}</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title={t("在浏览器打开")}
                onClick={() => openUrl(u.value)}
              >
                <ExternalLink size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function JsonBlock({
  artifact,
  sessionId,
}: {
  artifact: WorkflowArtifact;
  sessionId: string;
}) {
  const t = useTranslation();
  const openFileAt = useStore((s) => s.openFileAt);
  const openUrl = useStore((s) => s.openUrl);
  const data = artifact.data;
  if (data == null || typeof data !== "object") return null;
  const rows = Array.isArray(data)
    ? data.slice(0, 24).map((item, i) => [`[${i}]`, item] as const)
    : Object.entries(data as Record<string, unknown>).slice(0, 24);
  return (
    <div className="wf-artifact-json" data-testid={`wf-artifact-json-${artifact.source}`}>
      <div className="wf-artifact-json-title">
        {t("结构化输出")} · {artifact.source}
      </div>
      <div className="wf-artifact-json-dl">
        {rows.map(([k, v]) => {
          const { icon: Icon, labelKey } = fieldMeta(k);
          const hint = labelKey ? t(labelKey) : k;
          const clickableUrl = typeof v === "string" && looksLikeUrl(v);
          const clickableFile = typeof v === "string" && looksLikeFilePath(v);

          let valueNode: ReactNode;
          if (clickableUrl || clickableFile) {
            const text = v as string;
            const shown = clipRaw(text);
            valueNode = (
              <div className="wf-artifact-json-value is-linkish" title={text}>
                <button
                  type="button"
                  className="wf-artifact-json-link"
                  onClick={() => {
                    if (clickableUrl) openUrl(text);
                    else openFileAt(sessionId, text);
                  }}
                >
                  {shown}
                </button>
              </div>
            );
          } else if (typeof v === "string") {
            const contentType = detectTextContentType(v, k);
            valueNode = <TypedTextContent id={k} text={v} contentType={contentType} />;
          } else if (v !== null && typeof v === "object") {
            valueNode = <TypedJsonContent id={k} value={v} />;
          } else {
            const text = JSON.stringify(v);
            valueNode = (
              <div className="wf-artifact-json-value" title={text}>
                <span className="wf-artifact-json-plain">{text}</span>
              </div>
            );
          }

          return (
            <div className="wf-artifact-json-row" key={k} data-field={k}>
              <span
                className="wf-artifact-json-icon"
                title={hint}
                aria-label={hint}
              >
                <Icon size={12} aria-hidden />
              </span>
              {valueNode}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function WorkflowRunArtifacts({
  run,
  sessionId,
  cwd,
}: {
  run: WorkflowRunView;
  sessionId: string;
  cwd?: string;
}) {
  const t = useTranslation();
  const artifacts = useMemo(
    () => extractWorkflowArtifacts({ steps: run.steps, order: run.order, shared: run.shared }),
    [run.steps, run.order, run.shared],
  );
  if (artifacts.length === 0) return null;
  const jsons = artifacts.filter((a) => a.kind === "json");
  return (
    <div className="wf-artifacts" data-testid={`wf-artifacts-${run.runId}`}>
      <div className="wf-artifacts-title">{t("运行产出")}</div>
      <ArtifactLinks items={artifacts} sessionId={sessionId} cwd={cwd} />
      {jsons.map((j) => (
        <JsonBlock key={`json:${j.source}`} artifact={j} sessionId={sessionId} />
      ))}
    </div>
  );
}
