/**
 * 助读回答中的「原文引用」：识别 [p12] / [第12页] / p12-b4 等写法，转成可点击链接。
 *
 * 只认明确的页码/块锚点形态（避免把 "p-value"、"p5 是什么" 之类误当引用）；
 * 代码围栏与行内代码原样保留；已是 markdown 链接的不重复处理。
 * 链接用页内 hash 形态 `#study-cite=<token>`（可过 DOMPurify），点击由 ChatView 代理处理。
 */

export const STUDY_CITE_HREF_PREFIX = "#study-cite=";

export type StudyCitation = { page: number; blockId?: string };

const MAX_PAGE = 99999;

/** `p12` / `p12-b4` → 引用；非法返回 null。 */
export function parseCitationToken(token: string): StudyCitation | null {
  const m = /^p(\d{1,5})(?:-b(\d{1,5}))?$/i.exec(token.trim());
  if (!m) return null;
  const page = Number(m[1]);
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) return null;
  return m[2] ? { page, blockId: `p${page}-b${Number(m[2])}` } : { page };
}

export function citationHref(c: StudyCitation): string {
  return `${STUDY_CITE_HREF_PREFIX}${c.blockId ?? `p${c.page}`}`;
}

/** 从 href 解析引用（非引用链接返回 null）。 */
export function parseCitationHref(href: string | null | undefined): StudyCitation | null {
  if (!href || !href.startsWith(STUDY_CITE_HREF_PREFIX)) return null;
  return parseCitationToken(href.slice(STUDY_CITE_HREF_PREFIX.length));
}

// 括号形态：[p12] [P.12] [page 12] [第12页] [第 12 页] [p12-14]（取首页）以及 【】 / （）/ () 同形
const BRACKET_RE =
  /(?:\[|【|（|\()\s*(?:(?:p{1,2}|page|pages)\.?\s*(\d{1,5})(?:\s*[-–—~～]\s*\d{1,5})?|第\s*(\d{1,5})(?:\s*[-–—~～]\s*\d{1,5})?\s*页)\s*(?:\]|】|）|\))/gi;
// 块锚点：p12-b4（单词边界）
const BLOCK_RE = /(?<![A-Za-z0-9_])p(\d{1,5})-b(\d{1,5})(?![A-Za-z0-9_])/gi;

type Hit = { start: number; end: number; cite: StudyCitation; label: string };

function findHits(segment: string): Hit[] {
  const hits: Hit[] = [];
  for (const m of segment.matchAll(BRACKET_RE)) {
    const page = Number(m[1] ?? m[2]);
    if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) continue;
    const start = m.index!;
    const end = start + m[0].length;
    // 已是 markdown 链接 `[p12](url)`：后面紧跟 `(`
    if (m[0].startsWith("[") && segment[end] === "(") continue;
    hits.push({ start, end, cite: { page }, label: m[0].slice(1, -1).trim() });
  }
  for (const m of segment.matchAll(BLOCK_RE)) {
    const start = m.index!;
    const end = start + m[0].length;
    // 落在括号命中内部（如 [p12-b4]）或已是链接文字内：跳过由括号命中覆盖的区间
    if (hits.some((h) => start >= h.start && end <= h.end)) continue;
    const cite = parseCitationToken(m[0]);
    if (!cite) continue;
    // 紧跟 `](`：已在某链接文字里
    if (segment.slice(end, end + 2) === "](") continue;
    hits.push({ start, end, cite, label: m[0] });
  }
  return hits.sort((a, b) => a.start - b.start);
}

/**
 * 括号命中里若是块锚点 `[p12-b4]`：BRACKET_RE 不匹配（要求纯页码），
 * 因此单独处理带括号的块锚点，保持括号外观。
 */
const BRACKET_BLOCK_RE = /(?:\[|【|（|\()\s*(p\d{1,5}-b\d{1,5})\s*(?:\]|】|）|\))/gi;

/** 已有的 markdown 行内链接 `[文字](url)` 范围：其内部不再处理（保证幂等、不改写用户链接）。 */
function existingLinkRanges(segment: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of segment.matchAll(/\[[^\]]*\]\([^)\s]*[^)]*\)/g)) out.push([m.index!, m.index! + m[0].length]);
  return out;
}

function linkifySegment(segment: string): string {
  const links = existingLinkRanges(segment);
  const inLink = (a: number, b: number): boolean => links.some(([s, e]) => a < e && b > s);
  const hits = findHits(segment).filter((h) => !inLink(h.start, h.end));
  for (const m of segment.matchAll(BRACKET_BLOCK_RE)) {
    const cite = parseCitationToken(m[1]!);
    const start = m.index!;
    const end = start + m[0].length;
    if (!cite || (m[0].startsWith("[") && segment[end] === "(") || inLink(start, end)) continue;
    if (hits.some((h) => start < h.end && end > h.start && !(h.start >= start && h.end <= end))) continue;
    // 去掉被它包住的裸块锚点命中
    for (let i = hits.length - 1; i >= 0; i -= 1) {
      if (hits[i]!.start >= start && hits[i]!.end <= end) hits.splice(i, 1);
    }
    hits.push({ start, end, cite, label: m[1]! });
  }
  hits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const h of hits) {
    if (h.start < at) continue;
    out += segment.slice(at, h.start);
    out += `[${h.label}](${citationHref(h.cite)})`;
    at = h.end;
  }
  return out + segment.slice(at);
}

/** 把 markdown 文本中的引用转成链接；代码围栏与行内代码不动。 */
export function linkifyStudyCitations(markdown: string): string {
  if (!markdown || !/p\s*\.?\s*\d|第\s*\d|page/i.test(markdown)) return markdown;
  // 先按围栏代码拆分，再按行内代码拆分
  const parts = markdown.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part; // 围栏代码
      return part
        .split(/(`[^`\n]*`)/g)
        .map((seg, j) => (j % 2 === 1 ? seg : linkifySegment(seg)))
        .join("");
    })
    .join("");
}
