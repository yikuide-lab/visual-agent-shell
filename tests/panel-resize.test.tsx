// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PanelResizer, useResizableWidth } from "../src/renderer/components/Resizable";

/** 最小宿主：验证 hook 宽度状态 + 分隔条键盘微调/复位。 */
function Harness({
  side = "right",
  defaultWidth = 300,
}: {
  side?: "left" | "right";
  defaultWidth?: number;
}) {
  const [width, setWidth] = useResizableWidth("testPanel", defaultWidth, 200, 600);
  return (
    <aside className="file-panel" data-testid="panel" style={{ width }}>
      <PanelResizer
        width={width}
        setWidth={setWidth}
        side={side}
        min={200}
        max={600}
        defaultWidth={defaultWidth}
        label="Resize test panel"
      />
    </aside>
  );
}

function width(): string {
  return (screen.getByTestId("panel") as HTMLElement).style.width;
}

describe("面板拖拽分隔条", () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("键盘方向键按面板侧向微调宽度并落盘", () => {
    render(<Harness side="right" defaultWidth={300} />);
    const handle = screen.getByLabelText("Resize test panel");
    expect(width()).toBe("300px");

    // 面板在右：← 增宽，→ 收窄
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(width()).toBe("308px");
    expect(localStorage.getItem("vas.panelWidth.testPanel")).toBe("308");

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(width()).toBe("300px");
  });

  it("面板在左侧时分向相反", () => {
    render(<Harness side="left" defaultWidth={280} />);
    const handle = screen.getByLabelText("Resize test panel");
    expect(width()).toBe("280px");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(width()).toBe("288px");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(width()).toBe("280px");
  });

  it("双击复位默认宽度", () => {
    render(<Harness defaultWidth={300} />);
    const handle = screen.getByLabelText("Resize test panel");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(width()).toBe("308px");
    fireEvent.doubleClick(handle);
    expect(width()).toBe("300px");
  });

  it("宽度收敛在 [min,max] 内", () => {
    render(<Harness defaultWidth={300} />);
    const handle = screen.getByLabelText("Resize test panel");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    // Shift 加速：单步 32
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    // 300 + 8*3 + 32 = 356，仍在范围内
    expect(width()).toBe("356px");
  });
});
