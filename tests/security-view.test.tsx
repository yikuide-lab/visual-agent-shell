// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** 安全与数据：设置页 section、审计日志查看器、TopBar 沙箱徽标。 */

function seed(partial: Partial<DesktopBridge>): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...partial } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }] },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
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

describe("设置页「安全与数据」", () => {
  it("切到该分类展示数据驻留/沙箱说明并拉取审计日志", async () => {
    const auditRecent = vi.fn(async () => ({
      entries: [
        { ts: 1, kind: "permission.requested" as const, sessionId: "s1", title: "编辑 a.ts", detail: "允许 / 拒绝" },
        { ts: 2, kind: "permission.resolved" as const, sessionId: "s1", title: "acp:1", detail: "allow_once" },
      ],
    }));
    seed({ auditRecent });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "安全与数据" }));
    expect(screen.getByText("数据驻留（本地优先）")).toBeTruthy();
    expect(screen.getByText("沙箱边界")).toBeTruthy();
    expect(screen.getByText(/内核程序白名单/)).toBeTruthy();
    await waitFor(() => expect(auditRecent).toHaveBeenCalled());
    expect(await screen.findByText("编辑 a.ts")).toBeTruthy();
    expect(screen.getByText("allow_once")).toBeTruthy();
  });

  it("审计为空时展示空态", async () => {
    seed({ auditRecent: vi.fn(async () => ({ entries: [] })) });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "安全与数据" }));
    expect(await screen.findByText("暂无记录")).toBeTruthy();
  });
});
