// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ensureKatex,
  extractMath,
  looksLikeMath,
  renderMarkdown,
} from "../src/renderer/markdown";

const GFM_TABLE = `| Name | Qty |
| --- | ---: |
| apple | 3 |
| pear | 12 |
`;

describe("renderMarkdown GFM table", () => {
  it("parses pipe tables into table/th/td structure", () => {
    const html = renderMarkdown(GFM_TABLE);
    expect(html).toMatch(/<table[\s>]/i);
    expect(html).toMatch(/<thead[\s>]/i);
    expect(html).toMatch(/<th[\s>]/i);
    expect(html).toMatch(/<td[\s>]/i);
    expect(html).toContain("apple");
    expect(html).toContain("pear");
  });

  it("keeps table markup after DOMPurify sanitize", () => {
    const html = renderMarkdown(GFM_TABLE);
    // Sanitize must not strip structural tags (XSS hooks still apply to attrs).
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html.match(/<table\b/gi)?.length).toBe(1);
    expect((html.match(/<th\b/gi) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((html.match(/<td\b/gi) ?? []).length).toBeGreaterThanOrEqual(4);
  });
});

describe("markdown chrome CSS ", () => {
  // styles.css 已拆分为 styles/ 分片（UI 计划 §2.6）：按入口 @import 顺序拼接后断言。
  const entry = readFileSync(resolve(__dirname, "../src/renderer/styles.css"), "utf8");
  const imports = [...entry.matchAll(/@import\s+["'](.+?)["']\s*;/g)].map((m) => m[1]!);
  const css = imports.length
    ? imports
        .map((p) => readFileSync(resolve(__dirname, "../src/renderer", p), "utf8"))
        .join("\n")
    : entry;

  it("styles GFM tables for chat + workflow artifact surfaces", () => {
    expect(css).toMatch(/\.assistant-bubble\s+table\s*,\s*\n?\s*\.wf-artifact-md\s+table/);
    expect(css).toMatch(/\.assistant-bubble\s*\{[^}]*overflow-x:\s*auto/s);
    expect(css).toMatch(/\.wf-artifact-md\s*\{[^}]*overflow-x:\s*auto/s);
  });

  it("uses CSS vars for pre/code/hljs chrome instead of hard-coded pre bg", () => {
    expect(css).not.toMatch(/\.assistant-bubble\s+pre\s*\{[^}]*background:\s*#0b0e14/s);
    expect(css).toMatch(/\.assistant-bubble\s+pre\s*,[\s\S]*?background:\s*var\(--bg-0\)/);
    expect(css).toMatch(/\.hljs-keyword[^\{]*\{[^}]*var\(--purple\)/s);
    expect(css).toMatch(/\.assistant-bubble\s+pre\s*,[\s\S]*?font-size:\s*0\.9em/);
    expect(css).toMatch(/\.wf-artifact-md\s*\{[^}]*font-size:\s*0\.92em/s);
  });

  it("theme-friendly KaTeX rules for chat + workflow artifact", () => {
    expect(css).toMatch(
      /\.assistant-bubble\s+\.katex\s*,\s*\n?\s*\.wf-artifact-md\s+\.katex[\s\S]*?color:\s*inherit/,
    );
  });

  it("restores heading hierarchy and packaged block chrome", () => {
    // H1–H3 不再塌成同一字号
    expect(css).not.toMatch(
      /\.assistant-bubble\s+h1\s*,\s*\.assistant-bubble\s+h2\s*,\s*\.assistant-bubble\s+h3\s*\{[^}]*font-size:\s*1\.05em/s,
    );
    expect(css).toMatch(/\.assistant-bubble\s+h1[\s\S]*?font-size:\s*1\.42em/);
    expect(css).toMatch(/\.assistant-bubble\s+h2[\s\S]*?font-size:\s*1\.22em/);
    expect(css).toMatch(/\.assistant-bubble\s+h3[\s\S]*?font-size:\s*1\.1em/);
    // 引用/表格有包裹感
    expect(css).toMatch(/\.assistant-bubble\s+blockquote[\s\S]*?background:/);
    expect(css).toMatch(/\.assistant-bubble\s+table[\s\S]*?border-radius:\s*var\(--radius-s\)/);
  });
});

describe("renderMarkdown KaTeX ", () => {
  beforeAll(async () => {
    await ensureKatex();
  });

  it("renders inline $...$ and display $$...$$", () => {
    const inline = renderMarkdown("Energy $E=mc^2$ inline.");
    expect(inline).toContain('class="katex"');
    expect(inline).toContain("<math");
    expect(inline).not.toContain("$E=mc^2$");

    const display = renderMarkdown("See:\n\n$$\\frac{a}{b}$$\n\nDone.");
    expect(display).toContain("katex-display");
    expect(display).toContain("<math");
    expect(display).toMatch(/<mi>a<\/mi>/);
  });

  it("renders \\(...\\) and \\[...\\] delimiters", () => {
    const inline = renderMarkdown("Use \\(x^2\\) here.");
    expect(inline).toContain('class="katex"');
    expect(inline).toContain("<msup");

    const display = renderMarkdown("Block:\n\n\\[a+b\\]\n");
    expect(display).toContain("katex-display");
    expect(display).toContain("<math");
  });

  it("keeps KaTeX / MathML after DOMPurify sanitize", () => {
    const html = renderMarkdown("$$\\sqrt{\\frac{1}{x}}$$");
    expect(html).toContain('class="katex"');
    expect(html).toContain("<semantics");
    expect(html).toContain("<annotation");
    expect(html).toContain("<math");
    expect(html.toLowerCase()).not.toContain("<script");
    // Stretchy radical may emit SVG; must not be stripped.
    expect(html.includes("<svg") || html.includes("katex")).toBe(true);
  });

  it("renders concentrations that start with a digit and TeX units", () => {
    const html = renderMarkdown("若底层低于 $2.0\\text{ mg/L}$,需立即在夜间增配长效底层增氧颗粒");
    expect(html).toContain('class="katex"');
    expect(html).toContain("<mtext");
    expect(html).toContain("mg/L");
    expect(html).not.toContain("katex-error");
    expect(html).not.toContain("$2.0\\text");
    expect(html).toContain("需立即在夜间增配长效底层增氧颗粒");
    expect(looksLikeMath("低于 $2.0\\text{ mg/L}$")).toBe(true);
  });

  it("joins TeX split by newlines inside \text and still renders", () => {
    const src = "$2.5 \\sim 3.9\\text{\nmg/L}∣< 2.5\\text{\nmg/L}$";
    const { parts } = extractMath(src);
    expect(parts).toHaveLength(1);
    expect(parts[0]?.tex).toBe("2.5 \\sim 3.9\\text{ mg/L}∣< 2.5\\text{ mg/L}");
    const html = renderMarkdown(src);
    expect(html).toContain('class="katex"');
    expect(html).toContain("mg/L");
    expect(html).not.toContain("katex-error");
    expect(html).not.toContain("$2.5");
  });

  it("does not treat currency-like $12.99 as math", () => {
    const html = renderMarkdown("Price is $12.99 today.");
    expect(html).toContain("$12.99");
    expect(html).not.toContain('class="katex"');
    expect(looksLikeMath("Price is $12.99 today.")).toBe(false);
  });

  it("skips math delimiters inside fenced code", () => {
    const md = "```js\nconst x = \"$E=mc^2$\";\n```\n";
    const { parts } = extractMath(md);
    expect(parts).toHaveLength(0);
    const html = renderMarkdown(md);
    expect(html).toContain("$E=mc^2$");
    expect(html).not.toContain('class="katex"');
  });

  it("renders mhchem chemistry \\ce{...} (Geany-aligned)", () => {
    const html = renderMarkdown("水：\\(\\ce{H2O}\\)；燃烧：\\(\\ce{2H2 + O2 -> 2H2O}\\)");
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("katex-error");
    // 可见 HTML 层应展开化学式（MathML annotation 仍保留源 TeX，不能拿来否定）
    expect(html).toMatch(/katex-html[\s\S]*mord mathrm">H/);
    expect(html).toMatch(/katex-html[\s\S]*mord mathrm">O/);
    expect(html).toMatch(/katex-html[\s\S]*mrel/);
  });

  it("renders physics shim macros \\dv / \\qty / \\abs (Geany-aligned)", () => {
    const html = renderMarkdown("导数 \\(\\dv{y}{x}\\)，量 \\(\\qty{9.81}{m/s^2}\\)，绝对值 \\(\\abs{x}\\)");
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("katex-error");
    expect(html).toContain("<mfrac");
    expect(html).toMatch(/katex-html[\s\S]*9\.81/);
    expect(html).toMatch(/katex-html[\s\S]*delimcenter/);
  });

  it("treats $1+1=2$ as math (Geany equals heuristic) but not $5-$10", () => {
    expect(extractMath("$1+1=2$").parts).toHaveLength(1);
    const html = renderMarkdown("算式 $1+1=2$ 成立");
    expect(html).toContain('class="katex"');
    const money = renderMarkdown("区间 $5-$10 美元");
    expect(money).toContain("$5");
    expect(money).not.toContain('class="katex"');
  });
});
