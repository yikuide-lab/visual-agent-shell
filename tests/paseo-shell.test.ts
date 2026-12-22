import { describe, expect, it } from "vitest";
import {
  boundAgentEvent,
  computeAttention,
  normalizeToolKind,
  workspaceIdFromCwd,
  TOOL_OUTPUT_MAX_CHARS,
} from "../src/shared/shell";
import { parsePorcelain, parseNumstat } from "../src/main/git-porcelain";
import { SessionManager } from "../src/main/session-manager";
import type { AgentEvent } from "../src/shared/protocol";

describe("shell helpers (Paseo-inspired)", () => {
  it("workspaceIdFromCwd normalizes trailing slashes", () => {
    expect(workspaceIdFromCwd("/tmp/proj/")).toBe("ws:/tmp/proj");
    expect(workspaceIdFromCwd("/tmp/proj")).toBe("ws:/tmp/proj");
  });

  it("normalizeToolKind maps aliases", () => {
    expect(normalizeToolKind("bash")).toBe("execute");
    expect(normalizeToolKind("Write")).toBe("edit");
    expect(normalizeToolKind("grep")).toBe("search");
    expect(normalizeToolKind("weird")).toBe("other");
  });

  it("boundAgentEvent truncates huge tool output", () => {
    const big = "x".repeat(TOOL_OUTPUT_MAX_CHARS + 50);
    const e = boundAgentEvent({
      type: "tool.started",
      tool: {
        id: "t",
        title: "out",
        kind: "bash" as never,
        status: "completed",
        rawOutput: big,
        startedAt: 1,
        updatedAt: 1,
      },
    });
    expect(e.type).toBe("tool.started");
    if (e.type === "tool.started") {
      expect(e.tool.kind).toBe("execute");
      expect(e.tool.rawOutput!.length).toBeLessThan(big.length);
      expect(e.tool.rawOutput).toContain("truncated");
    }
  });

  it("computeAttention prioritizes permission", () => {
    expect(computeAttention({ permissionCount: 1, hasErrorNotice: true, hasFailedTool: false }).kind).toBe(
      "permission",
    );
    expect(computeAttention({ permissionCount: 0, hasErrorNotice: false, hasFailedTool: true }).kind).toBe("error");
    expect(computeAttention({ permissionCount: 0, hasErrorNotice: false, hasFailedTool: false }).needsAttention).toBe(
      false,
    );
  });
});

describe("git porcelain parse", () => {
  it("parses branch and files", () => {
    const text = `## main...origin/main [ahead 1, behind 2]
 M src/a.ts
?? new.txt
`;
    const p = parsePorcelain(text);
    expect(p.branch).toBe("main");
    expect(p.ahead).toBe(1);
    expect(p.behind).toBe(2);
    expect(p.files).toEqual([
      { path: "src/a.ts", status: "M" },
      { path: "new.txt", status: "??" },
    ]);
  });

  it("parses numstat", () => {
    const map = parseNumstat("3\t1\tsrc/a.ts\n-\t-\tbin.dat\n");
    expect(map.get("src/a.ts")).toEqual({ insertions: 3, deletions: 1 });
    expect(map.get("bin.dat")).toEqual({ insertions: 0, deletions: 0 });
  });
});

describe("SessionManager timeline + queue", () => {
  it("stamps seq/epoch and serves fetchTimeline catch-up", async () => {
    const manager = new SessionManager(() => {});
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
        workspaceId: "ws:/tmp",
      },
      adapter: { dispose: async () => {}, prompt: async () => {} },
      unsubscribe: () => {},
      events: [...events],
      epoch: 1,
      seq: 5,
      timeline: events.map((event, i) => ({ seq: i + 1, epoch: 1, event })),
      promptQueue: [],
      turnBusy: false,
      pendingPermission: false,
    });
    const page = manager.fetchTimeline("s1", 2);
    expect(page.events.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(page.hasNewer).toBe(false);
    await manager.close("s1", { force: true });
  });

  it("queues prompt while turn busy", async () => {
    const manager = new SessionManager(() => {});
    let prompted = 0;
    (manager as unknown as { sessions: Map<string, unknown> }).sessions.set("s1", {
      meta: {
        sessionId: "s1",
        kernel: "llm",
        cwd: "/tmp",
        title: "t",
        createdAt: 1,
        lastActiveAt: 2,
        running: true,
        kernelCaps: { steer: false, rewind: true, nativeTools: false, timelineFetch: true },
      },
      adapter: {
        dispose: async () => {},
        prompt: async () => {
          prompted += 1;
        },
      },
      unsubscribe: () => {},
      events: [],
      epoch: 1,
      seq: 0,
      timeline: [],
      promptQueue: [],
      turnBusy: true,
      pendingPermission: false,
    });
    const r = await manager.dispatchPrompt("s1", [{ type: "text", text: "later" }], "queue");
    expect(r.ok).toBe(true);
    expect(r.queued).toBe(true);
    expect(prompted).toBe(0);
    await manager.close("s1", { force: true });
  });
});
