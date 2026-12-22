// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  isValidWorkflowStem,
  normalizeWorkflowStem,
  WorkflowNamePromptModal,
} from "../src/renderer/components/WorkflowNamePromptModal";

describe("normalizeWorkflowStem / isValidWorkflowStem", () => {
  it("去掉 .yaml 后缀并校验 stem", () => {
    expect(normalizeWorkflowStem(" demo.yaml ")).toBe("demo");
    expect(isValidWorkflowStem("demo")).toBe(true);
    expect(isValidWorkflowStem("-bad")).toBe(false);
  });
});

describe("WorkflowNamePromptModal", () => {
  it("确认时提交规范化名称", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <WorkflowNamePromptModal
        title="重命名工作流"
        initialValue="old"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    const input = screen.getByTestId("wf-name-prompt-input");
    fireEvent.change(input, { target: { value: "new-name.yaml" } });
    fireEvent.click(screen.getByTestId("wf-name-prompt-confirm"));
    expect(onConfirm).toHaveBeenCalledWith("new-name");
    expect(onCancel).not.toHaveBeenCalled();
  });
});
