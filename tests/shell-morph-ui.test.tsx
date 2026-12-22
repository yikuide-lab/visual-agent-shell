// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MorphToolbar } from "../src/renderer/components/MorphToolbar";
import { MorphPatchModal } from "../src/renderer/components/MorphPatchModal";
import { PolicyPatchModal } from "../src/renderer/components/PolicyPatchModal";
import { useStore, emptySession } from "../src/renderer/store";
import {
  createDefaultMorph,
  createMorphPatch,
  createPolicyPatch,
  deriveMainColumnView,
} from "../src/shared/shell-morph";

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("形态武装 UI", () => {
  it("纯 chat 仅折叠入口；召唤后武装 designer；收回肢还原", () => {
    const s = emptySession("s1");
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: createDefaultMorph("s1") },
      workflowDesignerOpen: false,
    });
    const { rerender } = render(<MorphToolbar sessionId="s1" />);
    // 零堆砌：不预置全部模块 chip
    expect(screen.queryByTestId("morph-arm-designer")).toBeNull();
    expect(screen.queryByTestId("morph-arm-executor")).toBeNull();
    expect(screen.getByTestId("morph-summon")).toBeTruthy();

    fireEvent.click(screen.getByTestId("morph-summon"));
    fireEvent.click(screen.getByTestId("morph-arm-designer"));
    const morph = useStore.getState().sessionMorph.s1;
    expect(morph.sessionId).toBe("s1");
    expect(morph.modules).toContain("designer");
    expect(morph.focus).toBe("designer");

    rerender(<MorphToolbar sessionId="s1" />);
    // 已武装：仅 armed rail，无六芯片全铺
    expect(screen.getByTestId("morph-armed-rail")).toBeTruthy();
    expect(screen.getByTestId("morph-focus-designer")).toBeTruthy();
    expect(screen.queryByTestId("morph-arm-library")).toBeNull();

    fireEvent.click(screen.getByTestId("morph-retract-designer"));
    expect(useStore.getState().sessionMorph.s1.modules).toEqual(["chat"]);
    expect(useStore.getState().sessionMorph.s1.sessionId).toBe("s1");
  });

  it("召唤菜单 Esc / 外点关闭", () => {
    useStore.setState({
      sessions: { s1: emptySession("s1") },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: createDefaultMorph("s1") },
    });
    render(
      <div>
        <div data-testid="outside">outside</div>
        <MorphToolbar sessionId="s1" />
      </div>,
    );
    fireEvent.click(screen.getByTestId("morph-summon"));
    expect(screen.getByTestId("morph-summon-menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("morph-summon-menu")).toBeNull();

    fireEvent.click(screen.getByTestId("morph-summon"));
    expect(screen.getByTestId("morph-summon-menu")).toBeTruthy();
    fireEvent.mouseDown(screen.getByTestId("outside"));
    expect(screen.queryByTestId("morph-summon-menu")).toBeNull();
  });

  it("多肢 rail：收回一肢保留另一肢；focus 切回 chat", () => {
    useStore.setState({
      sessions: { s1: emptySession("s1") },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: {
        s1: {
          ...createDefaultMorph("s1"),
          modules: ["chat", "designer", "executor"],
          focus: "executor",
        },
      },
    });
    render(<MorphToolbar sessionId="s1" />);
    expect(screen.getByTestId("morph-armed-rail")).toBeTruthy();
    expect(screen.getByTestId("morph-focus-designer")).toBeTruthy();
    expect(screen.getByTestId("morph-focus-executor")).toBeTruthy();
    expect(screen.queryByTestId("morph-arm-library")).toBeNull();

    fireEvent.click(screen.getByTestId("morph-retract-executor"));
    expect(useStore.getState().sessionMorph.s1.modules).toEqual(["chat", "designer"]);
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");

    // 重新渲染后点 chat 段（modules 仍含 designer）
    cleanup();
    useStore.setState({
      sessionMorph: {
        s1: {
          ...createDefaultMorph("s1"),
          modules: ["chat", "designer"],
          focus: "designer",
        },
      },
    });
    render(<MorphToolbar sessionId="s1" />);
    fireEvent.click(screen.getByTestId("morph-focus-chat"));
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
    expect(useStore.getState().sessionMorph.s1.modules).toContain("designer");
  });

  it("已武装时 rail 上 + 可继续召唤未武装模块", async () => {
    useStore.setState({
      sessions: { s1: emptySession("s1") },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: {
        s1: { ...createDefaultMorph("s1"), modules: ["chat", "designer"], focus: "designer" },
      },
      workflowDesignerOpen: true,
    });
    const { rerender } = render(<MorphToolbar sessionId="s1" />);
    fireEvent.click(screen.getByTestId("morph-summon"));
    expect(screen.getByTestId("morph-summon-menu")).toBeTruthy();
    fireEvent.click(screen.getByTestId("morph-arm-executor"));
    expect(useStore.getState().sessionMorph.s1.modules).toContain("executor");
    rerender(<MorphToolbar sessionId="s1" />);
    expect(screen.getByTestId("morph-focus-executor")).toBeTruthy();
  });

  it("patch 确认后 apply", () => {
    useStore.setState({
      sessionMorph: { s1: createDefaultMorph("s1") },
      pendingMorphPatch: createMorphPatch("s1", { modules: ["chat", "community"], focus: "community" }, "test"),
    });
    render(<MorphPatchModal />);
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(useStore.getState().sessionMorph.s1.focus).toBe("community");
    expect(useStore.getState().pendingMorphPatch).toBeNull();
  });

  it("武装后写入会话 meta.morph", () => {
    const s = emptySession("s1");
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: createDefaultMorph("s1") },
    });
    void useStore.getState().armSessionModule("s1", "designer");
    const metaMorph = useStore.getState().sessions.s1?.meta.morph;
    expect(metaMorph?.sessionId).toBe("s1");
    expect(metaMorph?.modules).toContain("designer");
    expect(metaMorph?.focus).toBe("designer");
  });

  it("applyPatch 命令走确认框而非静默应用", () => {
    useStore.setState({
      sessions: { s1: emptySession("s1") },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: createDefaultMorph("s1") },
      pendingMorphPatch: null,
    });
    useStore.getState().applyMorphCommand({
      id: "mc-1",
      op: "applyPatch",
      sessionId: "s1",
      ts: Date.now(),
      patch: { modules: ["chat", "library"], focus: "library" },
    });
    expect(useStore.getState().pendingMorphPatch?.proposed.focus).toBe("library");
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
  });

  it("策略 patch 确认后切换 permissionMode", async () => {
    const setPermissionMode = vi.fn(async () => {});
    useStore.setState({
      sessions: { s1: emptySession("s1") },
      permissionModes: { s1: "default" },
      pendingPolicyPatch: createPolicyPatch("s1", { permissionMode: "readonly" }, "test"),
      setPermissionMode,
    });
    render(<PolicyPatchModal />);
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(setPermissionMode).toHaveBeenCalledWith("s1", "readonly");
    expect(useStore.getState().pendingPolicyPatch).toBeNull();
  });

  it("setPolicy 命令入队后不提前 ack，确认后才 ack", () => {
    const controlPlane = vi.fn(async () => ({ ok: true }));
    const setPermissionMode = vi.fn(async () => {});
    useStore.setState({
      sessions: { s1: emptySession("s1") },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      permissionModes: { s1: "default" },
      pendingPolicyPatch: null,
      pendingPolicyCommandId: null,
      setPermissionMode,
      bridge: { controlPlane } as never,
    });
    useStore.getState().applyMorphCommand({
      id: "mc-policy-1",
      op: "setPolicy",
      sessionId: "s1",
      ts: Date.now(),
      policy: { permissionMode: "readonly" },
      reason: "CP setPolicy",
    });
    expect(useStore.getState().pendingPolicyPatch?.proposed.permissionMode).toBe("readonly");
    expect(useStore.getState().pendingPolicyCommandId).toBe("mc-policy-1");
    expect(controlPlane).not.toHaveBeenCalled();
    expect(setPermissionMode).not.toHaveBeenCalled();
    useStore.getState().resolvePolicyPatch(true);
    expect(setPermissionMode).toHaveBeenCalledWith("s1", "readonly");
    expect(controlPlane).toHaveBeenCalledWith({ action: "ackCommand", commandId: "mc-policy-1" });
    expect(useStore.getState().pendingPolicyCommandId).toBeNull();
  });

  it("toggle 工作流后主列与 morph 一致", () => {
    const s = emptySession("s1");
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: createDefaultMorph("s1") },
      workflowOpen: false,
      dashboardOpen: false,
    });
    useStore.getState().toggleWorkflow();
    const morphOpen = useStore.getState().sessionMorph.s1;
    expect(morphOpen.modules).toContain("library");
    expect(morphOpen.focus).toBe("library");
    expect(useStore.getState().workflowOpen).toBe(true);
    expect(
      deriveMainColumnView({
        hasActiveSession: true,
        morph: morphOpen,
        dashboardOpen: false,
        workflowOpen: useStore.getState().workflowOpen,
      }),
    ).toBe("workflow");

    useStore.getState().toggleWorkflow();
    const morphClosed = useStore.getState().sessionMorph.s1;
    expect(morphClosed.focus).toBe("chat");
    expect(useStore.getState().workflowOpen).toBe(false);
    expect(
      deriveMainColumnView({
        hasActiveSession: true,
        morph: morphClosed,
        dashboardOpen: false,
        workflowOpen: useStore.getState().workflowOpen,
      }),
    ).toBe("chat");
  });

  it("openWorkflowDesigner 同步 morph designer（工作室设计页，非 overlay）", () => {
    const s = emptySession("s1");
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: createDefaultMorph("s1") },
      workflowDesignerOpen: false,
      workflowOpen: false,
    });
    // 显式 scope：本用例测 morph 同步武装，不走「存在性解析」异步路径
    useStore.getState().openWorkflowDesigner({ name: "demo.yaml", scope: "project" });
    const morph = useStore.getState().sessionMorph.s1;
    expect(morph.modules).toContain("designer");
    expect(morph.focus).toBe("designer");
    expect(useStore.getState().workflowDesignerOpen).toBe(false);
    expect(useStore.getState().workflowOpen).toBe(true);
    expect(useStore.getState().workflowStudioPage).toBe("design");
    expect(useStore.getState().workflowDesignTarget).toBe("demo.yaml");
  });

  it("无会话时 toggleWorkflow 仅翻 workflowOpen 旗标", () => {
    useStore.setState({
      activeSessionId: null,
      sessionMorph: {},
      workflowOpen: false,
    });
    useStore.getState().toggleWorkflow();
    expect(useStore.getState().workflowOpen).toBe(true);
    expect(useStore.getState().sessionMorph).toEqual({});
  });

  it("resolveMorphPatch 落到 chat-only 时中止活动 Run", () => {
    const abortWorkflow = vi.fn(async () => ({ ok: true }));
    const s = emptySession("s1");
    s.workflow = {
      ...s.workflow,
      runOrder: ["r1"],
      runs: {
        r1: {
          runId: "r1",
          workflowName: "demo",
          status: "running",
          order: [],
          steps: {},
          startedAt: Date.now(),
        } as never,
      },
    };
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: {
        s1: { ...createDefaultMorph("s1"), modules: ["chat", "executor"], focus: "executor" },
      },
      pendingMorphPatch: createMorphPatch("s1", { modules: ["chat"], focus: "chat" }, "reduce"),
      pendingMorphCommandId: "mc-pending-1",
      abortWorkflow,
      bridge: {
        controlPlane: vi.fn(async () => ({ ok: true })),
      } as never,
    });
    useStore.getState().resolveMorphPatch(true);
    expect(useStore.getState().sessionMorph.s1.modules).toEqual(["chat"]);
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
    expect(abortWorkflow).toHaveBeenCalledWith("s1", "r1");
    expect(useStore.getState().pendingMorphPatch).toBeNull();
    expect(useStore.getState().pendingMorphCommandId).toBeNull();
    expect(useStore.getState().bridge?.controlPlane).toHaveBeenCalledWith({
      action: "ackCommand",
      commandId: "mc-pending-1",
    });
  });

  it("applyPatch 命令入队后不提前 ack，确认后才 ack", () => {
    const controlPlane = vi.fn(async () => ({ ok: true }));
    useStore.setState({
      sessions: { s1: emptySession("s1") },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: createDefaultMorph("s1") },
      pendingMorphPatch: null,
      pendingMorphCommandId: null,
      bridge: { controlPlane } as never,
    });
    useStore.getState().applyMorphCommand({
      id: "mc-patch-1",
      op: "applyPatch",
      sessionId: "s1",
      ts: Date.now(),
      patch: { modules: ["chat", "library"], focus: "library" },
    });
    expect(useStore.getState().pendingMorphPatch?.proposed.focus).toBe("library");
    expect(useStore.getState().pendingMorphCommandId).toBe("mc-patch-1");
    expect(controlPlane).not.toHaveBeenCalled();
    useStore.getState().resolveMorphPatch(false);
    expect(controlPlane).toHaveBeenCalledWith({ action: "ackCommand", commandId: "mc-patch-1" });
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
  });

  it("createSession 附模板：记忆 templateId + executor，focus=chat 且不自动 Run", async () => {
    const startArmedWorkflow = vi.fn(async () => ({ ok: true }));
    useStore.setState({
      bridge: {
        sessionCreate: async () => ({
          sessionId: "s-tpl",
          kernelSessionId: "k1",
        }),
      } as never,
      creating: false,
      sessions: {},
      sessionOrder: [],
      activeSessionId: null,
      sessionMorph: {},
      startArmedWorkflow,
    });
    await useStore.getState().createSession({
      kernel: "llm",
      cwd: "/tmp/p",
      templateId: "demo.yaml",
    });
    const morph = useStore.getState().sessionMorph["s-tpl"];
    expect(morph?.templateId).toBe("demo.yaml");
    expect(morph?.modules).toContain("executor");
    expect(morph?.focus).toBe("chat");
    expect(startArmedWorkflow).not.toHaveBeenCalled();
  });

  it("还原到 chat 时默认中止活动 Run", async () => {
    const abortWorkflow = vi.fn(async () => ({ ok: true }));
    const s = emptySession("s1");
    s.workflow = {
      ...s.workflow,
      runOrder: ["r1"],
      runs: {
        r1: {
          runId: "r1",
          workflowName: "demo",
          status: "running",
          order: [],
          steps: {},
          startedAt: Date.now(),
        } as never,
      },
    };
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: { ...createDefaultMorph("s1"), modules: ["chat", "executor"], focus: "executor" } },
      abortWorkflow,
    });
    useStore.getState().reduceSessionMorph("s1", "chat");
    expect(useStore.getState().sessionMorph.s1.modules).toEqual(["chat"]);
    expect(abortWorkflow).toHaveBeenCalledWith("s1", "r1");
  });

  it("focus=designer 时 Composer 降级；回聊入口在状态栏", async () => {
    const { Composer } = await import("../src/renderer/components/Composer");
    const { StatusBar } = await import("../src/renderer/components/StatusBar");
    const s = emptySession("s1");
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      workflowOpen: true,
      sessionMorph: {
        s1: { ...createDefaultMorph("s1"), modules: ["chat", "designer"], focus: "designer" },
      },
      permissionModes: { s1: "default" },
      kernels: [],
      gitByCwd: {},
      appVersion: "0.1.0",
    });
    render(
      <>
        <Composer session={s} />
        <StatusBar session={s} />
      </>,
    );
    expect(screen.getByTestId("composer-morph-degraded")).toBeTruthy();
    expect(screen.queryByTestId("morph-return-bar")).toBeNull();
    // 状态栏只放状态，不再承担回聊导航
    expect(screen.queryByTestId("statusbar-morph")).toBeNull();
    useStore.getState().setSessionMorphFocus("s1", "chat");
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
  });

  it("Composer 降级矩阵：executor 降级；状态栏回聊后恢复；武装仍 focus=chat 不降级", async () => {
    const { Composer } = await import("../src/renderer/components/Composer");
    const { StatusBar } = await import("../src/renderer/components/StatusBar");
    const s = emptySession("s1");
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      workflowOpen: true,
      sessionMorph: {
        s1: { ...createDefaultMorph("s1"), modules: ["chat", "executor"], focus: "executor" },
      },
      permissionModes: { s1: "default" },
      kernels: [],
      gitByCwd: {},
      appVersion: "0.1.0",
    });
    const { rerender } = render(
      <>
        <Composer session={s} />
        <StatusBar session={s} />
      </>,
    );
    expect(screen.getByTestId("composer-morph-degraded")).toBeTruthy();
    useStore.getState().setSessionMorphFocus("s1", "chat");
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
    expect(useStore.getState().sessionMorph.s1.modules).toContain("executor");

    const next = useStore.getState().sessions.s1!;
    rerender(
      <>
        <Composer session={next} />
        <StatusBar session={next} />
      </>,
    );
    expect(screen.queryByTestId("composer-morph-degraded")).toBeNull();
    expect(screen.getByTestId("morph-armed-rail")).toBeTruthy();
  });
});
