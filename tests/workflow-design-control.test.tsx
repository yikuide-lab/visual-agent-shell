// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, cleanup, waitFor } from "@testing-library/react";
import { WorkflowDesignControl } from "../src/renderer/components/WorkflowDesignControl";
import { WorkflowDesignerPanel } from "../src/renderer/components/WorkflowDesignerPanel";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

function seed(over: Partial<DesktopBridge> = {}, scope: "project" | "global" = "project"): void {
  useStore.setState({
    bridge: {
      automationWorkflows: vi.fn(async () => ({ names: ["demo"] })),
      workflowFileRead: vi.fn(async () => ({
        ok: true as const,
        content: `apiVersion: workflow-wise/v1\nkind: Workflow\nmetadata:\n  name: demo\nspec:\n  steps:\n    - id: plan\n      type: llm\n      prompt: x\n`,
      })),
      workflowSettingsGet: vi.fn(async () => ({
        capabilityBindings: [],
        defaultCapability: "coding",
        defaultRetries: 0,
        defaultOnFailure: "fail",
        scriptPolicy: "workspace-only",
        maxRetainedRuns: 50,
        maxRunAgeDays: 30,
      })),
      ...over,
    } as unknown as DesktopBridge,
    connection: "ready",
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      activeProjectPath: "/tmp/proj",
      recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }],
    },
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    workflowDesignFocus: null,
    workflowDesignTarget: null,
    workflowDesignStepTarget: null,
    workflowDesignLayerTarget: null,
    workflowDesignInlineYaml: null,
    workflowDesignScopeTarget: scope,
  });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  seed();
});

describe("WorkflowDesignControl（可复用设计控件）", () => {
  it("full 布局显示项目列表侧栏", async () => {
    render(<WorkflowDesignControl layout="full" />);
    expect(screen.getByTestId("wf-designer").getAttribute("data-layout")).toBe("full");
    expect(screen.getByTestId("wf-designer-side-toggle")).toBeTruthy();
  });

  it("editor 布局隐藏项目列表，供宿主嵌入", () => {
    render(<WorkflowDesignControl layout="editor" />);
    const root = screen.getByTestId("wf-designer");
    expect(root.getAttribute("data-layout")).toBe("editor");
    expect(root.className).toMatch(/layout-editor/);
    expect(screen.queryByTestId("wf-designer-side-toggle")).toBeNull();
    expect(screen.getByText(/请从拓扑图或项目库打开/)).toBeTruthy();
  });

  it("WorkflowDesignerPanel 仍是 full 布局的兼容别名", () => {
    render(<WorkflowDesignerPanel />);
    expect(screen.getByTestId("wf-designer").getAttribute("data-layout")).toBe("full");
  });

  it("卷起项目列表后，名称旁下拉切换工作流（无侧轨）", async () => {
    render(<WorkflowDesignControl layout="full" />);
    fireEvent.click(screen.getByTestId("wf-designer-side-toggle"));
    await waitFor(() => expect(screen.getByTestId("wf-designer").className).toMatch(/side-collapsed/));
    expect(screen.queryByTestId("wf-designer-collapsed-rail")).toBeNull();
    expect(document.querySelector(".wf-design-corner--list")).toBeNull();
    const picker = screen.getByTestId("wf-designer-workflow-picker");
    expect(picker.closest(".wf-designer-title-group")).toBeTruthy();
    fireEvent.click(picker);
    await waitFor(() => expect(screen.getByRole("listbox")).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-designer-name").textContent).toBe("demo"));
  });

  // 编辑作用域（全局库读写，而非项目库）
  it("全局作用域：打开读全局库、标题标注「全局」，不读项目文件", async () => {
    const fileRead = vi.fn(async () => ({ ok: true as const, content: "PROJECT\n" }));
    const globalRead = vi.fn(async () => ({ ok: true as const, content: "GLOBAL\n" }));
    seed({ workflowFileRead: fileRead, workflowGlobalRead: globalRead } as Partial<DesktopBridge>, "global");
    render(<WorkflowDesignControl layout="full" />);
    fireEvent.click(screen.getByTestId("wf-designer-side-toggle"));
    const picker = screen.getByTestId("wf-designer-workflow-picker");
    fireEvent.click(picker);
    await waitFor(() => expect(screen.getByRole("listbox")).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-designer-name").textContent).toBe("demo"));
    // 读的是全局库，不是项目文件
    await waitFor(() => expect(globalRead).toHaveBeenCalledWith({ name: "demo" }));
    expect(fileRead).not.toHaveBeenCalled();
    // 标题常驻标注作用域，防止误以为在改项目
    expect(screen.getByTestId("wf-designer-scope-global")).toBeTruthy();
  });

  it("project 作用域（默认）：读项目库且无全局标注", async () => {
    const fileRead = vi.fn(async () => ({ ok: true as const, content: "PROJECT\n" }));
    const globalRead = vi.fn(async () => ({ ok: true as const, content: "GLOBAL\n" }));
    seed({ workflowFileRead: fileRead, workflowGlobalRead: globalRead } as Partial<DesktopBridge>);
    render(<WorkflowDesignControl layout="full" />);
    fireEvent.click(screen.getByTestId("wf-designer-side-toggle"));
    fireEvent.click(screen.getByTestId("wf-designer-workflow-picker"));
    await waitFor(() => expect(screen.getByRole("listbox")).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "demo" }));
    await waitFor(() => expect(fileRead).toHaveBeenCalled());
    expect(globalRead).not.toHaveBeenCalled();
    expect(screen.queryByTestId("wf-designer-scope-global")).toBeNull();
  });

  it("卷起项目列表写入 localStorage，下次恢复", async () => {
    const { unmount } = render(<WorkflowDesignControl layout="full" />);
    fireEvent.click(screen.getByTestId("wf-designer-side-toggle"));
    await waitFor(() => expect(screen.getByTestId("wf-designer").className).toMatch(/side-collapsed/));
    expect(localStorage.getItem("vas.wfDesign.sideCollapsed")).toBe("1");
    unmount();
    render(<WorkflowDesignControl layout="full" />);
    expect(screen.getByTestId("wf-designer").className).toMatch(/side-collapsed/);
    expect(screen.queryByTestId("wf-designer-side-toggle")).toBeNull();
  });
});

