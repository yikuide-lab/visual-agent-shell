// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { ensureKatex } from "../src/renderer/markdown";
import {
  LIGHT_DOCUMENT_THEME,
  buildReportDocumentHtml,
  reportDocumentChromeCss,
} from "../src/renderer/report-document";
import {
  buildReportHtml,
  simpleMarkdownToHtml,
} from "../resources/workflow-report-doc.mjs";

describe("report-document (SOP Soft Teal)", () => {
  beforeAll(async () => {
    await ensureKatex();
  });

  it("LIGHT_DOCUMENT_THEME is paper white with SOP teal accent", () => {
    expect(LIGHT_DOCUMENT_THEME["--bg-0"]).toBe("#ffffff");
    expect(LIGHT_DOCUMENT_THEME["--text-0"]).toMatch(/^#1/);
    expect(LIGHT_DOCUMENT_THEME["--accent"]).toBe("#0a4a58");
    expect(LIGHT_DOCUMENT_THEME["--accent"]).not.toBe("#2563eb");
  });

  it("buildReportDocumentHtml uses report sheet and SOP tokens", async () => {
    const html = await buildReportDocumentHtml({
      title: "季度复盘",
      question: "本季进展如何？",
      bodyMarkdown: "## 结论\n\n整体达标。\n\n| A | B |\n| --- | --- |\n| 1 | 2 |",
      kicker: "工作流报告",
      exportedAt: "2026-10-12",
    });
    expect(html).toMatch(/<!DOCTYPE html>/i);
    expect(html).toContain('class="report-sheet"');
    expect(html).toContain('class="report-kicker"');
    expect(html).toContain("季度复盘");
    expect(html).toContain("本季进展如何？");
    expect(html).toContain("工作流报告");
    expect(html).toContain("--bg-0: #ffffff");
    expect(html).toContain("--accent: #0a4a58");
    expect(html).not.toContain("#2563eb");
    expect(html).not.toContain("--bg-0: #0a0e14");
    expect(html).toContain("规程 Soft Teal");
    expect(html).toContain(reportDocumentChromeCss().slice(0, 40));
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).toMatch(/<table[\s>]/i);
    expect(reportDocumentChromeCss()).toContain("background:#e8eef0");
    expect(reportDocumentChromeCss()).toMatch(/\.md-body th\{[\s\S]*?background:var\(--accent\)/);
  });

  it("omits question section when empty", async () => {
    const html = await buildReportDocumentHtml({
      title: "t",
      bodyMarkdown: "only body",
    });
    expect(html).not.toContain('class="report-section question"');
    expect(html).toContain("only body");
  });
});

describe("workflow-report-doc.mjs", () => {
  it("simpleMarkdownToHtml handles headings and code", () => {
    const html = simpleMarkdownToHtml("# Hi\n\n```js\nconst a = 1;\n```\n");
    expect(html).toContain("<h1>");
    expect(html).toContain("<pre>");
    expect(html).toContain("const a = 1;");
  });

  it("buildReportHtml matches SOP Soft Teal chrome", () => {
    const html = buildReportHtml({
      title: "节点报告",
      question: "Q?",
      bodyMarkdown: "**bold** 正文",
      exportedAt: "now",
    });
    expect(html).toContain("report-sheet");
    expect(html).toContain("report-kicker");
    expect(html).toContain("--bg-0: #ffffff");
    expect(html).toContain("--accent: #0a4a58");
    expect(html).not.toContain("#2563eb");
    expect(html).toContain("规程 Soft Teal");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("Q?");
  });
});
