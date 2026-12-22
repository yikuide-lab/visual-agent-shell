/**
 * Self-contained HTML export for markdown (chat session / workflow delivery).
 * Reuses renderMarkdown (+ KaTeX). No CDN / ESM in the output; sanitize stays in renderMarkdown.
 */

import katexMinCss from "katex/dist/katex.min.css?raw";
import { ensureKatex, renderMarkdown } from "./markdown";

/** Theme tokens snapshotted into the exported document `:root`. */
export const EXPORT_THEME_VAR_KEYS = [
  "--bg-0",
  "--bg-1",
  "--bg-2",
  "--bg-3",
  "--border",
  "--border-soft",
  "--border-1",
  "--border-strong",
  "--text-0",
  "--text-1",
  "--text-2",
  "--accent",
  "--accent-soft",
  "--accent-ink",
  "--green",
  "--amber",
  "--red",
  "--purple",
  "--radius",
  "--radius-s",
  "--radius-xs",
  "--mono",
  "--sans",
  "--ui-font-scale",
  "--ui-chat-font",
] as const;

const FALLBACK_THEME: Record<(typeof EXPORT_THEME_VAR_KEYS)[number], string> = {
  "--bg-0": "#0b0f14",
  "--bg-1": "#141a23",
  "--bg-2": "#1b2431",
  "--bg-3": "#242f40",
  "--border": "#2a3444",
  "--border-soft": "#212a38",
  "--border-1": "#29364a",
  "--border-strong": "#3a4658",
  "--text-0": "#eef3f8",
  "--text-1": "#9aa8b8",
  "--text-2": "#8597af",
  "--accent": "#3ecfc4",
  "--accent-soft": "rgba(62, 207, 196, 0.14)",
  "--accent-ink": "#06201c",
  "--green": "#3dcf8f",
  "--amber": "#e8b15a",
  "--red": "#ef6b6b",
  "--purple": "#8b9cf7",
  "--radius": "10px",
  "--radius-s": "8px",
  "--radius-xs": "6px",
  "--mono": '"SF Mono", "JetBrains Mono", "Cascadia Code", Consolas, monospace',
  "--sans":
    '-apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", Roboto, sans-serif',
  "--ui-font-scale": "1",
  "--ui-chat-font": "1",
};

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Read live CSS variables from the app root (breeze / Appearance applied). */
export function snapshotThemeCssVars(
  el: { style: CSSStyleDeclaration } | null | undefined = typeof document !== "undefined"
    ? document.documentElement
    : null,
): Record<string, string> {
  const out: Record<string, string> = { ...FALLBACK_THEME };
  if (!el || typeof getComputedStyle !== "function") return out;
  const cs = getComputedStyle(el as unknown as Element);
  for (const key of EXPORT_THEME_VAR_KEYS) {
    const v = cs.getPropertyValue(key).trim();
    if (v) out[key] = v;
  }
  return out;
}

