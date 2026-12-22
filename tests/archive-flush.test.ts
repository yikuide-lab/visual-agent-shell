import { describe, expect, it, vi } from "vitest";
import { emptySession, useStore } from "../src/renderer/store";
import type { DesktopBridge } from "../src/shared/bridge";

/**
 * 「重启丢会话」回归：回合/会话结束即刷盘归档。
 * 背景：此前归档只有 5 分钟定时 + 退出刷盘两个时机，而退出刷盘在
 * 「窗口先销毁」（Linux/Windows 点 X）路径上被跳过，最近几分钟对话会丢。
 */

function bridgeWithArchiveSpy(): DesktopBridge & { sessionArchive: ReturnType<typeof vi.fn> } {
  return {
    ...({} as DesktopBridge),
    sessionArchive: vi.fn(async () => ({ ok: true as const })),
    sessionRename: vi.fn(async () => ({ ok: true as const })),
    sessionArchives: vi.fn(async () => ({ archives: [] })),
    sessionCheckpoints: vi.fn(async () => ({ turns: [] })),
  } as DesktopBridge & { sessionArchive: ReturnType<typeof vi.fn> };
}

function seedSession(sessionId: string): void {
  useStore.setState({
    bridge: bridgeWithArchiveSpy(),
    connection: "ready",
    sessions: {
      [sessionId]: {
        ...emptySession(sessionId),
        // 非空对话（空对话不归档，见末尾用例）
        items: [{ kind: "user" as const, text: "hi", ts: 1 }],
      },
    },
    sessionOrder: [sessionId],
    activeSessionId: sessionId,
    appNotices: [],
  });
}

