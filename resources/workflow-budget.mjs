/**
 * per-run 成本预算的纯逻辑：用量累计与超限判定。
 *
 * 计量口径（本地估算，不作计费依据 —— 与壳层「时间大师用量」同一口径纪律）：
 * - tokens：prompt/产出文本的估算（CJK 约 1.5 字/token，其余约 4 字符/token）；
 *   引擎拿不到供应商真实 usage 时的近似值。
 * - cost：settle 结果上报的 cost 累计（hook patch / 未来真实计费回传）。
 *
 * 判定发生在步骤 settle 边界（见 workflow-agent.mjs 的 maybeBudgetGate）。
 */

/** 本地 token 估算：CJK 字符按 1/1.5，其余按 1/4，向上取整。 */
export function estimateTextTokens(text) {
  if (typeof text !== "string" || !text) return 0;
  let cjk = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code >= 0x2e80 && code <= 0x9fff) cjk += 1;
  }
  return Math.ceil(cjk / 1.5 + (text.length - cjk) / 4);
}

export function createBudgetUsage() {
  return { tokens: 0, cost: 0 };
}

/** 累计一次用量（tokens/cost 皆可选；非有限数与负数忽略）。 */
export function addBudgetUsage(usage, delta) {
  const tokens = Number(delta?.tokens);
  if (Number.isFinite(tokens) && tokens > 0) usage.tokens += tokens;
  const cost = Number(delta?.cost);
  if (Number.isFinite(cost) && cost > 0) usage.cost += cost;
  return usage;
}

/**
 * 超限判定：maxTokens/maxCost 任一超出即超限，over 列出全部触顶维度。
 * budget 缺省（sanitizeWorkflowBudget 丢弃后）视为不限。
 */
export function checkBudgetExceeded(budget, usage) {
  const over = [];
  if (typeof budget?.maxTokens === "number" && usage.tokens > budget.maxTokens) {
    over.push({ kind: "tokens", used: usage.tokens, limit: budget.maxTokens });
  }
  if (typeof budget?.maxCost === "number" && usage.cost > budget.maxCost) {
    over.push({ kind: "cost", used: usage.cost, limit: budget.maxCost });
  }
  return { exceeded: over.length > 0, over };
}
