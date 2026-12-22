// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { SettingsModal } from "../src/renderer/components/SettingsModal";
import { KernelHub } from "../src/renderer/components/KernelHub";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { KernelAvailability } from "../src/shared/protocol";

const KERNELS: KernelAvailability[] = [
  {
    kernel: "pi",
    label: "pi",
    protocol: "pi-rpc",
    available: false,
    hint: "npm install -g @earendil-works/pi-coding-agent",
    defaultCommand: "pi",
  },
  {
    kernel: "claude",
    label: "Claude Code",
    protocol: "claude-stream",
    available: false,
    resolvedPath: "/usr/bin/claude",
    hint: "已在设置中禁用",
    defaultCommand: "claude",
  },
  {
    kernel: "workflow",
    label: "Workflow（VAS 引擎）",
    protocol: "workflow-acp",
    available: true,
    defaultCommand: "node",
  },
  {
    kernel: "llm",
    label: "直连模型",
    protocol: "acp",
    available: true,
    resolvedPath: "/usr/bin/node",
    defaultCommand: "node",
  },
];

function seed(): { settingsSet: ReturnType<typeof vi.fn>; shellOpenUrl: ReturnType<typeof vi.fn> } {
  const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
    const cur = useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST;
    const next = { ...cur, ...patch } as typeof DEFAULT_SETTINGS_FOR_TEST;
    useStore.setState({ settings: next });
    return next;
  });
  const shellOpenUrl = vi.fn(async () => ({ ok: true }));
  useStore.setState({
    bridge: {
      ...({} as DesktopBridge),
      settingsSet,
      shellOpenUrl,
      kernelList: async () => KERNELS,
    } as DesktopBridge,
    connection: "ready",
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: {
        pi: { enabled: true },
        claude: { enabled: false },
        workflow: { enabled: true },
      },
    },
    kernels: KERNELS,
    settingsOpen: true,
    kernelHubOpen: false,
    kernelHubPage: "overview",
    appNotices: [],
  });
  return { settingsSet, shellOpenUrl };
}

beforeEach(() => {
  cleanup();
  localStorage.removeItem("vca-settings-section");
  localStorage.removeItem("vas.settingsNavCollapsed");
  localStorage.removeItem("vas.settingsMaximized");
});

afterEach(() => {
  cleanup();
});

describe("设置内核启用与主页", () => {
  it("未安装的内核开关关闭且不可打开，并写回 enabled:false；已安装的仍可启用；mock 不出现", async () => {
    const { settingsSet, shellOpenUrl } = seed();
    render(<SettingsModal />);
    fireEvent.click(document.querySelector('[data-section="kernels"]') as HTMLElement);

    const pi = (await screen.findByTestId("kernel-enabled-pi")) as HTMLInputElement;
    expect(pi.checked).toBe(false);
    expect(pi.disabled).toBe(true);
    fireEvent.click(pi);
    expect(pi.checked).toBe(false);

    const claude = screen.getByTestId("kernel-enabled-claude") as HTMLInputElement;
    expect(claude.checked).toBe(false);
    expect(claude.disabled).toBe(false);

    const workflow = screen.getByTestId("kernel-enabled-workflow") as HTMLInputElement;
    expect(workflow.checked).toBe(true);
    expect(workflow.disabled).toBe(false);

    expect(screen.queryByTestId("kernel-enabled-mock")).toBeNull();
    expect(screen.queryByTestId("kernel-homepage-workflow")).toBeNull();
    expect(screen.queryByTestId("kernel-homepage-pi")).toBeTruthy();

    fireEvent.click(screen.getByTestId("kernel-homepage-claude"));
    expect(shellOpenUrl).toHaveBeenCalledWith({ url: "https://claude.com/product/claude-code" });

    await waitFor(() => expect(useStore.getState().settings?.kernels.pi?.enabled).toBe(false));
    const afterReconcile = settingsSet.mock.calls.length;
    expect(afterReconcile).toBeGreaterThan(0);
    fireEvent.click(claude);
    await waitFor(() => expect(useStore.getState().settings?.kernels.claude?.enabled).toBe(true));
    expect(useStore.getState().settings?.kernels.pi?.enabled).toBe(false);
    expect(settingsSet.mock.calls.length).toBe(afterReconcile + 1);
  });
});

describe("内核中心安装页启用开关", () => {
  it("未安装不可启用，已安装被禁用的仍可打开", async () => {
    seed();
    useStore.setState({ kernelHubPage: "install", settingsOpen: false });
    render(<KernelHub />);
    const pi = (await screen.findByTestId("kernel-hub-enabled-pi")) as HTMLInputElement;
    expect(pi.disabled).toBe(true);
    expect(pi.checked).toBe(false);
    const claude = screen.getByTestId("kernel-hub-enabled-claude") as HTMLInputElement;
    expect(claude.disabled).toBe(false);
    expect(screen.queryByTestId("kernel-hub-enabled-mock")).toBeNull();
    await waitFor(() => expect(useStore.getState().settings?.kernels.pi?.enabled).toBe(false));
  });
});
