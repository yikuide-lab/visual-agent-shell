// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StudyVisualPanel, type StudyVisualJob } from "../src/renderer/components/study/StudyVisualPanel";
import { StudyRegionPopover } from "../src/renderer/components/study/StudyRegionPopover";
import {
  parseStudyVisualReply,
  studyVisualFingerprint,
  type StudyVisualResult,
  type StudyVisualTarget,
} from "../src/shared/study-visual";

afterEach(cleanup);

const target: StudyVisualTarget = {
  kind: "paragraph",
  docKey: "doc",
  id: "p1",
  label: "选中的段落",
  pages: [3, 3],
  text: "source",
  fingerprint: studyVisualFingerprint("source"),
};

function result(): StudyVisualResult {
  const r = parseStudyVisualReply(
    "```study-visual\n" +
      JSON.stringify({
        view: "reasoning-steps",
        summary: "一句话导读",
        nodes: [
          { id: "a", label: "前提", source: "p3", detail: "说明" },
          { id: "b", label: "结论", source: "p3-b2", basis: "inferred" },
          { id: "c", label: "细节", secondary: true, source: "p3" },
        ],
        edges: [{ from: "a", to: "b", label: "推出" }],
        uncertainties: ["一处不确定"],
      }) +
      "\n```",
    target,
    "reasoning-steps",
  );
  if (!r.ok) throw new Error(r.error);
  return r.result;
}

function props(over: Partial<React.ComponentProps<typeof StudyVisualPanel>> = {}) {
  return {
    target,
    view: "reasoning-steps" as const,
    result: result(),
    job: null,
    currentFingerprint: target.fingerprint,
    onViewChange: vi.fn(),
    onRegenerate: vi.fn(),
    onCancel: vi.fn(),
    onDocumentVisual: vi.fn(),
    onJump: vi.fn(),
    onHoverSource: vi.fn(),
    onSaveToNote: vi.fn(),
    onAskAssist: vi.fn(),
    onCopied: vi.fn(),
    ...over,
  };
}

describe("StudyVisualPanel", () => {
  it("空状态提供全文图解", () => {
    const p = props({ target: null, view: null, result: null });
    render(<StudyVisualPanel {...p} />);
    expect(screen.getByTestId("study-visual-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("study-visual-empty-document"));
    expect(p.onDocumentVisual).toHaveBeenCalled();
  });

  it("显示导读、节点、推断标记和不确定项；次要节点默认折叠", () => {
    render(<StudyVisualPanel {...props()} />);
    expect(screen.getByTestId("study-visual-summary").textContent).toBe("一句话导读");
    expect(screen.getByText("推断")).toBeTruthy();
    expect(screen.getByTestId("study-visual-uncertainties").textContent).toContain("一处不确定");
    expect(screen.queryByText("细节")).toBeNull();
    fireEvent.click(screen.getByTestId("study-visual-toggle-secondary"));
    expect(screen.getByText("细节")).toBeTruthy();
    expect(document.querySelector('[data-node-id="b"]')?.className).toContain("inferred");
  });

  it("点击节点和来源跳回原文，悬停提示原文位置", () => {
    const p = props();
    render(<StudyVisualPanel {...p} />);
    fireEvent.click(screen.getByText("结论"));
    expect(p.onJump).toHaveBeenCalledWith(expect.objectContaining({ page: 3, blockId: "p3-b2" }));
    const node = document.querySelector('[data-node-id="a"]')!;
    fireEvent.mouseEnter(node);
    expect(p.onHoverSource).toHaveBeenCalledWith(expect.objectContaining({ page: 3 }));
    fireEvent.mouseLeave(node);
    expect(p.onHoverSource).toHaveBeenLastCalledWith(null);
    fireEvent.keyDown(screen.getByText("前提").closest("button")!, { key: "Enter" });
  });

  it("关系连线层存在，未标明依据的节点有文字标记", () => {
    const r = result();
    r.nodes[0] = { ...r.nodes[0]!, basis: "unmarked" };
    render(<StudyVisualPanel {...props({ result: r })} />);
    expect(document.querySelector('[data-node-id="a"]')?.textContent).toContain("未标明");
    expect(document.querySelector('[data-node-id="a"]')?.className).toContain("inferred");
    expect(document.querySelector(".study-visual-canvas")?.getAttribute("data-has-edges")).toBe("true");
    expect(screen.getByTestId("study-visual-edge-layer").querySelectorAll("path[marker-end]").length).toBeGreaterThan(0);
  });

  it("切换图型", () => {
    const p = props();
    render(<StudyVisualPanel {...p} />);
    fireEvent.click(screen.getByTestId("study-visual-view-concept-breakdown"));
    expect(p.onViewChange).toHaveBeenCalledWith("concept-breakdown");
  });

  it("生成中可取消；失败和格式不合格可重试", () => {
    const running: StudyVisualJob = { status: "running", target, view: "reasoning-steps", requestId: "r1" };
    const p = props({ result: null, job: running });
    const { unmount } = render(<StudyVisualPanel {...p} />);
    fireEvent.click(screen.getByTestId("study-visual-cancel"));
    expect(p.onCancel).toHaveBeenCalled();
    unmount();

    const bad: StudyVisualJob = { status: "failed", target, view: "reasoning-steps", error: "图解数据格式不正确", fallbackText: "文字说明" };
    const q = props({ result: null, job: bad });
    render(<StudyVisualPanel {...q} />);
    expect(screen.getByTestId("study-visual-fallback").textContent).toBe("文字说明");
    expect(screen.queryByTestId("study-visual-result")).toBeNull();
    fireEvent.click(screen.getByTestId("study-visual-retry"));
    expect(q.onRegenerate).toHaveBeenCalled();
  });

  it("原文更新时提示重新生成", () => {
    render(<StudyVisualPanel {...props({ currentFingerprint: "changed" })} />);
    expect(screen.getByTestId("study-visual-stale").textContent).toContain("原文已更新");
  });

  it("存入笔记和继续追问", () => {
    const p = props();
    render(<StudyVisualPanel {...p} />);
    fireEvent.click(screen.getByTestId("study-visual-save-note"));
    expect(p.onSaveToNote).toHaveBeenCalledWith(expect.stringContaining("一句话导读"));
    fireEvent.click(screen.getByTestId("study-visual-ask"));
    expect(p.onAskAssist).toHaveBeenCalledWith(expect.stringContaining("一句话导读"));
  });
});

describe("区域菜单的图解入口", () => {
  it("公式菜单有图解，并保留转为 LaTeX", () => {
    const onVisual = vi.fn();
    const onClose = vi.fn();
    render(
      <StudyRegionPopover
        att={{ id: "f", kind: "formula", page: 4, rect: { x0: 0, y0: 0, x1: 1, y1: 0.1 } }}
        at={{ x: 10, y: 10 }}
        items={[]}
        getCrop={async () => null}
        onExplain={() => undefined}
        onVisual={onVisual}
        onFormulaRequest={() => undefined}
        onAdopt={() => undefined}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId("study-region-latex")).toBeTruthy();
    fireEvent.click(screen.getByTestId("study-region-visual"));
    expect(onVisual).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
