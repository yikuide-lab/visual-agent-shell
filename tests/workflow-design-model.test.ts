import { describe, expect, it, vi, beforeEach } from "vitest";
import type { WorkflowLlmRoute } from "../src/main/workflow-llm";

vi.mock("../src/main/workflow-llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/workflow-llm")>();
  return {
    ...actual,
    completeWorkflowLlm: vi.fn(async () => ({
      ok: true as const,
      text: `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      capability: analysis
      prompt: Plan
`,
    })),
  };
});

import { completeWorkflowLlm } from "../src/main/workflow-llm";
import { designWorkflowYaml } from "../src/main/workflow-design";

function route(over: Partial<WorkflowLlmRoute> & { key: string; route: string }): WorkflowLlmRoute {
  return {
    kind: "openai-compatible",
    baseURL: "https://example.com",
    apiKey: "k",
    model: over.route.split("/")[1] ?? "m",
    ...over,
  };
}

describe("designWorkflowYaml model selection", () => {
  beforeEach(() => {
    vi.mocked(completeWorkflowLlm).mockClear();
  });

  it("显式 model 优先于 capability 回落", async () => {
    const routes = {
      "p-a/m1": route({ key: "p-a/m1", route: "p-a/m1" }),
      "p-b/m2": route({ key: "p-b/m2", route: "p-b/m2" }),
      coding: route({ key: "coding", route: "p-a/m1" }),
      __default__: route({ key: "__default__", route: "p-a/m1" }),
    };
    const result = await designWorkflowYaml({
      prompt: "fix broken run",
      mode: "create",
      capability: "coding",
      model: "p-b/m2",
      routes,
    });
    expect(result.ok).toBe(true);
    expect(result.model).toBe("p-b/m2");
    expect(vi.mocked(completeWorkflowLlm).mock.calls[0]?.[0]?.route).toBe("p-b/m2");
  });

  it("所选模型不存在时返回明确错误", async () => {
    const result = await designWorkflowYaml({
      prompt: "fix",
      mode: "create",
      model: "missing/x",
      routes: {
        __default__: route({ key: "__default__", route: "p-a/m1" }),
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/所选诊断模型不可用/);
    expect(completeWorkflowLlm).not.toHaveBeenCalled();
  });
});
