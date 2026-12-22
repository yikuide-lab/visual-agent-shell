// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { useStore, emptySession } from "../src/renderer/store";
import type { SessionState } from "../src/renderer/store";
import { Composer } from "../src/renderer/components/Composer";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { AgentEvent } from "../src/shared/protocol";

/** 输入区精细化（打磨）+ bootstrap 订阅先行竞态回归。 */

function liveSession(): SessionState {
  return { ...emptySession("s1"), meta: { ...emptySession("s1").meta, kernel: "llm", cwd: "/tmp/p", running: true } };
}

function seed(bridge: Partial<DesktopBridge>, session?: SessionState): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: DEFAULT_SETTINGS_FOR_TEST,
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: { s1: session ?? liveSession() },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    appNotices: [],
    creating: false,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("bootstrap 订阅先行（竞态回归：快照前事件不丢）", () => {
  it("sessionList 往返期间到达的 session.started 在重建后 flush", async () => {
    let emit: ((e: { sessionId: string; event: AgentEvent }) => void) | null = null;
    const bridge: Partial<DesktopBridge> = {
      appInfo: async () => ({ version: "0", platform: "linux", homeDir: "/h" }),
      settingsGet: async () => DEFAULT_SETTINGS_FOR_TEST,
      kernelList: async () => [],
      sessionList: async () => {
        // 快照 resolve 前，主进程已推送事件（--demo 高负载时的真实竞态窗口）
        emit?.({
          sessionId: "s-race",
          event: { type: "session.started", sessionId: "s-race", kernel: "kimi", cwd: "/tmp/p" },
        });
        return { sessions: [] };
      },
      onAgentEvent: (h) => {
        emit = h;
        return () => {};
      },
      onAppFlushSessions: () => () => {},
      sessionCheckpoints: async () => ({ turns: [] }),
      sessionArchives: async () => ({ archives: [] }),
    };
    useStore.setState({ sessions: {}, sessionOrder: [], activeSessionId: null, bridge: null });
    await useStore.getState().bootstrap(bridge as DesktopBridge);
    const raced = useStore.getState().sessions["s-race"];
    expect(raced).toBeDefined(); // 此前：订阅晚于事件 → 会话丢失
    expect(raced.meta.kernel).toBe("kimi");
  });
});

describe("Composer 输入区（精细化）", () => {
  it("工具行：空输入禁用发送；有草稿出清空按钮；超阈值显示计数；清空生效", () => {
    const prompt = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionPrompt: prompt });
    render(<Composer session={useStore.getState().sessions.s1} />);

    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    // 空输入：发送禁用、无清空按钮、无计数
    expect((screen.getByRole("button", { name: /发送/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTitle("清空草稿")).toBeNull();
    expect(screen.queryByText(/^\d+$/)).toBeNull();

    // 输入草稿 → 清空按钮出现，发送恢复可用
    fireEvent.change(input, { target: { value: "改一下这个文件" } });
    expect((screen.getByRole("button", { name: /发送/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTitle("清空草稿与附件")).toBeTruthy();

    // 超过阈值（121 字）→ 计数出现
    fireEvent.change(input, { target: { value: "x".repeat(121) } });
    expect(screen.getByText("121")).toBeTruthy();

    // 清空 → 草稿与按钮复位
    fireEvent.click(screen.getByTitle("清空草稿与附件"));
    expect(input.value).toBe("");
    expect(screen.queryByTitle("清空草稿与附件")).toBeNull();
  });

  it("busy 态：停止按钮替换发送；输入仍可编辑", () => {
    seed({});
    const busy = { ...useStore.getState().sessions.s1, busy: true };
    render(<Composer session={busy} />);
    expect(screen.getByRole("button", { name: /停止/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^发送/ })).toBeNull();
  });

  it("工具控制区可独立布局，发送动作区不被次级控件挤占", () => {
    seed({});
    const { container } = render(<Composer session={useStore.getState().sessions.s1} />);
    const controls = container.querySelector(".composer-toolbar > .composer-controls");
    const actions = container.querySelector(".composer-toolbar > .composer-actions");
    expect(controls?.querySelector(".composer-kbd-hint")).toBeNull();
    expect(controls?.querySelector(".composer-chip-label")).toBeTruthy();
    expect(actions?.querySelector('[data-testid="composer-send"]')).toBeTruthy();
    expect(container.querySelector(".composer-spacer")).toBeNull();
  });

  it("普通 Enter 不提交，Ctrl/Cmd+Enter 提交", async () => {
    const prompt = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionPrompt: prompt });
    render(<Composer session={useStore.getState().sessions.s1} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "普通段落" } });

    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    expect(input.value).toBe("普通段落");

    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    fireEvent.change(input, { target: { value: "再次发送" } });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(input.placeholder).toContain("Ctrl+Enter");
  });

  it("普通 Enter 在列表中续排并放置光标", async () => {
    const prompt = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionPrompt: prompt });
    render(<Composer session={useStore.getState().sessions.s1} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "- 第一项" } });
    input.setSelectionRange(input.value.length, input.value.length);

    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    expect(input.value).toBe("- 第一项\n- ");
    await vi.waitFor(() => expect(input.selectionStart).toBe("- 第一项\n- ".length));
    expect(prompt).not.toHaveBeenCalled();
  });

  it("发送失败草稿恢复（既有契约保留）", async () => {
    seed({ sessionPrompt: vi.fn(async () => ({ ok: false, error: "会话不存在" })) });
    render(<Composer session={useStore.getState().sessions.s1} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "重要任务" } });
    fireEvent.click(screen.getByRole("button", { name: /发送/ }));
    await vi.waitFor(() => expect(input.value).toBe("重要任务"));
  });
});