async function tick(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

describe("回合/会话结束即刷盘归档", () => {
  it("turn.completed 触发归档刷盘", async () => {
    seedSession("af1");
    useStore.getState().handleEvent("af1", { type: "turn.started" });
    useStore.getState().handleEvent("af1", { type: "turn.completed", stopReason: "end_turn" });
    await tick();
    const spy = useStore.getState().bridge!.sessionArchive as ReturnType<typeof vi.fn>;
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls[0][0].meta.sessionId).toBe("af1");
    expect(spy.mock.calls[0][0].archiveReason).toBe("auto");
  });

  it("session.closed 触发归档刷盘（内核退出也落盘）", async () => {
    seedSession("af2");
    useStore.getState().handleEvent("af2", { type: "session.closed" });
    await tick();
    const spy = useStore.getState().bridge!.sessionArchive as ReturnType<typeof vi.fn>;
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls[0][0].meta.sessionId).toBe("af2");
  });

  it("脏检查：无新事件时 flushArchives 不重复写盘", async () => {
    seedSession("af3");
    useStore.getState().handleEvent("af3", { type: "turn.completed", stopReason: "end_turn" });
    await tick();
    const spy = useStore.getState().bridge!.sessionArchive as ReturnType<typeof vi.fn>;
    const calls = spy.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    // 再次 flush：事件计数未变，应跳过
    await useStore.getState().flushArchives();
    expect(spy.mock.calls.length).toBe(calls);
  });

  it("归档标记的会话不刷盘（历史只读视图不被覆盖）", async () => {
    seedSession("af4");
    useStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        af4: { ...state.sessions["af4"], meta: { ...state.sessions["af4"].meta, archived: true } },
      },
    }));
    await useStore.getState().flushArchives();
    const spy = useStore.getState().bridge!.sessionArchive as ReturnType<typeof vi.fn>;
    expect(spy).not.toHaveBeenCalled();
  });

  it("空对话（无用户消息）不刷盘归档：直接放弃，不占历史列表", async () => {
    useStore.setState({
      bridge: bridgeWithArchiveSpy(),
      connection: "ready",
      sessions: { af5: { ...emptySession("af5") } },
      sessionOrder: ["af5"],
      activeSessionId: "af5",
      appNotices: [],
    });
    useStore.getState().handleEvent("af5", { type: "turn.completed", stopReason: "end_turn" });
    await tick();
    await useStore.getState().flushArchives();
    const spy = useStore.getState().bridge!.sessionArchive as ReturnType<typeof vi.fn>;
    expect(spy).not.toHaveBeenCalled();
  });

  it("工作流会话：无用户消息但有 Run 时 closeSession 会归档", async () => {
    const save = vi.fn(async () => ({ ok: true as const }));
    useStore.setState({
      bridge: {
        ...({} as DesktopBridge),
        sessionArchive: save,
        sessionClose: vi.fn(async () => ({ ok: true as const })),
        sessionArchives: vi.fn(async () => ({ archives: [] })),
      } as DesktopBridge,
      connection: "ready",
      sessions: {
        wf1: {
          ...emptySession("wf1"),
          meta: {
            ...emptySession("wf1").meta,
            kernel: "workflow",
            title: "工作流 · demo",
            cwd: "/tmp/demo",
          },
          workflow: {
            runs: {
              r1: {
                runId: "r1",
                workflowName: "demo",
                status: "completed",
                steps: {},
                order: [],
                shared: {},
                sharedUpdates: 0,
                startedAt: 1,
              },
            },
            runOrder: ["r1"],
            gates: [],
          },
        },
      },
      sessionOrder: ["wf1"],
      activeSessionId: "wf1",
      appNotices: [],
    });
    await useStore.getState().closeSession("wf1");
    expect(save).toHaveBeenCalled();
    expect(save.mock.calls[0][0].meta.kernel).toBe("workflow");
    expect(save.mock.calls[0][0].workflow?.runOrder).toEqual(["r1"]);
    expect(useStore.getState().sessions["wf1"]).toBeUndefined();
  });

  it("工作流会话：有 Run 时 flushArchives 会刷盘", async () => {
    useStore.setState({
      bridge: bridgeWithArchiveSpy(),
      connection: "ready",
      sessions: {
        wf2: {
          ...emptySession("wf2"),
          meta: { ...emptySession("wf2").meta, kernel: "workflow", cwd: "/tmp/x" },
          workflow: {
            runs: {
              r1: {
                runId: "r1",
                status: "running",
                steps: {},
                order: [],
                shared: {},
                sharedUpdates: 0,
                startedAt: 1,
              },
            },
            runOrder: ["r1"],
            gates: [],
          },
        },
      },
      sessionOrder: ["wf2"],
      activeSessionId: "wf2",
      appNotices: [],
    });
    await useStore.getState().flushArchives();
    const spy = useStore.getState().bridge!.sessionArchive as ReturnType<typeof vi.fn>;
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls[0][0].workflow?.runOrder).toEqual(["r1"]);
  });

  it("重命名后立刻刷盘归档（脏检查不吞掉标题变更）", async () => {
    seedSession("af-rename");
    useStore.getState().handleEvent("af-rename", { type: "turn.completed", stopReason: "end_turn" });
    await tick();
    const spy = useStore.getState().bridge!.sessionArchive as ReturnType<typeof vi.fn>;
    const callsAfterTurn = spy.mock.calls.length;
    expect(callsAfterTurn).toBeGreaterThan(0);
    // 无新事件时 flush 应跳过
    await useStore.getState().flushArchives();
    expect(spy.mock.calls.length).toBe(callsAfterTurn);

    useStore.getState().renameSession("af-rename", "持久化标题");
    await tick();
    expect(useStore.getState().sessions["af-rename"]!.meta.title).toBe("持久化标题");
    expect(useStore.getState().sessions["af-rename"]!.meta.titlePinned).toBe(true);
    expect(spy.mock.calls.length).toBeGreaterThan(callsAfterTurn);
    const last = spy.mock.calls[spy.mock.calls.length - 1][0];
    expect(last.meta.title).toBe("持久化标题");
    expect(last.meta.titlePinned).toBe(true);
  });

  it("只读归档重命名：走 sessionRename 落盘，不因 archived 跳过", async () => {
    const sessionRename = vi.fn(async () => ({ ok: true as const }));
    const sessionArchives = vi.fn(async () => ({ archives: [] }));
    useStore.setState({
      bridge: {
        ...({} as DesktopBridge),
        sessionArchive: vi.fn(async () => ({ ok: true as const })),
        sessionRename,
        sessionArchives,
      } as DesktopBridge,
      connection: "ready",
      sessions: {
        "af-arch-rename": {
          ...emptySession("af-arch-rename"),
          meta: {
            ...emptySession("af-arch-rename").meta,
            archived: true,
            title: "旧归档名",
          },
          items: [{ kind: "user" as const, text: "hi", ts: 1 }],
        },
      },
      sessionOrder: ["af-arch-rename"],
      activeSessionId: "af-arch-rename",
      appNotices: [],
      archives: [],
    });
    useStore.getState().renameSession("af-arch-rename", "归档新名");
    await tick();
    expect(useStore.getState().sessions["af-arch-rename"]!.meta.title).toBe("归档新名");
    expect(useStore.getState().sessions["af-arch-rename"]!.meta.titlePinned).toBe(true);
    expect(sessionRename).toHaveBeenCalledWith({ sessionId: "af-arch-rename", title: "归档新名" });
    // 只读视图不整包刷盘（主进程 patchArchiveTitle 负责）；但仍刷新列表
    const archiveSpy = useStore.getState().bridge!.sessionArchive as ReturnType<typeof vi.fn>;
    expect(archiveSpy).not.toHaveBeenCalled();
    expect(sessionArchives).toHaveBeenCalled();
  });

  it("closeSession 空对话：跳过归档直接移除", async () => {
    const save = vi.fn(async () => ({ ok: true as const }));
    useStore.setState({
      bridge: {
        ...({} as DesktopBridge),
        sessionArchive: save,
        sessionClose: vi.fn(async () => ({ ok: true as const })),
      } as DesktopBridge,
      connection: "ready",
      sessions: { af6: { ...emptySession("af6") } },
      sessionOrder: ["af6"],
      activeSessionId: "af6",
      appNotices: [],
    });
    await useStore.getState().closeSession("af6");
    expect(save).not.toHaveBeenCalled();
    expect(useStore.getState().sessions["af6"]).toBeUndefined();
  });
});
