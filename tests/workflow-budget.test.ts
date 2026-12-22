// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  addBudgetUsage,
  checkBudgetExceeded,
  createBudgetUsage,
  estimateTextTokens,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore vendored 引擎（JS，无类型声明）
} from "../resources/workflow-budget.mjs";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore vendored 引擎（JS，无类型声明）
import { sanitizeWorkflowBudget, parseWorkflow, serializeWorkflow, engineCapabilities } from "../resources/workflow-engine/engine/models.js";

describe("workflow-budget 纯逻辑", () => {
  it("estimateTextTokens：空/非字符串为 0，CJK 权重高于 ASCII", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens(undefined as unknown as string)).toBe(0);
    expect(estimateTextTokens("abcd")).toBe(1);
    expect(estimateTextTokens("abcde")).toBe(2);
    // 3 个 CJK 字 ≈ 2 token；同长 ASCII 只有 1
    expect(estimateTextTokens("预预算")).toBe(2);
    expect(estimateTextTokens("预预算")).toBeGreaterThan(estimateTextTokens("abc"));
  });

  it("addBudgetUsage：累计正数，忽略负数/非有限数", () => {
    const usage = createBudgetUsage();
    addBudgetUsage(usage, { tokens: 10, cost: 0.5 });
    addBudgetUsage(usage, { tokens: 5 });
    addBudgetUsage(usage, { tokens: -3, cost: Number.NaN });
    addBudgetUsage(usage, {});
    expect(usage).toEqual({ tokens: 15, cost: 0.5 });
  });

  it("checkBudgetExceeded：tokens/cost 任一超限即触发，over 列出全部维度", () => {
    expect(checkBudgetExceeded(undefined, { tokens: 10, cost: 1 }).exceeded).toBe(false);
    expect(checkBudgetExceeded({ maxTokens: 10 }, { tokens: 10, cost: 0 }).exceeded).toBe(false);
    const hit = checkBudgetExceeded({ maxTokens: 10, maxCost: 0.5 }, { tokens: 11, cost: 0.6 });
    expect(hit.exceeded).toBe(true);
    expect(hit.over).toEqual([
      { kind: "tokens", used: 11, limit: 10 },
      { kind: "cost", used: 0.6, limit: 0.5 },
    ]);
    // 只配 cost 时 tokens 不参与
    expect(checkBudgetExceeded({ maxCost: 1 }, { tokens: 999, cost: 0.5 }).exceeded).toBe(false);
  });

  it("sanitizeWorkflowBudget：非法字段静默丢弃，全非法/非对象整体不落", () => {
    expect(sanitizeWorkflowBudget(undefined)).toBeUndefined();
    expect(sanitizeWorkflowBudget("x")).toBeUndefined();
    expect(sanitizeWorkflowBudget({})).toBeUndefined();
    expect(sanitizeWorkflowBudget({ maxTokens: -1, maxCost: "abc" })).toBeUndefined();
    expect(sanitizeWorkflowBudget({ maxTokens: 100 })).toEqual({ maxTokens: 100 });
    expect(sanitizeWorkflowBudget({ maxTokens: 100, maxCost: 0.25, extra: true })).toEqual({
      maxTokens: 100,
      maxCost: 0.25,
    });
  });

  it("spec.budget 解析→序列化→再解析可往返，capabilities 含 budget", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: budget-roundtrip
spec:
  budget:
    maxTokens: 1000
    maxCost: 0.5
  steps:
    - id: a
      type: llm
      prompt: a
`;
    const wf = await parseWorkflow(yaml);
    expect(wf.spec.budget).toEqual({ maxTokens: 1000, maxCost: 0.5 });
    const again = await parseWorkflow(await serializeWorkflow(wf));
    expect(again.spec.budget).toEqual({ maxTokens: 1000, maxCost: 0.5 });
    expect(engineCapabilities().features).toContain("budget");
  });

  it("spec.budget 全非法时解析后不落 budget 字段", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: budget-invalid
spec:
  budget:
    maxTokens: nope
  steps:
    - id: a
      type: llm
      prompt: a
`;
    const wf = await parseWorkflow(yaml);
    expect(wf.spec.budget).toBeUndefined();
  });
});
