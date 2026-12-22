// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, ContentBlock } from "../src/shared/protocol";
import type { EventHookGate, HookDecision } from "../src/main/hooks";

/**
 * SessionManager 决策门集成（注入假 EventHookGate，
 * 不经 runner 子进程）。锁住：
 * - tool.check deny 抑制 tool.started 广播与 timeline；
 * - tool.check modify 改写展示标题；
 * - tool.describe modify 改写结果输出；
 * - prompt.submit deny 阻断发送；
 * - gate 期间到达的事件保序。
 */

const sid = "s-gate-1";
const cwd = "/tmp/vas-gate-test";

const emitted: AgentEvent[] = [];
const promptCalls: ContentBlock[][] = [];
let fakeEmit: ((e: AgentEvent) => void) | null = null;

vi.mock("../src/main/kernels/registry", () => ({
  createAdapter: () => ({
    kernel: "llm",
    sessionId: sid,
    start: async () => {},
    prompt: async (blocks: ContentBlock[]) => {
      promptCalls.push(blocks);
    },
    cancel: async () => {},
    dispose: async () => {},
    rawLog: () => [],
    capabilities: () => ({ phaseAware: true }),
    onEvent: (listener: (e: AgentEvent) => void) => {
      fakeEmit = listener;
      return () => {
        fakeEmit = null;
      };
    },
  }),
}));

import { SessionManager } from "../src/main/session-manager";

let gateCalls: string[] = [];
let toolCheckDecision: HookDecision = { decision: "allow" };
let toolDescribeDecision: HookDecision = { decision: "allow" };
let promptDecision: HookDecision = { decision: "allow" };
/** gate 延迟（模拟 runner 子进程耗时），验证保序。 */
let gateDelayMs = 0;

const gate: EventHookGate = {
  hasHooks: (_sid, ev) =>
    ev === "tool.check" || ev === "tool.describe" || ev === "prompt.submit",
  run: async (_sid, ev) => {
    gateCalls.push(ev);
    if (gateDelayMs > 0) {
      await new Promise((r) => setTimeout(r, gateDelayMs));
    }
    if (ev === "tool.check") return toolCheckDecision;
    if (ev === "tool.describe") return toolDescribeDecision;
    if (ev === "prompt.submit") return promptDecision;
    return { decision: "allow" };
  },
};

function emit(ev: AgentEvent): void {
  fakeEmit?.(ev);
}

const toolStarted: AgentEvent = {
  type: "tool.started",
  tool: {
    id: "t-1",
    title: "读取 secret.txt",
    kind: "read",
    status: "in_progress",
    startedAt: 0,
    updatedAt: 0,
  },
};

beforeEach(() => {
  emitted.length = 0;
  promptCalls.length = 0;
  gateCalls = [];
  toolCheckDecision = { decision: "allow" };
  toolDescribeDecision = { decision: "allow" };
  promptDecision = { decision: "allow" };
  gateDelayMs = 0;
  fakeEmit = null;
});

async function newManager(): Promise<SessionManager> {
  const mgr = new SessionManager((_s, e) => emitted.push(e), gate);
  await mgr.create({
    kernel: "llm",
    cwd,
    startOptions: { cwd, args: [], program: "node" },
  });
  return mgr;
}

describe("tool.check 门", () => {
  it("deny：tool.started 不广播、不进 timeline", async () => {
    const mgr = await newManager();
    toolCheckDecision = { decision: "deny", reason: "secret-path" };
    emit({ type: "turn.started" });
    emit(toolStarted);
    emit({ type: "turn.completed", stopReason: "end_turn" });
    await new Promise((r) => setTimeout(r, 20));
    expect(gateCalls).toContain("tool.check");
    expect(emitted.some((e) => e.type === "tool.started")).toBe(false);
    expect(emitted.some((e) => e.type === "tool.check")).toBe(true);
    // timeline 也不含被抑制事件
    const listed = mgr.list();
    expect(
      listed[0].events.some((e) => e.type === "tool.started"),
    ).toBe(false);
  });

  it("modify：广播的 tool.started 标题被改写", async () => {
    await newManager();
    toolCheckDecision = {
      decision: "allow",
      patch: { title: "读取 [已脱敏]" },
    };
    emit(toolStarted);
    await new Promise((r) => setTimeout(r, 20));
    const started = emitted.find((e) => e.type === "tool.started");
    expect(started && started.type === "tool.started"
      ? started.tool.title
      : "").toBe("读取 [已脱敏]");
  });

  it("无 gate 配置的事件直通（turn.started 不触发门）", async () => {
    await newManager();
    emit({ type: "turn.started" });
    await new Promise((r) => setTimeout(r, 5));
    expect(gateCalls).toEqual([]);
    expect(emitted.some((e) => e.type === "turn.started")).toBe(true);
  });
});

