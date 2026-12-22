/** 工作流产出 / 导出文件的应用内预览类型。 */
export type OutputPreviewKind = "markdown" | "html" | "pdf" | "image";

/** 导出格式（含 Markdown 原文落盘）。 */
export type OutputExportFormat = "md" | "html" | "pdf" | "png";

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"]);

/** 按路径扩展名推断内部预览类型；不支持则返回 null。 */
export function previewKindFromPath(filePath: string): OutputPreviewKind | null {
  const base = filePath.split(/[\\/]/).pop() ?? filePath;
  const dot = base.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = base.slice(dot).toLowerCase();
  if (ext === ".md" || ext === ".markdown" || ext === ".txt" || ext === ".text") return "markdown";
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".pdf") return "pdf";
  if (IMAGE_EXT.has(ext)) return "image";
  return null;
}

export function mimeForPreviewKind(kind: OutputPreviewKind, filePath?: string): string {
  if (kind === "markdown") return "text/markdown;charset=utf-8";
  if (kind === "html") return "text/html;charset=utf-8";
  if (kind === "pdf") return "application/pdf";
  const ext = (filePath?.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (ext.endsWith(".svg")) return "image/svg+xml";
  if (ext.endsWith(".jpg") || ext.endsWith(".jpeg")) return "image/jpeg";
  if (ext.endsWith(".gif")) return "image/gif";
  if (ext.endsWith(".webp")) return "image/webp";
  if (ext.endsWith(".bmp")) return "image/bmp";
  return "image/png";
}

export type OutputPreviewState = {
  kind: OutputPreviewKind;
  title: string;
  /** markdown / html 正文，或 pdf/image 的 data URL */
  content: string;
  /** 已落盘路径（可复制） */
  path?: string;
};
