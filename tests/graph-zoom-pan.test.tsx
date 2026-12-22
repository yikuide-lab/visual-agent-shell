// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { GraphZoomControls, useWheelZoom } from "../src/renderer/components/GraphZoom";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

beforeEach(() => {
  localStorage.clear();
});

function Harness() {
  const ref = useRef<HTMLDivElement>(null);
  const { panning } = useWheelZoom(ref, { w: 800, h: 600 }, { min: 0.3, max: 2.5 });
  return (
    <div
      ref={ref}
      data-testid="graph-viewport"
      data-panning={panning ? "1" : "0"}
      style={{ width: 200, height: 150, overflow: "auto" }}
    >
      <div data-testid="graph-blank" style={{ width: 800, height: 600 }} />
      <button type="button" data-testid="graph-node" data-graph-no-pan>
        node
      </button>
    </div>
  );
}

describe("useWheelZoom pan", () => {
  it("空白处左键拖动平移滚动位置", () => {
    const { getByTestId } = render(<Harness />);
    const viewport = getByTestId("graph-viewport") as HTMLDivElement;
    Object.defineProperty(viewport, "scrollLeft", { configurable: true, writable: true, value: 0 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, writable: true, value: 0 });
    viewport.setPointerCapture = vi.fn();
    viewport.releasePointerCapture = vi.fn();

    const blank = getByTestId("graph-blank");
    act(() => {
      blank.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 80, pointerId: 1 }),
      );
    });
    expect(viewport.classList.contains("is-panning")).toBe(true);
    expect(viewport.getAttribute("data-panning")).toBe("1");

    act(() => {
      viewport.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, button: 0, clientX: 60, clientY: 50, pointerId: 1 }),
      );
    });
    expect(viewport.scrollLeft).toBe(40);
    expect(viewport.scrollTop).toBe(30);

    act(() => {
      viewport.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1 }));
    });
    expect(viewport.classList.contains("is-panning")).toBe(false);
  });

  it("节点上左键不启动平移；中键仍可平移", () => {
    const { getByTestId } = render(<Harness />);
    const viewport = getByTestId("graph-viewport") as HTMLDivElement;
    Object.defineProperty(viewport, "scrollLeft", { configurable: true, writable: true, value: 0 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, writable: true, value: 0 });
    viewport.setPointerCapture = vi.fn();
    viewport.releasePointerCapture = vi.fn();

    const node = getByTestId("graph-node");
    act(() => {
      node.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10, pointerId: 2 }),
      );
    });
    expect(viewport.classList.contains("is-panning")).toBe(false);

    act(() => {
      node.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 1, clientX: 10, clientY: 10, pointerId: 3 }),
      );
    });
    expect(viewport.classList.contains("is-panning")).toBe(true);
    act(() => {
      viewport.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, button: 1, clientX: 0, clientY: 0, pointerId: 3 }),
      );
    });
    expect(viewport.scrollLeft).toBe(10);
    expect(viewport.scrollTop).toBe(10);
  });
});

describe("GraphZoomControls drag", () => {
  const STORAGE_KEY = "vas.test-zoom-controls.pos";

  function mountControls(initial?: { left: number; top: number }) {
    if (initial) localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
    const noop = () => undefined;
    const { container, getByTestId } = render(
      <div
        data-testid="zoom-host"
        style={{ position: "relative", width: 400, height: 300 }}
      >
        <GraphZoomControls
          zoom={1}
          zoomIn={noop}
          zoomOut={noop}
          reset={noop}
          fit={noop}
          storageKey={STORAGE_KEY}
        />
      </div>,
    );
    const host = getByTestId("zoom-host") as HTMLDivElement;
    const bar = getByTestId("graph-zoom-controls") as HTMLDivElement;
    const handle = getByTestId("graph-zoom-drag") as HTMLButtonElement;

    Object.defineProperty(bar, "offsetParent", { configurable: true, get: () => host });
    host.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 400,
        bottom: 300,
        width: 400,
        height: 300,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    bar.getBoundingClientRect = () => {
      const left = Number.parseFloat(bar.style.left || "0") || (initial ? initial.left : 280);
      const top = Number.parseFloat(bar.style.top || "0") || (initial ? initial.top : 8);
      return {
        left,
        top,
        right: left + 120,
        bottom: top + 28,
        width: 120,
        height: 28,
        x: left,
        y: top,
        toJSON: () => ({}),
      } as DOMRect;
    };
    handle.setPointerCapture = vi.fn();
    handle.releasePointerCapture = vi.fn();

    return { container, host, bar, handle, getByTestId };
  }

  it("从 localStorage 恢复位置", () => {
    const { bar } = mountControls({ left: 40, top: 60 });
    expect(bar.classList.contains("is-placed")).toBe(true);
    expect(bar.style.left).toBe("40px");
    expect(bar.style.top).toBe("60px");
  });

  it("拖动手柄移动并持久化坐标", () => {
    const { bar, handle } = mountControls();
    expect(bar.classList.contains("is-placed")).toBe(false);

    act(() => {
      fireEvent.pointerDown(handle, { button: 0, clientX: 300, clientY: 20, pointerId: 11 });
    });
    expect(bar.classList.contains("is-dragging")).toBe(true);

    act(() => {
      fireEvent.pointerMove(handle, { button: 0, clientX: 220, clientY: 80, pointerId: 11 });
    });
    expect(bar.classList.contains("is-placed")).toBe(true);
    expect(bar.style.left).toBe("200px");
    expect(bar.style.top).toBe("68px");

    act(() => {
      fireEvent.pointerUp(handle, { button: 0, clientX: 220, clientY: 80, pointerId: 11 });
    });
    expect(bar.classList.contains("is-dragging")).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ left: 200, top: 68 });
  });

  it("缩放按钮仍可点击（冒烟）", () => {
    const zoomIn = vi.fn();
    render(
      <div style={{ position: "relative", width: 200, height: 100 }}>
        <GraphZoomControls
          zoom={1.2}
          zoomIn={zoomIn}
          zoomOut={() => undefined}
          reset={() => undefined}
          fit={() => undefined}
        />
      </div>,
    );
    fireEvent.click(screen.getByTestId("graph-zoom-in"));
    expect(zoomIn).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("graph-zoom-reset").textContent).toContain("120%");
  });
});
