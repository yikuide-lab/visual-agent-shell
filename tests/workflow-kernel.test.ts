// @vitest-environment node
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import type { AgentEvent } from "../src/shared/protocol";
import { sanitizeCustomKernelEntry, sanitizeCustomKernels } from "../src/shared/settings";
import { allDescriptors, isKnownKernelId, resolveProgram } from "../src/shared/kernels";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_WF = path.join(ROOT, "resources", "mock-workflow-agent.mjs");

describe("customKernels sanitize", () => {
  it("接受合法白名单条目", () => {
    const e = sanitizeCustomKernelEntry({
      id: "custom:my-kimi",
      label: "My Kimi",
      protocol: "acp",
      program: "kimi",
      defaultArgs: ["acp"],
      enabled: true,
    });
    expect(e?.id).toBe("custom:my-kimi");
    expect(e?.program).toBe("kimi");
  });

  it("拒绝非法 program / id", () => {
    expect(
      sanitizeCustomKernelEntry({
        id: "custom:x",
        label: "X",
        program: "/evil/bin",
        defaultArgs: [],
      }),
    ).toBeNull();
    expect(sanitizeCustomKernels([{ id: "bad name!", label: "x", program: "kimi", defaultArgs: [] }])).toEqual([]);
    expect(sanitizeCustomKernels([{ id: "ok", label: "x", program: "not-a-bin", defaultArgs: [] }])).toEqual([]);
  });

  it("合并到描述符与 resolveProgram", () => {
    const custom = [
      {
        id: "custom:alias" as const,
        label: "Alias",
        protocol: "acp" as const,
        program: "opencode" as const,
        defaultArgs: ["acp"],
        enabled: true,
      },
    ];
    expect(isKnownKernelId("custom:alias", custom)).toBe(true);
    expect(resolveProgram("custom:alias", custom)).toBe("opencode");
    expect(allDescriptors(custom).some((d) => d.kernel === "custom:alias")).toBe(true);
  });
});

describe("AcpKernelAdapter ↔ mock-workflow-agent", () => {
  const events: AgentEvent[] = [];
  let adapter: AcpKernelAdapter;
  let unsub: () => void;

  beforeAll(async () => {
    adapter = new AcpKernelAdapter("workflow");
    unsub = adapter.onEvent((e) => events.push(e));
    await adapter.start({
      cwd: ROOT,
      kernel: "workflow",
      args: [MOCK_WF],
      program: "node",
    });
  }, 20_000);

  afterAll(async () => {
    unsub?.();
    await adapter?.dispose();
  });

  /** 轮询等待某类事件首次出现（gate 不再自动放行，须壳侧显式决议）。 */
  async function waitForEvent<T extends AgentEvent["type"]>(
    type: T,
    timeoutMs = 10_000,
  ): Promise<Extract<AgentEvent, { type: T }>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = events.find((e) => e.type === type);
      if (hit) return hit as Extract<AgentEvent, { type: T }>;
      if (Date.now() > deadline) throw new Error(`等待事件超时: ${type}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  it("gate 阻塞等待壳侧 resolve_gate，决议后 Run 完成", async () => {
    events.length = 0;
    const promptDone = adapter.prompt([{ type: "text", text: "review this change" }]);

    const gate = await waitForEvent("workflow.gate.requested");
    // 门禁等待期间 Run 已发出 awaiting_gate 状态与步骤快照
    expect(events.some((e) => e.type === "workflow.run.updated")).toBe(true);

    await adapter.resolveGate?.({
      runId: gate.request.runId,
      gateId: gate.request.id,
      decision: "approved",
      token: gate.request.token,
    });
    await promptDone;

    const types = events.map((e) => e.type);
    expect(types).toContain("workflow.run.started");
    expect(types).toContain("workflow.step.dispatched");
    expect(types).toContain("workflow.shared.updated");
    expect(types).toContain("workflow.gate.requested");
    expect(types).toContain("workflow.gate.resolved");
    expect(types).toContain("workflow.run.completed");
    const shared = events.filter((e) => e.type === "workflow.shared.updated");
    expect(shared.length).toBeGreaterThan(0);
  }, 30_000);
});
