/**
 * 工作流 / 节点专用「报告文档」组装：规程 Soft Teal 纸面样式，适合 PDF/打印/分享。
 * 配色参考 SOP 规程类文档（青绿强调、浅灰页边）；与 Appearance / 深色壳层解耦。
 */

import {
  buildSelfContainedHtml,
  escapeHtml,
  renderMarkdownForExport,
  type HtmlExportOptions,
} from "./markdown-html-export";

/** 规程 Soft Teal 主题（非应用壳层皮肤）。 */
export const LIGHT_DOCUMENT_THEME: Record<string, string> = {
  "--bg-0": "#ffffff",
  "--bg-1": "#f2f6f7",
  "--bg-2": "#ffffff",
  "--bg-3": "#e6eef0",
  "--border": "#c5d2d6",
  "--border-soft": "#dbe4e7",
  "--border-1": "#b4c4c9",
  "--border-strong": "#7a9aa3",
  "--text-0": "#1a2428",
  "--text-1": "#3d4f56",
  "--text-2": "#5f737a",
  "--accent": "#0a4a58",
  "--accent-soft": "rgba(10, 74, 88, 0.1)",
  "--accent-ink": "#ffffff",
  "--green": "#147a3d",
  "--amber": "#a85a0a",
  "--red": "#a81c1c",
  "--purple": "#4a3d6b",
  "--radius": "6px",
  "--radius-s": "4px",
  "--radius-xs": "3px",
  "--mono":
    'ui-monospace, "SF Mono", "Cascadia Code", "Segoe UI Mono", Consolas, monospace',
  "--sans":
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  "--serif":
    '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "SimSun", Georgia, "Times New Roman", serif',
  "--ui-font-scale": "1",
  "--ui-chat-font": "1",
};

/**
 * 规程纸面 chrome：青绿页眉/表头、清晰层级；避免蓝紫科技感。
 */
export function reportDocumentChromeCss(): string {
  return `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
@page{margin:18mm 16mm}
body{
  margin:0;
  font-family:var(--sans);
  font-size:15px;
  line-height:1.7;
  color:var(--text-0);
  background:#e8eef0;
  -webkit-font-smoothing:antialiased;
  word-wrap:break-word;
  overflow-wrap:anywhere;
}
.report-sheet{
  max-width:48rem;
  margin:1.25rem auto 2.5rem;
  padding:2.25rem 2.4rem 2.75rem;
  background:var(--bg-0);
  color:var(--text-0);
  border:1px solid var(--border-soft);
  box-shadow:0 1px 2px rgba(10,74,88,0.04),0 8px 24px rgba(10,74,88,0.06);
}
.report-header{
  margin:0 0 1.75rem;
  padding-bottom:1rem;
  border-bottom:2.5px solid var(--accent);
}
.report-kicker{
  margin:0 0 0.5rem;
  font-size:0.72rem;
  font-weight:600;
  letter-spacing:0.1em;
  color:var(--accent);
  display:flex;
  align-items:center;
  gap:0.75rem;
}
.report-kicker::after{
  content:"";
  flex:1;
  height:1px;
  background:linear-gradient(90deg,var(--border-strong),transparent);
  opacity:0.55;
}
.report-header h1{
  margin:0;
  font-family:var(--serif);
  font-size:1.65rem;
  font-weight:700;
  line-height:1.35;
  letter-spacing:-0.01em;
  color:var(--text-0);
}
.report-meta{
  margin:0.65rem 0 0;
  font-size:0.82rem;
  color:var(--text-2);
}
.report-meta span+span::before{content:" · ";margin:0 0.15em}
.report-section{margin:1.6rem 0 0}
.report-section>h2{
  margin:0 0 0.85rem;
  padding:0.35rem 0.7rem;
  font-size:0.92rem;
  font-weight:700;
  letter-spacing:0.03em;
  color:var(--accent-ink);
  background:var(--accent);
  border-radius:var(--radius-xs);
}
.report-section.question .report-q{
  margin:0;
  padding:0.85rem 1rem;
  background:var(--bg-1);
  border-left:3px solid var(--accent);
  color:var(--text-0);
  white-space:pre-wrap;
  font-size:0.95rem;
  line-height:1.65;
}
.md-body{
  background:transparent;
  border:none;
  border-radius:0;
  padding:0;
  overflow-x:auto;
  color:var(--text-0);
}
.md-body p{margin:0.55em 0}
.md-body h1,.md-body h2,.md-body h3,.md-body h4{
  font-family:var(--serif);
  margin:1.15em 0 0.45em;
  line-height:1.35;
  color:var(--text-0);
  font-weight:700;
}
.md-body h1{font-size:1.35em}
.md-body h2{
  font-size:1.12em;
  color:var(--accent);
  border-bottom:1px solid var(--border);
  padding-bottom:0.25em;
}
.md-body h3{font-size:1.05em;color:var(--text-1)}
.md-body ul,.md-body ol{padding-left:1.45em;margin:0.5em 0}
.md-body li{margin:0.2em 0}
.md-body a{color:var(--accent);text-decoration:underline;text-underline-offset:0.15em}
.md-body blockquote{
  margin:0.7em 0;
  padding:0.2em 0 0.2em 0.9em;
  border-left:3px solid var(--accent);
  color:var(--text-1);
  background:var(--accent-soft);
}
.md-body pre{
  background:var(--bg-1);
  border:1px solid var(--border);
  border-radius:var(--radius-s);
  padding:0.75em 0.9em;
  overflow-x:auto;
  margin:0.65em 0;
  font-family:var(--mono);
  font-size:0.86em;
  line-height:1.5;
  color:var(--text-0);
}
.md-body code{
  font-family:var(--mono);
  font-size:0.9em;
  background:var(--bg-3);
  color:var(--text-0);
  padding:0.08em 0.32em;
  border-radius:var(--radius-xs);
}
.md-body pre code{background:transparent;padding:0}
.md-body table{
  border-collapse:collapse;
  width:100%;
  max-width:100%;
  margin:0.75em 0;
  font-size:0.9em;
  line-height:1.45;
}
.md-body th,.md-body td{
  border:1px solid var(--border);
  padding:0.45em 0.7em;
  text-align:left;
  vertical-align:top;
}
.md-body th{
  background:var(--accent);
  color:var(--accent-ink);
  font-weight:600;
}
.md-body tr:nth-child(even) td{background:var(--bg-1)}
.md-body .katex{color:inherit;font-size:1.05em}
.md-body .katex-display{margin:0.75em 0;overflow-x:auto;overflow-y:hidden}
.md-body .katex-error{color:var(--red);font-size:0.92em}
.hljs{color:var(--text-0);background:transparent}
.hljs-comment,.hljs-quote{color:var(--text-2);font-style:italic}
.hljs-keyword,.hljs-selector-tag,.hljs-literal{color:var(--purple)}
.hljs-string,.hljs-regexp,.hljs-attr{color:var(--green)}
.hljs-number{color:var(--amber)}
.report-footer{
  margin:2.25rem 0 0;
  padding-top:0.85rem;
  border-top:1px solid var(--border);
  font-size:0.75rem;
  color:var(--text-2);
}
@media print{
  body{background:#fff}
  .report-sheet{
    margin:0;
    max-width:none;
    border:none;
    box-shadow:none;
    padding:0;
  }
}
`.trim();
}

