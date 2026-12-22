/** 行级 LCS diff（工具卡 Diff 查看器用）。 */

export type DiffRow = {
  type: "same" | "add" | "del";
  text: string;
  oldNo?: number;
  newNo?: number;
} | {
  type: "gap";
  text: "";
};

/** 超过该规模退化为整体替换（避免 O(n·m) DP 卡死 UI）。
 * 100 万 cells ≈ 最坏 ~34ms（实测 2026-09），留 UI 线程预算。 */
const MAX_CELLS = 1_000_000;
/** 连续相同行超过该数时折叠中间部分（保留首尾各 3 行）。 */
const COLLAPSE_THRESHOLD = 8;
const COLLAPSE_KEEP = 3;

export function diffLines(oldText: string, newText: string): DiffRow[] {
  const a = (oldText ?? "").split("\n");
  const b = (newText ?? "").split("\n");
  if (a.length === 1 && a[0] === "" && b.length === 1 && b[0] === "") return [];
  if (a.length * b.length > MAX_CELLS) {
    return collapse([
      ...a.map((text, i) => ({ type: "del" as const, text, oldNo: i + 1 })),
      ...b.map((text, i) => ({ type: "add" as const, text, newNo: i + 1 })),
    ]);
  }
  const rows = lcsDiff(a, b);
  return collapse(rows);
}

function lcsDiff(a: string[], b: string[]): Exclude<DiffRow, { type: "gap" }>[] {
  const n = a.length;
  const m = b.length;
  // dp[i][j] = LCS(a[i..], b[j..]) 长度；table[n] 为全 0 哨兵行
  const width = m + 1;
  let prev = new Uint32Array(width);
  let curr = new Uint32Array(width);
  const table: Uint32Array[] = new Array(n + 1);
  // 哨兵行用独立副本：prev/curr 循环中轮转复用底层数组，直接引用会被覆写
  table[n] = new Uint32Array(width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      curr[j] = a[i] === b[j] ? prev[j + 1] + 1 : Math.max(prev[j], curr[j + 1]);
    }
    table[i] = curr.slice();
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  const rows: Exclude<DiffRow, { type: "gap" }>[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: "same", text: a[i], oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push({ type: "del", text: a[i], oldNo: i + 1 });
      i++;
    } else {
      rows.push({ type: "add", text: b[j], newNo: j + 1 });
      j++;
    }
  }
  while (i < n) {
    rows.push({ type: "del", text: a[i], oldNo: i + 1 });
    i++;
  }
  while (j < m) {
    rows.push({ type: "add", text: b[j], newNo: j + 1 });
    j++;
  }
  return rows;
}

/** 折叠过长的相同行区段为 gap。 */
function collapse(rows: Exclude<DiffRow, { type: "gap" }>[]): DiffRow[] {
  const out: DiffRow[] = [];
  let runStart = -1;
  for (let i = 0; i <= rows.length; i++) {
    const isSame = i < rows.length && rows[i].type === "same";
    if (isSame) {
      if (runStart < 0) runStart = i;
      continue;
    }
    if (runStart >= 0) {
      const runLen = i - runStart;
      if (runLen > COLLAPSE_THRESHOLD) {
        for (let k = runStart; k < runStart + COLLAPSE_KEEP; k++) out.push(rows[k]);
        out.push({ type: "gap", text: "" });
        for (let k = i - COLLAPSE_KEEP; k < i; k++) out.push(rows[k]);
      } else {
        for (let k = runStart; k < i; k++) out.push(rows[k]);
      }
      runStart = -1;
    }
    if (i < rows.length) out.push(rows[i]);
  }
  return out;
}