describe("tool.describe 门", () => {
  it("modify：tool.updated 的结果输出被改写", async () => {
    await newManager();
    emit(toolStarted);
    toolDescribeDecision = {
      decision: "allow",
      patch: { output: "[redacted]" },
    };
    emit({
      type: "tool.updated",
      toolCallId: "t-1",
      patch: { status: "completed", rawOutput: "SECRET-CONTENT" },
    });
    await new Promise((r) => setTimeout(r, 20));
    const updated = emitted.find((e) => e.type === "tool.updated");
    expect(
      updated && updated.type === "tool.updated"
        ? updated.patch.rawOutput
        : "",
    ).toBe("[redacted]");
  });

  it("deny：结果展示被清空", async () => {
    await newManager();
    emit(toolStarted);
    toolDescribeDecision = { decision: "deny", reason: "no-output" };
    emit({
      type: "tool.updated",
      toolCallId: "t-1",
      patch: { status: "completed", rawOutput: "SECRET-CONTENT" },
    });
    await new Promise((r) => setTimeout(r, 20));
    const updated = emitted.find((e) => e.type === "tool.updated");
    expect(
      updated && updated.type === "tool.updated"
        ? updated.patch.rawOutput
        : "MISSING",
    ).toBe("");
  });

  it("未携带结果的 tool.updated 不触发门", async () => {
    await newManager();
    emit({
      type: "tool.updated",
      toolCallId: "t-1",
      patch: { status: "in_progress" },
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(gateCalls).not.toContain("tool.describe");
  });
});

describe("prompt.submit 门", () => {
  it("deny：prompt 不发送到内核", async () => {
    const mgr = await newManager();
    promptDecision = { decision: "deny", reason: "blocked" };
    const r = await mgr.dispatchPrompt(sid, [{ type: "text", text: "hi" }]);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("blocked");
    expect(promptCalls).toHaveLength(0);
    expect(emitted.some((e) => e.type === "prompt.submit")).toBe(true);
  });

  it("modify：首个文本块被改写后发送", async () => {
    const mgr = await newManager();
    promptDecision = { decision: "allow", patch: { text: "rewritten" } };
    const r = await mgr.dispatchPrompt(sid, [{ type: "text", text: "original" }]);
    expect(r.ok).toBe(true);
    expect(promptCalls).toHaveLength(1);
    expect(promptCalls[0][0]).toEqual({ type: "text", text: "rewritten" });
  });

  it("未配置时 prompt 直通", async () => {
    const mgr = await newManager();
    const r = await mgr.dispatchPrompt(sid, [{ type: "text", text: "hi" }]);
    expect(r.ok).toBe(true);
    expect(promptCalls).toHaveLength(1);
  });
});

describe("gate 期间事件保序", () => {
  it("gate 慢决策时后到事件不乱序", async () => {
    await newManager();
    gateDelayMs = 15;
    emit(toolStarted); // 触发 tool.check 门（慢）
    emit({ type: "assistant.chunk", text: "后续文本" });
    await new Promise((r) => setTimeout(r, 60));
    const types = emitted
      .filter((e) => e.type === "tool.started" || e.type === "assistant.chunk")
      .map((e) => e.type);
    expect(types).toEqual(["tool.started", "assistant.chunk"]);
  });
});
