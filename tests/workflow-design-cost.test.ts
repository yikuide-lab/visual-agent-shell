import { describe, expect, it } from "vitest";
import { composeWorkflowDesignUserMessage, VAS_DESIGN_SYSTEM } from "../src/main/workflow-design";
import type { WorkflowLlmRoute } from "../src/main/workflow-llm";
import type { ProviderEntry } from "../src/shared/providers";

const route: WorkflowLlmRoute = {
  key: "coding",
  kind: "openai-compatible",
  baseURL: "https://example.test/v1",
  apiKey: "sk-test",
  model: "m1",
  route: "p1/m1",
};

describe("composeWorkflowDesignUserMessage cost bias", () => {
  it("注入价表与便宜偏向", () => {
    const providers: Record<string, ProviderEntry> = {
      p1: {
        id: "p1",
        name: "P1",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "https://example.test/v1" },
        models: {
          m1: { priceTier: "low", pricing: { inputPer1M: 0.1, outputPer1M: 0.4, source: "sync" } },
        },
      },
    };
    const msg = composeWorkflowDesignUserMessage({
      prompt: "做一个审查流",
      routes: { coding: route },
      costBias: "cheap",
      providers,
    });
    expect(msg).toMatch(/CHEAP/);
    expect(msg).toMatch(/Local model list prices/);
    expect(msg).toMatch(/p1\/m1/);
    expect(msg).toMatch(/in /);
    expect(msg).not.toMatch(/IGNORE COST/);
  });

  it("ignore 偏向不含便宜引导", () => {
    const msg = composeWorkflowDesignUserMessage({
      prompt: "x",
      routes: { coding: route },
      costBias: "ignore",
    });
    expect(msg).toMatch(/IGNORE COST/);
  });

  it("系统提示强制弱连通 DAG、禁止孤立节点（允许多根 fan-in）", () => {
    expect(VAS_DESIGN_SYSTEM).toMatch(/weakly connected DAG/i);
    expect(VAS_DESIGN_SYSTEM).toMatch(/isolated|orphan/i);
    expect(VAS_DESIGN_SYSTEM).toMatch(/fan-in/i);
  });
});