export type ReportDocumentInput = {
  title: string;
  /** 用户问题（纯文本或 markdown） */
  question?: string;
  /** 产出正文（markdown） */
  bodyMarkdown: string;
  /** 页眉小字，默认「工作流报告」 */
  kicker?: string;
  exportedAt?: string;
  /** 额外 meta 行（如工作流名） */
  metaLines?: string[];
};

/**
 * 组装规程风报告 HTML。导出 PDF/PNG/HTML 共用此布局。
 */
export async function buildReportDocumentHtml(input: ReportDocumentInput): Promise<string> {
  const title = input.title.trim() || "报告";
  const kicker = (input.kicker ?? "工作流报告").trim();
  const when = input.exportedAt ?? new Date().toLocaleString();
  const bodyHtml = await renderMarkdownForExport(input.bodyMarkdown || "");
  const question = input.question?.trim();

  const metaParts = [...(input.metaLines ?? []).map((l) => escapeHtml(l)), escapeHtml(when)];
  const metaHtml = metaParts.map((p) => `<span>${p}</span>`).join("");

  const questionBlock = question
    ? `<section class="report-section question"><h2>问题</h2><div class="report-q">${escapeHtml(question)}</div></section>`
    : "";

  const body = `
<article class="report-sheet">
  <header class="report-header">
    <p class="report-kicker">${escapeHtml(kicker)}</p>
    <h1>${escapeHtml(title)}</h1>
    <p class="report-meta">${metaHtml}</p>
  </header>
  ${questionBlock}
  <section class="report-section body">
    <h2>产出</h2>
    <div class="md-body">${bodyHtml}</div>
  </section>
  <footer class="report-footer">由 Visual Agent Shell 生成 · 文档样式（规程 Soft Teal）</footer>
</article>
`.trim();

  return buildSelfContainedHtml({
    title,
    bodyHtml: body,
    themeVars: LIGHT_DOCUMENT_THEME,
    chromeCss: reportDocumentChromeCss(),
    metaHtml: "",
    wrap: false,
  });
}

export type { HtmlExportOptions as ReportHtmlBuild };
