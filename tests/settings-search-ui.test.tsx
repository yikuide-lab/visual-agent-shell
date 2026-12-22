// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { SettingsModal } from "../src/renderer/components/SettingsModal";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

function seed(): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge) } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    settingsOpen: true,
    creating: false,
    appNotices: [],
  });
}

function navLabels(): string[] {
  return [...document.querySelectorAll(".settings-nav-item")].map((n) => (n.textContent ?? "").trim());
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  useStore.setState({ settingsOpen: false });
});

describe("设置搜索 UI", () => {
  it("按关键词过滤导航并支持清除恢复", async () => {
    seed();
    render(<SettingsModal />);
    const input = screen.getByTestId("settings-search") as HTMLInputElement;
    expect(input.placeholder).toBe("搜索设置…");

    const before = document.querySelectorAll(".settings-nav-item").length;
    expect(before).toBeGreaterThan(5);

    fireEvent.change(input, { target: { value: "语言" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    const filtered = navLabels();
    expect(filtered).toContain("界面");
    expect(filtered).not.toContain("插件");
    expect(filtered).not.toContain("模块");
    expect(filtered.length).toBeLessThan(before);

    fireEvent.click(screen.getByTestId("settings-search-clear"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(document.querySelectorAll(".settings-nav-item").length).toBe(before);

    fireEvent.change(input, { target: { value: "套餐与额度" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(navLabels()).toContain("模块");
    expect(navLabels()).not.toContain("界面");
  });
});
