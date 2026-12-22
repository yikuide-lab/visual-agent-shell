// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { useStore, emptySession } from "../src/renderer/store";
import type { SessionState } from "../src/renderer/store";
import { Composer } from "../src/renderer/components/Composer";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { Settings } from "../src/shared/settings";

function session(): SessionState {
  const base = emptySession("s1");
  return {
    ...base,
    meta: { ...base.meta, kernel: "llm", cwd: "/tmp/p", running: true },
    models: [],
    currentModel: undefined,
  };
}

function seed(bridge: Partial<DesktopBridge>, settings: Settings = DEFAULT_SETTINGS_FOR_TEST): void {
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

describe("Composer 座位弹层刷新", () => {
  it("打开座位弹层可见刷新按钮", () => {
    seed({});
    render(<Composer session={useStore.getState().sessions.s1} />);
    fireEvent.click(screen.getByTitle(/二者只能选一/));
    expect(screen.getByTestId("composer-seat-refresh")).toBeTruthy();
  });

  it("刷新后重拉设置中的模型目录与工作流列表", async () => {
    const settingsGet = vi.fn(async () => ({
      ...DEFAULT_SETTINGS_FOR_TEST,
      providers: {
        p1: {
          id: "p1",
          name: "P1",
          enabled: true,
          kind: "openai-compatible" as const,
          source: "custom" as const,
          options: { baseURL: "https://example.test/v1" },
          models: { "new-model": { enabled: true } },
        },
      },
    }));
    const kernelList = vi.fn(async () => [
      { kernel: "llm" as const, label: "直连模型", protocol: "builtin" as const, available: true, defaultCommand: "node" },
    ]);
    const workflowScopedList = vi
      .fn()
      .mockResolvedValueOnce({ workflows: [] })
      .mockResolvedValueOnce({
        workflows: [
          {
            name: "review",
            scope: "project" as const,
            cwd: "/tmp/p",
            effective: true,
            shadowed: false,
            enabled: true,
          },
        ],
      });

    seed({ settingsGet, kernelList, workflowScopedList });
    render(<Composer session={useStore.getState().sessions.s1} />);
    fireEvent.click(screen.getByTitle(/二者只能选一/));
    await waitFor(() => expect(workflowScopedList).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("P1 / new-model")).toBeNull();

    fireEvent.click(screen.getByTestId("composer-seat-refresh"));
    await waitFor(() => expect(settingsGet).toHaveBeenCalled());
    await waitFor(() => expect(kernelList).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("P1 / new-model")).toBeTruthy());

    fireEvent.click(screen.getByRole("tab", { name: /工作流/ }));
    await waitFor(() => expect(workflowScopedList).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("composer-wf-project-review")).toBeTruthy());
  });
});
