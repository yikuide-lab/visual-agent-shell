#!/usr/bin/env node
/**
 * 工作流节点专用：写出规程 Soft Teal 纸面报告 HTML（自包含，无 CDN）。
 *
 * 用法见 docs/workflow-report-document.md
 *
 * Env:
 *   STEP_OUTPUTS  JSON object of stepId → text
 *
 * CLI:
 *   --title <str>
 *   --kicker <str>          default 工作流报告
 *   --question-step <id>    from STEP_OUTPUTS
 *   --body-step <id>        from STEP_OUTPUTS (required unless --body-file)
 *   --question-file <path>
 *   --body-file <path>
 *   --dest <path>           required
 *   --meta <str>            repeatable extra meta line
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LIGHT = {
  "--bg-0": "#ffffff",
  "--bg-1": "#f2f6f7",
  "--bg-3": "#e6eef0",
  "--border": "#c5d2d6",
  "--border-soft": "#dbe4e7",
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
};

const CHROME = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
@page{margin:18mm 16mm}
body{
  margin:0;font-family:var(--sans);font-size:15px;line-height:1.7;
  color:var(--text-0);background:#e8eef0;-webkit-font-smoothing:antialiased;
  word-wrap:break-word;overflow-wrap:anywhere;
}
.report-sheet{
  max-width:48rem;margin:1.25rem auto 2.5rem;padding:2.25rem 2.4rem 2.75rem;
  background:var(--bg-0);border:1px solid var(--border-soft);
  box-shadow:0 1px 2px rgba(10,74,88,0.04),0 8px 24px rgba(10,74,88,0.06);
}
.report-header{margin:0 0 1.75rem;padding-bottom:1rem;border-bottom:2.5px solid var(--accent)}
.report-kicker{margin:0 0 0.5rem;font-size:0.72rem;font-weight:600;letter-spacing:0.1em;color:var(--accent);display:flex;align-items:center;gap:0.75rem}
.report-kicker::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,var(--border-strong),transparent);opacity:0.55}
.report-header h1{margin:0;font-family:var(--serif);font-size:1.65rem;font-weight:700;line-height:1.35;color:var(--text-0)}
.report-meta{margin:0.65rem 0 0;font-size:0.82rem;color:var(--text-2)}
.report-meta span+span::before{content:" · ";margin:0 0.15em}
.report-section{margin:1.6rem 0 0}
.report-section>h2{margin:0 0 0.85rem;padding:0.35rem 0.7rem;font-size:0.92rem;font-weight:700;letter-spacing:0.03em;color:var(--accent-ink);background:var(--accent);border-radius:var(--radius-xs)}
.report-section.question .report-q{margin:0;padding:0.85rem 1rem;background:var(--bg-1);border-left:3px solid var(--accent);white-space:pre-wrap;font-size:0.95rem}
.md-body p{margin:0.55em 0}
.md-body h1,.md-body h2,.md-body h3,.md-body h4{font-family:var(--serif);margin:1.15em 0 0.45em;line-height:1.35;font-weight:700}
.md-body h1{font-size:1.35em}
.md-body h2{font-size:1.12em;color:var(--accent);border-bottom:1px solid var(--border);padding-bottom:0.25em}
.md-body h3{font-size:1.05em;color:var(--text-1)}
.md-body ul,.md-body ol{padding-left:1.45em;margin:0.5em 0}
.md-body a{color:var(--accent);text-decoration:underline;text-underline-offset:0.15em}
.md-body blockquote{margin:0.7em 0;padding:0.2em 0 0.2em 0.9em;border-left:3px solid var(--accent);color:var(--text-1);background:var(--accent-soft)}
.md-body pre{background:var(--bg-1);border:1px solid var(--border);border-radius:var(--radius-s);padding:0.75em 0.9em;overflow-x:auto;margin:0.65em 0;font-family:var(--mono);font-size:0.86em}
.md-body code{font-family:var(--mono);font-size:0.9em;background:var(--bg-3);padding:0.08em 0.32em;border-radius:var(--radius-xs)}
.md-body pre code{background:transparent;padding:0}
.md-body table{border-collapse:collapse;width:100%;margin:0.75em 0;font-size:0.9em}
.md-body th,.md-body td{border:1px solid var(--border);padding:0.45em 0.7em;text-align:left;vertical-align:top}
.md-body th{background:var(--accent);color:var(--accent-ink);font-weight:600}
.md-body tr:nth-child(even) td{background:var(--bg-1)}
.report-footer{margin:2.25rem 0 0;padding-top:0.85rem;border-top:1px solid var(--border);font-size:0.75rem;color:var(--text-2)}
@media print{body{background:#fff}.report-sheet{margin:0;max-width:none;border:none;box-shadow:none;padding:0}}
`.trim();

export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Minimal markdown → HTML (no DOMPurify; node path trusts workflow outputs). */
export function simpleMarkdownToHtml(md) {
  const src = String(md ?? "").replace(/\r\n/g, "\n");
  const blocks = [];
  const lines = src.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      const code = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        `<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ""}>${escapeHtml(code.join("\n"))}</code></pre>`,
      );
      continue;
    }
    if (/^\|/.test(line) && i + 1 < lines.length && /^\|?\s*[-:| ]+\|/.test(lines[i + 1])) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) {
        rows.push(lines[i]);
        i += 1;
      }
      blocks.push(tableHtml(rows));
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) {
      const m = line.match(/^(#{1,6})\s+(.+)$/);
      const level = m[1].length;
      blocks.push(`<h${level}>${inlineMd(m[2])}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        q.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(`<blockquote><p>${inlineMd(q.join(" "))}</p></blockquote>`);
      continue;
    }
    if (/^[-*+]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      const ordered = /^\d+\.\s+/.test(line);
      const items = [];
      while (
        i < lines.length &&
        (ordered ? /^\d+\.\s+/.test(lines[i]) : /^[-*+]\s+/.test(lines[i]))
      ) {
        items.push(lines[i].replace(ordered ? /^\d+\.\s+/ : /^[-*+]\s+/, ""));
        i += 1;
      }
      const tag = ordered ? "ol" : "ul";
      blocks.push(`<${tag}>${items.map((t) => `<li>${inlineMd(t)}</li>`).join("")}</${tag}>`);
      continue;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s+|```|>\s?|[-*+]\s+|\d+\.\s+|\|)/.test(lines[i])) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push(`<p>${inlineMd(para.join(" "))}</p>`);
  }
  return blocks.join("\n") || "<p></p>";
}

