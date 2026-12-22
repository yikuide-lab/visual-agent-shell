// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { useStore, emptySession } from "../src/renderer/store";
import type { SessionState } from "../src/renderer/store";
import { Composer } from "../src/renderer/components/Composer";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";
import type { Settings } from "../src/shared/settings";

function session(): SessionState {
  const base = emptySession("s1");
  return {
    ...base,
    meta: { ...base.meta, kernel: "llm", cwd: "/tmp/p", running: true },
    models: [{ id: "m-alpha", name: "Alpha" }],
    currentModel: "m-alpha",
  };
}

function seed(
  bridge: Partial<DesktopBridge>,
  settings: Settings = DEFAULT_SETTINGS_FOR_TEST,
): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings,
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: { s1: session() },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    permissionModes: {},
    appNotices: [],
    creating: false,
    workflowSettingsTick: 0,
    sessionMorph: {
      s1: { sessionId: "s1", base: "chat", modules: ["chat"], focus: "chat" },
    },
    pendingMorphPatch: null,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("Composer 意图下拉胶囊", () => {
  it("始终渲染下拉胶囊，不再横排 chips", () => {
    seed({
      workflowSettingsGet: async () => defaultWorkflowSettings(),
    });
    render(<Composer session={useStore.getState().sessions.s1} />);
    expect(screen.getByTestId("composer-intent-group").getAttribute("data-mode")).toBe("dropdown");
    expect(screen.getByTestId("composer-intent-select")).toBeTruthy();
    expect(screen.queryByTestId("composer-intent-chips")).toBeNull();
    expect(screen.getByTestId("composer-intent-select").textContent).toContain("未固定");
  });

  it("载入后未绑定的意图灰色不可选，点编码不报错", async () => {
    seed({
      workflowSettingsGet: async () => defaultWorkflowSettings(),
    });
    render(<Composer session={useStore.getState().sessions.s1} />);
    fireEvent.click(screen.getByTestId("composer-intent-select"));
    await waitFor(() => expect(screen.getByTestId("composer-intent-coding")).toBeTruthy());
    for (const id of ["chat", "coding", "review", "research"]) {
      const row = screen.getByTestId(`composer-intent-${id}`) as HTMLButtonElement;
      expect(row.disabled).toBe(true);
      expect(row.className).toContain("unbound");
    }
    fireEvent.click(screen.getByTestId("composer-intent-coding"));
    expect(screen.queryByText(/未匹配到 routeBindings 模型/)).toBeNull();
    expect(useStore.getState().settings?.intentRoutes?.activeIntentId).toBeUndefined();
  });

  it("已绑定的意图可选，并切换到对应模型", async () => {
    const setModel = vi.fn(async () => ({ ok: true as const }));
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => ({
      ...DEFAULT_SETTINGS_FOR_TEST,
      ...patch,
    }));
    seed({
      sessionSetModel: setModel,
      settingsSet,
      workflowSettingsGet: async () => ({
        ...defaultWorkflowSettings(),
        routeBindings: [
          { domain: "general", difficulty: "standard", role: "coding", models: ["p/coder"] },
        ],
      }),
    });
    render(<Composer session={useStore.getState().sessions.s1} />);
    fireEvent.click(screen.getByTestId("composer-intent-select"));
    await waitFor(() =>
      expect((screen.getByTestId("composer-intent-coding") as HTMLButtonElement).disabled).toBe(false),
    );
    expect((screen.getByTestId("composer-intent-chat") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("composer-intent-coding"));
    await waitFor(() =>
      expect(settingsSet).toHaveBeenCalledWith(
        expect.objectContaining({
          intentRoutes: expect.objectContaining({ activeIntentId: "coding" }),
        }),
      ),
    );
    await waitFor(() =>
      expect(setModel).toHaveBeenCalledWith({ sessionId: "s1", modelId: "p/coder" }),
    );
    expect(screen.queryByText(/未匹配到 routeBindings 模型/)).toBeNull();
  });
});
