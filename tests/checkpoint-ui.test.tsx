// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import {
  emptySession,
  truncateIndexAtTurn,
  useStore,
  type SessionState,
} from "../src/renderer/store";
import { ChatView } from "../src/renderer/components/ChatView";
import type { DesktopBridge } from "../src/shared/bridge";
import type { CheckpointTurnInfo } from "../src/shared/ipc";

function cp(turnNo: number, files: { path: string; kind: "snapshot" | "created" | "touched" }[]): CheckpointTurnInfo {
  return { turnNo, ts: Date.now(), files };
}

function sessionWithHistory(): SessionState {
  const s = emptySession("s1");
  return {
    ...s,
    items: [
      { kind: "user", text: "第一回合", ts: 1 },
      { kind: "assistant", text: "好的", ts: 2 },
      { kind: "user", text: "第二回合", ts: 3 },
      { kind: "assistant", text: "继续", ts: 4 },
    ],
    checkpoints: [
      cp(1, [{ path: "src/a.ts", kind: "snapshot" }]),
      cp(2, [
        { path: "src/a.ts", kind: "snapshot" },
        { path: "src/new.ts", kind: "created" },
      ]),
    ],
  };
}

function seed(session: SessionState, bridge?: Partial<DesktopBridge>): void {
  useStore.setState({
    bridge: (bridge ?? {}) as DesktopBridge,
    settings: {
      defaultKernel: "llm",
      kernels: {},
      customKernels: [],
      recentProjects: [],
      ui: { showThoughts: true, autoExpandTools: false },
      mcpServers: {},
      skills: { disabled: [], extraRoots: [] },
      plugins: { enabled: {}, sources: [] },
      awf: { baseUrl: "https://awf.seedwill.com" },
    },
    sessions: { [session.meta.sessionId]: session },
    sessionOrder: [session.meta.sessionId],
    activeSessionId: session.meta.sessionId,
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // jsdom 未实现 scrollIntoView（ChatView 自动滚底）
  window.HTMLElement.prototype.scrollIntoView = () => {};
});

describe("truncateIndexAtTurn（转写截断定位）", () => {
  it("返回第 turnNo 条 user 消息下标；不存在返回 -1", () => {
    const s = sessionWithHistory();
    expect(truncateIndexAtTurn(s.items, 1)).toBe(0);
    expect(truncateIndexAtTurn(s.items, 2)).toBe(2);
    expect(truncateIndexAtTurn(s.items, 3)).toBe(-1);
  });
});

describe("ChatView 回滚入口", () => {
  it("有检查点的 user 气泡显示回滚按钮，点击打开 diff 预览后确认回滚", async () => {
    const session = sessionWithHistory();
    const rewindBridge = vi.fn(async () => ({ ok: true as const, restored: ["a"], deleted: [], unrestorable: [] }));
    const create = vi.fn(async () => ({ sessionId: "s1-new", kernelSessionId: "k2" }));
    seed(session, {
      sessionRewind: rewindBridge,
      sessionCreate: create,
      sessionClose: async () => ({ ok: true as const }),
      sessionCheckpoints: async () => ({ turns: [] }),
      sessionArchive: async () => ({ ok: true }),
      sessionArchives: async () => ({ archives: [] }),
    });
    render(<ChatView session={useStore.getState().sessions.s1} />);
    const buttons = screen.getAllByRole("button", { name: /回滚到第/ });
    expect(buttons.length).toBe(2);

    // 点击回滚按钮 → 打开 diff 预览模态框（非直接回滚）
    fireEvent.click(screen.getByRole("button", { name: /回滚到第 1 回合发送前/ }));
    // 模态框出现：标题含「回滚预览」
    expect(await screen.findByText(/回滚预览/)).toBeTruthy();
    // 确认后才调用 IPC
    fireEvent.click(screen.getByRole("button", { name: /确认回滚/ }));
    await waitFor(() => expect(rewindBridge).toHaveBeenCalledWith({ sessionId: "s1", turnNo: 1 }));
  });

  it("无检查点时不显示回滚按钮", () => {
    const session = { ...sessionWithHistory(), checkpoints: [] };
    seed(session);
    render(<ChatView session={useStore.getState().sessions.s1} />);
    expect(screen.queryAllByRole("button", { name: /回滚到第/ })).toHaveLength(0);
  });
});

describe("rewindTo（store action）", () => {
  it("成功后截断转写并全新重启内核会话（不恢复 kernelSessionId）", async () => {
    const session = sessionWithHistory();
    const create = vi.fn(async () => ({ sessionId: "s1-new", kernelSessionId: "k-fresh" }));
    seed(session, {
      sessionRewind: async () => ({ ok: true, restored: ["src/a.ts"], deleted: ["src/new.ts"], unrestorable: [] }),
      sessionCreate: create,
      sessionClose: async () => ({ ok: true as const }),
      sessionCheckpoints: async () => ({ turns: [] }),
      sessionArchive: async () => ({ ok: true }),
      sessionArchives: async () => ({ archives: [] }),
    });
    await useStore.getState().rewindTo("s1", 1);
    const call = create.mock.calls[0]?.[0] as { resumeKernelSession?: string; kernel?: string };
    expect(call.resumeKernelSession).toBeUndefined(); // fresh：不恢复内核会话
    const next = useStore.getState().sessions["s1-new"];
    expect(next).toBeDefined();
    expect(next.items.map((i) => i.text)).toEqual([]); // 第 1 回合起全截断
  });

  // 退回的计划必须明确告知用户，不能静默消失
  it("回滚带 plansDropped 时通知用户退回了哪份计划（而非只报个数）", async () => {
    const session = sessionWithHistory();
    seed(session, {
      sessionRewind: async () => ({
        ok: true,
        restored: [],
        deleted: [],
        unrestorable: [],
        plansDropped: [{ turnNo: 3, excerpt: "先看 a.ts 的导出，再决定改哪里", chars: 42 }],
      }),
      sessionCreate: vi.fn(async () => ({ sessionId: "s1-new", kernelSessionId: "k" })),
      sessionClose: async () => ({ ok: true as const }),
      sessionCheckpoints: async () => ({ turns: [] }),
      sessionArchive: async () => ({ ok: true }),
      sessionArchives: async () => ({ archives: [] }),
    });
    await useStore.getState().rewindTo("s1", 1);
    const notices = useStore.getState().appNotices.map((n) => n.message).join("\n");
    expect(notices).toContain("已退回第 3 回合的计划");
    expect(notices).toContain("a.ts 的导出");
  });

  // 回滚后内核上下文是全新的，必须讲明，
  // 否则用户以为模型还记得之前的对话，据此给出错误的后续指令
  it("回滚后明确告知内核上下文已重置（模型不再记得之前的对话）", async () => {
    const session = sessionWithHistory();
    const createMock = vi.fn(async () => ({ sessionId: "s1-new", kernelSessionId: "k" }));
    seed(session, {
      sessionRewind: async () => ({ ok: true, restored: ["a.ts"], deleted: [], unrestorable: [] }),
      sessionCreate: createMock,
      sessionClose: async () => ({ ok: true as const }),
      sessionCheckpoints: async () => ({ turns: [] }),
      sessionArchive: async () => ({ ok: true }),
      sessionArchives: async () => ({ archives: [] }),
    });
    await useStore.getState().rewindTo("s1", 1);
    const notices = useStore.getState().appNotices.map((n) => n.message).join("\n");
    expect(notices).toContain("内核上下文已重置");
    // 根因对照：确实是 fresh 重建（不带 resumeKernelSession），所以上面的告知是必要的
    const create = createMock as unknown as { mock: { calls: Record<string, unknown>[][] } };
    expect(create.mock.calls[0]?.[0]?.resumeKernelSession).toBeUndefined();
  });

  it("无 plansDropped 时不产生多余通知", async () => {
    const session = sessionWithHistory();
    seed(session, {
      sessionRewind: async () => ({ ok: true, restored: ["a.ts"], deleted: [], unrestorable: [] }),
      sessionCreate: vi.fn(async () => ({ sessionId: "s1-new", kernelSessionId: "k" })),
      sessionClose: async () => ({ ok: true as const }),
      sessionCheckpoints: async () => ({ turns: [] }),
      sessionArchive: async () => ({ ok: true }),
      sessionArchives: async () => ({ archives: [] }),
    });
    await useStore.getState().rewindTo("s1", 1);
    const notices = useStore.getState().appNotices.map((n) => n.message).join("\n");
    expect(notices).not.toContain("已退回第");
  });

  it("失败时不截断、给出应用通知", async () => {
    const session = sessionWithHistory();
    seed(session, {
      sessionRewind: async () => ({ ok: false, error: "没有可回滚的检查点" }),
    });
    await useStore.getState().rewindTo("s1", 9);
    expect(useStore.getState().sessions.s1.items.length).toBe(4);
    expect(useStore.getState().appNotices.some((n) => n.message.includes("回滚失败"))).toBe(true);
  });

  it("回合进行中拒绝回滚", async () => {
    const session = { ...sessionWithHistory(), busy: true };
    seed(session, { sessionRewind: async () => ({ ok: true }) });
    await useStore.getState().rewindTo("s1", 1);
    expect(useStore.getState().appNotices.some((n) => n.message.includes("正在回复"))).toBe(true);
  });
});
