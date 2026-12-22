// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useStore, type SessionState } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { Composer } from "../src/renderer/components/Composer";
import { ComposerSeatPopup } from "../src/renderer/components/composer/ComposerSeatPopup";
import { CommandPalette } from "../src/renderer/components/CommandPalette";

function makeSession(overrides: Partial<SessionState> = {}): SessionState {
  return {
    meta: {
      sessionId: "s-p3",
      kernel: "llm",
      cwd: "/tmp/demo",
      title: "Demo",
      createdAt: 1,
      lastActiveAt: 1,
      running: true,
    },
    items: [],
    tools: {},
    toolOrder: [],
    plan: [],
    models: [],
    modes: [],
    busy: false,
    turnActive: false,
    permissions: [],
    autoAllowed: [],
    notices: [],
    closed: false,
    workflow: { runs: {}, runOrder: [], gates: [] },
    checkpoints: [],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  try {
    localStorage.removeItem("vas.paletteRecent");
  } catch {
    /* ignore */
  }
});

describe("Composer 精简工具条与发送实心态", () => {
  it("移除重复快捷键提示，有输入时发送按钮亮出 btn-cta-solid", () => {
    const s = makeSession();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      sessions: { [s.meta.sessionId]: s },
      sessionOrder: [s.meta.sessionId],
      activeSessionId: s.meta.sessionId,
      permissionModes: { [s.meta.sessionId]: "default" },
      kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true }],
      gitByCwd: {},
    });

    const { container } = render(<Composer session={s} />);
    expect(container.querySelector(".composer-kbd-hint")).toBeNull();
    const sendBtn = screen.getByTestId("composer-send");
    expect(sendBtn.className).not.toContain("btn-cta-solid");

    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "hello world" } });
    expect(screen.getByTestId("composer-send").className).toContain("btn-cta-solid");
  });
});

describe("内核单层列表与重启确认", () => {
  it("选择不同内核时不立即重启，点击确认按钮后才调用 restartSession", () => {
    const s = makeSession();
    const restartSession = vi.fn(async () => true);
    const setSeatDraftKernel = vi.fn();
    const kernels = [
      { kernel: "llm" as const, label: "直连模型", protocol: "builtin" as const, available: true },
      { kernel: "pi" as const, label: "pi", protocol: "pi-rpc" as const, available: true },
    ];
    useStore.setState({ settings: { ...DEFAULT_SETTINGS_FOR_TEST }, kernels });

    const { rerender } = render(
      <ComposerSeatPopup
        session={s}
        sessionId={s.meta.sessionId}
        kernels={kernels}
        settings={DEFAULT_SETTINGS_FOR_TEST}
        creating={false}
        armed={false}
        seatTab="chat"
        setSeatTab={() => {}}
        seatDraftKernel="llm"
        setSeatDraftKernel={setSeatDraftKernel}
        selectedWorkflow={null}
        setSelectedWorkflow={() => {}}
        selectedWorkflowScope="project"
        setSelectedWorkflowScope={() => {}}
        workflowEntries={[]}
        workflowParams=""
        setWorkflowParams={() => {}}
        text=""
        setText={() => {}}
        docSlots={[]}
        wfFiles={[]}
        setWfFiles={() => {}}
        seatBrowse={false}
        setSeatBrowse={() => {}}
        browseDir=""
        browseEntries={null}
        loadBrowse={async () => {}}
        attachWorkflowFile={async () => {}}
        designRunning={false}
        setDesignRunning={() => {}}
        designAndRunWorkflow={async () => ({ ok: true })}
        restartSession={restartSession}
        setModel={async () => {}}
        closePopup={() => {}}
      />,
    );

    fireEvent.click(screen.getByTestId("composer-seat-kernel-pi"));
    expect(setSeatDraftKernel).toHaveBeenCalledWith("pi");
    expect(restartSession).not.toHaveBeenCalled();

    rerender(
      <ComposerSeatPopup
        session={s}
        sessionId={s.meta.sessionId}
        kernels={kernels}
        settings={DEFAULT_SETTINGS_FOR_TEST}
        creating={false}
        armed={false}
        seatTab="chat"
        setSeatTab={() => {}}
        seatDraftKernel="pi"
        setSeatDraftKernel={setSeatDraftKernel}
        selectedWorkflow={null}
        setSelectedWorkflow={() => {}}
        selectedWorkflowScope="project"
        setSelectedWorkflowScope={() => {}}
        workflowEntries={[]}
        workflowParams=""
        setWorkflowParams={() => {}}
        text=""
        setText={() => {}}
        docSlots={[]}
        wfFiles={[]}
        setWfFiles={() => {}}
        seatBrowse={false}
        setSeatBrowse={() => {}}
        browseDir=""
        browseEntries={null}
        loadBrowse={async () => {}}
        attachWorkflowFile={async () => {}}
        designRunning={false}
        setDesignRunning={() => {}}
        designAndRunWorkflow={async () => ({ ok: true })}
        restartSession={restartSession}
        setModel={async () => {}}
        closePopup={() => {}}
      />,
    );

    expect(screen.getByTestId("composer-seat-restart-confirm")).toBeTruthy();
    fireEvent.click(screen.getByTestId("composer-seat-apply-kernel"));
    expect(restartSession).toHaveBeenCalledWith("s-p3", { kernel: "pi" });
  });
});

describe("命令面板去防御腔与最近使用分组", () => {
  it("正面描述内核中心，执行后下次展示最近使用分组", () => {
    const toggleSettings = vi.fn();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "zh-CN" } },
      sessions: {},
      sessionOrder: [],
      kernels: [],
      toggleSettings,
    });

    const { unmount } = render(<CommandPalette onClose={() => {}} onOpenHelp={() => {}} />);
    expect(screen.queryByText(/非工作流项目库/)).toBeNull();
    expect(screen.getByText("统一管理已安装内核与默认设置")).toBeTruthy();

    fireEvent.click(screen.getByText("打开设置"));
    expect(toggleSettings).toHaveBeenCalledTimes(1);
    unmount();

    render(<CommandPalette onClose={() => {}} onOpenHelp={() => {}} />);
    expect(screen.getByText("最近使用")).toBeTruthy();
  });
});
