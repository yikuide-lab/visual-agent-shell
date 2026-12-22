// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WorkflowSettingsSection } from "../src/renderer/components/WorkflowSettingsSection";
import { useStore } from "../src/renderer/store";
import { defaultWorkflowSettings, normalizeWorkflowSettings } from "../src/shared/workflow-settings";
import { builtinCatalogSnapshot } from "../src/shared/workflow-catalog";
import type { DesktopBridge } from "../src/shared/bridge";

function mockBridge(partial: Partial<DesktopBridge>): DesktopBridge {
  const catalog = builtinCatalogSnapshot("2026-10-11T00:00:00.000Z");
  return {
    ...({} as DesktopBridge),
    workflowSettingsGet: async () => defaultWorkflowSettings(),
    workflowSettingsSet: async (s) => s,
    workflowModelRoutes: async () => ({ routes: [] }),
    workflowCatalogGet: async () => ({ ok: true, catalog, source: "builtin" }),
    workflowCatalogRefresh: async () => ({ ok: true, catalog, source: "awf" }),
    workflowOpenAiHttp: async () => ({
      enabled: false,
      listening: false,
      port: 8787,
      actualPort: 0,
      bindHost: "127.0.0.1",
    }),
    awfNode: async () => ({
      enabled: false,
      online: false,
      name: "VAS",
      capabilities: [],
      concurrency: 1,
      advertisePalette: true,
    }),
    awfVasAgent: async () => ({
      paired: false,
      running: false,
      online: false,
    }),
    ...partial,
  } as DesktopBridge;
}

