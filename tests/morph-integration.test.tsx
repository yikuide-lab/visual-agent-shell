// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MorphPatchModal } from "../src/renderer/components/MorphPatchModal";
import { useStore, emptySession } from "../src/renderer/store";
import {
  createDefaultMorph,
  deriveMainColumnView,
} from "../src/shared/shell-morph";

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("morph integration（store + UI）", () => {
  it("折叠 → 召唤武装 designer → Composer 降级 → 回聊仍 armed → library 主列 → reduce", async () => {
    const { Composer } = await import("../src/renderer/components/Composer");
    const s = emptySession("s1");
    useStore.setState({
      sessions: { s1: s },
      sessionOrder: ["s1"],
      activeSessionId: "s1",
      sessionMorph: { s1: createDefaultMorph("s1") },
      workflowOpen: false,
      dashboardOpen: false,
      workflowDesignerOpen: false,
      permissionModes: { s1: "default" },
      kernels: [],
      gitByCwd: {},
    });

    const { StatusBar } = await import("../src/renderer/components/StatusBar");
    // Composer 内嵌 MorphToolbar；回聊入口在 StatusBar
    const { rerender } = render(
      <>
        <Composer session={s} />
        <StatusBar session={s} />
      </>,
    );

    // 1) 纯 chat 折叠
    expect(screen.getByTestId("morph-summon")).toBeTruthy();
    expect(screen.queryByTestId("composer-morph-degraded")).toBeNull();
    expect(screen.queryByTestId("morph-armed-rail")).toBeNull();

    // 2) 召唤武装 designer
    fireEvent.click(screen.getByTestId("morph-summon"));
    fireEvent.click(screen.getByTestId("morph-arm-designer"));
    expect(useStore.getState().sessionMorph.s1.focus).toBe("designer");
    expect(useStore.getState().sessionMorph.s1.modules).toContain("designer");

    const sDesigner = useStore.getState().sessions.s1!;
    rerender(
      <>
        <Composer session={sDesigner} />
        <StatusBar session={sDesigner} />
      </>,
    );
    expect(screen.getByTestId("composer-morph-degraded")).toBeTruthy();

    // 3) 回聊：focus=chat，modules 仍含 designer（回聊导航不再放在 StatusBar）
    expect(screen.queryByTestId("morph-return-chat")).toBeNull();
    useStore.getState().setSessionMorphFocus("s1", "chat");
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
    expect(useStore.getState().sessionMorph.s1.modules).toContain("designer");

    const sChat = useStore.getState().sessions.s1!;
    rerender(
      <>
        <Composer session={sChat} />
        <StatusBar session={sChat} />
      </>,
    );
    expect(screen.queryByTestId("composer-morph-degraded")).toBeNull();
    expect(screen.getByTestId("morph-armed-rail")).toBeTruthy();

    // 4) arm library → 主列 workflow
    await useStore.getState().armSessionModule("s1", "library");
    const morphH = useStore.getState().sessionMorph.s1;
    expect(morphH.focus).toBe("library");
    expect(useStore.getState().workflowOpen).toBe(true);
    expect(
      deriveMainColumnView({
        hasActiveSession: true,
        morph: morphH,
        dashboardOpen: false,
        workflowOpen: useStore.getState().workflowOpen,
      }),
    ).toBe("workflow");

    // 5) reduce → 纯 chat
    useStore.getState().reduceSessionMorph("s1", "chat");
    expect(useStore.getState().sessionMorph.s1.modules).toEqual(["chat"]);
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
    expect(useStore.getState().workflowOpen).toBe(false);
    expect(
      deriveMainColumnView({
        hasActiveSession: true,
        morph: useStore.getState().sessionMorph.s1,
        dashboardOpen: false,
        workflowOpen: false,
      }),
    ).toBe("chat");
  });

  it("CP applyPatch 命令 → Modal 确认 → ack + 形态生效", () => {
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
      id: "integ-patch-1",
      op: "applyPatch",
      sessionId: "s1",
      ts: Date.now(),
      patch: { modules: ["chat", "community"], focus: "community" },
    });
    expect(useStore.getState().pendingMorphPatch?.proposed.focus).toBe("community");
    expect(useStore.getState().sessionMorph.s1.focus).toBe("chat");
    expect(controlPlane).not.toHaveBeenCalled();

    render(<MorphPatchModal />);
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(useStore.getState().sessionMorph.s1.focus).toBe("community");
    expect(useStore.getState().sessionMorph.s1.modules).toContain("community");
    expect(controlPlane).toHaveBeenCalledWith({
      action: "ackCommand",
      commandId: "integ-patch-1",
    });
    expect(useStore.getState().pendingMorphPatch).toBeNull();
  });
});
