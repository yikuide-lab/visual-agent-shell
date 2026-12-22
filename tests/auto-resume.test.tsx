// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { waitFor } from "@testing-library/react";
import {
  useStore,
  emptySession,
  rehydrateFromList,
} from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ArchivedSession } from "../src/shared/ipc";
import type { SessionListItem } from "../src/shared/ipc";

/**
 * 打开未归档会话自动恢复内核连接：
 * - 归档带 archiveReason（auto=定时/退出自动存档；manual=用户主动归档，缺省 auto）
 * - openArchive 对 auto 且内核可用 → 自动 restartSession（resume 链路）
 * - 失败熔断（本轮运行不重试）；内核不可用 → 通知 + 只读
 * - restartSession：返回成败、迁移权限模式/终端、关旧会话防泄漏
 */

function archive(id: string, over: Partial<ArchivedSession> = {}): ArchivedSession {
  return {
    version: 1,
    meta: {
      sessionId: id,
      kernel: "opencode",
      cwd: "/tmp/proj",
      title: "opencode · proj",
      createdAt: 1,
      lastActiveAt: 1,
      running: false,
      kernelSessionId: "oc-99",
    },
    items: [{ kind: "user", text: "旧消息", ts: 1 }],
    tools: {},
    toolOrder: [],
    plan: [],
    models: [],
    modes: [],
    archivedAt: 2,
    ...over,
  };
}

function seed(bridge: Partial<DesktopBridge>, kernels: { kernel: string; available: boolean }[] = []): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    kernels: kernels as never,
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    creating: false,
    appNotices: [],
    noticeLog: [],
    settingsOpen: false,
    marketOpen: false,
    windowMaximized: false,
    capsApplied: {},
    permissionModes: {},
    terminals: {},
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("openArchive 自动恢复", () => {
  it("auto 归档 + 内核可用 → 打开即恢复：sessionCreate 带 resumeKernelSession，迁移转写并删旧归档", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-new", kernelSessionId: "oc-99" }));
    const del = vi.fn(async () => ({ ok: true as const }));
    const save = vi.fn(async () => ({ ok: true as const }));
    seed(
      {
        sessionArchiveLoad: vi.fn(async () => ({ archive: archive("arch-auto") })),
        sessionCreate: create,
        sessionArchive: save,
        sessionArchiveDelete: del,
        sessionArchives: vi.fn(async () => ({ archives: [] })),
      },
      [{ kernel: "opencode", available: true }],
    );
    await useStore.getState().openArchive("arch-auto");
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ kernel: "opencode", cwd: "/tmp/proj", resumeKernelSession: "oc-99" }),
    );
    await waitFor(() => {
      const live = useStore.getState().sessions["s-new"];
      expect(live?.items[0]?.text).toBe("旧消息");
      expect(live?.meta.archived).toBeUndefined();
      expect(useStore.getState().activeSessionId).toBe("s-new");
    });
    await waitFor(() => expect(save).toHaveBeenCalled());
    await waitFor(() => expect(del).toHaveBeenCalledWith("arch-auto"));
  });

  it("工作流归档即使 archiveReason=auto 也保持只读（防删档丢历史）", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-wf-new", kernelSessionId: "wf-ks" }));
    const del = vi.fn(async () => ({ ok: true as const }));
    const wfArchive = archive("arch-wf", {
      meta: {
        sessionId: "arch-wf",
        kernel: "workflow",
        cwd: "/tmp/proj",
        title: "工作流 · proj",
        createdAt: 1,
        lastActiveAt: 1,
        running: false,
        kernelSessionId: "wf-ks",
      },
      items: [{ kind: "user", text: "分析茅台收益率", ts: 10 }],
      workflow: {
        runs: {
          r1: {
            runId: "r1",
            workflowName: "financial-question-analysis",
            status: "completed",
            steps: {
              intake: { stepId: "intake", stepType: "llm", status: "succeeded", deps: [] },
            },
            order: ["intake"],
            shared: {},
            sharedUpdates: 0,
            startedAt: 11,
            params: { prompt: "分析茅台收益率", problem: "分析茅台收益率" },
          },
        },
        runOrder: ["r1"],
        gates: [],
      },
    });
    seed(
      {
        sessionArchiveLoad: vi.fn(async () => ({ archive: wfArchive })),
        sessionCreate: create,
        sessionArchiveDelete: del,
      },
      [{ kernel: "workflow", available: true }],
    );
    await useStore.getState().openArchive("arch-wf");
    await new Promise((r) => setTimeout(r, 20));
    expect(create).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    const opened = useStore.getState().sessions["arch-wf"];
    expect(opened?.meta.archived).toBe(true);
    expect(opened?.closed).toBe(true);
    expect(opened?.workflow.runOrder).toEqual(["r1"]);
    expect(opened?.workflow.runs.r1?.steps.intake?.stepType).toBe("llm");
  });

  it("manual 归档 → 保持只读，不自动恢复", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-x" }));
    seed(
      {
        sessionArchiveLoad: vi.fn(async () => ({ archive: archive("arch-manual", { archiveReason: "manual" }) })),
        sessionCreate: create,
      },
      [{ kernel: "opencode", available: true }],
    );
    await useStore.getState().openArchive("arch-manual");
    const opened = useStore.getState().sessions["arch-manual"];
    expect(opened?.meta.archived).toBe(true);
    expect(opened?.closed).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(create).not.toHaveBeenCalled();
  });

  it("老归档缺省按 auto；内核不可用 → 通知 + 只读，不创建", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-x" }));
    seed(
      {
        sessionArchiveLoad: vi.fn(async () => ({ archive: archive("arch-nok") })),
        sessionCreate: create,
      },
      [{ kernel: "opencode", available: false }],
    );
    await useStore.getState().openArchive("arch-nok");
    expect(useStore.getState().sessions["arch-nok"]?.closed).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(create).not.toHaveBeenCalled();
    expect(
      useStore.getState().appNotices.some((n) => n.message.includes("不可用")),
    ).toBe(true);
  });

  it("自动恢复失败 → 熔断：保留只读 + 失败通知，再次打开不再自动重试", async () => {
    const create = vi.fn(async () => {
      throw new Error("boom");
    });
    seed(
      {
        sessionArchiveLoad: vi.fn(async () => ({ archive: archive("arch-fuse") })),
        sessionCreate: create,
      },
      [{ kernel: "opencode", available: true }],
    );
    await useStore.getState().openArchive("arch-fuse");
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(useStore.getState().appNotices.some((n) => n.message.includes("自动恢复失败"))).toBe(true),
    );
    // 只读态保留
    expect(useStore.getState().sessions["arch-fuse"]?.closed).toBe(true);
    // 再次打开：熔断，不再自动恢复
    await useStore.getState().openArchive("arch-fuse");
    await new Promise((r) => setTimeout(r, 20));
    expect(create).toHaveBeenCalledTimes(1);
    // 手动恢复不受熔断影响
    const ok = await useStore.getState().restartSession("arch-fuse");
    expect(ok).toBe(false);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("creating 冲突：跳过本次但不熔断（下次打开可再试）", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-x" }));
    seed(
      {
        sessionArchiveLoad: vi.fn(async () => ({ archive: archive("arch-busy") })),
        sessionCreate: create,
      },
      [{ kernel: "opencode", available: true }],
    );
    useStore.setState({ creating: true });
    await useStore.getState().openArchive("arch-busy");
    await new Promise((r) => setTimeout(r, 20));
    expect(create).not.toHaveBeenCalled();
    // busy 解除后再开 → 恢复正常自动恢复
    useStore.setState({ creating: false });
    await useStore.getState().openArchive("arch-busy");
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });
});

