/**
 * 派生解析稿的人工修订：AI 提议 → 本地 diff 确认 → 才保存。
 *
 * 安全约束（文档文本与模型回答都视为不可信数据）：
 *  - 提议只能是「在当前文档里把 find 精确替换为 replace」的编辑列表；
 *    **不接受任何路径/文件名/目标文档字段**，模型无法指定写到哪、也无法直接写文件；
 *  - 每个 find 必须在当前文档里恰好出现一次，且编辑区间互不重叠；全部通过才应用（原子，不会半应用）；
 *  - 修订不得改动批注块（`### 批注 · …`）；
 *  - 保存时带「基线版本」校验：文档在 diff 展示之后又变化则拒绝（防覆盖）；
 *  - 已人工确认的稿打 `revision:confirmed` 标记，重解析（自动预处理）不得覆盖。
 */
import { parseStudyAnnotations } from "./study-reader";

export const REVISION_CONFIRMED_TAG = "revision:confirmed";
export const REVISION_MAX_EDITS = 50;
export const REVISION_MAX_FIND_CHARS = 4000;
export const REVISION_MAX_REPLACE_CHARS = 8000;
export const REVISION_MAX_BODY_CHARS = 2 * 1024 * 1024;

export type RevisionEdit = { find: string; replace: string };

export function isRevisionConfirmed(tags: readonly string[] | undefined): boolean {
  return Boolean(tags?.includes(REVISION_CONFIRMED_TAG));
}

/** 正文版本指纹（长度 + FNV-1a）：用于「diff 展示后文档又变化」的覆盖检测。 */
export function revisionBaseVersion(body: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < body.length; i += 1) {
    h ^= body.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${body.length}:${h.toString(36)}`;
}

// ───────────────────────── 解析模型回答中的提议 ─────────────────────────

export type RevisionParse =
  | { ok: true; edits: RevisionEdit[]; reason?: string }
  | { ok: false; error: string };

/**
 * 从一段回答里提取修订提议：取**最后一个** ```revision 围栏块，内容为 JSON：
 *   { "reason": "可选说明", "edits": [ { "find": "...", "replace": "..." } ] }
 * 只读取 find / replace / reason 三个字段，其余（包括 path 之类）一律忽略。
 */
export function parseRevisionProposal(text: string): RevisionParse {
  const blocks = [...text.matchAll(/```revision[ \t]*\r?\n([\s\S]*?)```/gi)];
  if (blocks.length === 0) return { ok: false, error: "没有找到修订提议（```revision 代码块）" };
  const raw = blocks[blocks.length - 1]![1]!.trim();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, error: "修订提议不是合法 JSON" };
  }
  const list = (data as { edits?: unknown })?.edits;
  if (!Array.isArray(list) || list.length === 0) return { ok: false, error: "修订提议里没有 edits" };
  if (list.length > REVISION_MAX_EDITS) return { ok: false, error: `修订条数过多（最多 ${REVISION_MAX_EDITS} 条）` };
  const edits: RevisionEdit[] = [];
  for (const e of list) {
    const find = (e as { find?: unknown })?.find;
    const replace = (e as { replace?: unknown })?.replace;
    if (typeof find !== "string" || typeof replace !== "string" || !find) {
      return { ok: false, error: "每条修订需要字符串 find（非空）与 replace" };
    }
    if (find.length > REVISION_MAX_FIND_CHARS || replace.length > REVISION_MAX_REPLACE_CHARS) {
      return { ok: false, error: "单条修订过长" };
    }
    if (find === replace) continue; // 无变化的条目直接忽略
    edits.push({ find, replace });
  }
  if (edits.length === 0) return { ok: false, error: "修订提议没有实际改动" };
  const reason = (data as { reason?: unknown }).reason;
  return {
    ok: true,
    edits,
    ...(typeof reason === "string" && reason.trim() ? { reason: reason.trim().slice(0, 500) } : {}),
  };
}

