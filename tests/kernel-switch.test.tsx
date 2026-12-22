// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { Composer } from "../src/renderer/components/Composer";
import { useStore, emptySession, type SessionState } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST, composerSeatChip } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { KernelAvailability, KernelId } from "../src/shared/protocol";

/** 缺陷回归：会话（当前/历史）应允许切换内核。 */

const KERNELS: KernelAvailability[] = [
  { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
  { kernel: "pi", label: "pi", protocol: "pi-rpc", available: true, defaultCommand: "pi" },
  { kernel: "kimi", label: "Kimi CLI", protocol: "acp", available: false, defaultCommand: "kimi", hint: "未安装" },
];

function sessionWith(overrides: Partial<SessionState> = {}): SessionState {
  return {
    ...emptySession("s1"),
    meta: {
      ...emptySession("s1").meta,
      kernel: "llm",
      cwd: "/tmp/proj",
      title: "mock · proj",
      running: true,
      kernelSessionId: "ks-1",
    },
    models: [{ id: "m1", name: "Model 1" }],
    currentModel: "m1",
    modes: [{ id: "act", name: "Act" }],
    currentMode: "act",
    items: [{ kind: "user", text: "你好", ts: 1 }],
    ...overrides,
  };
}

function seedBridge(partial: Partial<DesktopBridge>): DesktopBridge {
  return { ...({} as DesktopBridge), ...partial } as DesktopBridge;
}

function seed(partial: Partial<DesktopBridge>, session: SessionState): void {
  useStore.setState({
    bridge: seedBridge(partial),
    connection: "ready",
    settings: DEFAULT_SETTINGS_FOR_TEST,
    kernels: KERNELS,
    sessions: { s1: session },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    creating: false,
    appNotices: [],
    settingsOpen: false,
    marketOpen: false,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("restartSession 内核切换语义（store）", () => {
  it("跨内核重启：不迁移内核私有 id/model/mode，标题按新内核重生成，本地转写保留", async () => {
    const create = vi.fn(async () => ({ sessionId: "s2", kernelSessionId: "ks-2" }));
    seed({ sessionCreate: create, sessionArchiveDelete: vi.fn(async () => ({ ok: true as const })) }, sessionWith());
    await useStore.getState().restartSession("s1", { kernel: "pi" });

    expect(create).toHaveBeenCalledWith({
      kernel: "pi",
      cwd: "/tmp/proj",
      title: "proj",
      model: undefined,
      mode: undefined,
      resumeKernelSession: undefined,
      mcpAllow: undefined,
      skillAllow: undefined,
    });
    const s = useStore.getState().sessions["s2"];
    expect(s.meta.kernel).toBe("pi");
    expect(s.meta.kernelSessionId).toBe("ks-2");
    expect(s.meta.title).toBe("proj"); // 标题不再携带内核前缀（内核由顶栏右侧选择器表达）
    // 本地转写迁移，内核私有的模型/模式列表不迁移
    expect(s.items).toEqual([{ kind: "user", text: "你好", ts: 1 }]);
    expect(s.models).toEqual([]);
    expect(s.currentModel).toBeUndefined();
    expect(s.modes).toEqual([]);
    expect(s.currentMode).toBeUndefined();
    expect(useStore.getState().sessions["s1"]).toBeUndefined();
  });

  it("同内核重启：保留 resumeKernelSession/model/mode 与标题", async () => {
    const create = vi.fn(async () => ({ sessionId: "s2", kernelSessionId: "ks-2" }));
    seed({ sessionCreate: create }, sessionWith());
    await useStore.getState().restartSession("s1", { kernel: "llm" });

    expect(create).toHaveBeenCalledWith({
      kernel: "llm",
      cwd: "/tmp/proj",
      title: "mock · proj",
      model: "m1",
      mode: "act",
      resumeKernelSession: "ks-1",
      mcpAllow: undefined,
      skillAllow: undefined,
    });
    const s = useStore.getState().sessions["s2"];
    expect(s.meta.title).toBe("mock · proj");
    expect(s.models).toEqual([{ id: "m1", name: "Model 1" }]);
    expect(s.currentModel).toBe("m1");
  });

  it("不传 opts 时行为与原来一致（同内核恢复）", async () => {
    const create = vi.fn(async () => ({ sessionId: "s2" }));
    seed({ sessionCreate: create }, sessionWith());
    await useStore.getState().restartSession("s1");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ kernel: "llm", resumeKernelSession: "ks-1" }));
  });
});

describe("Composer 内核切换（芯片弹层，自 TopBar 移入）", () => {
  it("弹层只列可用内核，选择草稿并确认后以新内核重启", async () => {
    const create = vi.fn(async () => ({ sessionId: "s2" }));
    seed({ sessionCreate: create }, sessionWith());
    render(<Composer session={useStore.getState().sessions["s1"]} />);

    const trigger = composerSeatChip() as HTMLElement;
    expect(trigger.textContent).toContain("直连模型");
    fireEvent.click(trigger);
    expect(screen.getByRole("option", { name: /pi/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Kimi CLI/ })).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: /pi/ }));
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("composer-seat-apply-kernel"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ kernel: "pi" }));
    await waitFor(() => expect(useStore.getState().sessions["s2"]?.meta.kernel).toBe("pi"));
  });

  it("历史会话（archived）同样可选择草稿并确认切换", async () => {
    const create = vi.fn(async () => ({ sessionId: "s2" }));
    seed(
      { sessionCreate: create, sessionArchiveDelete: vi.fn(async () => ({ ok: true as const })) },
      sessionWith({ meta: { ...sessionWith().meta, archived: true, running: false, kernelSessionId: undefined }, closed: true }),
    );
    render(<Composer session={useStore.getState().sessions["s1"]} />);

    fireEvent.click(composerSeatChip() as HTMLElement);
    fireEvent.click(screen.getByRole("option", { name: /pi/ }));
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("composer-seat-apply-kernel"));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ kernel: "pi", resumeKernelSession: undefined })),
    );
  });

  it("当前内核不可用时芯片保留已有标签，不生成禁用候选行", () => {
    const unavailableCurrent = sessionWith({
      meta: { ...sessionWith().meta, kernel: "kimi" as KernelId },
    });
    seed({ sessionCreate: vi.fn(async () => ({ sessionId: "s2" })) }, unavailableCurrent);
    render(<Composer session={useStore.getState().sessions["s1"]} />);
    const trigger = composerSeatChip() as HTMLElement;
    expect(trigger.textContent).toContain("Kimi CLI");
    fireEvent.click(trigger);
    expect(screen.getByRole("option", { name: /pi/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Kimi CLI/ })).toBeNull();
    expect(screen.queryByText("（当前内核不可用）")).toBeNull();
  });
});
