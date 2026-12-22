// @vitest-environment node
import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import type { AgentEvent } from "../src/shared/protocol";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AGENT = path.join(ROOT, "resources", "workflow-agent.mjs");

function makeAdapter(): { adapter: AcpKernelAdapter; events: AgentEvent[] } {
  const adapter = new AcpKernelAdapter("workflow");
  const events: AgentEvent[] = [];
  adapter.onEvent((e) => events.push(e));
  return { adapter, events };
}

function waitFor<T extends AgentEvent["type"]>(
  events: AgentEvent[],
  type: T,
  timeoutMs = 15_000,
  pred?: (e: Extract<AgentEvent, { type: T }>) => boolean,
): Promise<Extract<AgentEvent, { type: T }>> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      const hit = events.find(
        (e) => e.type === type && (!pred || pred(e as Extract<AgentEvent, { type: T }>)),
      );
      if (hit) {
        clearInterval(timer);
        resolve(hit as Extract<AgentEvent, { type: T }>);
      } else if (Date.now() - t0 > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`timeout waiting for ${type}; got: ${events.map((e) => e.type).join(",")}`));
      }
    }, 20);
  });
}

describe("seedless agent integration", () => {
  const tmpDirs: string[] = [];
  afterEach(async () => {
    for (const d of tmpDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    tmpDirs.length = 0;
  });

  it("seedless + mock supervisor 生长 2～3 步并完成", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-seedless-"));
    tmpDirs.push(stateDir);
    const mockScript = path.join(stateDir, "mock-supervisor.sh");
    // 按调用次数生长：1→a，2→b(deps a)，3→c，其后 noop
    fs.writeFileSync(
      mockScript,
      `#!/bin/sh
COUNT_FILE="${stateDir}/n"
n=$(cat "$COUNT_FILE" 2>/dev/null || echo 0)
n=$((n+1))
echo "$n" > "$COUNT_FILE"
case "$n" in
  1) echo '{"rationale":"seed","add":[{"id":"a","type":"llm","deps":[],"prompt":"one","inputs":{"result":{"text":"A"}}}]}' ;;
  2) echo '{"rationale":"grow","add":[{"id":"b","type":"llm","deps":["a"],"prompt":"two","inputs":{"result":{"text":"B"}}}]}' ;;
  3) echo '{"rationale":"tail","add":[{"id":"c","type":"llm","deps":["b"],"prompt":"three","inputs":{"result":{"text":"C"}}}]}' ;;
  *) echo '{"noop":true}' ;;
esac
`,
      { mode: 0o755 },
    );

    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: seedless-run
  labels:
    vas-dynamic: seedless
    vas-supervisor: on
spec:
  supervisor:
    enabled: true
    requireApproval: false
    maxSteps: 16
    maxPatchesPerRun: 16
    maxAddsPerPatch: 4
  steps: []
`;

    const { adapter, events } = makeAdapter();
    await adapter.start({
      cwd: stateDir,
      kernel: "workflow",
      program: "node",
      args: [AGENT, `--state-dir=${stateDir}`],
      env: {
        WORKFLOW_LLM_CMD: mockScript,
      },
    });

    try {
      const { runId } = await adapter.startWorkflow!({ yaml });
      expect(runId).toBeTruthy();

      const started = await waitFor(events, "workflow.run.started");
      expect(
        (started as Extract<AgentEvent, { type: "workflow.run.started" }>).dynamicMode,
      ).toBe("seedless");

      await waitFor(events, "workflow.spec.patched");
      await waitFor(events, "workflow.run.completed", 20_000);

      const patched = events.filter((e) => e.type === "workflow.spec.patched");
      expect(patched.length).toBeGreaterThanOrEqual(2);
      const lastPatch = patched[patched.length - 1] as Extract<
        AgentEvent,
        { type: "workflow.spec.patched" }
      >;
      const ids = (lastPatch.steps ?? []).map((s) => s.id);
      expect(ids).toEqual(expect.arrayContaining(["a", "b"]));
      expect(ids.length).toBeGreaterThanOrEqual(2);
      expect(ids.length).toBeLessThanOrEqual(3);

      const caps = events.find((e) => e.type === "workflow.capabilities") as
        | Extract<AgentEvent, { type: "workflow.capabilities" }>
        | undefined;
      expect(caps?.features ?? []).toEqual(
        expect.arrayContaining(["livePatch", "seedlessDynamic"]),
      );
    } finally {
      await adapter.dispose();
    }
  }, 30_000);

  it("自然语言 session/prompt 自动走无种子动态图", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-nl-seedless-"));
    tmpDirs.push(stateDir);
    const mockScript = path.join(stateDir, "mock-supervisor.sh");
    fs.writeFileSync(
      mockScript,
      `#!/bin/sh
COUNT_FILE="${stateDir}/n"
n=$(cat "$COUNT_FILE" 2>/dev/null || echo 0)
n=$((n+1))
echo "$n" > "$COUNT_FILE"
case "$n" in
  1) echo '{"rationale":"seed","add":[{"id":"review","type":"llm","deps":[],"prompt":"review","inputs":{"result":{"text":"ok"}}}]}' ;;
  *) echo '{"noop":true}' ;;
esac
`,
      { mode: 0o755 },
    );

    const { adapter, events } = makeAdapter();
    await adapter.start({
      cwd: stateDir,
      kernel: "workflow",
      program: "node",
      args: [AGENT, `--state-dir=${stateDir}`],
      env: { WORKFLOW_LLM_CMD: mockScript },
    });

    try {
      const promptDone = adapter.prompt([{ type: "text", text: "review当前项目" }]);
      const started = await waitFor(events, "workflow.run.started", 15_000);
      expect(
        (started as Extract<AgentEvent, { type: "workflow.run.started" }>).dynamicMode,
      ).toBe("seedless");
      await waitFor(events, "workflow.run.completed", 90_000);
      await promptDone;
    } finally {
      await adapter.dispose();
    }
  }, 120_000);
});