/** 在一组助读会话条目里找最近一条带有效提议的回答（只看 assistant 条目，倒序）。 */
export function findLatestRevisionProposal(
  items: ReadonlyArray<{ kind: string; text: string }>,
): (RevisionParse & { ok: true }) | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i]!;
    if (it.kind !== "assistant" || !/```revision/i.test(it.text)) continue;
    const r = parseRevisionProposal(it.text);
    if (r.ok) return r;
  }
  return null;
}

// ───────────────────────── 应用（原子）+ 保护批注 ─────────────────────────

export type RevisionApply =
  | { ok: true; text: string; applied: number }
  | { ok: false; error: string; failedIndex?: number };

export function applyRevisionEdits(body: string, edits: readonly RevisionEdit[]): RevisionApply {
  const spans: Array<{ start: number; end: number; replace: string; index: number }> = [];
  for (let i = 0; i < edits.length; i += 1) {
    const { find, replace } = edits[i]!;
    const first = body.indexOf(find);
    if (first < 0) return { ok: false, error: `第 ${i + 1} 条：在文档中找不到要替换的原文`, failedIndex: i };
    if (body.indexOf(find, first + 1) >= 0) {
      return { ok: false, error: `第 ${i + 1} 条：原文在文档中出现多次，无法唯一定位`, failedIndex: i };
    }
    spans.push({ start: first, end: first + find.length, replace, index: i });
  }
  spans.sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i += 1) {
    if (spans[i]!.start < spans[i - 1]!.end) {
      return { ok: false, error: `第 ${spans[i]!.index + 1} 条与其他修订区间重叠`, failedIndex: spans[i]!.index };
    }
  }
  let out = "";
  let at = 0;
  for (const s of spans) {
    out += body.slice(at, s.start) + s.replace;
    at = s.end;
  }
  out += body.slice(at);
  if (out.length > REVISION_MAX_BODY_CHARS) return { ok: false, error: "修订后文档过大" };
  return { ok: true, text: out, applied: spans.length };
}

/** 修订前后批注必须完全一致（数量 / 锚点 / 内容）。 */
export function revisionPreservesAnnotations(before: string, after: string): boolean {
  const a = parseStudyAnnotations(before);
  const b = parseStudyAnnotations(after);
  if (a.length !== b.length) return false;
  return a.every((x, i) => x.anchor === b[i]!.anchor && x.note === b[i]!.note && x.color === b[i]!.color);
}

export type RevisionPlan =
  | { ok: true; text: string; applied: number; baseVersion: string; diff: DiffRow[] }
  | { ok: false; error: string };

/** 一步到位：校验 + 应用 + 批注保护 + diff + 基线版本。 */
export function planRevision(body: string, edits: readonly RevisionEdit[]): RevisionPlan {
  const applied = applyRevisionEdits(body, edits);
  if (!applied.ok) return { ok: false, error: applied.error };
  if (!revisionPreservesAnnotations(body, applied.text)) {
    return { ok: false, error: "修订不得改动批注，已拒绝" };
  }
  return {
    ok: true,
    text: applied.text,
    applied: applied.applied,
    baseVersion: revisionBaseVersion(body),
    diff: computeLineDiff(body, applied.text),
  };
}

/** 保存前的版本校验：当前正文版本必须等于 diff 展示时的基线。 */
export function checkRevisionBase(currentBody: string, baseVersion: string): boolean {
  return revisionBaseVersion(currentBody) === baseVersion;
}

// ───────────────────────── 行级 diff ─────────────────────────

export type DiffRow =
  | { type: "same"; text: string }
  | { type: "add"; text: string }
  | { type: "del"; text: string };

const LCS_CELL_LIMIT = 2_500_000;

/** 行级 diff：先剪公共前后缀，中间做 LCS；规模过大退化为整块替换。 */
export function computeLineDiff(a: string, b: string): DiffRow[] {
  if (a === b) return a ? a.split("\n").map((text) => ({ type: "same" as const, text })) : [];
  const A = a.split("\n");
  const B = b.split("\n");
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre += 1;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf += 1;
  const midA = A.slice(pre, A.length - suf);
  const midB = B.slice(pre, B.length - suf);

  const rows: DiffRow[] = A.slice(0, pre).map((text) => ({ type: "same", text }));
  if (midA.length * midB.length > LCS_CELL_LIMIT) {
    for (const text of midA) rows.push({ type: "del", text });
    for (const text of midB) rows.push({ type: "add", text });
  } else {
    const n = midA.length;
    const m = midB.length;
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i]![j] = midA[i] === midB[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        rows.push({ type: "same", text: midA[i]! });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        rows.push({ type: "del", text: midA[i]! });
        i += 1;
      } else {
        rows.push({ type: "add", text: midB[j]! });
        j += 1;
      }
    }
    for (; i < n; i += 1) rows.push({ type: "del", text: midA[i]! });
    for (; j < m; j += 1) rows.push({ type: "add", text: midB[j]! });
  }
  for (const text of A.slice(A.length - suf)) rows.push({ type: "same", text });
  return rows;
}

export type DiffView = DiffRow | { type: "gap"; hidden: number };

/** 折叠长段未改动内容：改动前后各保留 ctx 行上下文。 */
export function collapseDiff(rows: readonly DiffRow[], ctx = 2): DiffView[] {
  const keep = new Array<boolean>(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (r.type === "same") return;
    for (let k = Math.max(0, i - ctx); k <= Math.min(rows.length - 1, i + ctx); k += 1) keep[k] = true;
  });
  const out: DiffView[] = [];
  let hidden = 0;
  rows.forEach((r, i) => {
    if (keep[i]) {
      if (hidden > 0) out.push({ type: "gap", hidden });
      hidden = 0;
      out.push(r);
    } else hidden += 1;
  });
  if (hidden > 0) out.push({ type: "gap", hidden });
  return out;
}

export function diffStats(rows: readonly DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const r of rows) {
    if (r.type === "add") added += 1;
    else if (r.type === "del") removed += 1;
  }
  return { added, removed };
}

/** 让助读提出修订的提示词（用户主动点击才发送）：声明格式与约束。 */
export const REVISION_REQUEST_PROMPT =
  "请检查当前文献的解析稿（抽取正文）里的识别错误（错字、断行、公式/表格错乱、标题层级等），并只以如下格式提出修订，不要直接改文件：\n\n" +
  "```revision\n" +
  '{"reason":"简述原因","edits":[{"find":"解析稿中需要替换的原文片段（必须逐字取自原文且在文中唯一）","replace":"修正后的文本"}]}\n' +
  "```\n\n" +
  "要求：每条 find 必须逐字出现在解析稿中且唯一；不要修改「### 批注」块；不要输出任何路径。我会在本地查看差异后决定是否保存。";
