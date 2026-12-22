// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HooksSettingsSection } from "../src/renderer/components/HooksSettingsSection";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

describe("HooksSettingsSection", () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, hooks: [] },
      updateSettings: vi.fn(async (patch) => {
        const cur = useStore.getState().settings!;
        useStore.setState({
          settings: {
            ...cur,
            ...patch,
            hooks: patch.hooks ?? cur.hooks,
          },
        });
      }) as never,
    });
  });

  it("预设一键写入 hooks", () => {
    render(<HooksSettingsSection />);
    expect(screen.getByTestId("hooks-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("hook-preset-echo-turn"));
    expect(useStore.getState().settings?.hooks).toHaveLength(1);
    expect(useStore.getState().settings?.hooks?.[0]).toMatchObject({
      event: "turn.completed",
      program: "echo",
    });
    expect(screen.getByTestId("hook-row-0")).toBeTruthy();
  });

  it("手动添加与删除", () => {
    render(<HooksSettingsSection />);
    fireEvent.change(screen.getByTestId("hook-draft-args"), {
      target: { value: "hello\nworld" },
    });
    fireEvent.click(screen.getByTestId("hook-add"));
    expect(useStore.getState().settings?.hooks?.[0]?.args).toEqual(["hello", "world"]);
    fireEvent.click(screen.getByTestId("hook-delete-0"));
    expect(useStore.getState().settings?.hooks).toEqual([]);
  });
});
