// @vitest-environment node
import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AcpKernelAdapter,
  setWorkflowEphemeralTaskHost,
} from "../src/main/kernels/acp/adapter";
import type { AgentEvent } from "../src/shared/protocol";
import {
  buildReviewTaskRunParams,
  seedlessYamlForReviewPrompt,
} from "../src/shared/workflow-review-intent";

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

describe("review task seed + kernel-backed routing", () => {
  const tmpDirs: string[] = [];
  afterEach(async () => {
    setWorkflowEphemeralTaskHost(null);
    for (const d of tmpDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    tmpDirs.length = 0;
  });

  it("params.reviewTask 在 __seed__ 注入 task，经 WORKFLOW_TASK_CMD 执行并写入 shared", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-review-task-"));
    tmpDirs.push(stateDir);

    const taskCmd = path.join(stateDir, "mock-task.sh");
    fs.writeFileSync(
      taskCmd,
      `#!/bin/sh
# stdin: JSON {kernel,model,prompt,...}
read -r line || true
echo '{"text":"REVIEW_OK from task cmd","shared":{"review":"REVIEW_OK from task cmd"}}'
`,
      { mode: 0o755 },
    );

    // 监督者在 task settle 后 noop，避免再生长
    const llmCmd = path.join(stateDir, "mock-supervisor.sh");
    fs.writeFileSync(
      llmCmd,
      `#!/bin/sh
echo '{"noop":true}'
`,
      { mode: 0o755 },
    );

    const prompt = "review当前项目";
    const yaml = seedlessYamlForReviewPrompt(prompt);
    const params = buildReviewTaskRunParams({
      kernel: "llm",
      model: "mock/model",
      prompt,
    });

    const { adapter, events } = makeAdapter();
    await adapter.start({
      cwd: stateDir,
      kernel: "workflow",
      program: "node",
      args: [AGENT, `--state-dir=${stateDir}`],
      env: {
        WORKFLOW_LLM_CMD: llmCmd,
        WORKFLOW_TASK_CMD: taskCmd,
      },
    });

    try {
      const { runId } = await adapter.startWorkflow!({ yaml, params });
      expect(runId).toBeTruthy();

      await waitFor(events, "workflow.run.started");
      const patched = await waitFor(events, "workflow.spec.patched");
      const ids = (
        patched as Extract<AgentEvent, { type: "workflow.spec.patched" }>
      ).steps?.map((s) => s.id);
      expect(ids).toEqual(expect.arrayContaining(["review-task"]));

      await waitFor(events, "workflow.shared.updated", 20_000, (e) => {
        const shared = (e as Extract<AgentEvent, { type: "workflow.shared.updated" }>).shared;
        return typeof shared?.review === "string" && String(shared.review).includes("REVIEW_OK");
      });

      await waitFor(events, "workflow.run.completed", 20_000);

      const settled = events.filter((e) => e.type === "workflow.step.settled") as Extract<
        AgentEvent,
        { type: "workflow.step.settled" }
      >[];
      expect(settled.some((e) => e.stepId === "review-task")).toBe(true);
    } finally {
      await adapter.dispose();
    }
  }, 45_000);

  it("review task host 请求透传 readonly 策略与 run/step 上下文，并镜像工具事件", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-review-host-"));
    tmpDirs.push(stateDir);
    const llmCmd = path.join(stateDir, "mock-supervisor.sh");
    fs.writeFileSync(llmCmd, "#!/bin/sh\necho '{\"noop\":true}'\n", { mode: 0o755 });

    let captured: {
      kernel?: string;
      permissionPolicy?: string;
      runId?: string;
      stepId?: string;
      onEvent?: (e: AgentEvent) => void;
    } | null = null;
    setWorkflowEphemeralTaskHost(async (args) => {
      captured = args;
      args.onEvent?.({
        type: "tool.started",
        tool: {
          id: "tool-review-1",
          title: "Read src/main.ts",
          kind: "read",
          status: "in_progress",
          startedAt: 1,
          updatedAt: 1,
        },
      });
      return { ok: true, text: "REVIEW_OK", kernel: args.kernel, model: args.model };
    });

    const prompt = "review当前项目";
    const yaml = seedlessYamlForReviewPrompt(prompt);
    const params = buildReviewTaskRunParams({ kernel: "llm", prompt });
    const { adapter, events } = makeAdapter();
    await adapter.start({
      cwd: stateDir,
      kernel: "workflow",
      program: "node",
      args: [AGENT, `--state-dir=${stateDir}`],
      env: { WORKFLOW_LLM_CMD: llmCmd },
    });

    try {
      const { runId } = await adapter.startWorkflow!({ yaml, params });
      await waitFor(events, "workflow.shared.updated", 20_000, (e) => {
        const shared = (e as Extract<AgentEvent, { type: "workflow.shared.updated" }>).shared;
        return typeof shared?.review === "string" && String(shared.review).includes("REVIEW_OK");
      });
      expect(captured).toMatchObject({
        kernel: "llm",
        permissionPolicy: "readonly",
        runId,
        stepId: "review-task",
      });
      expect(events.some((e) => e.type === "tool.started" && e.tool.id === "tool-review-1")).toBe(true);
    } finally {
      await adapter.dispose();
    }
  }, 45_000);
});
