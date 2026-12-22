/**
 * 工作流产出导出：HTML（自包含）/ PDF / PNG / MD。
 * 有 bridge 时走保存对话框并返回路径；否则回落 downloadTextFile（测试/无主进程）。
 */

import type { DesktopBridge } from "../shared/bridge";
import type { ExportSaveResult } from "../shared/ipc";
import type { OutputExportFormat, OutputPreviewState } from "../shared/output-preview";
import { downloadTextFile, safeExportBasename } from "./markdown-html-export";
import { buildReportDocumentHtml } from "./report-document";

export type { OutputExportFormat };

export type ExportWorkflowTextResult =
  | { ok: true; path?: string; format: OutputExportFormat; preview?: OutputPreviewState }
  | { ok: false; canceled?: boolean; error?: string };

const TITLE_MAX = 60;

/**
 * 从用户问题推导报告标题：优先首个 Markdown 标题，否则首行非空文本；过长截断。
 */
export function deriveReportTitle(question: string | undefined, fallback = "workflow-output"): string {
  const q = (question ?? "").trim();
  if (!q) return fallback;
  const heading = q.match(/^#{1,6}\s+(.+)$/m);
  const raw = (heading?.[1] ?? q.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "").trim();
  const cleaned = raw
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/^["'「『]|["'」』]$/g, "")
    .trim();
  if (!cleaned) return fallback;
  if (cleaned.length <= TITLE_MAX) return cleaned;
  return `${cleaned.slice(0, TITLE_MAX)}…`;
}

/**
 * 组装导出 Markdown：标题 + 可选「问题」+「产出」正文。
 */
export function composeWorkflowExportMarkdown(opts: {
  title: string;
  question?: string;
  body: string;
}): string {
  const title = opts.title.trim() || "workflow-output";
  const parts: string[] = [`# ${title}`];
  const question = opts.question?.trim();
  if (question) {
    parts.push("", "## 问题", "", question);
  }
  const body = opts.body.trim();
  if (body) {
    parts.push("", "## 产出", "", body);
  }
  return `${parts.join("\n")}\n`;
}

function defaultName(title: string, ext: string): string {
  return `${safeExportBasename(title, "workflow-output")}.${ext}`;
}

/**
 * 工作流导出 HTML：Light 报告纸面（与 Appearance / 深色壳层解耦）。
 * composeWorkflowExportMarkdown 已含 #标题 / ##问题 / ##产出；此处拆回结构化报告布局。
 */
async function buildHtml(
  title: string,
  question: string | undefined,
  bodyMarkdown: string,
): Promise<string> {
  return buildReportDocumentHtml({
    title,
    question,
    bodyMarkdown,
    kicker: "工作流报告",
  });
}

/** 将导出结果整理为内部预览状态（内存内容；path 可选）。 */
export function previewFromExport(opts: {
  format: OutputExportFormat;
  title: string;
  markdown: string;
  html?: string;
  path?: string;
  /** PDF/PNG 尚无内存 bytes 时仅带 path，调用方应走 exportReadPreview */
}): OutputPreviewState | undefined {
  const { format, title, markdown, html, path: filePath } = opts;
  if (format === "md") {
    return { kind: "markdown", title, content: markdown, path: filePath };
  }
  if (format === "html") {
    return {
      kind: "html",
      title,
      content: html ?? markdown,
      path: filePath,
    };
  }
  // pdf / png：预览依赖已落盘路径（或调用方自行填 dataUrl）
  if (filePath) {
    return {
      kind: format === "pdf" ? "pdf" : "image",
      title,
      content: "",
      path: filePath,
    };
  }
  return undefined;
}

/**
 * 导出工作流文本产出。
 * - md / html：优先 exportSaveText，失败或无 bridge 时 download
 * - pdf / png：需 bridge.exportHtmlToPdf / exportHtmlToPng
 * - question：写入文档「问题」段，并用于推导标题（若未显式传 title）
 */
export async function exportWorkflowTextOutput(opts: {
  /** 显式标题；缺省时由 question 推导，再回落 fallbackTitle */
  title?: string;
  fallbackTitle?: string;
  /** 用户问题 / prompt（写入导出正文） */
  question?: string;
  markdown: string;
  format: OutputExportFormat;
  bridge?: DesktopBridge | null;
}): Promise<ExportWorkflowTextResult> {
  const { question, format, bridge } = opts;
  const title =
    (opts.title?.trim() ||
      deriveReportTitle(question, opts.fallbackTitle?.trim() || "workflow-output")).trim() ||
    "workflow-output";
  const markdown = composeWorkflowExportMarkdown({
    title,
    question,
    body: opts.markdown,
  });

  try {
    if (format === "md") {
      const name = defaultName(title, "md");
      if (bridge?.exportSaveText) {
        const r = await bridge.exportSaveText({
          content: markdown,
          defaultPath: name,
          filters: [{ name: "Markdown", extensions: ["md"] }],
        });
        if (!r.ok) return r.canceled ? { ok: false, canceled: true } : { ok: false, error: r.error };
        return {
          ok: true,
          path: r.path,
          format,
          preview: previewFromExport({ format, title, markdown, path: r.path }),
        };
      }
      downloadTextFile(name, markdown, "text/markdown;charset=utf-8");
      return {
        ok: true,
        format,
        preview: previewFromExport({ format, title, markdown }),
      };
    }

    const html = await buildHtml(title, question, opts.markdown);

    if (format === "html") {
      const name = defaultName(title, "html");
      if (bridge?.exportSaveText) {
        const r = await bridge.exportSaveText({
          content: html,
          defaultPath: name,
          filters: [{ name: "HTML", extensions: ["html", "htm"] }],
        });
        if (!r.ok) return r.canceled ? { ok: false, canceled: true } : { ok: false, error: r.error };
        return {
          ok: true,
          path: r.path,
          format,
          preview: previewFromExport({ format, title, markdown, html, path: r.path }),
        };
      }
      downloadTextFile(name, html);
      return {
        ok: true,
        format,
        preview: previewFromExport({ format, title, markdown, html }),
      };
    }

    if (format === "pdf") {
      if (!bridge?.exportHtmlToPdf) {
        return { ok: false, error: "当前环境不支持导出 PDF" };
      }
      const r: ExportSaveResult = await bridge.exportHtmlToPdf({
        html,
        defaultPath: defaultName(title, "pdf"),
      });
      if (!r.ok) return r.canceled ? { ok: false, canceled: true } : { ok: false, error: r.error };
      return {
        ok: true,
        path: r.path,
        format,
        preview: previewFromExport({ format, title, markdown, path: r.path }),
      };
    }

    if (format === "png") {
      if (!bridge?.exportHtmlToPng) {
        return { ok: false, error: "当前环境不支持导出图片" };
      }
      const r: ExportSaveResult = await bridge.exportHtmlToPng({
        html,
        defaultPath: defaultName(title, "png"),
      });
      if (!r.ok) return r.canceled ? { ok: false, canceled: true } : { ok: false, error: r.error };
      return {
        ok: true,
        path: r.path,
        format,
        preview: previewFromExport({ format, title, markdown, path: r.path }),
      };
    }

    return { ok: false, error: "未知导出格式" };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** 从绝对路径打开内部预览（读文件 → OutputPreviewState）。 */
export async function loadOutputPreviewFromPath(
  bridge: DesktopBridge | null | undefined,
  filePath: string,
  title?: string,
): Promise<{ ok: true; preview: OutputPreviewState } | { ok: false; error: string }> {
  if (!bridge?.exportReadPreview) {
    return { ok: false, error: "当前环境不支持内部预览" };
  }
  const r = await bridge.exportReadPreview({ path: filePath });
  if (!r.ok) return { ok: false, error: r.error };
  const base = title || filePath.split(/[\\/]/).pop() || filePath;
  if (r.kind === "markdown" || r.kind === "html") {
    return {
      ok: true,
      preview: { kind: r.kind, title: base, content: r.text ?? "", path: filePath },
    };
  }
  return {
    ok: true,
    preview: { kind: r.kind, title: base, content: r.dataUrl ?? "", path: filePath },
  };
}