function liveSession(id: string) {
  const s = emptySession(id);
  s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/proj", title: "会话", kernelSessionId: "ks-1" };
  // 非空对话（空对话关闭/刷盘不归档）
  s.items = [{ kind: "user", text: "hi", ts: 1 }];
  return s;
}

describe("restartSession 状态迁移与防泄漏", () => {
  it("成功返回 true；关闭旧的主进程会话；迁移权限模式与终端并重申", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-new" }));
    const close = vi.fn(async () => ({ ok: true as const }));
    const setPerm = vi.fn(async () => ({ ok: true }));
    const shellKill = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionCreate: create, sessionClose: close, sessionPermissionMode: setPerm, shellKill });
    useStore.setState({
      sessions: { "s-old": liveSession("s-old") },
      sessionOrder: ["s-old"],
      activeSessionId: "s-old",
      permissionModes: { "s-old": "readonly" },
      terminals: { "s-old": { lines: [], cwd: "/tmp/proj", running: false } as never },
    });
    const ok = await useStore.getState().restartSession("s-old");
    expect(ok).toBe(true);
    // 旧会话在主进程侧被关闭（防内核进程泄漏）
    expect(close).toHaveBeenCalledWith("s-old");
    expect(shellKill).toHaveBeenCalledWith("s-old");
    // 权限模式迁移 + 重申（readonly 写闸随新 id 重建）
    expect(useStore.getState().permissionModes["s-new"]).toBe("readonly");
    expect(useStore.getState().permissionModes["s-old"]).toBeUndefined();
    await waitFor(() => expect(setPerm).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s-new", mode: "readonly" })));
    // 终端跟随迁移
    expect(useStore.getState().terminals["s-new"]).toBeDefined();
    expect(useStore.getState().terminals["s-old"]).toBeUndefined();
  });

  it("重启迁移 workflow Run（避免历史会话只剩提问）", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-new" }));
    seed({
      sessionCreate: create,
      sessionClose: vi.fn(async () => ({ ok: true as const })),
      shellKill: vi.fn(async () => ({ ok: true as const })),
    });
    const old = liveSession("s-old");
    old.meta.kernel = "workflow";
    old.workflow = {
      runs: {
        r1: {
          runId: "r1",
          status: "completed",
          steps: { a: { stepId: "a", stepType: "llm", status: "succeeded" } },
          order: ["a"],
          shared: {},
          sharedUpdates: 0,
          startedAt: 42,
        },
      },
      runOrder: ["r1"],
      gates: [],
    };
    useStore.setState({
      sessions: { "s-old": old },
      sessionOrder: ["s-old"],
      activeSessionId: "s-old",
      workflowStepFocus: { sessionId: "s-old", runId: "r1", stepId: "a" },
      kernels: [{ kernel: "workflow", available: true }] as never,
    });
    expect(await useStore.getState().restartSession("s-old")).toBe(true);
    const live = useStore.getState().sessions["s-new"];
    expect(live?.workflow.runOrder).toEqual(["r1"]);
    expect(live?.workflow.runs.r1?.order).toEqual(["a"]);
    expect(useStore.getState().workflowStepFocus).toEqual({
      sessionId: "s-new",
      runId: "r1",
      stepId: "a",
    });
  });

  it("从归档 resume：先刷盘新会话再删旧档", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-new", kernelSessionId: "ks-2" }));
    const save = vi.fn(async () => ({ ok: true as const }));
    const del = vi.fn(async () => ({ ok: true as const }));
    seed({
      sessionCreate: create,
      sessionArchive: save,
      sessionArchiveDelete: del,
      sessionArchives: vi.fn(async () => ({ archives: [] })),
    });
    const old = liveSession("arch-1");
    old.meta.archived = true;
    old.meta.kernelSessionId = "ks-1";
    old.items = [{ kind: "user", text: "keep-me", ts: 1 }];
    useStore.setState({
      sessions: { "arch-1": old },
      sessionOrder: ["arch-1"],
      activeSessionId: "arch-1",
      kernels: [{ kernel: "llm", available: true }] as never,
    });
    expect(await useStore.getState().restartSession("arch-1")).toBe(true);
    expect(save).toHaveBeenCalled();
    expect(save.mock.calls[0][0].meta.sessionId).toBe("s-new");
    expect(save.mock.calls[0][0].items[0].text).toBe("keep-me");
    expect(del).toHaveBeenCalledWith("arch-1");
    // 删档在刷盘之后
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(del.mock.invocationCallOrder[0]);
  });

  it("失败返回 false：状态原样，不关旧会话", async () => {
    const create = vi.fn(async () => {
      throw new Error("spawn fail");
    });
    const close = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionCreate: create, sessionClose: close });
    useStore.setState({
      sessions: { "s-old": liveSession("s-old") },
      sessionOrder: ["s-old"],
      activeSessionId: "s-old",
    });
    const ok = await useStore.getState().restartSession("s-old");
    expect(ok).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(useStore.getState().sessions["s-old"]).toBeDefined();
    expect(useStore.getState().activeSessionId).toBe("s-old");
  });
});

