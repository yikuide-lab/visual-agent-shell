// @vitest-environment jsdom
import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

function seedLong() {
  const s = emptySession("s1");
  s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/p", title: "t", running: true };
  s.items.push({ kind: "user", text: "第一问", ts: 1 });
  s.items.push({ kind: "assistant", text: "回", ts: 2 });
  for (let i = 0; i < 80; i++) s.items.push({ kind: "assistant", text: `filler-${i}`, ts: 1000 + i });
  useStore.setState({
    bridge: {} as unknown as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [{ path: "/tmp/p", lastOpenedAt: 1 }] },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: { s1: s },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    creating: false,
    appNotices: [],
    dashboardOpen: false,
    marketOpen: false,
    workflowOpen: false,
    settingsOpen: false,
  });
}

describe("scratch strict", () => {
  beforeEach(() => {
    cleanup();
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, value: 2000 });
  });

  it("strict mode composer recall", () => {
    seedLong();
    render(<React.StrictMode><App /></React.StrictMode>);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.keyDown(input, { key: "PageUp", bubbles: true });
    expect(input.value).toBe("第一问");
  });

  it("strict mode chat scroll when input not focused", () => {
    seedLong();
    render(<React.StrictMode><App /></React.StrictMode>);
    const scroll = document.querySelector(".chat-scroll") as HTMLDivElement;
    let top = 100;
    Object.defineProperty(scroll, "scrollTop", { configurable: true, get: () => top, set: (v) => { top = v; } });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 400 });
    fireEvent.keyDown(document.body, { key: "PageUp", bubbles: true });
    expect(top).not.toBe(100);
  });
});
