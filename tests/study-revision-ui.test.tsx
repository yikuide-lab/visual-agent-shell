// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StudyRevisionPanel } from "../src/renderer/components/study/StudyRevisionPanel";

afterEach(cleanup);

const body = "# T\n\nteh cat\n\nend\n";
const proposal = (edits: unknown): { kind: string; text: string }[] => [
  { kind: "assistant", text: "```revision\n" + JSON.stringify({ reason: "错字", edits }) + "\n```" },
];

describe("StudyRevisionPanel", () => {
  it("无提议时引导让助读提出", () => {
    const onRequestProposal = vi.fn();
    render(<StudyRevisionPanel body={body} items={[]} onConfirm={vi.fn()} onRequestProposal={onRequestProposal} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("study-revision-request"));
    expect(onRequestProposal).toHaveBeenCalled();
    expect(screen.queryByTestId("study-revision-confirm")).toBeNull();
  });

  it("展示 diff，确认前不保存；确认后以计划调用 onConfirm 并关闭", async () => {
    const onConfirm = vi.fn(async () => true);
    const onClose = vi.fn();
    render(
      <StudyRevisionPanel
        body={body}
        items={proposal([{ find: "teh cat", replace: "the cat" }])}
        onConfirm={onConfirm}
        onRequestProposal={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId("study-revision-diff").textContent).toContain("the cat");
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("study-revision-confirm"));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const plan = (onConfirm.mock.calls[0] as unknown as [{ text: string }])[0];
    expect(plan.text).toBe("# T\n\nthe cat\n\nend\n");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("保存被拒（版本变化）时面板保持打开", async () => {
    const onConfirm = vi.fn(async () => false);
    const onClose = vi.fn();
    render(
      <StudyRevisionPanel body={body} items={proposal([{ find: "end", replace: "END" }])} onConfirm={onConfirm} onRequestProposal={vi.fn()} onClose={onClose} />,
    );
    fireEvent.click(screen.getByTestId("study-revision-confirm"));
    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("无法应用的提议显示错误且没有确认按钮；内容按纯文本渲染", () => {
    render(
      <StudyRevisionPanel
        body={body}
        items={proposal([{ find: "不存在", replace: "<img src=x onerror=alert(1)>" }])}
        onConfirm={vi.fn()}
        onRequestProposal={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId("study-revision-error")).toBeTruthy();
    expect(screen.queryByTestId("study-revision-confirm")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });
});