function themeVarsToCss(vars: Record<string, string>): string {
  const lines = Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`);
  return `:root {\n${lines.join("\n")}\n}`;
}

/**
 * Drop @font-face (relative font URLs break offline / WeChat).
 * Map KaTeX families to system math/serif stacks so X5 can still paint glyphs.
 */
export function prepareKatexCssForExport(rawCss: string): string {
  const stripped = rawCss.replace(/@font-face\{[^}]*\}/g, "");
  const fallbacks = `
.katex,.katex *{font-family:"Times New Roman","STIX Two Math","Cambria Math","Latin Modern Math",serif!important}
.katex-display{overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch}
`.trim();
  return `${stripped}\n${fallbacks}`;
}

/** Markdown chrome + hljs tokens — mirrors styles.css rules, scoped to `.md-body`. */
export function markdownExportChromeCss(): string {
  return `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{
  margin:0;
  font-family:var(--sans);
  font-size:calc(16px * var(--ui-font-scale, 1) * var(--ui-chat-font, 1));
  line-height:1.65;
  color:var(--text-0);
  background:var(--bg-0);
  -webkit-font-smoothing:antialiased;
  word-wrap:break-word;
  overflow-wrap:anywhere;
}
.export-wrap{max-width:42rem;margin:0 auto;padding:1.25rem 1rem 2.5rem}
.export-meta{font-size:0.85em;color:var(--text-2);margin:0 0 1.25rem;padding-bottom:0.75rem;border-bottom:1px solid var(--border-soft)}
.export-meta h1{margin:0 0 0.4em;font-size:1.35em;color:var(--text-0);font-weight:650}
.export-meta p{margin:0.2em 0}
.msg{margin:1.1rem 0}
.msg-role{font-size:0.75em;font-weight:650;letter-spacing:0.04em;color:var(--text-2);margin:0 0 0.35em;text-transform:uppercase}
.msg.user .msg-body{
  white-space:pre-wrap;
  background:var(--bg-2);
  border:1px solid var(--border-soft);
  border-radius:var(--radius);
  padding:0.75em 1em;
  color:var(--text-0);
}
.msg.assistant .md-body,.md-body{
  background:var(--bg-2);
  border:1px solid var(--border-soft);
  border-radius:var(--radius);
  padding:0.75em 1em;
  overflow-x:auto;
  -webkit-overflow-scrolling:touch;
  color:var(--text-0);
}
.md-body p{margin:0.4em 0}
.md-body pre{
  background:var(--bg-0);
  border:1px solid var(--border-soft);
  border-radius:var(--radius-s);
  padding:0.7em 0.85em;
  overflow-x:auto;
  -webkit-overflow-scrolling:touch;
  margin:0.5em 0;
  font-family:var(--mono);
  font-size:0.9em;
  color:var(--text-0);
}
.md-body code{
  font-family:var(--mono);
  font-size:0.92em;
  background:var(--bg-3);
  color:var(--text-0);
  padding:0.05em 0.35em;
  border-radius:var(--radius-xs);
}
.md-body pre code{background:transparent;padding:0}
.md-body ul,.md-body ol{padding-left:1.4em;margin:0.4em 0}
.md-body h1,.md-body h2,.md-body h3{margin:0.6em 0 0.3em;font-size:1.05em}
.md-body a{color:var(--accent);text-decoration:underline;text-underline-offset:0.15em}
.md-body blockquote{
  margin:0.5em 0;
  padding:0.15em 0 0.15em 0.85em;
  border-left:3px solid var(--border-strong);
  color:var(--text-1);
}
.md-body table{
  border-collapse:collapse;
  width:max-content;
  max-width:100%;
  margin:0.55em 0;
  font-size:0.92em;
  line-height:1.45;
}
.md-body th,.md-body td{
  border:1px solid var(--border);
  padding:0.35em 0.65em;
  text-align:left;
  vertical-align:top;
}
.md-body th{background:var(--bg-3);color:var(--text-0);font-weight:600}
.md-body tr:nth-child(even) td{background:color-mix(in srgb, var(--bg-3) 45%, transparent)}
.md-body td{color:var(--text-0)}
.md-body .katex{color:inherit;font-size:1.05em}
.md-body .katex-display{margin:0.65em 0;overflow-x:auto;overflow-y:hidden;color:inherit}
.md-body .katex-error{color:var(--red);font-size:0.92em}
.hljs{color:var(--text-0);background:transparent}
.hljs-comment,.hljs-quote{color:var(--text-2);font-style:italic}
.hljs-keyword,.hljs-selector-tag,.hljs-literal,.hljs-doctag,.hljs-formula{color:var(--purple)}
.hljs-string,.hljs-regexp,.hljs-addition,.hljs-attribute{color:var(--green)}
.hljs-number,.hljs-symbol,.hljs-bullet,.hljs-link{color:var(--amber)}
.hljs-title,.hljs-section,.hljs-name,.hljs-selector-id,.hljs-selector-class{
  color:color-mix(in srgb, var(--accent) 40%, var(--text-0));
}
.hljs-type,.hljs-built_in,.hljs-class .hljs-title{
  color:color-mix(in srgb, var(--amber) 70%, var(--text-0));
}
.hljs-attr,.hljs-variable,.hljs-template-variable{
  color:color-mix(in srgb, var(--accent) 65%, var(--text-0));
}
.hljs-meta,.hljs-params{color:var(--text-1)}
.hljs-emphasis{font-style:italic}
.hljs-strong{font-weight:700}
.hljs-deletion{color:var(--red)}
details.thought{margin:0.8em 0;color:var(--text-1);font-size:0.9em}
details.thought summary{cursor:pointer;color:var(--purple)}
`.trim();
}

export type HtmlExportOptions = {
  title: string;
  /** Already-sanitized HTML body fragments (joined). Prefer over raw markdown when composing multi-part sessions. */
  bodyHtml: string;
  themeVars?: Record<string, string>;
  /** Override KaTeX CSS (tests); default is packaged min.css with fonts stripped. */
  katexCss?: string;
  /** Page chrome CSS; default markdownExportChromeCss(). Report layout passes its own. */
  chromeCss?: string;
  metaHtml?: string;
  /**
   * When false, emit bodyHtml only (no .export-wrap / default title meta).
   * Used by report-document sheet layout.
   */
  wrap?: boolean;
};

/** Assemble a single-file HTML document (mobile viewport, no external scripts/CDN). */
export function buildSelfContainedHtml(opts: HtmlExportOptions): string {
  const title = opts.title.trim() || "export";
  const vars = opts.themeVars ?? snapshotThemeCssVars();
  const katexCss = prepareKatexCssForExport(opts.katexCss ?? katexMinCss);
  const chrome = opts.chromeCss ?? markdownExportChromeCss();
  const wrap = opts.wrap !== false;
  const meta =
    opts.metaHtml !== undefined
      ? opts.metaHtml
      : `<div class="export-meta"><h1>${escapeHtml(title)}</h1></div>`;
  const bodyInner = wrap
    ? `<div class="export-wrap">\n${meta}\n${opts.bodyHtml}\n</div>`
    : `${meta}${opts.bodyHtml}`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=3, viewport-fit=cover"/>
<meta name="format-detection" content="telephone=no"/>
<meta http-equiv="X-UA-Compatible" content="IE=edge"/>
<title>${escapeHtml(title)}</title>
<style>
${themeVarsToCss(vars)}
${chrome}
${katexCss}
</style>
</head>
<body>
${bodyInner}
</body>
</html>
`;
}

