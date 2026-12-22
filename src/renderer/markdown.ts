import { Marked, marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import type { Tokens } from "marked";

marked.setOptions({ gfm: true, breaks: true });

/** KaTeX / MathML tags that must survive DOMPurify (default HTML profile strips many). */
const KATEX_MATH_TAGS = [
  "math",
  "semantics",
  "mrow",
  "mi",
  "mo",
  "mn",
  "msup",
  "msub",
  "msubsup",
  "mfrac",
  "msqrt",
  "mroot",
  "mtable",
  "mtr",
  "mtd",
  "mtext",
  "annotation",
  "mover",
  "munder",
  "munderover",
  "mmultiscripts",
  "mprescripts",
  "none",
  "mspace",
  "menclose",
  "mstyle",
  "mpadded",
  "mphantom",
  "ms",
  "merror",
] as const;

const KATEX_MATH_ATTRS = [
  "target",
  "rel",
  "encoding",
  "xmlns",
  "display",
  "mode",
  "stretchy",
  "scriptlevel",
  "mathvariant",
  "accent",
  "accentunder",
  "fence",
  "separator",
  "largeop",
  "movablelimits",
  "symmetric",
  "minsize",
  "maxsize",
  "lspace",
  "rspace",
  "depth",
  "height",
  "width",
  "voffset",
  "displaystyle",
  "columnalign",
  "columnspacing",
  "rowalign",
  "rowspacing",
  "linethickness",
  "columnspan",
  "rowspan",
] as const;

// 强制链接在新窗口/系统浏览器打开，防止点击导航走整个应用（主进程另有 will-navigate 兜底）
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.getAttribute("href")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

marked.use({
  renderer: {
    code({ text, lang }: Tokens.Code): string {
      const language = lang && hljs.getLanguage(lang) ? lang : "plaintext";
      let body: string;
      try {
        body = language === "plaintext" ? escapeHtml(text) : hljs.highlight(text, { language }).value;
      } catch {
        body = escapeHtml(text);
      }
      return `<pre class="hljs"><code class="hljs language-${escapeHtml(language)}">${body}</code></pre>`;
    },
  },
});

// 流式尾部专用引擎：不跑 hljs（长代码块流式期间每 tick 高亮是主线程大户），
// 仅在块闭合转入稳定区时用主引擎高亮一次。其余选项与主引擎一致。
const markedPlain = new Marked({ gfm: true, breaks: true });
markedPlain.use({
  renderer: {
    code({ text, lang }: Tokens.Code): string {
      const language = lang && hljs.getLanguage(lang) ? lang : "plaintext";
      return `<pre class="hljs"><code class="hljs language-${escapeHtml(language)}">${escapeHtml(text)}</code></pre>`;
    },
  },
});

type KatexApi = typeof import("katex").default;

let katexMod: KatexApi | null = null;
let katexLoading: Promise<KatexApi> | null = null;
let katexMhchemReady = false;
const katexReadyListeners = new Set<() => void>();

/**
 * Geany-markdown 同款物理宏 shim（KaTeX 无官方 physics 包）。
 * 见 /media/.../geany-markdown/src/math.c math_build_assets().
 */
export const KATEX_PHYSICS_MACROS: Readonly<Record<string, string>> = {
  "\\dv": "\\frac{d#1}{d#2}",
  "\\pdv": "\\frac{\\partial#1}{\\partial#2}",
  "\\pd": "\\frac{\\partial#1}{\\partial#2}",
  "\\qty": "#1\\,\\mathrm{#2}",
  "\\unit": "\\mathrm{#1}",
  "\\va": "\\vec{#1}",
  "\\vb": "\\mathbf{#1}",
  "\\vu": "\\hat{#1}",
  "\\abs": "\\left|#1\\right|",
  "\\avg": "\\langle#1\\rangle",
  "\\comm": "\\left[#1,#2\\right]",
};

/**
 * True when KaTeX is ready for renderMarkdown（含 mhchem 加载尝试结束）。
 * 注意：mhchem 失败时也会为 true（数学/物理仍可用）；化学宏可能缺失。
 */
export function isKatexReady(): boolean {
  return katexMod !== null && katexMhchemReady;
}

/** True when mhchem load attempt finished（成功或失败均 true，与 isKatexReady 同步）。 */
export function isKatexMhchemReady(): boolean {
  return katexMhchemReady;
}

/**
 * Lazy-load KaTeX (+ mhchem). Safe to call repeatedly.
 * CSS/fonts are imported from main.tsx so styles exist before first paint of math.
 */
function notifyKatexReady(): void {
  for (const cb of katexReadyListeners) {
    try {
      cb();
    } catch {
      /* ignore subscriber errors */
    }
  }
  katexReadyListeners.clear();
}

export function ensureKatex(): Promise<KatexApi> {
  if (katexMod && katexMhchemReady) return Promise.resolve(katexMod);
  if (katexMod && !katexMhchemReady) {
    return loadKatexMhchem().then(() => {
      notifyKatexReady();
      return katexMod!;
    });
  }
  if (!katexLoading) {
    katexLoading = import("katex").then(async (m) => {
      katexMod = m.default;
      await loadKatexMhchem();
      notifyKatexReady();
      return katexMod;
    });
  }
  return katexLoading;
}

async function loadKatexMhchem(): Promise<void> {
  if (katexMhchemReady) return;
  try {
    // Side-effect: registers \ce / \pu on the katex singleton.
    await import("katex/contrib/mhchem");
    katexMhchemReady = true;
  } catch {
    // Chemistry macros unavailable; math/physics still work.
    // Mark attempted so ensureKatex does not loop forever.
    katexMhchemReady = true;
  }
}

/** Subscribe once for the next KaTeX(+mhchem) load completion (no-op if already ready). */
export function subscribeKatexReady(cb: () => void): () => void {
  if (isKatexReady()) return () => {};
  katexReadyListeners.add(cb);
  return () => {
    katexReadyListeners.delete(cb);
  };
}

/** Quick probe: any of `$…$` / `$$…$$` / `\(...\)` / `\[...\]` outside code (cheap). */
export function looksLikeMath(text: string): boolean {
  if (!text) return false;
  // Cheap reject: no delimiter-ish chars
  if (!text.includes("$") && !text.includes("\\(") && !text.includes("\\[")) return false;
  return extractMath(text).parts.length > 0;
}

type MathPart = { tex: string; display: boolean };

const PLACEHOLDER_PREFIX = "@@VASMATH";
const PLACEHOLDER_SUFFIX = "@@";

function placeholderToken(i: number): string {
  return `${PLACEHOLDER_PREFIX}${i}${PLACEHOLDER_SUFFIX}`;
}

/**
 * Extract TeX segments carefully:
 * - skip fenced ``` / ~~~ and inline `code`
 * - $$…$$ and \[…\] → display
 * - \(…\) → inline
 * - $…$ → inline；纯 `$12` / `$12.99` 仍当货币，含 `\\text` 等命令的 `$2.0\\text{ mg/L}` 照常渲染
 */
export function extractMath(src: string): { text: string; parts: MathPart[] } {
  const parts: MathPart[] = [];
  let out = "";
  let i = 0;
  const n = src.length;

  const pushMath = (tex: string, display: boolean) => {
    const idx = parts.length;
    parts.push({ tex, display });
    out += placeholderToken(idx);
  };

  while (i < n) {
    const ch = src[i];

    // Fenced code: ``` or ~~~
    if ((ch === "`" || ch === "~") && src.startsWith(ch + ch + ch, i)) {
      const fenceChar = ch;
      let j = i;
      while (j < n && src[j] === fenceChar) j++;
      const fenceLen = j - i;
      const fence = fenceChar.repeat(fenceLen);
      const close = src.indexOf("\n" + fence, j);
      if (close === -1) {
        out += src.slice(i);
        break;
      }
      let end = close + 1 + fenceLen;
      while (end < n && src[end] !== "\n") end++;
      out += src.slice(i, end);
      i = end;
      continue;
    }

    // Inline code: `...` (no newlines)
    if (ch === "`") {
      let j = i + 1;
      while (j < n && src[j] === "`") j++;
      const ticks = j - i;
      const closer = "`".repeat(ticks);
      const close = src.indexOf(closer, j);
      if (close === -1 || src.slice(j, close).includes("\n")) {
        out += ch;
        i++;
        continue;
      }
      out += src.slice(i, close + ticks);
      i = close + ticks;
      continue;
    }

    // Display $$...$$
    if (ch === "$" && src[i + 1] === "$") {
      const close = src.indexOf("$$", i + 2);
      if (close !== -1) {
        pushMath(src.slice(i + 2, close), true);
        i = close + 2;
        continue;
      }
      out += "$$";
      i += 2;
      continue;
    }

    // Display \[...\]
    if (ch === "\\" && src[i + 1] === "[") {
      const close = src.indexOf("\\]", i + 2);
      if (close !== -1) {
        pushMath(src.slice(i + 2, close), true);
        i = close + 2;
        continue;
      }
      out += "\\[";
      i += 2;
      continue;
    }

    // Inline \(...\)
    if (ch === "\\" && src[i + 1] === "(") {
      const close = src.indexOf("\\)", i + 2);
      if (close !== -1) {
        pushMath(src.slice(i + 2, close), false);
        i = close + 2;
        continue;
      }
      out += "\\(";
      i += 2;
      continue;
    }

    // Inline $...$。对齐 Geany：须「像公式」（字母 / TeX 控制符 / ^ _ { } =），
    // 避免 $12.99、$5-$10 被误判；允许 `\text{\nmg/L}` 跨少数行后压成一行。
    if (ch === "$") {
      const found = findInlineMathClose(src, i + 1);
      if (found !== -1 && found > i + 1) {
        const body = src.slice(i + 1, found);
        if (texLooksLikeMath(body) && (!body.includes("\n") || /\\[a-zA-Z]+/.test(body))) {
          pushMath(normalizeInlineTex(body), false);
          i = found + 1;
          continue;
        }
      }
      out += "$";
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return { text: out, parts };
}

/** 从 `$` 之后找闭合 `$`。最多跨 4 行、500 字符，避免吞掉后文里无关的 `$`。 */
function findInlineMathClose(src: string, from: number): number {
  const n = src.length;
  const limit = Math.min(n, from + 500);
  let newlines = 0;
  for (let j = from; j < limit; j++) {
    if (src[j] === "\n") {
      newlines++;
      if (newlines > 4) return -1;
      continue;
    }
    if (src[j] === "$" && src[j - 1] !== "\\") return j;
  }
  return -1;
}

/** 行内公式里的换行与连续空白压成单空格，避免 `\text{\nmg/L}` 让 KaTeX 失败。 */
function normalizeInlineTex(tex: string): string {
  return tex.replace(/\s*\n\s*/g, " ").replace(/[ \t]{2,}/g, " ").trim();
}

/** Geany `tex_looks_like_math`：字母 / `\` / `^` / `_` / `{` / `}` / `=`。 */
export function texLooksLikeMath(s: string): boolean {
  return /[a-zA-Z\\^_{}=]/.test(s);
}

/** Shared KaTeX options for markdown + study formula popovers. */
export function katexRenderOptions(displayMode: boolean): {
  throwOnError: false;
  displayMode: boolean;
  strict: "ignore";
  output: "htmlAndMathml";
  macros: Record<string, string>;
} {
  return {
    throwOnError: false,
    displayMode,
    strict: "ignore",
    output: "htmlAndMathml",
    macros: { ...KATEX_PHYSICS_MACROS },
  };
}

function renderTex(tex: string, displayMode: boolean): string {
  if (!katexMod) return escapeHtml(displayMode ? `$$${tex}$$` : `$${tex}$`);
  try {
    return katexMod.renderToString(tex, katexRenderOptions(displayMode));
  } catch {
    return `<code class="katex-error">${escapeHtml(tex)}</code>`;
  }
}

function restoreMath(html: string, parts: MathPart[]): string {
  if (parts.length === 0) return html;
  let out = html;
  for (let i = 0; i < parts.length; i++) {
    const token = placeholderToken(i);
    const rendered = renderTex(parts[i].tex, parts[i].display);
    // Prefer unwrapping lone <p> around display math placeholders
    const pWrapped = new RegExp(`<p>\\s*${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*</p>`, "i");
    if (parts[i].display && pWrapped.test(out)) {
      out = out.replace(pWrapped, rendered);
    } else {
      out = out.split(token).join(rendered);
    }
  }
  return out;
}

export function renderMarkdown(text: string, opts?: { plainCode?: boolean }): string {
  const raw = text || "";
  const { text: protectedText, parts } = extractMath(raw);
  if (parts.length > 0 && !katexMod) {
    void ensureKatex();
  }
  const engine = opts?.plainCode ? markedPlain : marked;
  const html = engine.parse(protectedText) as string;
  const withMath = restoreMath(html, parts);
  return DOMPurify.sanitize(withMath, {
    ADD_TAGS: [...KATEX_MATH_TAGS],
    ADD_ATTR: [...KATEX_MATH_ATTRS],
  });
}

/* ---------------- 流式增量渲染 ----------------
 * 全文重解析 22ms@50KB 且随文本线性增长。把文本按空行切成"单元"：
 * - 普通块 = 自身独立可渲染的最小单位；
 * - 围栏代码块 = 从开栅栏到闭栅栏的所有块合成一个单元（内部空行不能拆，
 *   拆开渲染会把块内文本漏成正文）。
 * 除"最后一个单元"外全部可缓存（追加式流不会改动更早的单元）；文本比对失配
 * 时缓存截断重渲。尾部单元每 tick 重渲，成本被限制在"回放窗口"（通常一个
 * 段落或一个代码块）而非全文；尾部处于未闭合围栏内时用不跑 hljs 的引擎。
 * 流结束后气泡改用 renderMarkdown 全文渲染一次，保证与既有渲染完全一致。 */

export interface MarkdownStreamCache {
  units: string[];
  htmls: string[];
}

interface MarkdownBlock {
  text: string;
  sep: string;
}

interface MarkdownUnit {
  from: number;
  to: number;
  /** 未闭合围栏单元：内部内容仍在变化，且尾部渲染应跳过 hljs */
  openFence: boolean;
}

function splitMarkdownBlocks(text: string): MarkdownBlock[] {
  const parts = text.split(/(\n{2,})/);
  const blocks: MarkdownBlock[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const raw = parts[i];
    const sep = parts[i + 1] ?? "";
    // 缩进块（空格/制表符开头）可能是前一块的延续（列表项的多块内容、缩进代码块）。
    // 实测：在 "1. x\n\n    ```…" 的空行处切分，围栏会因失去列表前缀被误判为缩进代码块，
    // 与全文渲染不一致。合并进前一块——合并永远安全（与全文渲染同构），仅损失缓存粒度。
    const prev = blocks[blocks.length - 1];
    if (prev && /^[ \t]/.test(raw)) {
      prev.sep += raw + sep;
      continue;
    }
    blocks.push({ text: raw, sep });
  }
  return blocks;
}

const FENCE_LINE_RE = /^([ \t]*)(`{3,}|~{3,})/;

interface FenceState {
  char: string;
  len: number;
  indent: number;
}

function indentCols(ws: string): number {
  let c = 0;
  for (const ch of ws) c += ch === "\t" ? 4 : 1;
  return c;
}

/** 逐行扫描块内围栏开关状态。
 * 开启：任意缩进（列表项内的围栏在原始文本里带缩进，解析时会按列表去缩进）；
 * 闭合：同字符、长度 ≥ 开启长度、缩进 ≤ max(3, 开启缩进)（对齐 CommonMark：
 * 顶层闭合允许 ≤3 空格缩进；列表内闭合与原缩进对齐）。 */
function scanFenceState(block: string, open: FenceState | null): FenceState | null {
  if (!block) return open;
  let state = open;
  for (const line of block.split("\n")) {
    const m = FENCE_LINE_RE.exec(line);
    if (!m) continue;
    const fence = m[2];
    const indent = indentCols(m[1]);
    if (state === null) {
      state = { char: fence[0], len: fence.length, indent };
    } else if (
      fence[0] === state.char &&
      fence.length >= state.len &&
      indent <= Math.max(3, state.indent)
    ) {
      state = null;
    }
  }
  return state;
}

function computeUnits(blocks: MarkdownBlock[]): MarkdownUnit[] {
  const units: MarkdownUnit[] = [];
  let openFence: FenceState | null = null;
  // $$ 显示公式可跨空行（extractMath 按"下一个 $$"闭合）；按块内 $$ 奇偶翻转状态，
  // 保证未闭合的 $$ 区不成为单元边界（块内含围栏行时跳过计数，围栏内 $$ 不参与）。
  let dollarOpen = false;
  let unitStart = 0;
  for (let i = 0; i < blocks.length; i++) {
    const fenceBefore = openFence;
    openFence = scanFenceState(blocks[i].text, openFence);
    if (fenceBefore === null && openFence === null) {
      const dollars = blocks[i].text.split("$$").length - 1;
      if (dollars % 2 === 1) dollarOpen = !dollarOpen;
    }
    if (openFence === null && !dollarOpen) {
      units.push({ from: unitStart, to: i, openFence: false });
      unitStart = i + 1;
    }
  }
  if (unitStart < blocks.length) {
    units.push({ from: unitStart, to: blocks.length - 1, openFence: true });
  }
  return units;
}

function unitText(blocks: MarkdownBlock[], unit: MarkdownUnit): string {
  let out = "";
  for (let i = unit.from; i <= unit.to; i++) out += blocks[i].text + blocks[i].sep;
  return out;
}

export interface MarkdownStreamParts {
  /** 已闭合单元区（追加式增长，可增量插入，不必整体重建 DOM） */
  stableHtml: string;
  /** 尾部未闭合单元区（每 tick 重建） */
  tailHtml: string;
}

export function renderMarkdownStreamingParts(text: string, cache: MarkdownStreamCache): MarkdownStreamParts {
  const blocks = splitMarkdownBlocks(text || "");
  const units = computeUnits(blocks);
  // 最后一个单元可能还在增长（或围栏未闭），永远进尾部重渲
  const stableUnits = Math.max(0, units.length - 1);
  let reused = 0;
  while (
    reused < stableUnits &&
    reused < cache.units.length &&
    cache.units[reused] === unitText(blocks, units[reused])
  ) {
    reused++;
  }
  if (reused < cache.units.length) {
    cache.units.length = reused;
    cache.htmls.length = reused;
  }
  for (let u = reused; u < stableUnits; u++) {
    const src = unitText(blocks, units[u]);
    cache.units[u] = src;
    cache.htmls[u] = renderMarkdown(src);
  }
  const tail = units[units.length - 1];
  const tailHtml = tail ? renderMarkdown(unitText(blocks, tail), { plainCode: tail.openFence }) : "";
  // marked 输出的块级 html 自带尾换行，直接首尾相接即可贴合全文渲染的格式
  return { stableHtml: cache.htmls.slice(0, stableUnits).join(""), tailHtml };
}

export function renderMarkdownStreaming(text: string, cache: MarkdownStreamCache): string {
  const { stableHtml, tailHtml } = renderMarkdownStreamingParts(text, cache);
  return stableHtml + tailHtml;
}
