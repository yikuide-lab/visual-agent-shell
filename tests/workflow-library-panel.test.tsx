// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { WorkflowLibraryPanel } from "../src/renderer/components/WorkflowLibraryPanel";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: {
      ...({} as DesktopBridge),
      workflowTemplatesList: async () => ({ templates: [] }),
      automationWorkflows: async () => ({ names: [] }),
      workflowScopedList: async () => ({ workflows: [] }),
      workflowFileRead: async () => ({ ok: true, content: "apiVersion: workflow-wise/v1\nmetadata:\n  name: x\n" }),
      workflowFileSave: async () => ({ ok: true, path: "/tmp/x.yaml" }),
      workflowGlobalSave: async () => ({ ok: true }),
      workflowGlobalRead: async () => ({ ok: true, content: "apiVersion: workflow-wise/v1\n" }),
      pickFolder: async () => null,
      ...bridge,
    } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, activeProjectPath: "/tmp/proj" },
    appNotices: [],
    workflowOpen: false,
    workflowDesignerOpen: false,
    workflowDesignFocus: null,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("WorkflowLibraryPanel", () => {
  it("工作流库可卷起再展开", async () => {
    seed();
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByText(/\.vca\/workflows\//)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "卷起工作流库" }));
    expect(screen.queryByText(/\.vca\/workflows\//)).toBeNull();
    expect(screen.getByRole("button", { name: "展开工作流库" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "展开工作流库" }));
    expect(screen.getByText(/\.vca\/workflows\//)).toBeTruthy();
    expect(screen.getByRole("button", { name: "卷起工作流库" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("不再展示本机 dsh 区块", async () => {
    seed();
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-project-workflows")).toBeTruthy());
    expect(screen.queryByText("本机 dsh")).toBeNull();
    expect(screen.queryByRole("button", { name: "浏览…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全部导入" })).toBeNull();
  });

  it("点击项目工作流进入工作室设计页，不抬 overlay；库头无「打开设计器」", async () => {
    seed({
      workflowScopedList: async () => ({
        workflows: [
          { name: "demo-flow", scope: "project", cwd: "/tmp/proj", effective: true, shadowed: false, enabled: true },
        ],
      }),
    });
    useStore.setState({ workflowOpen: true, workflowDesignerOpen: false, workflowStudioPage: "studio" });
    render(<WorkflowLibraryPanel />);
    expect(screen.queryByTestId("wf-library-open-design")).toBeNull();
    expect(screen.queryByRole("button", { name: "打开设计器" })).toBeNull();
    await waitFor(() => expect(screen.getByText("demo-flow")).toBeTruthy());
    fireEvent.click(screen.getByText("demo-flow"));
    const s = useStore.getState();
    expect(s.workflowDesignerOpen).toBe(false);
    expect(s.workflowOpen).toBe(true);
    expect(s.workflowStudioPage).toBe("design");
    expect(s.workflowDesignFocus).toBe("manual");
    expect(s.workflowDesignTarget).toBe("demo-flow");
  });

  it("我的模板可删除，内置不可删", async () => {
    const del = vi.fn(async () => ({ ok: true }));
    seed({
      workflowTemplatesList: async () => ({
        templates: [
          { id: "code-review", yaml: "x", builtin: true, name: "code-review" },
          { id: "mine-flow", yaml: "y", builtin: false, name: "mine-flow" },
        ],
      }),
      workflowTemplateDelete: del,
    });
    render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    await waitFor(() => expect(screen.getByText("mine-flow")).toBeTruthy());
    expect(screen.getAllByText("内置").length).toBeGreaterThan(0);
    expect(screen.getByText("我的")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "删除模板 code-review" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "删除模板 mine-flow" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith({ id: "mine-flow" }));
  });

  it("加入项目后行按钮变为取消应用，并留下操作结果横幅", async () => {
    const apply = vi.fn(async () => ({ ok: true, path: "/tmp/proj/.vca/workflows/code-review.yaml" }));
    seed({
      workflowTemplatesList: async () => ({
        templates: [{ id: "code-review", yaml: "x", builtin: true, name: "code-review" }],
      }),
      workflowTemplateApply: apply,
    });
    render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    await waitFor(() => expect(screen.getByRole("button", { name: "加入项目" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "加入项目" }));
    await waitFor(() => expect(apply).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "取消应用" })).toBeTruthy();
    expect(screen.getByTestId("wf-library-action").textContent).toMatch(/已复制到本项目/);
    expect(screen.queryByRole("button", { name: "加入项目" })).toBeNull();
  });

  it("项目库已有同名工作流时，模板行直接显示取消应用（重挂载不丢态）", async () => {
    seed({
      workflowTemplatesList: async () => ({
        templates: [{ id: "code-review", yaml: "x", builtin: true, name: "code-review" }],
      }),
      workflowScopedList: async () => ({ workflows: [{ name: "code-review", scope: "project", cwd: "/tmp/proj", effective: true, shadowed: false, enabled: true }] }),
    });
    const view = render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "取消应用" }).length).toBe(1));
    expect(screen.queryByRole("button", { name: "加入项目" })).toBeNull();

    view.unmount();
    render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "取消应用" }).length).toBe(1));
  });

  it("加入成功后 bumpWorkflowLibrary 触发名单刷新，重挂载保持已加入", async () => {
    let applied = false;
    const apply = vi.fn(async () => {
      applied = true;
      return { ok: true, path: "/tmp/proj/.vca/workflows/code-review.yaml" };
    });
    seed({
      workflowTemplatesList: async () => ({
        templates: [{ id: "code-review", yaml: "x", builtin: true, name: "code-review" }],
      }),
      workflowTemplateApply: apply,
      workflowScopedList: async () => ({
        workflows: applied
          ? [
              {
                name: "code-review",
                scope: "project",
                cwd: "/tmp/proj",
                effective: true,
                shadowed: false,
                enabled: true,
              },
            ]
          : [],
      }),
    });
    const view = render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    await waitFor(() => expect(screen.getByRole("button", { name: "加入项目" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "加入项目" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "取消应用" })).toBeTruthy());

    view.unmount();
    render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    await waitFor(() => expect(screen.getByRole("button", { name: "取消应用" })).toBeTruthy());
    expect(screen.queryByRole("button", { name: "加入项目" })).toBeNull();
  });

  it("模板列表为 tab：默认项目列表，点模板 icon 切换且不堆叠", async () => {
    seed({
      workflowTemplatesList: async () => ({
        templates: [{ id: "code-review", yaml: "x", builtin: true, name: "code-review" }],
      }),
    });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-project-workflows")).toBeTruthy());
    expect(screen.queryByTestId("wf-library-templates")).toBeNull();
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    await waitFor(() => expect(screen.getByTestId("wf-library-templates")).toBeTruthy());
    expect(screen.queryByTestId("wf-project-workflows")).toBeNull();
    expect(screen.getByRole("button", { name: "加入项目" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-library-projects-tab"));
    await waitFor(() => expect(screen.getByTestId("wf-project-workflows")).toBeTruthy());
    expect(screen.queryByTestId("wf-library-templates")).toBeNull();
  });

  it("工具栏顺序为新建 / 项目列表 / 全局 / 模板 / 使用统计；刷新在项目列表面板内", async () => {
    seed({
      workflowTemplatesList: async () => ({
        templates: [{ id: "code-review", yaml: "x", builtin: true, name: "code-review" }],
      }),
      workflowUsageStats: async () => ({
        ok: true,
        rows: [{ workflowName: "demo", runs: 1, completed: 1, failed: 0, cancelled: 0 }],
      }),
    });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-library-new-workflow")).toBeTruthy());
    const actions = screen.getByTestId("wf-library-new-workflow").parentElement!;
    const ids = [...actions.querySelectorAll("button")].map((b) => b.getAttribute("data-testid"));
    expect(ids).toEqual([
      "wf-library-new-workflow",
      "wf-library-projects-tab",
      "wf-library-globals-tab",
      "wf-library-templates-toggle",
      "wf-library-usage-badge",
    ]);
    expect(screen.getByTestId("wf-library-refresh")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    expect(screen.queryByTestId("wf-library-refresh")).toBeNull();
  });

  it("新建工作流为纯 icon，且无重复入口", async () => {
    seed({ workflowScopedList: async () => ({ workflows: [] }) });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-library-new-workflow")).toBeTruthy());
    const btn = screen.getByTestId("wf-library-new-workflow");
    expect(btn.getAttribute("title")).toBe("新建工作流");
    expect(btn.textContent?.replace(/\s/g, "")).toBe("");
    expect(screen.queryByTestId("wf-library-new-workflow-inline")).toBeNull();
    expect(screen.queryByTestId("wf-library-new-workflow-empty")).toBeNull();
    expect(screen.getAllByTestId("wf-library-new-workflow").length).toBe(1);
  });

  it("取消应用确认后删除项目 yaml", async () => {
    const del = vi.fn(async () => ({ ok: true }));
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    seed({
      workflowTemplatesList: async () => ({
        templates: [{ id: "code-review", yaml: "x", builtin: true, name: "code-review" }],
      }),
      workflowScopedList: async () => ({ workflows: [{ name: "code-review", scope: "project", cwd: "/tmp/proj", effective: true, shadowed: false, enabled: true }] }),
      workflowFileDelete: del,
    });
    render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-templates-toggle"));
    await waitFor(() => expect(screen.getByRole("button", { name: "取消应用" })).toBeTruthy());
    expect(screen.getByRole("button", { name: "取消应用" }).getAttribute("title")).toBe("已加入项目");
    fireEvent.click(screen.getByRole("button", { name: "取消应用" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith({ cwd: "/tmp/proj", name: "code-review" }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(screen.getByTestId("wf-library-action").textContent).toMatch(/已从本项目移除/);
  });

  it("项目库可新建工作流并进入设计（不依赖 window.prompt）", async () => {
    const promptSpy = vi.spyOn(window, "prompt").mockReturnValue(null);
    seed({
      workflowScopedList: async () => ({ workflows: [{ name: "untitled", scope: "project", cwd: "/tmp/proj", effective: true, shadowed: false, enabled: true }] }),
    });
    useStore.setState({
      workflowOpen: true,
      workflowStudioPage: "studio",
      workflowDesignTarget: null,
      workflowDesignInlineYaml: null,
    });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-library-new-workflow")).toBeTruthy());
    // 等项目名单加载后再点，避免拿到默认 untitled 而非 untitled-2
    await waitFor(() => expect(screen.getByText("untitled")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-library-new-workflow"));
    expect(promptSpy).not.toHaveBeenCalled();
    const s = useStore.getState();
    expect(s.workflowStudioPage).toBe("design");
    expect(s.workflowDesignTarget).toBe("untitled-2");
    expect(s.workflowDesignLayerTarget).toBe("cdm");
    expect(s.workflowDesignInlineYaml).toMatch(/metadata:\n {2}name: untitled-2/);
    expect(s.workflowDesignerOpen).toBe(false);
  });

  it("空库时工具栏「新建工作流」进入设计脚手架", async () => {
    seed({ workflowScopedList: async () => ({ workflows: [] }) });
    useStore.setState({ workflowOpen: true, workflowStudioPage: "studio" });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-library-new-workflow")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-library-new-workflow"));
    const s = useStore.getState();
    expect(s.workflowStudioPage).toBe("design");
    expect(s.workflowDesignTarget).toBe("untitled");
    expect(s.workflowDesignInlineYaml).toContain("name: untitled");
  });

  // 全局工作流 tab（运行 / 复制进项目）
  it("全局工作流 tab：列出全局条目，运行内联启动、复制落进项目", async () => {
    const globalRead = vi.fn(async () => ({ ok: true, content: "apiVersion: workflow-wise/v1\n" }));
    const copy = vi.fn(async () => ({ ok: true }));
    seed({
      workflowScopedList: async () => ({
        workflows: [
          {
            name: "local-flow",
            scope: "project",
            cwd: "/tmp/proj",
            effective: true,
            shadowed: false,
            enabled: true,
          },
          { name: "daily-report", scope: "global", effective: true, shadowed: false, enabled: true },
        ],
      }),
      workflowGlobalRead: globalRead,
      workflowGlobalCopyToProject: copy,
    });
    render(<WorkflowLibraryPanel />);
    // 全局名单是异步拉的，切 tab 后等它到位
    fireEvent.click(screen.getByTestId("wf-library-globals-tab"));
    await waitFor(() => expect(screen.getByTestId("wf-global-row-daily-report")).toBeTruthy());
    // 项目作用域条目不出现在全局 tab
    expect(screen.queryByTestId("wf-global-row-local-flow")).toBeNull();

    // 运行：读全局正文并交给 startArmedGlobalWorkflow（由 store 内联启动）
    fireEvent.click(screen.getByTestId("wf-global-run-daily-report"));
    await waitFor(() => expect(globalRead).toHaveBeenCalledWith({ name: "daily-report" }));

    // 复制进项目
    fireEvent.click(screen.getByTestId("wf-global-copy-daily-report"));
    await waitFor(() => expect(copy).toHaveBeenCalledWith({ name: "daily-report", cwd: "/tmp/proj" }));
  });

  it("全局库为空时给出指向「提升为全局」/「存为全局」的引导文案", () => {
    seed();
    render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-globals-tab"));
    expect(screen.getByText(/暂无全局工作流/)).toBeTruthy();
    expect(screen.getByText(/提升为全局/)).toBeTruthy();
  });

  // 提升为全局（复制语义）+ 启用/禁用
  it("项目工作流可提升为全局：复制写入全局库并保留项目副本", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const fileRead = vi.fn(async () => ({
      ok: true as const,
      content: "apiVersion: workflow-wise/v1\nmetadata:\n  name: demo-flow\n",
    }));
    const globalSave = vi.fn(async () => ({ ok: true as const }));
    seed({
      workflowScopedList: async () => ({
        workflows: [
          {
            name: "demo-flow",
            scope: "project",
            cwd: "/tmp/proj",
            effective: true,
            shadowed: false,
            enabled: true,
          },
        ],
      }),
      workflowFileRead: fileRead,
      workflowGlobalSave: globalSave,
    });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-project-promote-demo-flow")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-project-promote-demo-flow"));
    await waitFor(() => expect(fileRead).toHaveBeenCalledWith({ cwd: "/tmp/proj", name: "demo-flow" }));
    await waitFor(() =>
      expect(globalSave).toHaveBeenCalledWith({
        name: "demo-flow",
        content: "apiVersion: workflow-wise/v1\nmetadata:\n  name: demo-flow\n",
      }),
    );
    expect(confirmSpy).toHaveBeenCalled();
    expect(screen.getByTestId("wf-library-action").textContent).toMatch(/已提升为全局工作流/);
  });

  // 已提升状态 + 取消提升（只删全局副本）
  it("已有同名全局时显示「已提升为全局」与「取消提升为全局」", async () => {
    seed({
      workflowScopedList: async () => ({
        workflows: [
          {
            name: "demo-flow",
            scope: "project",
            cwd: "/tmp/proj",
            effective: true,
            shadowed: true,
            enabled: true,
          },
        ],
      }),
    });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-project-row-demo-flow")).toBeTruthy());
    expect(screen.getByTestId("wf-project-row-demo-flow").getAttribute("data-promoted")).toBe("true");
    expect(screen.getByTestId("wf-project-promoted-badge-demo-flow").textContent).toMatch(/已提升为全局/);
    expect(screen.getByTestId("wf-project-cancel-promote-demo-flow")).toBeTruthy();
    expect(screen.queryByTestId("wf-project-promote-demo-flow")).toBeNull();
  });

  it("取消提升：删除全局副本并保留项目工作流；内容相同时普通确认", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const sameYaml = "apiVersion: workflow-wise/v1\nmetadata:\n  name: demo-flow\n";
    const globalDelete = vi.fn(async () => ({ ok: true as const }));
    seed({
      workflowScopedList: async () => ({
        workflows: [
          {
            name: "demo-flow",
            scope: "project",
            cwd: "/tmp/proj",
            effective: true,
            shadowed: true,
            enabled: true,
          },
        ],
      }),
      workflowFileRead: async () => ({ ok: true, content: sameYaml }),
      workflowGlobalRead: async () => ({ ok: true, content: sameYaml }),
      workflowGlobalDelete: globalDelete,
    });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-project-cancel-promote-demo-flow")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-project-cancel-promote-demo-flow"));
    await waitFor(() => expect(globalDelete).toHaveBeenCalledWith({ name: "demo-flow" }));
    expect(confirmSpy.mock.calls[0][0]).toMatch(/取消提升|全局库删除副本|项目副本保留/);
    expect(screen.getByTestId("wf-library-action").textContent).toMatch(/已取消提升为全局/);
  });

  it("取消提升：全局与项目正文不同时警告独立编辑后再删", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const globalDelete = vi.fn(async () => ({ ok: true as const }));
    seed({
      workflowScopedList: async () => ({
        workflows: [
          {
            name: "demo-flow",
            scope: "project",
            cwd: "/tmp/proj",
            effective: true,
            shadowed: true,
            enabled: true,
          },
        ],
      }),
      workflowFileRead: async () => ({
        ok: true,
        content: "apiVersion: workflow-wise/v1\nmetadata:\n  name: demo-flow\n",
      }),
      workflowGlobalRead: async () => ({
        ok: true,
        content: "apiVersion: workflow-wise/v1\nmetadata:\n  name: demo-flow\n  note: edited\n",
      }),
      workflowGlobalDelete: globalDelete,
    });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-project-cancel-promote-demo-flow")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-project-cancel-promote-demo-flow"));
    await waitFor(() => expect(globalDelete).toHaveBeenCalledWith({ name: "demo-flow" }));
    expect(confirmSpy.mock.calls[0][0]).toMatch(/独立编辑|与项目不同/);
  });

  it("禁用项目工作流：库内仍可见且灰显，写入 metadata.enabled=false", async () => {
    const fileSave = vi.fn(async () => ({ ok: true as const, path: "/tmp/proj/.vca/workflows/demo-flow.yaml" }));
    seed({
      workflowScopedList: async () => ({
        workflows: [
          {
            name: "demo-flow",
            scope: "project",
            cwd: "/tmp/proj",
            effective: true,
            shadowed: false,
            enabled: true,
          },
        ],
      }),
      workflowFileRead: async () => ({
        ok: true,
        content: "apiVersion: workflow-wise/v1\nmetadata:\n  name: demo-flow\n",
      }),
      workflowFileSave: fileSave,
    });
    render(<WorkflowLibraryPanel />);
    await waitFor(() => expect(screen.getByTestId("wf-project-row-demo-flow")).toBeTruthy());
    expect(screen.getByTestId("wf-project-row-demo-flow").getAttribute("data-enabled")).toBe("true");
    fireEvent.click(screen.getByTestId("wf-project-enabled-demo-flow"));
    await waitFor(() => expect(fileSave).toHaveBeenCalled());
    const saved = fileSave.mock.calls[0][0] as { content: string };
    expect(saved.content).toMatch(/enabled:\s*false/);
    expect(screen.getByTestId("wf-library-action").textContent).toMatch(/已禁用工作流/);
  });

  it("已禁用全局工作流灰显且运行按钮不可用", async () => {
    seed({
      workflowScopedList: async () => ({
        workflows: [
          { name: "quiet", scope: "global", effective: true, shadowed: false, enabled: false },
        ],
      }),
    });
    render(<WorkflowLibraryPanel />);
    fireEvent.click(screen.getByTestId("wf-library-globals-tab"));
    await waitFor(() => expect(screen.getByTestId("wf-global-row-quiet")).toBeTruthy());
    expect(screen.getByTestId("wf-global-row-quiet").className).toMatch(/is-disabled/);
    expect(screen.getByTestId("wf-global-run-quiet").hasAttribute("disabled")).toBe(true);
  });
});
