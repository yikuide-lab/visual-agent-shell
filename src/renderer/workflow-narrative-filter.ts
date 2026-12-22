/**
 * 执行解释（transcript 归因）的按步骤/按模型过滤纯函数。
 * 过滤语义：无该归因字段的条目（run 级事件、旧记录）始终保留，
 * 只把「带了归因且不匹配」的条目滤掉 —— 向后兼容旧 transcript。
 */

export interface NarrativeFilterEntry {
  stepId?: string;
  dispatchId?: string;
  model?: string;
  provider?: string;
}

export interface NarrativeFilter {
  stepId?: string | null;
  model?: string | null;
}

/** 模型过滤维度 key：provider/model 组合优先，避免不同 provider 同名模型混为一谈。 */
export function narrativeModelKey(entry: NarrativeFilterEntry): string | undefined {
  if (!entry.model) return undefined;
  return entry.provider ? `${entry.provider}/${entry.model}` : entry.model;
}

function uniqueSorted(values: readonly (string | undefined)[]): string[] {
  const set = new Set<string>();
  for (const v of values) {
    if (typeof v === "string" && v) set.add(v);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** 可过滤的步骤列表（出现过的 stepId，按字典序）。 */
export function collectNarrativeStepOptions(entries: readonly NarrativeFilterEntry[]): string[] {
  return uniqueSorted(entries.map((e) => e.stepId));
}

/** 可过滤的模型列表（provider/model 组合 key，按字典序）。 */
export function collectNarrativeModelOptions(entries: readonly NarrativeFilterEntry[]): string[] {
  return uniqueSorted(entries.map((e) => narrativeModelKey(e)));
}

/** 过滤执行解释条目；两个维度同时给出时取交集。无归因字段的条目始终保留。 */
export function filterNarrativeEntries<T extends NarrativeFilterEntry>(
  entries: readonly T[],
  filter: NarrativeFilter,
): T[] {
  const stepId = filter.stepId || null;
  const model = filter.model || null;
  if (!stepId && !model) return [...entries];
  return entries.filter((entry) => {
    if (stepId && entry.stepId && entry.stepId !== stepId) return false;
    if (model) {
      const key = narrativeModelKey(entry);
      if (key && key !== model) return false;
    }
    return true;
  });
}
