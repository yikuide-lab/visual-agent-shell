// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import {
  collectLiveWorkLabels,
  emptySession,
  useStore,
  type SessionState,
  type WorkflowRunView,
} from "../src/renderer/store";
import type { DesktopBridge } from "../src/shared/bridge";
import { QuitConfirmModal } from "../src/renderer/components/QuitConfirmModal";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

function liveRun(partial: Partial<WorkflowRunView> & { runId: string }): WorkflowRunView {
  return {
    runId: partial.runId,
    workflowName: partial.workflowName,
    status: partial.status ?? "running",
    steps: partial.steps ?? {},
    order: partial.order ?? [],
    shared: {},
    sharedUpdates: 0,
    startedAt: 1,
  };
}

function seed(bridge: Partial<DesktopBridge>, sessions: Record<string, SessionState> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    sessions,
    sessionOrder: Object.keys(sessions),
    activeSessionId: Object.keys(sessions)[0] ?? null,
    quitConfirm: null,
    quitConfirmBusy: false,
    appNotices: [],
  });
}

describe("collectLiveWorkLabels", () => {
  it("空闲会话不计", () => {
    const s = emptySession("idle");
    expect(collectLiveWorkLabels({ idle: s })).toEqual([]);
  });

  it("busy / turnActive 计入", () => {
    const busy = { ...emptySession("b1"), busy: true, meta: { ...emptySession("b1").meta, title: "编码" } };
    const turn = { ...emptySession("t1"), turnActive: true, meta: { ...emptySession("t1").meta, title: "回合中" } };
    expect(collectLiveWorkLabels({ b1: busy, t1: turn })).toEqual(["编码", "回合中"]);
  });

  it("进行中工作流计入；归档/关闭不计", () => {
    const live = emptySession("w1");
    live.meta.title = "WF";
    live.workflow.runs = { r1: liveRun({ runId: "r1", workflowName: "deploy", status: "running" }) };
    live.workflow.runOrder = ["r1"];
    const archived = {
      ...emptySession("a1"),
      busy: true,
      meta: { ...emptySession("a1").meta, title: "旧", archived: true },
    };
    const closed = { ...emptySession("c1"), busy: true, closed: true, meta: { ...emptySession("c1").meta, title: "关" } };
    expect(collectLiveWorkLabels({ w1: live, a1: archived, c1: closed })).toEqual(["WF · deploy"]);
  });

  it("仅待授权 / 待审批也计入（与 sessionHasLiveWork 一致）", () => {
    const perm = emptySession("p1");
    perm.meta.title = "授权中";
    perm.permissions = [
      {
        id: "req1",
        sessionId: "p1",
        title: "Bash",
        options: [{ id: "allow", label: "Allow" }],
      },
    ];
    const gate = emptySession("g1");
    gate.meta.title = "门禁中";
    gate.workflow.gates = [
      {
        id: "gate1",
        runId: "r1",
        stepId: "s1",
        question: "继续？",
        options: ["yes", "no"],
      },
    ];
    expect(collectLiveWorkLabels({ p1: perm, g1: gate })).toEqual(["授权中 · 待授权", "门禁中 · 待审批"]);
  });
});

