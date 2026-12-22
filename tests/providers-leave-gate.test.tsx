// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { Settings } from "../src/shared/settings";
import { entryFromTemplate, findProviderTemplate } from "../src/shared/providers";
import { sanitizeSettingsPatch } from "../src/main/settings";

function makeSettings(patch: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS_FOR_TEST, ...patch };
}

function seed(bridge: Partial<DesktopBridge>, settings?: Settings): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: settings ?? makeSettings(),
    kernels: [
      { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
    ],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    settingsOpen: true,
    marketOpen: false,
    creating: false,
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("模型与套餐离开闸门", () => {
  it("有未失焦草稿时切页弹出保存/放弃/取消；取消留在本页，保存后切走", async () => {
    const entry = entryFromTemplate(findProviderTemplate("commandcode-chat")!);
    entry.options.apiKey = "sk-cc";
    let current = makeSettings({ providers: { [entry.id]: entry } });
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => {
      const clean = sanitizeSettingsPatch(patch);
      current = makeSettings({
        ...current,
        ...clean,
        providers: { ...current.providers, ...clean.providers },
      });
      useStore.setState({ settings: current });
      return current;
    });
    seed({ settingsSet }, current);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "模型与套餐" }));
    fireEvent.click(await screen.findByTestId("providers-subtab-registry"));

    const nameInput = document.querySelector(".provider-name-input") as HTMLInputElement;
    expect(nameInput).toBeTruthy();
    fireEvent.change(nameInput, { target: { value: "改名未保存" } });
    expect(nameInput.value).toBe("改名未保存");
    expect(settingsSet).not.toHaveBeenCalled();

    const goGeneral = (): void => {
      const nav = document.querySelector('[data-section="general"]') as HTMLButtonElement;
      expect(nav).toBeTruthy();
      // mousedown 先于 blur，与产品路径一致
      fireEvent.mouseDown(nav, { button: 0 });
      fireEvent.click(nav);
    };

    goGeneral();
    const dialog = await screen.findByTestId("providers-leave-dialog");
    expect(within(dialog).getByText("有未保存的改动")).toBeTruthy();

    fireEvent.click(within(dialog).getByTestId("providers-leave-cancel"));
    expect(screen.queryByTestId("providers-leave-dialog")).toBeNull();
    expect(screen.getByTestId(`provider-key-pool-${entry.id}`)).toBeTruthy();

    goGeneral();
    await waitFor(() => expect(screen.getByTestId("providers-leave-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("providers-leave-save"));
    await waitFor(() => expect(screen.queryByTestId("providers-leave-dialog")).toBeNull());
    await waitFor(() =>
      expect(useStore.getState().settings?.providers?.[entry.id]?.name).toBe("改名未保存"),
    );
    expect(screen.queryByTestId(`provider-key-pool-${entry.id}`)).toBeNull();
  });

  it("放弃丢弃草稿且不落盘", async () => {
    const entry = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    const originalName = entry.name;
    let current = makeSettings({ providers: { [entry.id]: entry } });
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => {
      const clean = sanitizeSettingsPatch(patch);
      current = makeSettings({
        ...current,
        ...clean,
        providers: { ...current.providers, ...clean.providers },
      });
      useStore.setState({ settings: current });
      return current;
    });
    seed({ settingsSet }, current);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "模型与套餐" }));
    fireEvent.click(await screen.findByTestId("providers-subtab-registry"));
    const nameInput = document.querySelector(".provider-name-input") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "应被放弃" } });
    const closeBtn = screen.getByTestId("settings-close");
    fireEvent.mouseDown(closeBtn, { button: 0 });
    fireEvent.click(closeBtn);
    await waitFor(() => expect(screen.getByTestId("providers-leave-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("providers-leave-discard"));
    await waitFor(() => expect(useStore.getState().settingsOpen).toBe(false));
    expect(useStore.getState().settings?.providers?.[entry.id]?.name).toBe(originalName);
    expect(settingsSet).not.toHaveBeenCalled();
  });
});
