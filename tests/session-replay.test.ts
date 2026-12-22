// @vitest-environment node
import { describe, expect, it } from "vitest";
import path from "node:path";
import type { AgentEvent } from "../src/shared/protocol";
import type { SessionListItem } from "../src/shared/ipc";
import { SessionManager, slimForReplay } from "../src/main/session-manager";
import { rehydrateFromList, emptySession } from "../src/renderer/store";

const ROOT = path.resolve(import.meta.dirname, "..");
const MOCK_CLAUDE = path.join(ROOT, "resources", "mock-claude-agent.mjs");

function listEvent(overrides: Partial<SessionListItem> & { sessionId: string }): SessionListItem {
  return {
    kernel: "llm",
    cwd: "/tmp/proj",
    title: "mock · proj",
    createdAt: 1,
    lastActiveAt: 2,
    running: true,
    ...overrides,
  };
}

describe("slimForReplay", () => {
  it("剥离 tool.started / tool.updated 的 raw 入出参", () => {
    const started = slimForReplay({
      type: "tool.started",
      tool: {
        id: "t1",
        title: "ls",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "ls" },
        rawOutput: "big",
        startedAt: 1,
        updatedAt: 1,
      },
    });
    expect(started.type).toBe("tool.started");
    if (started.type === "tool.started") {
      expect(started.tool.rawInput).toBeUndefined();
      expect(started.tool.rawOutput).toBeUndefined();
      expect(started.tool.title).toBe("ls");
    }

    const updated = slimForReplay({
      type: "tool.updated",
      toolCallId: "t1",
      patch: { status: "completed", rawOutput: "ok" },
    });
    expect(updated.type).toBe("tool.updated");
    if (updated.type === "tool.updated") {
      expect(updated.patch.status).toBe("completed");
      expect(updated.patch.rawOutput).toBeUndefined();
    }
  });

  it("剥离 permission.requested.raw，保留请求主体", () => {
    const e = slimForReplay({
      type: "permission.requested",
      request: {
        id: "p1",
        sessionId: "s",
        title: "允许？",
        options: [],
        raw: { secret: true },
      },
    });
    expect(e.type).toBe("permission.requested");
    if (e.type === "permission.requested") {
      expect(e.request.raw).toBeUndefined();
      expect(e.request.title).toBe("允许？");
    }
  });
});

describe("SessionManager.list 回放缓冲", () => {
  it("create 后 list 带 events（无实时推送依赖）", async () => {
    const manager = new SessionManager(() => {});
    // 直接注入假 entry，避免真的拉起内核
    const events: AgentEvent[] = [
      { type: "session.started", sessionId: "s1", kernel: "llm", cwd: "/tmp" },
      { type: "user.message", text: "hi" },
      { type: "turn.started" },
      { type: "assistant.done", text: "hello" },
      { type: "turn.completed", stopReason: "end_turn" },
    ];
    (manager as unknown as { sessions: Map<string, unknown> }).sessions.set("s1", {
      meta: {
        sessionId: "s1",
        kernel: "llm",
        cwd: "/tmp",
        title: "t",
        createdAt: 1,
        lastActiveAt: 2,
        running: true,
      },
      adapter: { dispose: async () => {} },
      unsubscribe: () => {},
      events,
    });
    const listed = manager.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].sessionId).toBe("s1");
    expect(listed[0].events?.map((e) => e.type)).toEqual([
      "session.started",
      "user.message",
      "turn.started",
      "assistant.done",
      "turn.completed",
    ]);
    await manager.close("s1");
  });

  it("kernelSessionId 晚到刷新：claude 的 id 在 system/init 帧到达后进 meta", async () => {
    // mock-claude 的 init 帧在首个 user 回合内（start() 返回之后）才到——此前只在
    // start 后取一次快照，claude 会话的归档里永远没有 kernelSessionId（恢复退化为新会话）
    const events: AgentEvent[] = [];
    const manager = new SessionManager((sid, e) => {
      events.push(e);
      // mock-claude 的回合含一次权限请求：应答后回合才能收尾
      if (e.type === "permission.requested") {
        void manager.get(sid)?.respondPermission?.(e.request.id, "allow_once");
      }
    });
    const { sessionId } = await manager.create({
      kernel: "claude",
      cwd: ROOT,
      startOptions: { kernel: "claude", cwd: ROOT, args: [MOCK_CLAUDE], program: "node" },
    });
    try {
      await manager.get(sessionId)!.prompt([{ type: "text", text: "hi" }]);
      const listed = manager.list().find((s) => s.sessionId === sessionId);
      expect(events.some((e) => e.type === "session.config")).toBe(true);
      expect(listed?.kernelSessionId).toBe("mock-claude-session-1");
    } finally {
      await manager.closeAll();
    }
  }, 15_000);
});

describe("rehydrateFromList", () => {
  it("按回放重建 items/tools，清掉进行中形态", () => {
    const live: SessionListItem[] = [
      listEvent({
        sessionId: "s1",
        events: [
          { type: "session.started", sessionId: "s1", kernel: "llm", cwd: "/tmp/proj" },
          { type: "session.config", models: [{ id: "m1", name: "M1" }], currentModel: "m1" },
          { type: "user.message", text: "你好" },
          { type: "turn.started" },
          { type: "assistant.chunk", text: "世界" },
          { type: "tool.started", tool: { id: "t1", title: "ls", kind: "execute", status: "in_progress", startedAt: 1, updatedAt: 1 } },
          { type: "tool.updated", toolCallId: "t1", patch: { status: "completed" } },
          { type: "permission.requested", request: { id: "p1", sessionId: "s1", title: "允许", options: [] } },
          { type: "turn.completed", stopReason: "end_turn" },
        ],
      }),
    ];
    const out = rehydrateFromList({}, [], null, live);
    expect(out.sessionOrder).toEqual(["s1"]);
    expect(out.activeSessionId).toBe("s1");
    const s = out.sessions.s1;
    expect(s.meta.title).toBe("mock · proj");
    expect(s.meta.cwd).toBe("/tmp/proj");
    expect(s.meta.running).toBe(true);
    expect(s.currentModel).toBe("m1");
    expect(s.items.some((i) => i.kind === "user" && i.text === "你好")).toBe(true);
    // turn.started 后 chunk 落入 assistant 卡；结束时 streaming 清掉
    const assistant = s.items.find((i) => i.kind === "assistant");
    expect(assistant?.text).toContain("世界");
    expect(assistant?.streaming).toBeFalsy();
    expect(s.tools.t1.status).toBe("completed");
    // 重载不恢复挂起权限
    expect(s.permissions).toHaveLength(0);
    expect(s.busy).toBe(false);
    expect(s.turnActive).toBe(false);
    expect(s.closed).toBe(false);
  });

  it("保留已有会话顺序，补入 list 中的新 id", () => {
    const existing = emptySession("old");
    const live = [listEvent({ sessionId: "new" })];
    const out = rehydrateFromList({ old: existing }, ["old"], "old", live);
    expect(out.sessionOrder).toEqual(["old", "new"]);
    expect(out.sessions.old).toBe(existing);
    expect(out.activeSessionId).toBe("old");
    expect(out.sessions.new.meta.kernel).toBe("llm");
  });

  it("空列表原样返回", () => {
    const out = rehydrateFromList({}, [], null, []);
    expect(out.sessions).toEqual({});
    expect(out.sessionOrder).toEqual([]);
    expect(out.activeSessionId).toBeNull();
  });
});