describe("WorkflowDesignControl：use 节点属性", () => {
  const useYaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: summarize
      type: use
      resource: workflow://local/summarize
      action: invoke
      with:
        prompt: summarize it
    - id: survey
      type: use
      resource: mcp://local/browser
      action: discover
      with:
        selector:
          kinds: [mcp]
    - id: notify
      type: use
      resource: tool://local/notify.im
      action: invoke
      with:
        operation: send
        args:
          text: hi
`;

  it("workflow 资源显示 prompt；discover 显示 selector", async () => {
    seed({
      workflowFileRead: vi.fn(async () => ({ ok: true as const, content: useYaml })),
    } as Partial<DesktopBridge>);
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        activeProjectPath: "/tmp/proj",
        recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }],
        notifiers: {
          entries: [
            {
              id: "ops",
              kind: "im",
              label: "Ops",
              enabled: true,
              url: "https://hooks.example.com/ops",
            },
          ],
        },
      },
    });
    render(<WorkflowDesignControl layout="full" />);
    fireEvent.click(screen.getByTestId("wf-designer-side-toggle"));
    fireEvent.click(screen.getByTestId("wf-designer-workflow-picker"));
    await waitFor(() => expect(screen.getByRole("listbox")).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-dag-node-summarize")).toBeTruthy());

    fireEvent.click(screen.getByTestId("wf-dag-node-summarize"));
    await waitFor(() => expect(screen.getByTestId("wf-use-prompt")).toBeTruthy());
    expect((screen.getByTestId("wf-use-prompt") as HTMLTextAreaElement).value).toBe("summarize it");

    fireEvent.click(screen.getByTestId("wf-dag-node-survey"));
    await waitFor(() => expect(screen.getByTestId("wf-use-selector")).toBeTruthy());
    expect(screen.queryByTestId("wf-use-operation")).toBeNull();

    fireEvent.click(screen.getByTestId("wf-dag-node-notify"));
    await waitFor(() => expect(screen.getByTestId("wf-use-notifier")).toBeTruthy());
    expect(screen.getByRole("option", { name: "Ops" })).toBeTruthy();
  });
});
