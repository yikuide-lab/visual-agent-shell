// @vitest-environment jsdom
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { WorkflowPreflightModal } from "../src/renderer/components/WorkflowPreflightModal";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { preflightWorkflow } from "../src/renderer/workflow-preflight";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";

const BAD_DEP = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: act
      type: llm
      prompt: x
      deps: [ghost]
`;

const UNBOUND = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: do it
`;

function seed(report: ReturnType<typeof preflightWorkflow>): void {
  useStore.setState({
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, activeProjectPath: "/tmp/proj" },
    workflowPreflight: {
      workflowName: "demo",
      cwd: "/tmp/proj",
      report,
      resumeMode: "armed",
    },
    workflowDesignTarget: null,
    workflowDesignStepTarget: null,
    workflowDesignLayerTarget: null,
    workflowDesignInlineYaml: null,
    workflowStudioPage: "market",
    workflowOpen: false,
  });
}

beforeEach(cleanup);
afterEach(cleanup);

describe("WorkflowPreflightModal", () => {
  it("无 preflight 状态时不渲染", () => {
    useStore.setState({ workflowPreflight: null });
    const { container } = render(<WorkflowPreflightModal />);
    expect(container.firstChild).toBeNull();
  });

  it("概念阶段失败：列出 CWF 问题，PWF 节显示未通过（跳过）", () => {
    seed(preflightWorkflow(BAD_DEP, defaultWorkflowSettings()));
    render(<WorkflowPreflightModal />);
    expect(screen.getByText(/工作流启动前校验/)).toBeTruthy();
    expect(screen.getByText("概念工作流（CWF）")).toBeTruthy();
    expect(screen.getByText("物理工作流（PWF）")).toBeTruthy();
    expect(screen.getAllByText(/个问题/).length).toBeGreaterThan(0);
    expect(screen.getByText("找不到依赖「ghost」")).toBeTruthy();
  });

  it("物理阶段失败：CWF 通过，PWF 列出未绑定步骤", () => {
    seed(preflightWorkflow(UNBOUND, defaultWorkflowSettings()));
    render(<WorkflowPreflightModal />);
    expect(screen.getByText("通过")).toBeTruthy();
    expect(screen.getByText(/未绑定模型路由/)).toBeTruthy();
    expect(screen.getByText("plan")).toBeTruthy();
  });

  it("「去修复 / 重新设计」→ deep-link 设计器并清空弹窗", () => {
    seed(preflightWorkflow(UNBOUND, defaultWorkflowSettings()));
    render(<WorkflowPreflightModal />);
    fireEvent.click(screen.getByText("去修复 / 重新设计"));
    const s = useStore.getState();
    expect(s.workflowPreflight).toBeNull();
    expect(s.workflowDesignTarget).toBe("demo");
    expect(s.workflowDesignStepTarget).toBe("plan");
    expect(s.workflowDesignLayerTarget).toBe("pdm");
    expect(s.workflowDesignFocus).toBe("manual");
    expect(s.workflowDesignerOpen).toBe(false);
    expect(s.workflowOpen).toBe(true);
    expect(s.workflowStudioPage).toBe("design");
  });

  it("点击问题行 → 定位到对应 stepId", () => {
    seed(preflightWorkflow(UNBOUND, defaultWorkflowSettings()));
    render(<WorkflowPreflightModal />);
    fireEvent.click(screen.getByTitle("在设计器中打开此步骤"));
    const s = useStore.getState();
    expect(s.workflowPreflight).toBeNull();
    expect(s.workflowDesignTarget).toBe("demo");
    expect(s.workflowDesignStepTarget).toBe("plan");
    expect(s.workflowDesignLayerTarget).toBe("pdm");
    expect(s.workflowDesignerOpen).toBe(false);
    expect(s.workflowOpen).toBe(true);
    expect(s.workflowStudioPage).toBe("design");
  });

  it("「取消」仅关闭弹窗，不改动导航状态", () => {
    seed(preflightWorkflow(UNBOUND, defaultWorkflowSettings()));
    render(<WorkflowPreflightModal />);
    fireEvent.click(screen.getByText("取消"));
    const s = useStore.getState();
    expect(s.workflowPreflight).toBeNull();
    expect(s.workflowDesignTarget).toBeNull();
    expect(s.workflowDesignStepTarget).toBeNull();
    expect(s.workflowStudioPage).toBe("market");
  });
});
