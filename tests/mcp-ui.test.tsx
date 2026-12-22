// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { McpServer, Settings } from "../src/shared/settings";
import type { BuiltinMcpInfo } from "../src/shared/ipc";

/** MCP 设置页：内置能力与 settings.mcpServers 普通列表的去重呈现。 */

function makeSettings(patch: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS_FOR_TEST, ...patch };
}

function seed(bridge: Partial<DesktopBridge>, settings?: Settings): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: settings ?? makeSettings(),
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

const BROWSER_SERVER: McpServer = {
  type: "stdio",
  enabled: true,
  command: "node",
  args: ["/app/resources/mcp-browser.mjs"],
  timeoutMs: 30_000,
  source: "builtin",
};

const BUILTIN_ENTRIES: BuiltinMcpInfo[] = [
  { id: "browser", name: "vas-browser", server: BROWSER_SERVER, defaultEnabled: true },
];

describe("MCP 设置页", () => {
  it("已启用的内置 MCP 只在「内置能力」区块出现，不在普通列表重复", async () => {
    const settings = makeSettings({
      mcpServers: {
        "vas-browser": BROWSER_SERVER,
        "my-remote": { type: "remote", enabled: true, url: "https://mcp.example.com", source: "user" },
      },
    });
    seed({ builtinMcp: async () => ({ entries: BUILTIN_ENTRIES }) }, settings);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "MCP" }));

    // 内置区块：本地化标题 + 名称徽标
    expect(await screen.findByText("浏览器控制（轻量 CDP）")).toBeTruthy();
    // 普通列表只剩用户服务器；vas-browser 全页仅内置区块徽标一处
    expect(screen.getByText("my-remote")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText("vas-browser")).toHaveLength(1));
    // 计数徽标也只算普通列表
    expect(screen.getByText("1 个服务器")).toBeTruthy();
  });

  it("内置条目未写入 settings 时，普通列表照常显示用户服务器", async () => {
    const settings = makeSettings({
      mcpServers: {
        "my-remote": { type: "remote", enabled: true, url: "https://mcp.example.com", source: "user" },
      },
    });
    seed({ builtinMcp: async () => ({ entries: BUILTIN_ENTRIES }) }, settings);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "MCP" }));

    expect(await screen.findByText("浏览器控制（轻量 CDP）")).toBeTruthy();
    expect(screen.getByText("my-remote")).toBeTruthy();
  });
});
