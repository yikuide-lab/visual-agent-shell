// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkflowInspectorShell } from "../src/renderer/components/WorkflowInspectorShell";

beforeEach(() => {
  cleanup();
  localStorage.clear();
});

describe("WorkflowInspectorShell", () => {
  it("默认 dock：紧凑宽度，可切到 float", () => {
    render(
      <div style={{ position: "relative", width: 800, height: 500 }}>
        <WorkflowInspectorShell label="节点编辑">
          <div data-testid="wf-step-inspector">body</div>
        </WorkflowInspectorShell>
      </div>,
    );
    const shell = screen.getByTestId("wf-inspector-shell");
    expect(shell.getAttribute("data-placement")).toBe("dock");
    expect(shell.getAttribute("aria-label")).toBe("节点编辑");
    expect((shell as HTMLElement).style.width).toBe("220px");
    expect(screen.queryByTestId("wf-inspector-drag")).toBeNull();
    expect(screen.queryByTestId("wf-inspector-resize")).toBeNull();

    fireEvent.click(screen.getByTestId("wf-inspector-placement"));
    expect(shell.getAttribute("data-placement")).toBe("float");
    expect(localStorage.getItem("vas.wfInspector.mode")).toBe("float");
    expect(screen.getByTestId("wf-inspector-drag")).toBeTruthy();
    expect(screen.getByTestId("wf-inspector-resize")).toBeTruthy();
    expect((shell as HTMLElement).style.width).toBe("240px");
    expect((shell as HTMLElement).style.height).toBe("320px");
  });

  it("float 记忆可恢复；固定回 dock", () => {
    localStorage.setItem("vas.wfInspector.mode", "float");
    localStorage.setItem(
      "vas.wfInspector.float",
      JSON.stringify({ left: 40, top: 50, width: 260, height: 300 }),
    );
    render(
      <div style={{ position: "relative", width: 800, height: 500 }}>
        <WorkflowInspectorShell label="物理节点细节" onClose={() => undefined}>
          <div>body</div>
        </WorkflowInspectorShell>
      </div>,
    );
    const shell = screen.getByTestId("wf-inspector-shell") as HTMLElement;
    expect(shell.getAttribute("data-placement")).toBe("float");
    expect(shell.style.left).toBe("40px");
    expect(shell.style.top).toBe("50px");
    expect(shell.style.width).toBe("260px");
    expect(shell.style.height).toBe("300px");
    expect(screen.getByTestId("wf-inspector-close")).toBeTruthy();

    fireEvent.click(screen.getByTestId("wf-inspector-placement"));
    expect(shell.getAttribute("data-placement")).toBe("dock");
    expect(localStorage.getItem("vas.wfInspector.mode")).toBe("dock");
  });

  it("卷起后隐藏 body、dock 变窄轨，并持久化", () => {
    const onWidth = vi.fn();
    render(
      <div style={{ position: "relative", width: 800, height: 500 }}>
        <WorkflowInspectorShell label="节点编辑" onDockWidthChange={onWidth}>
          <div data-testid="wf-step-inspector">body</div>
        </WorkflowInspectorShell>
      </div>,
    );
    const shell = screen.getByTestId("wf-inspector-shell") as HTMLElement;
    expect(shell.getAttribute("data-collapsed")).toBe("0");
    expect(screen.getByTestId("wf-step-inspector")).toBeTruthy();

    fireEvent.click(screen.getByTestId("wf-inspector-collapse"));
    expect(shell.getAttribute("data-collapsed")).toBe("1");
    expect(screen.queryByTestId("wf-step-inspector")).toBeNull();
    expect(shell.style.width).toBe("40px");
    expect(localStorage.getItem("vas.wfInspector.collapsed")).toBe("1");
    expect(onWidth).toHaveBeenCalledWith(40);

    fireEvent.click(screen.getByTestId("wf-inspector-collapse"));
    expect(shell.getAttribute("data-collapsed")).toBe("0");
    expect(screen.getByTestId("wf-step-inspector")).toBeTruthy();
    expect(localStorage.getItem("vas.wfInspector.collapsed")).toBe("0");
  });
});
