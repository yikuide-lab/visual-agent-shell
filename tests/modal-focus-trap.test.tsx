// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useModalFocusTrap } from "../src/renderer/hooks/useModalFocusTrap";

function Harness({ active = true }: { active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocusTrap(ref, active);
  return (
    <div>
      <button data-testid="outside">outside</button>
      <div ref={ref} data-testid="trap">
        <button data-testid="a">a</button>
        <input data-testid="b" />
        <button data-testid="c">c</button>
      </div>
    </div>
  );
}

afterEach(() => cleanup());

describe("useModalFocusTrap（UI 计划 §2.7 模态 Tab 闭环）", () => {
  it("末位 Tab 回卷到首位，首位 Shift+Tab 回卷到末位", () => {
    const { getByTestId } = render(<Harness />);
    const a = getByTestId("a");
    const c = getByTestId("c");
    c.focus();
    fireEvent.keyDown(c, { key: "Tab" });
    expect(document.activeElement).toBe(a);
    fireEvent.keyDown(a, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(c);
  });

  it("焦点在容器外时 Tab 被拉回容器内", () => {
    const { getByTestId } = render(<Harness />);
    const outside = getByTestId("outside");
    outside.focus();
    fireEvent.keyDown(getByTestId("trap"), { key: "Tab" });
    expect(getByTestId("trap").contains(document.activeElement)).toBe(true);
  });

  it("active=false 时不干预 Tab", () => {
    const { getByTestId } = render(<Harness active={false} />);
    const c = getByTestId("c");
    c.focus();
    fireEvent.keyDown(c, { key: "Tab" });
    expect(document.activeElement).toBe(c);
  });

  it("卸载后焦点还原到打开前的元素", () => {
    const outer = document.createElement("button");
    document.body.appendChild(outer);
    outer.focus();
    const { unmount } = render(<Harness />);
    unmount();
    expect(document.activeElement).toBe(outer);
    outer.remove();
  });
});