describe("WorkflowSettingsSection 运行视图 刷新", () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useStore.setState({ workflowSettingsTick: 0, appNotices: [], settings: null });
  });
  afterEach(() => cleanup());

  it("保存绑定变更后确认则 bump workflowSettingsTick", async () => {
    const settingsSet = vi.fn(async (next: ReturnType<typeof defaultWorkflowSettings>) => next);
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    useStore.setState({
      bridge: mockBridge({
        workflowSettingsGet: async () =>
          normalizeWorkflowSettings({
            ...defaultWorkflowSettings(),
            routeBindings: [
              {
                domain: "general",
                difficulty: "standard",
                role: "coding",
                models: ["p/old"],
              },
            ],
          }),
        workflowSettingsSet: settingsSet,
        workflowModelRoutes: async () => ({
          routes: [
            {
              value: "p/old",
              label: "p / old",
              providerId: "p",
              providerName: "Prov",
              modelId: "old",
              kind: "openai-compatible" as const,
            },
            {
              value: "p/new",
              label: "p / new",
              providerId: "p",
              providerName: "Prov",
              modelId: "new",
              kind: "openai-compatible" as const,
            },
          ],
        }),
      }),
      notify: () => undefined,
    });

    render(<WorkflowSettingsSection />);
    const cellKey = "general@standard@coding";
    await waitFor(() => expect(screen.getByTestId(`wf-bind-cell-${cellKey}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`wf-bind-cell-${cellKey}`).querySelector("button")!);
    await waitFor(() => expect(screen.getByTestId("wf-binding-models")).toBeTruthy());
    // 改默认模型以改变指纹
    const trigger = screen
      .getByTestId("wf-binding-models")
      .querySelector(".model-route-select") as HTMLButtonElement;
    fireEvent.click(trigger);
    await waitFor(() => expect(document.querySelector(".model-route-menu")).toBeTruthy());
    const opt = Array.from(document.querySelectorAll(".model-route-option")).find((el) =>
      (el.textContent ?? "").includes("new"),
    );
    expect(opt).toBeTruthy();
    fireEvent.click(opt!);
    fireEvent.click(screen.getByTestId("wf-machine-save"));
    await waitFor(() => expect(settingsSet).toHaveBeenCalled());
    expect(confirmSpy).toHaveBeenCalled();
    expect(String(confirmSpy.mock.calls[0]?.[0] ?? "")).toMatch(/刷新全部运行视图/);
    await waitFor(() => expect(useStore.getState().workflowSettingsTick).toBeGreaterThan(0));
    confirmSpy.mockRestore();
  });

  it("节点配置分区导航与 pane 切换", async () => {
    useStore.setState({ bridge: mockBridge({}) });
    render(<WorkflowSettingsSection />);
    await waitFor(() => expect(screen.getByTestId("wf-machine-grid")).toBeTruthy());
    expect(screen.getByTestId("wf-machine-nav")).toBeTruthy();
    expect(screen.getByTestId("wf-machine-pane-routes")).toBeTruthy();
    expect(screen.queryByText("AWF 桌面节点")).toBeNull();
    expect(screen.queryByText("AWF 离线节点 / 团队 Agent")).toBeNull();
    fireEvent.click(screen.getByTestId("wf-machine-tab-policy"));
    await waitFor(() => expect(screen.getByTestId("wf-machine-pane-policy")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-machine-tab-access"));
    await waitFor(() => expect(screen.getByTestId("wf-machine-pane-access")).toBeTruthy());
    expect(screen.getByTestId("awf-account-and-nodes")).toBeTruthy();
    expect(screen.getByText("AWF 账户与节点")).toBeTruthy();
    expect(screen.getByText("AWF 桌面节点")).toBeTruthy();
    expect(screen.getByText("AWF 离线节点 / 团队 Agent")).toBeTruthy();
  });

  it("手动刷新运行视图 会 bump tick", async () => {
    useStore.setState({
      bridge: mockBridge({}),
      notify: () => undefined,
    });
    render(<WorkflowSettingsSection />);
    await waitFor(() => expect(screen.getByTestId("wf-refresh-physical-pwf")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-refresh-physical-pwf"));
    await waitFor(() => expect(useStore.getState().workflowSettingsTick).toBe(1));
  });

  it("刷新运行视图时剔除失效模型并落盘", async () => {
    const settingsSet = vi.fn(async (next: ReturnType<typeof defaultWorkflowSettings>) =>
      normalizeWorkflowSettings(next),
    );
    useStore.setState({
      bridge: mockBridge({
        workflowSettingsGet: async () =>
          normalizeWorkflowSettings({
            ...defaultWorkflowSettings(),
            routeBindings: [
              {
                domain: "general",
                difficulty: "standard",
                role: "coding",
                models: ["p/alive", "builtin:moonshot-kimi/k3-256k"],
              },
            ],
          }),
        workflowSettingsSet: settingsSet,
        workflowModelRoutes: async () => ({
          routes: [
            {
              value: "p/alive",
              label: "p / alive",
              providerId: "p",
              providerName: "Prov",
              modelId: "alive",
              kind: "openai-compatible" as const,
            },
          ],
        }),
      }),
      notify: () => undefined,
      settings: null,
    });
    render(<WorkflowSettingsSection />);
    await waitFor(() => expect(screen.getByTestId("wf-refresh-physical-pwf")).toBeTruthy());
    fireEvent.click(screen.getByTestId("wf-refresh-physical-pwf"));
    await waitFor(() => expect(settingsSet).toHaveBeenCalled());
    const written = settingsSet.mock.calls[0]?.[0] as {
      routeBindings?: Array<{ models: string[] }>;
    };
    expect(written.routeBindings?.[0]?.models).toEqual(["p/alive"]);
    await waitFor(() => expect(useStore.getState().workflowSettingsTick).toBeGreaterThan(0));
  });

  it("绑定列表按领域分组，行内可配置多模型", async () => {
    useStore.setState({
      bridge: mockBridge({
        workflowSettingsGet: async () =>
          normalizeWorkflowSettings({
            ...defaultWorkflowSettings(),
            capabilityBindings: [
              { capability: "coding", difficulty: "easy", models: ["p/easy"] },
              { capability: "coding", difficulty: "standard", models: ["p/a", "p/b"] },
              { capability: "review", difficulty: "hard", models: ["p/hard"] },
            ],
          }),
        workflowModelRoutes: async () => ({
          routes: [
            {
              value: "p/a",
              label: "p / a",
              providerId: "p",
              providerName: "Prov",
              modelId: "a",
              kind: "openai-compatible" as const,
            },
            {
              value: "p/b",
              label: "p / b",
              providerId: "p",
              providerName: "Prov",
              modelId: "b",
              kind: "openai-compatible" as const,
            },
            {
              value: "p/easy",
              label: "p / easy",
              providerId: "p",
              providerName: "Prov",
              modelId: "easy",
              kind: "openai-compatible" as const,
            },
            {
              value: "p/hard",
              label: "p / hard",
              providerId: "p",
              providerName: "Prov",
              modelId: "hard",
              kind: "openai-compatible" as const,
            },
          ],
        }),
      }),
    });

    render(<WorkflowSettingsSection />);
    await waitFor(() => expect(screen.getByTestId("wf-route-bind-groups")).toBeTruthy());
    expect(screen.getByTestId("wf-bind-domain-general")).toBeTruthy();
    expect(screen.getByTestId("wf-bind-cell-general@standard@coding")).toBeTruthy();
    expect(screen.getByTestId("wf-bind-cell-general@hard@review")).toBeTruthy();
    expect(screen.getByTestId("wf-route-matrix-general")).toBeTruthy();

    const domainToggle = screen.getByTestId("wf-bind-domain-toggle-general");
    expect(domainToggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(domainToggle);
    expect(domainToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("wf-bind-cell-general@standard@coding")).toBeNull();
    fireEvent.click(domainToggle);
    expect(domainToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("wf-bind-cell-general@standard@coding")).toBeTruthy();

    fireEvent.click(
      screen.getByTestId("wf-bind-cell-general@standard@coding").querySelector("button")!,
    );
    await waitFor(() => expect(screen.getByTestId("wf-binding-models")).toBeTruthy());
    const editor = screen.getByTestId("wf-binding-models");
    expect(editor.querySelectorAll(".wf-settings-model-slot").length).toBeGreaterThanOrEqual(1);

    fireEvent.click(editor.querySelector('[data-testid="wf-binding-model-add"]')!);
    await waitFor(() =>
      expect(
        screen.getByTestId("wf-binding-models").querySelectorAll(".wf-settings-model-slot").length,
      ).toBeGreaterThanOrEqual(2),
    );
  });
});
