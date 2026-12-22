// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { ensureKatex } from "../src/renderer/markdown";
import {
  buildMarkdownDocumentHtml,
  buildSelfContainedHtml,
  buildSessionExportHtml,
  escapeHtml,
  prepareKatexCssForExport,
  safeExportBasename,
  snapshotThemeCssVars,
} from "../src/renderer/markdown-html-export";

describe("markdown HTML export ", () => {
  beforeAll(async () => {
    await ensureKatex();
  });

  it("prepareKatexCssForExport strips @font-face and external font urls", () => {
    const raw =
      '@font-face{font-family:KaTeX_Main;src:url(fonts/KaTeX_Main-Regular.woff2) format("woff2")}.katex{color:red}';
    const out = prepareKatexCssForExport(raw);
    expect(out).not.toMatch(/@font-face/);
    expect(out).not.toMatch(/url\(fonts\//);
    expect(out).toContain(".katex{color:red}");
    expect(out).toMatch(/Times New Roman/);
  });

  it("buildSelfContainedHtml is mobile-friendly and self-contained", () => {
    const html = buildSelfContainedHtml({
      title: "Demo <Title>",
      bodyHtml: '<div class="md-body"><p>hello</p></div>',
      themeVars: {
        "--bg-0": "#111",
        "--text-0": "#eee",
        "--accent": "#3ecfc4",
      },
      katexCss: ".katex{color:inherit}",
    });
    expect(html).toMatch(/<!DOCTYPE html>/i);
    expect(html).toContain('name="viewport"');
    expect(html).toContain("width=device-width");
    expect(html).toContain("Demo &lt;Title&gt;");
    expect(html).toContain("--bg-0: #111");
    expect(html).toContain("--accent: #3ecfc4");
    expect(html).not.toMatch(/https?:\/\/cdn/i);
    expect(html).not.toMatch(/type=["']module["']/i);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("hello");
  });

  it("buildMarkdownDocumentHtml reuses sanitized renderMarkdown + KaTeX", async () => {
    const md = `| A | B |
| --- | --- |
| 1 | 2 |

Energy $E=mc^2$ and <script>alert(1)</script>`;
    const html = await buildMarkdownDocumentHtml({
      title: "report",
      markdown: md,
      themeVars: snapshotThemeCssVars(),
    });
    expect(html).toMatch(/<table[\s>]/i);
    expect(html).toContain('class="katex"');
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).not.toContain("alert(1)");
  });

  it("buildSessionExportHtml renders assistant markdown and escapes user text", async () => {
    const html = await buildSessionExportHtml({
      title: "会话",
      kernel: "llm",
      cwd: "/tmp/proj",
      items: [
        { kind: "user", text: "hi <b>x</b>" },
        { kind: "assistant", text: "Answer $$\\frac{1}{2}$$" },
      ],
      toolLines: ["read [done]"],
      themeVars: { "--bg-0": "#000", "--text-0": "#fff" },
    });
    expect(html).toContain("hi &lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("katex-display");
    expect(html).toContain("read [done]");
    expect(html).toContain("Kernel: llm");
  });

  it("escapeHtml / safeExportBasename helpers", () => {
    expect(escapeHtml(`a&b<"x`)).toBe("a&amp;b&lt;&quot;x");
    expect(safeExportBasename("hello/world!!", "x")).toBe("hello_world");
    expect(safeExportBasename("@@@", "fallback")).toBe("fallback");
  });
});
