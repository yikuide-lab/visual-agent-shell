// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StudyNavTree } from "../src/renderer/components/study/StudyNavTree";
import { StudyReaderTabs } from "../src/renderer/components/study/StudyReaderTabs";
import { buildNavBase, type NavNode } from "../src/shared/study-nav-tree";

afterEach(cleanup);

const BASE = buildNavBase(
  [
    { title: "第一章", pageIndex: 1, depth: 0 },
    { title: "1.1 背景", pageIndex: 2, depth: 1 },
    { title: "第二章", pageIndex: 5, depth: 0 },
  ],
  [{ page: 3, label: "我的书签" }],
);

function setup(nodes: NavNode[] = BASE, activeId: string | null = null) {
  const onJump = vi.fn();
  const onChange = vi.fn();
  render(<StudyNavTree nodes={nodes} activeId={activeId} onJump={onJump} onChange={onChange} />);
  const rows = (): HTMLElement[] => screen.getAllByTestId("study-nav-item");
  const btn = (i: number): HTMLElement => within(rows()[i]!).getByRole("button");
  return { onJump, onChange, rows, btn };
}

describe("StudyNavTree", () => {
  it("渲染先序列表：层级缩进与书签类型", () => {
    const { rows } = setup();
    expect(rows().map((r) => r.textContent)).toEqual(["第一章1", "1.1 背景2", "我的书签3", "第二章5"]);
    expect(rows().map((r) => r.getAttribute("aria-level"))).toEqual(["1", "2", "2", "1"]);
    expect(rows()[2]!.getAttribute("data-nav-kind")).toBe("bookmark");
  });

  it("单击选中并跳转；Ctrl 多选不跳转；Shift 范围选", () => {
    const { btn, rows, onJump } = setup();
    fireEvent.click(btn(0));
    expect(onJump).toHaveBeenLastCalledWith(1);
    onJump.mockClear();
    fireEvent.click(btn(2), { ctrlKey: true });
    expect(onJump).not.toHaveBeenCalled();
    expect(rows().filter((r) => r.getAttribute("aria-selected") === "true")).toHaveLength(2);
    fireEvent.click(btn(3), { shiftKey: true });
    // 锚点是 Ctrl 点击的第 3 项 → 选 [2..3]
    expect(rows().map((r) => r.getAttribute("aria-selected"))).toEqual(["false", "false", "true", "true"]);
  });

  it("Delete 批量删除：子项提升（onChange 收到新列表与被删节点）", () => {
    const { btn, onChange } = setup();
    fireEvent.click(btn(0));
    fireEvent.keyDown(screen.getByTestId("study-nav-tree"), { key: "Delete" });
    expect(onChange).toHaveBeenCalledTimes(1);
    const [next, removed] = onChange.mock.calls[0] as [NavNode[], NavNode[]];
    expect(removed.map((n) => n.title)).toEqual(["第一章"]);
    expect(next.map((n) => `${n.depth}:${n.title}`)).toEqual(["0:1.1 背景", "0:我的书签", "0:第二章"]);
  });

  it("F2 改名：Enter 保存、Esc 取消", () => {
    const { btn, onChange } = setup();
    fireEvent.click(btn(3));
    fireEvent.keyDown(screen.getByTestId("study-nav-tree"), { key: "F2" });
    let input = screen.getByTestId("study-nav-edit") as HTMLInputElement;
    expect(input.value).toBe("第二章");
    fireEvent.change(input, { target: { value: "  结论 " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0] as [NavNode[]])[0].map((n) => n.title)).toContain("结论");
    expect(screen.queryByTestId("study-nav-edit")).toBeNull();

    onChange.mockClear();
    fireEvent.keyDown(screen.getByTestId("study-nav-tree"), { key: "F2" });
    input = screen.getByTestId("study-nav-edit") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "不会保存" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("study-nav-edit")).toBeNull();
  });

  it("空名不保存", () => {
    const { btn, onChange } = setup();
    fireEvent.click(btn(0));
    fireEvent.keyDown(screen.getByTestId("study-nav-tree"), { key: "F2" });
    const input = screen.getByTestId("study-nav-edit");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("右键菜单：禁用项正确；提升 / 移入前一项 / 切换类型", () => {
    const { btn, onChange } = setup();
    fireEvent.contextMenu(btn(0)); // 第一章：depth 0、首项
    expect((screen.getByTestId("study-nav-menu-outdent") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("study-nav-menu-indent") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("study-nav-menu-restore") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("study-nav-menu-rename") as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId("study-nav-menu-kind"));
    expect((onChange.mock.calls[0] as [NavNode[]])[0][0]!.kind).toBe("bookmark");
    expect(screen.queryByTestId("study-nav-menu")).toBeNull();

    onChange.mockClear();
    fireEvent.contextMenu(btn(1)); // 1.1 背景：depth 1 → 可提升
    fireEvent.click(screen.getByTestId("study-nav-menu-outdent"));
    expect((onChange.mock.calls[0] as [NavNode[]])[0].map((n) => n.depth)).toEqual([0, 0, 1, 0]);

    onChange.mockClear();
    fireEvent.contextMenu(btn(3)); // 第二章：可移入前一项
    fireEvent.click(screen.getByTestId("study-nav-menu-indent"));
    expect((onChange.mock.calls[0] as [NavNode[]])[0].map((n) => n.depth)).toEqual([0, 1, 1, 1]);
  });

  it("已改名的项可恢复原名", () => {
    const renamed = BASE.map((n, i) => (i === 0 ? { ...n, title: "序章" } : n));
    const { btn, onChange } = setup(renamed);
    fireEvent.contextMenu(btn(0));
    fireEvent.click(screen.getByTestId("study-nav-menu-restore"));
    expect((onChange.mock.calls[0] as [NavNode[]])[0][0]!.title).toBe("第一章");
  });
});

describe("StudyReaderTabs", () => {
  const PATHS = ["/x/a.pdf", "/x/b.pdf", "/x/c.pdf"];

  function setupTabs(active = "/x/b.pdf", drafts: string[] = []) {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const onReorder = vi.fn();
    render(
      <StudyReaderTabs
        paths={PATHS}
        activePath={active}
        draftPaths={new Set(drafts)}
        onSelect={onSelect}
        onClose={onClose}
        onReorder={onReorder}
      />,
    );
    return { onSelect, onClose, onReorder, tabs: () => screen.getAllByTestId("study-reader-tab") };
  }

  it("显示文件名；当前标签 aria-selected；草稿标记", () => {
    const { tabs } = setupTabs("/x/b.pdf", ["/x/c.pdf"]);
    expect(tabs().map((t) => t.textContent)).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    expect(tabs().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(within(tabs()[2]!).getByLabelText("有未发送的草稿")).toBeTruthy();
    expect(within(tabs()[0]!).queryByLabelText("有未发送的草稿")).toBeNull();
  });

  it("翻译进度徽标：进行中显示进度，失败显示可点击的重试（不触发切换）", () => {
    const onSelect = vi.fn();
    const onBadgeRetry = vi.fn();
    render(
      <StudyReaderTabs
        paths={PATHS}
        activePath="/x/a.pdf"
        badges={{ "/x/a.pdf": { text: "3/8", failed: false }, "/x/b.pdf": { text: "", failed: true } }}
        onBadgeRetry={onBadgeRetry}
        onSelect={onSelect}
        onClose={vi.fn()}
        onReorder={vi.fn()}
      />,
    );
    const badges = screen.getAllByTestId("study-tab-badge");
    expect(badges).toHaveLength(2);
    expect(badges[0]!.textContent).toBe("3/8");
    fireEvent.click(badges[1]!);
    expect(onBadgeRetry).toHaveBeenCalledWith("/x/b.pdf");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("用 × 关闭后冻结标签宽度，指针离开标签栏才恢复", () => {
    const { tabs, onClose } = setupTabs();
    // jsdom 无布局：让标签宽度可测
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 120, height: 24, top: 0, left: 0, right: 120, bottom: 24, x: 0, y: 0, toJSON: () => ({}) });
    try {
      expect(tabs()[0]!.style.width).toBe("");
      fireEvent.click(within(tabs()[0]!).getByTestId("study-reader-tab-close"));
      expect(onClose).toHaveBeenCalledWith(["/x/a.pdf"]);
      expect(tabs().map((t) => t.style.width)).toEqual(["120px", "120px", "120px"]);
      fireEvent.mouseLeave(screen.getByTestId("study-reader-tabs"));
      expect(tabs().map((t) => t.style.width)).toEqual(["", "", ""]);
    } finally {
      spy.mockRestore();
    }
  });

  it("点击切换；× 与中键关闭（不触发切换）", () => {
    const { tabs, onSelect, onClose } = setupTabs();
    fireEvent.click(tabs()[0]!);
    expect(onSelect).toHaveBeenCalledWith("/x/a.pdf");
    onSelect.mockClear();
    fireEvent.click(within(tabs()[2]!).getByTestId("study-reader-tab-close"));
    expect(onClose).toHaveBeenLastCalledWith(["/x/c.pdf"]);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent(tabs()[0]!, new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    expect(onClose).toHaveBeenLastCalledWith(["/x/a.pdf"]);
  });

  it("右键批量：关闭其他 / 关闭右侧（一次回调）", () => {
    const { tabs, onClose } = setupTabs();
    fireEvent.contextMenu(tabs()[1]!);
    fireEvent.click(screen.getByTestId("study-reader-tab-menu-others"));
    expect(onClose).toHaveBeenLastCalledWith(["/x/a.pdf", "/x/c.pdf"]);
    fireEvent.contextMenu(tabs()[1]!);
    fireEvent.click(screen.getByTestId("study-reader-tab-menu-right"));
    expect(onClose).toHaveBeenLastCalledWith(["/x/c.pdf"]);
    fireEvent.contextMenu(tabs()[2]!);
    expect((screen.getByTestId("study-reader-tab-menu-right") as HTMLButtonElement).disabled).toBe(true);
  });

  it("拖动排序", () => {
    const { tabs, onReorder } = setupTabs();
    const dt = { setData: vi.fn(), effectAllowed: "" };
    fireEvent.dragStart(tabs()[0]!, { dataTransfer: dt });
    fireEvent.dragOver(tabs()[2]!, { dataTransfer: dt });
    fireEvent.drop(tabs()[2]!, { dataTransfer: dt });
    expect(onReorder).toHaveBeenCalledWith(0, 2);
  });
});
