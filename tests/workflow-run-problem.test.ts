import { describe, expect, it } from "vitest";
import {
  resolveWorkflowUserPrompt,
  workflowLaunchInputGate,
  workflowNeedsRunProblem,
} from "../src/shared/workflow-run-problem";

const PROBLEM_YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: multi-llm-problem-review
spec:
  steps:
    - id: collect-context
      type: script
      run: |
        echo "\${PROBLEM:-<not provided>}"
    - id: review
      type: llm
      deps: [collect-context]
      prompt: |
        User problem:
        $PROBLEM
`;

const FIXED_YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: lint-only
spec:
  steps:
    - id: lint
      type: script
      run: pnpm lint
`;

describe("workflowNeedsRunProblem", () => {
  it("脚手架 $PROBLEM 需要输入", () => {
    expect(
      workflowNeedsRunProblem(`prompt: Plan the work for $PROBLEM\n`),
    ).toBe(true);
    expect(workflowNeedsRunProblem(`prompt: "{{prompt}}"\n`)).toBe(true);
    expect(workflowNeedsRunProblem(`q: $QUESTION\n`)).toBe(true);
  });

  it("无占位时可直接运行", () => {
    expect(
      workflowNeedsRunProblem(`prompt: 固定任务：跑 lint\n`),
    ).toBe(false);
  });

  it("multi-llm-problem-review 模板需要输入", () => {
    expect(workflowNeedsRunProblem(PROBLEM_YAML)).toBe(true);
  });
});

describe("resolveWorkflowUserPrompt", () => {
  it("优先直接 prompt，其次 params 别名", () => {
    expect(resolveWorkflowUserPrompt("  a  ", { problem: "b" })).toBe("a");
    expect(resolveWorkflowUserPrompt(undefined, { PROBLEM: "x" })).toBe("x");
    expect(resolveWorkflowUserPrompt("", { question: "q" })).toBe("q");
    expect(resolveWorkflowUserPrompt(undefined, {})).toBe("");
  });
});

describe("workflowLaunchInputGate", () => {
  it("含 $PROBLEM 且无 prompt → blocked", () => {
    const g = workflowLaunchInputGate(PROBLEM_YAML);
    expect(g.needsProblem).toBe(true);
    expect(g.blocked).toBe(true);
  });

  it("已有 problem 参数 → 放行", () => {
    const g = workflowLaunchInputGate(PROBLEM_YAML, {
      params: { problem: "为何空跑？" },
    });
    expect(g.blocked).toBe(false);
  });

  it("固定任务无占位 → 不拦截", () => {
    expect(workflowLaunchInputGate(FIXED_YAML).blocked).toBe(false);
  });
});