/** Render markdown → sanitized HTML, waiting for KaTeX when formulas are present. */
export async function renderMarkdownForExport(text: string): Promise<string> {
  await ensureKatex();
  return renderMarkdown(text || "");
}

export type SessionExportItem =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "thought"; text: string };

export async function buildSessionExportHtml(input: {
  title: string;
  kernel?: string;
  cwd?: string;
  exportedAt?: string;
  items: SessionExportItem[];
  toolLines?: string[];
  themeVars?: Record<string, string>;
}): Promise<string> {
  await ensureKatex();
  const parts: string[] = [];
  for (const it of input.items) {
    if (it.kind === "user") {
      parts.push(
        `<section class="msg user"><div class="msg-role">User</div><div class="msg-body">${escapeHtml(it.text)}</div></section>`,
      );
    } else if (it.kind === "assistant") {
      const html = renderMarkdown(it.text);
      parts.push(
        `<section class="msg assistant"><div class="msg-role">Assistant</div><div class="md-body">${html}</div></section>`,
      );
    } else {
      parts.push(
        `<details class="thought"><summary>Thought</summary><div class="msg-body">${escapeHtml(it.text)}</div></details>`,
      );
    }
  }
  if (input.toolLines && input.toolLines.length > 0) {
    const lis = input.toolLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("");
    parts.push(`<section class="msg"><div class="msg-role">Tools</div><ul>${lis}</ul></section>`);
  }

  const when = input.exportedAt ?? new Date().toLocaleString();
  const metaBits = [
    input.kernel ? `<p>Kernel: ${escapeHtml(input.kernel)}</p>` : "",
    input.cwd ? `<p>CWD: ${escapeHtml(input.cwd)}</p>` : "",
    `<p>Exported: ${escapeHtml(when)}</p>`,
  ]
    .filter(Boolean)
    .join("\n");

  return buildSelfContainedHtml({
    title: input.title,
    bodyHtml: parts.join("\n"),
    themeVars: input.themeVars,
    metaHtml: `<div class="export-meta"><h1>${escapeHtml(input.title)}</h1>\n${metaBits}</div>`,
  });
}

/** Build HTML for a single markdown document (workflow delivery / artifact). */
export async function buildMarkdownDocumentHtml(input: {
  title: string;
  markdown: string;
  themeVars?: Record<string, string>;
  chromeCss?: string;
  wrap?: boolean;
}): Promise<string> {
  const html = await renderMarkdownForExport(input.markdown);
  return buildSelfContainedHtml({
    title: input.title,
    bodyHtml: `<div class="md-body">${html}</div>`,
    themeVars: input.themeVars,
    chromeCss: input.chromeCss,
    wrap: input.wrap,
  });
}

/** Same Blob + anchor download pattern as session Markdown export. */
export function downloadTextFile(
  filename: string,
  content: string,
  mime = "text/html;charset=utf-8",
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function safeExportBasename(title: string, fallback = "export"): string {
  const base = title.replace(/[^\w一-鿿-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return base || fallback;
}
