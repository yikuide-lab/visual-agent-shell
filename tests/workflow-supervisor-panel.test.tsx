// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { WorkflowSupervisorPanel } from "../src/renderer/components/WorkflowSupervisorPanel";
import type { WorkflowSupervisorConfig } from "../src/shared/workflow-supervisor-config";

beforeEach(() => {
  localStorage.clear();
});

afterEach(cleanup);

const base: WorkflowSupervisorConfig = {
  enabled: false,
  mode: "auto",
  capability: "analysis",
  provider: "",
  model: "",
  tierEasy: { capability: "draft" },
  tierStandard: { capability: "analysis" },
  tierHard: { capability: "reasoning" },
  ref: "",
  requireApproval: false,
  seedless: false,
  maxSteps: 64,
  maxPatchesPerRun: 32,
  maxAddsPerPatch: 8,
};

describe("WorkflowSupervisorPanel", () => {
  it("动态模式选择器：常规 | 无种子，并提示运行中不生效", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <WorkflowSupervisorPanel config={base} onChange={onChange} stepCount={1} />,
    );
    expect(screen.getByTestId("wf-dynamic-mode-select")).toBeTruthy();
    expect(screen.getByTestId("wf-dynamic-mode-hint").textContent).toMatch(/运行中修改/);
    expect(screen.queryByTestId("wf-dynamic-mode-seedless-hint")).toBeNull();
    expect(screen.queryByTestId("wf-dynamic-mode-conventional-empty")).toBeNull();

    fireEvent.change(screen.getByTestId("wf-dynamic-mode-select"), {
      target: { value: "seedless" },
    });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ seedless: true, enabled: true }),
    );

    rerender(
      <WorkflowSupervisorPanel
        config={{ ...base, seedless: true, enabled: true }}
        onChange={onChange}
        stepCount={0}
      />,
    );
    expect((screen.getByTestId("wf-dynamic-mode-select") as HTMLSelectElement).value).toBe(
      "seedless",
    );
    expect(screen.getByTestId("wf-dynamic-mode-seedless-hint")).toBeTruthy();
  });

  it("进行中 Run 时强化中途改模式提示；常规空步骤告警", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <WorkflowSupervisorPanel config={base} onChange={onChange} runActive stepCount={0} />,
    );
    expect(screen.getByTestId("wf-dynamic-mode-hint").textContent).toMatch(/进行中的 Run/);
    expect(screen.getByTestId("wf-dynamic-mode-conventional-empty").textContent).toMatch(
      /仅启用监督者/,
    );

    rerender(
      <WorkflowSupervisorPanel
        config={{ ...base, seedless: true, enabled: true }}
        onChange={onChange}
        runActive
        stepCount={0}
      />,
    );
    expect(screen.queryByTestId("wf-dynamic-mode-conventional-empty")).toBeNull();
    expect(screen.queryByTestId("wf-dynamic-mode-seedless-supervisor-off")).toBeNull();
  });

  it("常规空步骤提供一键改写为无种子动态图（写齐三处 knobs）", () => {
    const onChange = vi.fn();
    render(
      <WorkflowSupervisorPanel
        config={{ ...base, enabled: true }}
        onChange={onChange}
        stepCount={0}
      />,
    );
    const migrate = screen.getByTestId("wf-dynamic-mode-migrate-seedless");
    expect(migrate.textContent).toMatch(/无种子/);
    fireEvent.click(migrate);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ seedless: true, enabled: true }),
    );
  });

  it("无种子且关闭监督者时警告首包限制", () => {
    const onChange = vi.fn();
    render(
      <WorkflowSupervisorPanel
        config={{ ...base, seedless: true, enabled: false }}
        onChange={onChange}
        stepCount={0}
      />,
    );
    expect(screen.getByTestId("wf-dynamic-mode-seedless-supervisor-off").textContent).toMatch(
      /首包/,
    );
  });

  it("启用后展开字段，切换免审/审批", () => {
    const onChange = vi.fn();
    const { rerender } = render(<WorkflowSupervisorPanel config={base} onChange={onChange} />);
    expect(screen.queryByTestId("wf-supervisor-capability")).toBeNull();
    fireEvent.click(screen.getByTestId("wf-supervisor-enabled"));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));

    rerender(
      <WorkflowSupervisorPanel
        config={{ ...base, enabled: true, requireApproval: false }}
        onChange={onChange}
      />,
    );
    expect(screen.getByText("全自动闭环")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-supervisor-require-approval"));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ requireApproval: true }));
  });

  it("模式与钉死字段可改", () => {
    const onChange = vi.fn();
    render(
      <WorkflowSupervisorPanel
        config={{ ...base, enabled: true }}
        onChange={onChange}
        workflowNames={["supervisor-decide", "demo"]}
      />,
    );
    fireEvent.change(screen.getByTestId("wf-supervisor-mode"), { target: { value: "workflow" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ mode: "workflow" }));
    fireEvent.change(screen.getByTestId("wf-supervisor-provider"), { target: { value: "openai" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ provider: "openai" }));
    fireEvent.change(screen.getByTestId("wf-supervisor-ref"), {
      target: { value: "supervisor-decide" },
    });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ ref: "supervisor-decide" }));
  });

  it("默认展开；卷起后隐藏字段并写入 localStorage", () => {
    const onChange = vi.fn();
    render(
      <WorkflowSupervisorPanel
        config={{ ...base, enabled: true, seedless: true }}
        onChange={onChange}
      />,
    );
    const panel = screen.getByTestId("wf-supervisor-panel");
    expect(panel.getAttribute("data-collapsed")).toBe("0");
    expect(screen.getByTestId("wf-dynamic-mode-select")).toBeTruthy();
    expect(screen.getByTestId("wf-supervisor-enabled")).toBeTruthy();

    fireEvent.click(screen.getByTestId("wf-supervisor-collapse"));
    expect(panel.getAttribute("data-collapsed")).toBe("1");
    expect(screen.queryByTestId("wf-dynamic-mode-select")).toBeNull();
    expect(screen.getByTestId("wf-supervisor-summary").textContent).toMatch(/无种子|监督者/);
    expect(localStorage.getItem("vas.wfDesign.supervisorCollapsed")).toBe("1");

    fireEvent.click(screen.getByTestId("wf-supervisor-collapse"));
    expect(panel.getAttribute("data-collapsed")).toBe("0");
    expect(screen.getByTestId("wf-dynamic-mode-select")).toBeTruthy();
    expect(localStorage.getItem("vas.wfDesign.supervisorCollapsed")).toBe("0");
  });

  it("恢复 localStorage 卷起偏好", () => {
    localStorage.setItem("vas.wfDesign.supervisorCollapsed", "1");
    render(<WorkflowSupervisorPanel config={base} onChange={() => undefined} />);
    expect(screen.getByTestId("wf-supervisor-panel").getAttribute("data-collapsed")).toBe("1");
    expect(screen.queryByTestId("wf-dynamic-mode")).toBeNull();
    expect(screen.getByTestId("wf-supervisor-summary")).toBeTruthy();
  });
});
