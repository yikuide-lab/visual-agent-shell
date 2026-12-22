// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { WorkflowDesignerPanel } from "../src/renderer/components/WorkflowDesignerPanel";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";

const GOOD = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      capability: analysis
      prompt: Plan the work
`;

const BAD = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
`;

function seed(content: string, extra: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: {
      ...({} as DesktopBridge),
      automationWorkflows: async () => ({ names: ["demo"] }),
      workflowFileRead: async () => ({ ok: true, content }),
      workflowFileSave: async () => ({ ok: true, path: "/tmp/proj/.vca/workflows/demo.yaml" }),
      workflowSettingsGet: async () => defaultWorkflowSettings(),
      workflowTemplateSave: extra.workflowTemplateSave ?? (async () => ({ ok: true, template: { id: "demo", yaml: content, builtin: false } })),
      ...extra,
    } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, activeProjectPath: "/tmp/proj" },
    appNotices: [],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    awfMarketForceAuth: false,
    workflowStudioPage: "design",
    workflowOpen: true,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.removeItem("vas.wfDesign.sideCollapsed");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("WorkflowDesignerPanel manual + live validate", () => {
  it("palette 点击不添加，拖放到画布才创建节点", async () => {
    seed(GOOD);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    const item = screen.getByTestId("wf-add-step-llm");
    fireEvent.click(item);
    expect(screen.queryByText("step-2")).toBeNull();

    const dataTransfer = {
      store: {} as Record<string, string>,
      setData(type: string, val: string) {
        this.store[type] = val;
      },
      getData(type: string) {
        return this.store[type] ?? "";
      },
      effectAllowed: "copy",
      dropEffect: "copy",
    };
    fireEvent.dragStart(item, { dataTransfer });
    const stage = screen.getByTestId("wf-canvas-stage");
    fireEvent.dragOver(stage, { dataTransfer });
    fireEvent.drop(stage, { dataTransfer });
    expect(screen.getAllByText("step-2").length).toBeGreaterThan(0);
  });

  it("概念设计选中节点后 Delete 确认才删除", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    seed(GOOD);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    fireEvent.click(screen.getByText("plan"));
    expect(await screen.findByTestId("wf-step-inspector")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Delete" });
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("plan")).toBeNull());
    confirmSpy.mockRestore();
  });

  it("节点类型名跟随界面语言", async () => {
    seed(GOOD);
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        activeProjectPath: "/tmp/proj",
        ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "en" },
      },
    });
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    // 本用例切到 en：面板文案已接入 i18n，就绪门槛断言英文译文
    await waitFor(() => expect(screen.getByRole("tab", { name: "Concept design" })).toBeTruthy());
    expect(screen.getByTestId("wf-add-step-llm").textContent).toMatch(/LLM/);
    expect(screen.getByTestId("wf-add-step-task").textContent).toMatch(/Task/);
    expect(screen.getByTestId("wf-add-step-script").textContent).toMatch(/Script/);
    expect(screen.getByTestId("wf-add-step-approval").textContent).toMatch(/Approval/);
  });

  it("debounced live validate shows engine errors before save", async () => {
    seed(BAD);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    await waitFor(
      () => {
        const banner = screen.getByTestId("wf-live-validate");
        expect(banner.textContent).toMatch(/动态校验失败/);
        expect(banner.textContent).toMatch(/prompt/i);
      },
      { timeout: 2000 },
    );
  });

  it("存为模板走用户模板 IPC", async () => {
    const saveTpl = vi.fn(async () => ({ ok: true, template: { id: "demo", yaml: GOOD, builtin: false as const } }));
    seed(GOOD, { workflowTemplateSave: saveTpl });
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /存为模板/ }));
    await waitFor(() =>
      expect(saveTpl).toHaveBeenCalledWith({
        yaml: GOOD,
        name: "demo",
        sourceWorkflowName: "demo",
      }),
    );
    expect(screen.getByText(/已存为我的模板 demo/)).toBeTruthy();
  });

  it("手工设计最大化卷起侧栏，节点编辑停靠右侧，节点栏可卷起", async () => {
    seed(GOOD);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());

    fireEvent.click(screen.getByTestId("wf-manual-maximize"));
    expect(useStore.getState().workflowDesignFocus).toBe("manual");
    expect(screen.getByTestId("wf-designer").className).toMatch(/is-focus-manual/);
    // 最大化会卷起项目列表，侧栏 toggle 随侧栏卸载
    expect(screen.getByTestId("wf-designer").className).toMatch(/side-collapsed/);
    expect(screen.queryByTestId("wf-designer-side-toggle")).toBeNull();

    // 选中画布节点 → 右侧节点编辑（默认 dock，可切 float；选中时自动滚入可视区）
    fireEvent.click(screen.getByText("plan"));
    const shell = screen.getByTestId("wf-inspector-shell");
    expect(shell.getAttribute("data-placement")).toBe("dock");
    expect(shell.getAttribute("aria-label")).toBe("节点编辑");
    expect(shell.closest(".wf-manual-workspace")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-inspector-placement"));
    expect(shell.getAttribute("data-placement")).toBe("float");
    expect(screen.getByTestId("wf-inspector-drag")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-inspector-placement"));
    expect(shell.getAttribute("data-placement")).toBe("dock");

    fireEvent.click(screen.getByTestId("wf-palette-toggle"));
    expect(screen.getByTestId("wf-palette-toggle").getAttribute("aria-expanded")).toBe("false");
    // 卷起后仍可用 icon 按钮加节点
    expect(screen.getByTestId("wf-add-step-llm")).toBeTruthy();

    fireEvent.click(screen.getByTestId("wf-manual-maximize"));
    expect(useStore.getState().workflowDesignFocus).toBeNull();
  });

  it("发布到社区：未登录则引导市场登录；已登录则 create+publish+share", async () => {
    const awfAuth = vi.fn(async (args: { action: string }) => {
      if (args.action === "status") return { ok: true, hasSession: false };
      return { ok: true, hasSession: false };
    });
    seed(GOOD, { awfAuth, awfProxy: async () => ({ ok: false, error: "should not call" }) });
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-publish-community")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-publish-community"));
    await waitFor(() => expect(useStore.getState().awfMarketForceAuth).toBe(true));
    expect(useStore.getState().workflowStudioPage).toBe("market");
    expect(screen.getByText(/发布到社区需要登录/)).toBeTruthy();

    cleanup();
    const awfProxy = vi.fn(async (args: { path: string; method?: string }) => {
      if (args.path === "/api/workflows" && args.method === "POST") return { ok: true, json: { id: 55 } };
      if (String(args.path).endsWith("/publish")) return { ok: true };
      if (args.path === "/api/community/shares") return { ok: true, json: { id: 8 } };
      return { ok: false, error: `unexpected ${args.path}` };
    });
    seed(GOOD, {
      awfAuth: async () => ({ ok: true, hasSession: true, email: "u@t.local" }),
      awfProxy,
    });
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-publish-community")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-publish-community"));
    await waitFor(() => expect(screen.getByText(/已发布到 AWF 社区/)).toBeTruthy());
    expect(awfProxy).toHaveBeenCalledWith(expect.objectContaining({ path: "/api/workflows", method: "POST" }));
    expect(awfProxy).toHaveBeenCalledWith(expect.objectContaining({ path: "/api/community/shares", method: "POST" }));
  });

  it("概念设计可选中节点并重命名", async () => {
    seed(GOOD);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    fireEvent.click(screen.getByText("plan"));
    const rename = await screen.findByTestId("wf-step-rename");
    expect((rename as HTMLInputElement).value).toBe("plan");
    fireEvent.change(rename, { target: { value: "outline" } });
    fireEvent.blur(rename);
    await waitFor(() => expect(screen.getByText("outline")).toBeTruthy());
    expect(screen.queryByText("plan")).toBeNull();
    expect((screen.getByTestId("wf-step-rename") as HTMLInputElement).value).toBe("outline");
  });

  it("概念设计重命名校验非法与重复 id", async () => {
    const multi = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      capability: analysis
      prompt: Plan
    - id: code
      type: task
      deps: [plan]
      prompt: Implement
`;
    seed(multi);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    fireEvent.click(screen.getAllByText("plan")[0]!);
    const rename = await screen.findByTestId("wf-step-rename");

    fireEvent.change(rename, { target: { value: "Bad_Id" } });
    fireEvent.blur(rename);
    expect((await screen.findByTestId("wf-step-rename-error")).textContent).toMatch(/小写字母/);

    fireEvent.change(rename, { target: { value: "code" } });
    fireEvent.blur(rename);
    expect((await screen.findByTestId("wf-step-rename-error")).textContent).toMatch(/已存在/);
  });

  it("概念设计不显示更新运行视图，运行视图下可刷新绑定", async () => {
    const settingsGet = vi
      .fn()
      .mockResolvedValueOnce(defaultWorkflowSettings())
      .mockResolvedValueOnce({
        ...defaultWorkflowSettings(),
        capabilityBindings: [{ capability: "analysis", models: ["prov/model-x"] }],
      });
    seed(GOOD, { workflowSettingsGet: settingsGet });
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    expect(screen.queryByTestId("wf-reload-physical-bindings")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "运行视图" }));
    const reload = await screen.findByTestId("wf-reload-physical-bindings");
    fireEvent.click(reload);
    await waitFor(() => expect(screen.getByText(/已更新运行视图/)).toBeTruthy());
    expect(screen.getByRole("tab", { name: "运行视图" }).className).toMatch(/active/);
    expect(settingsGet.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("运行视图 点击节点可查看细节，并可覆盖/恢复执行策略", async () => {
    seed(GOOD, {
      workflowSettingsGet: async () => ({
        ...defaultWorkflowSettings(),
        defaultRetries: 2,
        defaultOnFailure: "heal",
        capabilityBindings: [{ capability: "analysis", models: ["prov/model-x"] }],
      }),
    });
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "运行视图" }));
    // 等 settings 拉到绑定后再点节点（避免竞态显示「未绑定」）
    await waitFor(() => expect(screen.getByText(/prov\/model-x/)).toBeTruthy());
    fireEvent.click(screen.getAllByText("plan")[0]!);
    const inspector = await screen.findByTestId("wf-pwf-inspector");
    expect(screen.getByLabelText("物理节点细节")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("wf-pwf-route").textContent).toMatch(/prov\/model-x/));
    expect(inspector.textContent).toMatch(/本机能力绑定/);
    expect(screen.getAllByText("继承").length).toBeGreaterThanOrEqual(1);

    fireEvent.change(screen.getByTestId("wf-pwf-retries"), { target: { value: "0" } });
    expect(screen.getByText("已覆盖")).toBeTruthy();
    expect(screen.getByTestId("wf-pwf-retries-reset")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-pwf-retries-reset"));
    await waitFor(() => expect(screen.queryByTestId("wf-pwf-retries-reset")).toBeNull());
    expect(screen.getAllByText("继承").length).toBeGreaterThanOrEqual(1);
  });

  it("工具栏统一放置：运行视图下更新按钮在辅助设计之前", async () => {
    seed(GOOD);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-ai-toggle")).toBeTruthy());
    expect(screen.queryByTestId("wf-reload-physical-bindings")).toBeNull();
    expect(screen.getByTestId("wf-layer-tabs")).toBeTruthy();
    expect(screen.getByTestId("wf-layer-tab-cdm").className).toMatch(/active/);

    fireEvent.click(screen.getByRole("tab", { name: "运行视图" }));
    const reload = await screen.findByTestId("wf-reload-physical-bindings");
    const toolbar = reload.parentElement;
    expect(toolbar).toBeTruthy();
    expect(toolbar?.className).toMatch(/wf-designer-toolbar-actions/);
    const order = [...(toolbar?.querySelectorAll("button") ?? [])].map((b) => b.getAttribute("data-testid") || b.textContent || "");
    const updateIdx = order.findIndex((x) => x === "wf-reload-physical-bindings");
    const aiToggleIdx = order.findIndex((x) => x === "wf-ai-toggle");
    const manualMaxIdx = order.findIndex((x) => x === "wf-manual-maximize");
    expect(updateIdx).toBeGreaterThanOrEqual(0);
    expect(aiToggleIdx).toBeGreaterThan(updateIdx);
    expect(manualMaxIdx).toBeGreaterThan(aiToggleIdx);
    expect(screen.queryByTestId("wf-ai-maximize")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /辅助设计/ }));
    expect(screen.getByPlaceholderText(/描述要设计的工作流/)).toBeTruthy();
    expect(screen.getByTestId("wf-layer-arc")).toBeTruthy();
    const panel = screen.getByTestId("wf-ai-panel");
    expect(panel.querySelector(".wf-ai-compose")).toBeTruthy();
    expect(panel.querySelector(".wf-ai-side")).toBeTruthy();
    expect(screen.getByText(/基于当前 YAML 改写/)).toBeTruthy();
    expect(screen.getByTestId("wf-ai-generate")).toBeTruthy();
    const cost = screen.getByTestId("wf-ai-cost-bias");
    // 费用偏好控件可能是 radio/segment；有 select 时校验默认 balanced
    const costSelect = cost.querySelector("select") as HTMLSelectElement | null;
    if (costSelect) expect(costSelect.value).toBe("balanced");
  });

  it("手工设计最大化时仍可打开辅助设计", async () => {
    seed(GOOD);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-manual-maximize"));
    expect(useStore.getState().workflowDesignFocus).toBe("manual");
    expect(screen.queryByPlaceholderText(/描述要设计的工作流/)).toBeNull();

    fireEvent.click(screen.getByTestId("wf-ai-toggle"));
    expect(screen.getByPlaceholderText(/描述要设计的工作流/)).toBeTruthy();
    expect(screen.getByTestId("wf-layer-arc")).toBeTruthy();
    expect(screen.getByTestId("wf-designer").className).toMatch(/is-focus-manual/);
  });

  it("工作流图支持工具条缩放与滚轮缩放", async () => {
    seed(GOOD);
    const { container } = render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    const width = (): number =>
      Number((container.querySelector(".wf-dag") as SVGSVGElement).getAttribute("width"));
    const base = width();

    fireEvent.click(screen.getByTestId("graph-zoom-in"));
    expect(width()).toBeGreaterThan(base);

    fireEvent.click(screen.getByTestId("graph-zoom-reset"));
    expect(width()).toBe(base);

    fireEvent.wheel(screen.getByTestId("wf-canvas-stage"), { deltaY: -120 });
    expect(width()).toBeGreaterThan(base);
  });

  it("YAML 改动能撤销，保存后出现只读 uid", async () => {
    seed(GOOD);
    render(<WorkflowDesignerPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await waitFor(() => expect(screen.getByTestId("wf-layer-arc")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "展开 YAML 源码" }));
    const editor = document.querySelector(".wf-designer-editor") as HTMLTextAreaElement;
    expect(editor.value).toContain("name: demo");
    fireEvent.change(editor, { target: { value: editor.value.replace("Plan the work", "Plan harder") } });
    expect(screen.getByText("有未保存改动")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wf-design-undo"));
    expect((document.querySelector(".wf-designer-editor") as HTMLTextAreaElement).value).toContain("Plan the work");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByTestId("wf-designer-uid").textContent).toMatch(/[0-9a-f-]{36}/i));
  });
});
