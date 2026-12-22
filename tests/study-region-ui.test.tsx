// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StudyRegionPopover } from "../src/renderer/components/study/StudyRegionPopover";
import type { StudyAttachment } from "../src/shared/study-attachments";

afterEach(cleanup);

const formula: StudyAttachment = { id: "p1-b1", kind: "formula", page: 1, rect: { x0: 0.1, y0: 0.4, x1: 0.9, y1: 0.5 } };
const figure: StudyAttachment = { id: "p1-fig0", kind: "figure", page: 1, rect: { x0: 0, y0: 0, x1: 1, y1: 0.4 }, caption: "Figure 1: overview" };

function setup(att: StudyAttachment, over: Partial<React.ComponentProps<typeof StudyRegionPopover>> = {}) {
  const props = {
    att,
    at: { x: 100, y: 100 },
    items: [] as Array<{ kind: string; text: string }>,
    getCrop: vi.fn(async () => "data:image/png;base64,AAAA"),
    onExplain: vi.fn(),
    onFormulaRequest: vi.fn(),
    onAdopt: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  render(<StudyRegionPopover {...props} />);
  return props;
}

describe("StudyRegionPopover", () => {
  it("图：只有解释按钮；点击才触发（此时才送原图）并关闭", () => {
    const p = setup(figure);
    expect(screen.getByText("Figure 1: overview")).toBeTruthy();
    expect(screen.queryByTestId("study-region-latex")).toBeNull();
    expect(p.getCrop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("study-region-explain"));
    expect(p.onExplain).toHaveBeenCalledTimes(1);
    expect(p.onClose).toHaveBeenCalled();
  });

  it("公式无 LaTeX：回退显示原图，并可请求转 LaTeX", async () => {
    const p = setup(formula);
    await waitFor(() => expect(screen.getByTestId("study-region-fallback")).toBeTruthy());
    fireEvent.click(screen.getByTestId("study-region-latex"));
    expect(p.onFormulaRequest).toHaveBeenCalled();
  });

  it("公式有 LaTeX：KaTeX 渲染（不取原图）", async () => {
    const p = setup(formula, { latex: "\\frac{a}{b}" });
    await waitFor(() => expect(screen.getByTestId("study-region-formula").innerHTML).toContain("katex"));
    expect(screen.queryByTestId("study-region-fallback")).toBeNull();
    expect(p.getCrop).not.toHaveBeenCalled();
  });

  it("LaTeX 渲染失败：回退原图、提示失败、按钮变「重试公式」", async () => {
    setup(formula, { latex: "\\frac{a}{" });
    await waitFor(() => expect(screen.getByTestId("study-region-render-failed")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("study-region-fallback")).toBeTruthy());
    expect(screen.getByTestId("study-region-latex").textContent).toContain("重试公式");
  });

  it("助读回复里有 ```latex 时出现「采纳」；采纳的是清洗后的内容", () => {
    const p = setup(formula, { items: [{ kind: "assistant", text: "```latex\n$$a^2+b^2$$\n```" }] });
    fireEvent.click(screen.getByTestId("study-region-adopt"));
    expect(p.onAdopt).toHaveBeenCalledWith("a^2+b^2");
  });

  it("危险 LaTeX 回复不会出现采纳按钮", () => {
    setup(formula, { items: [{ kind: "assistant", text: "```latex\n\\input{/etc/passwd}\n```" }] });
    expect(screen.queryByTestId("study-region-adopt")).toBeNull();
  });

  it("Esc 关闭", () => {
    const p = setup(figure);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(p.onClose).toHaveBeenCalled();
  });
});
