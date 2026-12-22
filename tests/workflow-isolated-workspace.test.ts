// @vitest-environment node
import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore vendored 引擎（JS，无类型声明）
import { engineCapabilities, parseWorkflow } from "../resources/workflow-engine/engine/models.js";

/** 期 4：并行步骤 `workspace: isolated` 的解析与能力声明。 */

const YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: isolated-demo
spec:
  steps:
    - id: a
      type: llm
      prompt: hello a
      workspace: isolated
    - id: b
      type: task
      prompt: hello b
      workspace: shared
`;

describe("工作流 workspace 声明", () => {
  it("llm/task 步骤解析 isolated / shared", async () => {
    const wf = await parseWorkflow(YAML);
    expect(wf.spec.steps[0].workspace).toBe("isolated");
    expect(wf.spec.steps[1].workspace).toBe("shared");
  });

  it("缺省不写 workspace（保持共享 cwd 语义）", async () => {
    const wf = await parseWorkflow(YAML.replace(/\n {6}workspace: (isolated|shared)/g, ""));
    expect(wf.spec.steps[0].workspace).toBeUndefined();
  });

  it("script 步骤不允许 isolated（没有文件树分配语义）", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: bad-iso
spec:
  steps:
    - id: s
      type: script
      script: "echo hi"
      workspace: isolated
`;
    await expect(parseWorkflow(yaml)).rejects.toThrow(/workspace/i);
  });

  it("非法 workspace 值直接报错（不静默忽略）", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: bad-ws
spec:
  steps:
    - id: a
      type: llm
      prompt: hi
      workspace: sandbox
`;
    await expect(parseWorkflow(yaml)).rejects.toThrow(/workspace/i);
  });

  it("能力表声明 workspaceIsolated", () => {
    expect(engineCapabilities().features).toContain("workspaceIsolated");
  });
});
