// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { SettingsModal } from "../src/renderer/components/SettingsModal";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import { sanitizeSettingsPatch } from "../src/main/settings";

/** 对话列宽度手工微调：ui.chatMaxWidthPct（50–100，缺省 96）→ CSS 变量 --chat-w。 */

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    kernels: [
      { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
    ],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    dashboardOpen: false,
    marketOpen: false,
    settingsOpen: false,
    terminalOpen: false,
    paletteOpen: false,
    terminals: {},
    creating: false,
    appNotices: [],
    composerPrefill: { text: "", seq: 0 },
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  document.documentElement.style.removeProperty("--chat-w");
});

describe("对话列宽度微调", () => {
  it("默认 96%：App 挂载即下发 --chat-w", async () => {
    seed();
    render(<App />);
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--chat-w")).toBe("96%"),
    );
  });

  it("设置变更 → 变量即时更新（含越界收敛到 50–100）", async () => {
    seed();
    render(<App />);
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, chatMaxWidthPct: 80 } },
    });
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--chat-w")).toBe("80%"),
    );
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, chatMaxWidthPct: 130 } },
    });
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--chat-w")).toBe("100%"),
    );
  });

  it("设置页滑杆：拖动写 ui.chatMaxWidthPct，重置按钮回 96", async () => {
    const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
      const cur = useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST;
      const next = { ...cur, ...patch } as never;
      useStore.setState({ settings: next });
      return next;
    });
    seed({ settingsSet });
    useStore.setState({ settingsSet } as never);
    useStore.setState({ settingsOpen: true });
    render(<SettingsModal />);
    fireEvent.click(document.querySelector('.settings-nav-item[data-section="appearance"]')!);
    const slider = document.querySelector(".settings-modal input[type='range']") as HTMLInputElement;
    expect(slider).toBeTruthy();
    fireEvent.change(slider, { target: { value: "72" } });
    await waitFor(() =>
      expect(useStore.getState().settings?.ui.chatMaxWidthPct).toBe(72),
    );
    fireEvent.click(screen.getByTitle("恢复默认 96%"));
    await waitFor(() =>
      expect(useStore.getState().settings?.ui.chatMaxWidthPct).toBe(96),
    );
  });

  it("sanitize：非法值剔除、越界裁剪", () => {
    const out = sanitizeSettingsPatch({
      ui: { showThoughts: true, autoExpandTools: false, injectProjectContext: true, chatMaxWidthPct: 12 },
    } as never);
    expect(out.ui?.chatMaxWidthPct).toBe(50);
    const out2 = sanitizeSettingsPatch({
      ui: { showThoughts: true, autoExpandTools: false, injectProjectContext: true, chatMaxWidthPct: 999 },
    } as never);
    expect(out2.ui?.chatMaxWidthPct).toBe(100);
    const out3 = sanitizeSettingsPatch({
      ui: { showThoughts: true, autoExpandTools: false, injectProjectContext: true, chatMaxWidthPct: "abc" },
    } as never);
    expect(out3.ui?.chatMaxWidthPct).toBeUndefined();
  });
});