describe("handleAppQuitRequest / 确认闭环", () => {
  beforeEach(() => {
    useStore.setState({ quitConfirm: null, quitConfirmBusy: false });
  });
  afterEach(() => cleanup());

  it("无进行中任务：flush 后 appQuitDecision(proceed=true)", async () => {
    const appQuitDecision = vi.fn(async () => ({ ok: true as const }));
    const sessionArchive = vi.fn(async () => ({ ok: true as const }));
    const idle = {
      ...emptySession("q1"),
      items: [{ kind: "user" as const, text: "hi", ts: 1 }],
    };
    seed({ appQuitDecision, sessionArchive }, { q1: idle });

    await act(async () => {
      await useStore.getState().handleAppQuitRequest();
    });

    expect(useStore.getState().quitConfirm).toBeNull();
    expect(appQuitDecision).toHaveBeenCalledWith({ proceed: true });
    expect(sessionArchive).toHaveBeenCalled();
  });

  it("收到 quit-request 时 flushArchives 挂起仍必应答 proceed=true", async () => {
    vi.useFakeTimers();
    try {
      const appQuitDecision = vi.fn(async () => ({ ok: true as const }));
      const sessionArchive = vi.fn(() => new Promise<{ ok: true }>(() => {})); // never resolves
      const idle = {
        ...emptySession("q-hang"),
        items: [{ kind: "user" as const, text: "hi", ts: 1 }],
      };
      seed({ appQuitDecision, sessionArchive }, { "q-hang": idle });

      const done = useStore.getState().handleAppQuitRequest();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
        await done;
      });
      expect(appQuitDecision).toHaveBeenCalledWith({ proceed: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("bootstrap 订阅 onAppFlushSessions：刷盘后必 appFlushDone（主进程关窗依赖）", async () => {
    let flushHandler: (() => void) | undefined;
    const appFlushDone = vi.fn(async () => ({ ok: true as const }));
    const sessionArchive = vi.fn(async () => ({ ok: true as const }));
    const bridge = {
      ...({} as DesktopBridge),
      appInfo: async () => ({ version: "0.0.0-test", platform: "linux", homeDir: "/tmp" }),
      settingsGet: async () => DEFAULT_SETTINGS_FOR_TEST,
      kernelList: async () => [],
      sessionList: async () => ({ sessions: [] }),
      sessionArchives: async () => ({ archives: [] }),
      sessionArchive,
      appFlushDone,
      onAgentEvent: () => () => {},
      onAppFlushSessions: (handler: () => void) => {
        flushHandler = handler;
        return () => {};
      },
      onAppQuitRequest: () => () => {},
    } as unknown as DesktopBridge;

    await act(async () => {
      await useStore.getState().bootstrap(bridge);
    });
    expect(flushHandler).toBeTypeOf("function");

    useStore.setState({
      sessions: {
        f1: {
          ...emptySession("f1"),
          items: [{ kind: "user" as const, text: "hi", ts: 1 }],
        },
      },
      sessionOrder: ["f1"],
    });

    await act(async () => {
      flushHandler!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(appFlushDone).toHaveBeenCalled();
  });

  it("有 busy 会话：弹出确认，不立即 decision", async () => {
    const appQuitDecision = vi.fn(async () => ({ ok: true as const }));
    const busy = { ...emptySession("q2"), busy: true, meta: { ...emptySession("q2").meta, title: "忙" } };
    seed({ appQuitDecision }, { q2: busy });

    await act(async () => {
      await useStore.getState().handleAppQuitRequest();
    });

    expect(useStore.getState().quitConfirm).toEqual({ labels: ["忙"] });
    expect(appQuitDecision).not.toHaveBeenCalled();
  });

  it("仅待授权会话：弹出确认，不立即 decision", async () => {
    const appQuitDecision = vi.fn(async () => ({ ok: true as const }));
    const waiting = {
      ...emptySession("q-perm"),
      meta: { ...emptySession("q-perm").meta, title: "等授权" },
      permissions: [
        {
          id: "req1",
          sessionId: "q-perm",
          title: "Bash",
          options: [{ id: "allow", label: "Allow" }],
        },
      ],
    };
    seed({ appQuitDecision }, { "q-perm": waiting });

    await act(async () => {
      await useStore.getState().handleAppQuitRequest();
    });

    expect(useStore.getState().quitConfirm).toEqual({ labels: ["等授权 · 待授权"] });
    expect(appQuitDecision).not.toHaveBeenCalled();
  });

  it("取消退出：proceed=false 并清空确认态", async () => {
    const appQuitDecision = vi.fn(async () => ({ ok: true as const }));
    seed({ appQuitDecision });
    useStore.setState({ quitConfirm: { labels: ["x"] }, quitConfirmBusy: false });

    act(() => {
      useStore.getState().cancelQuitConfirm();
    });

    expect(useStore.getState().quitConfirm).toBeNull();
    expect(appQuitDecision).toHaveBeenCalledWith({ proceed: false });
  });

  it("终止并退出：取消任务 + flush + proceed=true", async () => {
    const appQuitDecision = vi.fn(async () => ({ ok: true as const }));
    const sessionCancel = vi.fn(async () => ({ ok: true as const }));
    const sessionArchive = vi.fn(async () => ({ ok: true as const }));
    const sessionWorkflowAbort = vi.fn(async () => ({ ok: true as const }));
    const busy = {
      ...emptySession("q3"),
      busy: true,
      items: [{ kind: "user" as const, text: "hi", ts: 1 }],
      meta: { ...emptySession("q3").meta, title: "忙" },
      workflow: {
        ...emptySession("q3").workflow,
        runs: { r1: liveRun({ runId: "r1", workflowName: "pipe", status: "running" }) },
        runOrder: ["r1"],
      },
    };
    seed({ appQuitDecision, sessionCancel, sessionArchive, sessionWorkflowAbort }, { q3: busy });
    useStore.setState({ quitConfirm: { labels: ["忙"] }, quitConfirmBusy: false });

    await act(async () => {
      await useStore.getState().confirmQuitAndExit();
    });

    expect(sessionCancel).toHaveBeenCalledWith("q3");
    expect(sessionWorkflowAbort).toHaveBeenCalledWith({ sessionId: "q3", runId: "r1" });
    expect(sessionArchive).toHaveBeenCalled();
    expect(appQuitDecision).toHaveBeenCalledWith({ proceed: true });
    expect(useStore.getState().quitConfirm).toBeNull();
    expect(useStore.getState().quitConfirmBusy).toBe(false);
  });

  it("确认弹窗：取消按钮应答 proceed=false", async () => {
    const appQuitDecision = vi.fn(async () => ({ ok: true as const }));
    seed({ appQuitDecision });
    useStore.setState({
      quitConfirm: { labels: ["会话 A"] },
      quitConfirmBusy: false,
      sessions: {
        s1: { ...emptySession("s1"), busy: true, meta: { ...emptySession("s1").meta, title: "会话 A" } },
      },
      sessionOrder: ["s1"],
    });

    render(<QuitConfirmModal />);
    expect(screen.getByTestId("quit-confirm-modal")).toBeTruthy();
    expect(screen.getByTestId("quit-confirm-labels").textContent).toContain("会话 A");

    await act(async () => {
      fireEvent.click(screen.getByTestId("quit-confirm-cancel"));
    });
    expect(appQuitDecision).toHaveBeenCalledWith({ proceed: false });
    expect(screen.queryByTestId("quit-confirm-modal")).toBeNull();
  });

  it("确认弹窗：终止并退出应答 proceed=true", async () => {
    const appQuitDecision = vi.fn(async () => ({ ok: true as const }));
    const sessionCancel = vi.fn(async () => ({ ok: true as const }));
    seed({ appQuitDecision, sessionCancel });
    useStore.setState({
      quitConfirm: { labels: ["会话 A"] },
      quitConfirmBusy: false,
      sessions: {
        s1: { ...emptySession("s1"), busy: true, meta: { ...emptySession("s1").meta, title: "会话 A" } },
      },
      sessionOrder: ["s1"],
    });

    render(<QuitConfirmModal />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("quit-confirm-proceed"));
    });
    expect(appQuitDecision).toHaveBeenCalledWith({ proceed: true });
    expect(sessionCancel).toHaveBeenCalledWith("s1");
  });
});