describe("archiveReason 写入（flush=auto / close=manual）", () => {
  it("flushArchives 归档带 archiveReason:auto", async () => {
    const save = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionArchive: save });
    useStore.setState({
      sessions: { "s-a": liveSession("s-a") },
      sessionOrder: ["s-a"],
      activeSessionId: "s-a",
    });
    await useStore.getState().flushArchives();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ archiveReason: "auto" }));
  });

  it("flushArchives 把非 default 权限模式写入归档", async () => {
    const save = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionArchive: save });
    useStore.setState({
      sessions: { "s-a": liveSession("s-a") },
      sessionOrder: ["s-a"],
      activeSessionId: "s-a",
      permissionModes: { "s-a": "readonly" },
    });
    await useStore.getState().flushArchives();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: "readonly" }));
  });

  it("closeSession 归档带 archiveReason:manual", async () => {
    const save = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionArchive: save, sessionClose: vi.fn(async () => ({ ok: true as const })) });
    useStore.setState({
      sessions: { "s-a": liveSession("s-a") },
      sessionOrder: ["s-a"],
      activeSessionId: "s-a",
    });
    await useStore.getState().closeSession("s-a");
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ archiveReason: "manual" }));
  });
});

describe("rehydrateFromList：closed 跟随 meta.running", () => {
  function item(id: string, running: boolean, events: never[] = []): SessionListItem {
    return {
      sessionId: id,
      kernel: "llm",
      cwd: "/tmp/proj",
      title: "会话",
      createdAt: 1,
      lastActiveAt: 2,
      running,
      events,
    } as SessionListItem;
  }

  it("running=false → closed=true（死内核如实呈断连）；running=true → closed=false", () => {
    const r = rehydrateFromList({}, [], null, [item("a", false), item("b", true)]);
    expect(r.sessions["a"].closed).toBe(true);
    expect(r.sessions["b"].closed).toBe(false);
  });
});