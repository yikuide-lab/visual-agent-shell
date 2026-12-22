import { describe, expect, it } from "vitest";
import {
  attachmentParamsFromSlots,
  workflowDocumentSlots,
} from "../src/shared/workflow-attachments";

const YAML = `
apiVersion: workflow-wise/v1
kind: Workflow
metadata: { name: demo }
spec:
  steps:
    - id: gate
      type: approval
      question: 是否接受 $DOCUMENTS
    - id: read
      type: llm
      prompt: 阅读 $DOCUMENTS 与 {{dataset}}
      inputs:
        files: "$FILES"
    - id: scripted
      type: script
      run: echo ok
    - id: deliver
      type: task
      prompt: 汇总上游
`;

describe("workflowDocumentSlots", () => {
  it("只收集 llm/task/script 上引用的文档参数", () => {
    expect(workflowDocumentSlots(YAML)).toEqual([
      { stepId: "read", stepType: "llm", params: ["files", "documents", "dataset"] },
    ]);
  });

  it("无文档占位时不要求附件", () => {
    expect(workflowDocumentSlots("spec:\n  steps:\n    - { id: a, type: llm, prompt: hello }")).toEqual([]);
  });

  it("附件正文写入被引用参数", () => {
    const slots = workflowDocumentSlots(YAML);
    const params = attachmentParamsFromSlots(slots, [{ path: "note.md", content: "正文" }]);
    expect(params.documents).toContain("### note.md");
    expect(params.documents).toContain("正文");
    expect(params.DOCUMENTS).toBe(params.documents);
    expect(params.dataset).toBe(params.documents);
    expect(params.FILES).toBe(params.documents);
  });
});