function tableHtml(rows) {
  if (rows.length < 2) return `<p>${escapeHtml(rows.join("\n"))}</p>`;
  const parse = (row) =>
    row
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
  const head = parse(rows[0]);
  const body = rows.slice(2).map(parse);
  const th = head.map((c) => `<th>${inlineMd(c)}</th>`).join("");
  const tr = body
    .map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join("")}</tr>`)
    .join("");
  return `<table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
}

function inlineMd(text) {
  let s = escapeHtml(text);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  s = s.replace(
    /\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
    '<a href="$2" rel="noopener noreferrer">$1</a>',
  );
  return s;
}

export function buildReportHtml(input) {
  const title = String(input.title ?? "").trim() || "报告";
  const kicker = String(input.kicker ?? "工作流报告").trim();
  const when = input.exportedAt ?? new Date().toLocaleString();
  const bodyHtml = simpleMarkdownToHtml(input.bodyMarkdown ?? "");
  const question = String(input.question ?? "").trim();
  const metaLines = Array.isArray(input.metaLines) ? input.metaLines : [];
  const metaHtml = [...metaLines.map(escapeHtml), escapeHtml(when)]
    .map((p) => `<span>${p}</span>`)
    .join("");
  const questionBlock = question
    ? `<section class="report-section question"><h2>问题</h2><div class="report-q">${escapeHtml(question)}</div></section>`
    : "";
  const root = Object.entries(LIGHT)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(title)}</title>
<style>
:root {
${root}
}
${CHROME}
</style>
</head>
<body>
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
</body>
</html>
`;
}

function parseArgs(argv) {
  const out = { meta: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      return argv[i];
    };
    if (a === "--title") out.title = next();
    else if (a === "--kicker") out.kicker = next();
    else if (a === "--question-step") out.questionStep = next();
    else if (a === "--body-step") out.bodyStep = next();
    else if (a === "--question-file") out.questionFile = next();
    else if (a === "--body-file") out.bodyFile = next();
    else if (a === "--dest") out.dest = next();
    else if (a === "--meta") out.meta.push(next());
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function loadStepOutputs() {
  const raw = process.env.STEP_OUTPUTS;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    throw new Error("STEP_OUTPUTS 不是合法 JSON");
  }
}

export function resolveReportInput(args, envOutputs = loadStepOutputs()) {
  let question = "";
  let body = "";
  if (args.questionFile) {
    question = readFileSync(resolve(args.questionFile), "utf8");
  } else if (args.questionStep) {
    question = String(envOutputs[args.questionStep] ?? "");
  }
  if (args.bodyFile) {
    body = readFileSync(resolve(args.bodyFile), "utf8");
  } else if (args.bodyStep) {
    body = String(envOutputs[args.bodyStep] ?? "");
  }
  if (!body.trim() && !args.bodyFile && !args.bodyStep) {
    throw new Error("需要 --body-step 或 --body-file");
  }
  return {
    title: args.title || "报告",
    kicker: args.kicker,
    question,
    bodyMarkdown: body,
    metaLines: args.meta || [],
  };
}

function printHelp() {
  console.log(`workflow-report-doc.mjs — Light 报告 HTML

  --dest <path>              输出路径（必需）
  --title <str>
  --kicker <str>
  --question-step <id>       从 STEP_OUTPUTS 取问题
  --body-step <id>           从 STEP_OUTPUTS 取正文
  --question-file <path>
  --body-file <path>
  --meta <str>               可重复

环境变量 STEP_OUTPUTS=JSON
`);
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }
  if (!args.dest) {
    printHelp();
    console.error("错误: 缺少 --dest");
    return 1;
  }
  const input = resolveReportInput(args);
  const html = buildReportHtml(input);
  const dest = resolve(args.dest);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, html, "utf8");
  console.log(dest);
  return 0;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  main()
    .then((code) => process.exit(code ?? 0))
    .catch((err) => {
      console.error(String(err?.message ?? err));
      process.exit(1);
    });
}
