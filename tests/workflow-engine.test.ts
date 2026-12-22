// @vitest-environment node
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import { setWorkflowAwfTaskHost, setWorkflowKnowledgeHost } from "../src/main/kernels/acp/adapter";
import type { AgentEvent } from "../src/shared/protocol";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore vendored 引擎（JS，无类型声明）
import { transcriptPath, loadTranscriptEvents } from "../resources/workflow-engine/engine/transcript.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AGENT = path.join(ROOT, "resources", "workflow-agent.mjs");

/**
 * 真工作流内核（docs/workflow-kernel-spec.md）：
 * 经 AcpKernelAdapter 驱动 resources/workflow-agent.mjs（VAS 内嵌引擎）。
 */

interface GateRequest {
  id: string;
  runId: string;
  stepId: string;
  question: string;
  options: string[];
  token?: string;
}

function makeAdapter(): { adapter: AcpKernelAdapter; events: AgentEvent[] } {
  const adapter = new AcpKernelAdapter("workflow");
  const events: AgentEvent[] = [];
  adapter.onEvent((e) => events.push(e));
  return { adapter, events };
}

function workflowYaml(steps: string, specExtra = ""): string {
  return `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: acc-test
spec:
${specExtra}  steps:
${steps}`;
}

function llmStep(
  id: string,
  opts: { deps?: string[]; result?: Record<string, unknown>; delayMs?: number; prompt?: string; model?: string } = {},
): string {
  const lines = [`    - id: ${id}`, `      type: llm`, `      prompt: ${opts.prompt ?? id}`];
  if (opts.model) lines.push(`      model: ${opts.model}`);
  if (opts.deps) lines.push(`      deps: [${opts.deps.join(", ")}]`);
  const inputs: Record<string, unknown> = {};
  if (opts.result) inputs.result = opts.result;
  if (opts.delayMs) inputs.delay_ms = opts.delayMs;
  if (Object.keys(inputs).length > 0) {
    lines.push(`      inputs: ${JSON.stringify(inputs)}`);
  }
  return lines.join("\n");
}

/** 事件等待器：按类型匹配，超时抛错。 */
function waitFor<T extends AgentEvent["type"]>(
  events: AgentEvent[],
  type: T,
  timeoutMs = 10_000,
): Promise<Extract<AgentEvent, { type: T }>> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      const hit = events.find((e) => e.type === type);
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

async function waitForTranscriptEvent(
  stateDir: string,
  runId: string,
  type: string,
  timeoutMs = 2_000,
): Promise<Record<string, unknown> | undefined> {
  const started = Date.now();
  while (Date.now() - started <= timeoutMs) {
    const { events } = await loadTranscriptEvents(stateDir, runId);
    const hit = events.find((e: { type: string }) => e.type === type);
    if (hit) return hit as Record<string, unknown>;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return undefined;
}

describe("真工作流内核", () => {
  let adapter: AcpKernelAdapter;
  let events: AgentEvent[];
  let unsub: () => void;
  let stateDir: string;

  beforeAll(async () => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-acc-"));
    const made = makeAdapter();
    adapter = made.adapter;
    events = made.events;
    unsub = adapter.onEvent(() => {});
    await adapter.start({
      cwd: ROOT,
      kernel: "workflow",
      args: [AGENT, `--state-dir=${stateDir}`],
      program: "node",
    });
  }, 20_000);

  afterAll(async () => {
    unsub?.();
    await adapter?.dispose();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  it("含并行 llm/task 的 YAML 可跑通，并发不超过 max_concurrency", async () => {
    events.length = 0;
    // 4 个并行步骤（delay 保证重叠），max_concurrency=2
    const yaml = workflowYaml(
      [
        llmStep("p0", { result: { text: "seed" } }),
        llmStep("p1", { deps: ["p0"], delayMs: 120 }),
        llmStep("p2", { deps: ["p0"], delayMs: 120 }),
        llmStep("p3", { deps: ["p0"], delayMs: 120 }),
        llmStep("p4", { deps: ["p0"], delayMs: 120 }),
      ].join("\n"),
      "  max_concurrency: 2\n",
    );
    const { runId } = await adapter.startWorkflow!({ yaml });
    expect(runId).toBeTruthy();

    // 观测并发：dispatched 与 settled 配对计数 in-flight 峰值
    let inflight = 0;
    let peak = 0;
    for (const e of events) {
      if (e.type === "workflow.step.dispatched" && e.runId === runId && e.stepId !== "p0") {
        inflight++;
        peak = Math.max(peak, inflight);
      }
      if (e.type === "workflow.step.settled" && e.runId === runId && e.stepId !== "p0") {
        inflight--;
      }
    }
    // 事件是流式的；等 run 完成后统一结算
    await waitFor(events, "workflow.run.completed");
    inflight = 0;
    peak = 0;
    const seq = events.filter((e) => e.runId === runId);
    for (const e of seq) {
      if (e.type === "workflow.step.dispatched" && e.stepId !== "p0") {
        inflight++;
        peak = Math.max(peak, inflight);
      }
      if (e.type === "workflow.step.settled" && e.stepId !== "p0") inflight--;
    }
    expect(peak).toBeLessThanOrEqual(2);
    expect(peak).toBeGreaterThan(1); // 确实发生了并行
    const settled = seq.filter((e) => e.type === "workflow.step.settled");
    expect(settled.length).toBe(5);
    expect(seq.some((e) => e.type === "workflow.run.completed")).toBe(true);
  }, 30_000);

  it("shared / vision_append 合并后可见于后续步骤 prompt（transcript 回放）", async () => {
    events.length = 0;
    const yaml = workflowYaml(
      [
        llmStep("s1", { result: { vision_append: "目标：验收" } }),
        llmStep("s2", {
          deps: ["s1"],
          result: { shared: { verdict: "accept" } },
        }),
        llmStep("s3", { deps: ["s2"], prompt: "基于共享黑板汇总" }),
      ].join("\n"),
    );
    const { runId } = await adapter.startWorkflow!({ yaml });
    await waitFor(events, "workflow.run.completed");

    // shared.updated 快照含合并结果
    const sharedEvents = events.filter(
      (e) => e.type === "workflow.shared.updated" && e.runId === runId,
    );
    expect(sharedEvents.length).toBeGreaterThan(0);
    const lastShared = sharedEvents[sharedEvents.length - 1] as Extract<
      AgentEvent,
      { type: "workflow.shared.updated" }
    >;
    expect(lastShared.shared.vision_append).toContain("目标：验收");
    expect(lastShared.shared.verdict).toBe("accept");

    // transcript 回放：s3 的 llm.request prompt 分区含合并后的 shared
    await waitForTranscriptEvent(stateDir, runId, "run.complete");
    const { events: transcriptEvents } = await loadTranscriptEvents(stateDir, runId);
    const llmRequests = transcriptEvents.filter((e: { type: string }) => e.type === "llm.request");
    const s3Request = llmRequests.find((e: { stepId?: string }) => e.stepId === "s3");
    expect(s3Request).toBeTruthy();
    const prompt = String((s3Request as { data: { prompt: string } }).data.prompt);
    expect(prompt).toContain("## Shared vision");
    expect(prompt).toContain("目标：验收");
    expect(prompt).toContain("accept");
    // dispatch / settle / run 事件也在 transcript 中
    const tTypes = transcriptEvents.map((e: { type: string }) => e.type);
    expect(tTypes).toContain("dispatch.submit");
    expect(tTypes).toContain("dispatch.settle");
    expect(tTypes).toContain("run.complete");
    expect(transcriptPath(stateDir, runId)).toContain(runId);
  }, 30_000);

  it("approval 阻塞 Run，resolve_gate 后继续直至完成", async () => {
    events.length = 0;
    const yaml = workflowYaml(
      [
        llmStep("before"),
        `    - id: gate-1\n      type: approval\n      deps: [before]\n      question: 继续？\n      options: [approved, rejected]`,
        llmStep("after", { deps: ["gate-1"], result: { text: "done" } }),
      ].join("\n"),
    );
    const { runId } = await adapter.startWorkflow!({ yaml });
    const req = await waitFor(events, "workflow.gate.requested");
    const gate = req.request as GateRequest;
    expect(gate.runId).toBe(runId);
    expect(gate.question).toBe("继续？");

    // 门禁阻塞：after 尚未 dispatched
    expect(
      events.some((e) => e.type === "workflow.step.dispatched" && e.stepId === "after"),
    ).toBe(false);
    expect(events.some((e) => e.type === "workflow.run.completed")).toBe(false);

    await adapter.resolveGate!({ runId, gateId: gate.id, decision: "approved", token: gate.token });
    const resolved = await waitFor(events, "workflow.gate.resolved");
    expect(resolved.decision).toBe("approved");
    await waitFor(events, "workflow.run.completed");
    expect(
      events.some((e) => e.type === "workflow.step.settled" && e.stepId === "after"),
    ).toBe(true);
  }, 30_000);

  it("abort 父 Run 中止子 Run（sub_workflow 级联）", async () => {
    events.length = 0;
    // 子流程：慢步骤（delay 2s），父流程通过 sub_workflow 调用
    const childYaml = workflowYaml([llmStep("slow", { delayMs: 2000, prompt: "慢任务" })].join("\n")).replace(
      "name: acc-test",
      "name: child-slow",
    );
    const parentYaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: parent-abort
spec:
  steps:
    - id: sub
      type: sub_workflow
      ref: child-slow
`;
    const { runId } = await adapter.startWorkflow!({
      yaml: parentYaml,
      params: { workflows: { "child-slow": childYaml } },
    });

    // 等子 Run 启动
    await new Promise((r) => setTimeout(r, 400));
    const childStarted = events.find(
      (e) => e.type === "workflow.run.started" && e.runId !== runId,
    ) as Extract<AgentEvent, { type: "workflow.run.started" }> | undefined;
    expect(childStarted).toBeTruthy();

    await adapter.abortRun!(runId);
    await waitFor(events, "workflow.run.failed");

    // 父子均以 failed/cancelled 结束，不再有 completed
    const failedRuns = events.filter((e) => e.type === "workflow.run.failed");
    expect(failedRuns.length).toBeGreaterThanOrEqual(2); // 父 + 子
    expect(events.some((e) => e.type === "workflow.run.completed")).toBe(false);
  }, 30_000);

  it("agent/event 事件序列完整（started→dispatched→settled→completed 顺序）", async () => {
    events.length = 0;
    const yaml = workflowYaml([llmStep("seq-1"), llmStep("seq-2", { deps: ["seq-1"] })].join("\n"));
    const { runId } = await adapter.startWorkflow!({ yaml });
    await waitFor(events, "workflow.run.completed");

    const types = events.filter((e) => e.runId === runId).map((e) => e.type);
    const idx = (t: string) => types.indexOf(t);
    expect(idx("workflow.run.started")).toBeGreaterThanOrEqual(0);
    expect(idx("workflow.step.dispatched")).toBeGreaterThan(idx("workflow.run.started"));
    expect(idx("workflow.step.settled")).toBeGreaterThan(idx("workflow.step.dispatched"));
    expect(idx("workflow.run.completed")).toBeGreaterThan(idx("workflow.step.settled"));
    // capabilities 事件无 runId 字段，单独断言
    expect(events.some((e) => e.type === "workflow.capabilities")).toBe(true);
  }, 30_000);

  it("metadata.requires 缺失时明确 capability_missing，不静默跳过", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: needs-cap
  requires: [telepathy]
spec:
  steps:
${llmStep("x")}`;
    await expect(adapter.startWorkflow!({ yaml })).rejects.toThrow(/capability_missing/);
  }, 15_000);

  it("workflow/capabilities 返回引擎能力集", async () => {
    const caps = await adapter.workflowCapabilities!();
    expect(caps.stepTypes).toContain("script");
    expect(caps.stepTypes).toContain("llm");
    expect(caps.stepTypes).toContain("approval");
    expect(caps.stepTypes).toContain("sub_workflow");
    expect(caps.stepTypes).toContain("knowledge");
    expect(caps.features).toContain("hooks");
    expect(caps.features).toContain("knowledgeRetrieval");
  });

  it("knowledge 步骤经 Host 只读检索，query 变量替换后进入下游 stepOutputs", async () => {
    events.length = 0;
    const seen: Array<Record<string, unknown>> = [];
    setWorkflowKnowledgeHost(async (args) => {
      seen.push(args as unknown as Record<string, unknown>);
      return {
        ok: true,
        text: "KB-命中：JWT 刷新流程",
        hits: [{ chunkId: "c1", docId: "d1", title: "Auth", score: 1 }],
        count: 1,
        miss: false,
        truncated: false,
        scope: ["project", "team"],
      };
    });
    try {
      const yaml = workflowYaml(
        [
          `    - id: kb
      type: knowledge
      query: "{{ topic }} 检索"
      scope: [project, team]
      limit: 3
      tags: [auth]`,
          llmStep("after", {
            deps: ["kb"],
            prompt: "依据：{{ kb.output }}",
            result: { text: "done" },
          }),
        ].join("\n"),
      );
      const { runId } = await adapter.startWorkflow!({ yaml, params: { topic: "JWT" } });
      await waitFor(events, "workflow.run.completed");

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        query: "JWT 检索",
        scope: ["project", "team"],
        limit: 3,
        tags: ["auth"],
      });

      await waitForTranscriptEvent(stateDir, runId, "run.complete");
      const { events: transcriptEvents } = await loadTranscriptEvents(stateDir, runId);
      const request = transcriptEvents.find(
        (e: { type: string; stepId?: string }) =>
          e.type === "llm.request" && e.stepId === "after",
      ) as { data?: { prompt?: string } } | undefined;
      expect(request?.data?.prompt ?? "").toContain("KB-命中：JWT 刷新流程");
    } finally {
      setWorkflowKnowledgeHost(null);
    }
  }, 30_000);

  it("dispatch=awf-executor 经 Host 远端执行并回流 stepOutputs", async () => {
    events.length = 0;
    const seen: Array<Record<string, unknown>> = [];
    setWorkflowAwfTaskHost(async (args) => {
      seen.push(args as unknown as Record<string, unknown>);
      return {
        ok: true,
        status: "done",
        output: "REMOTE-OK",
        taskId: "t1",
        externalRef: args.externalRef,
        attempts: 1,
        truncated: false,
        claimedBy: "node-a",
      };
    });
    try {
      const yaml = workflowYaml(
        [
          `    - id: remote
      type: task
      dispatch: awf-executor
      capability: coding
      prompt: "远端任务 {{ topic }}"
      dispatch_options:
        deadline_sec: 120
        permission_policy: standard
        labels:
          team: alpha`,
          llmStep("after", {
            deps: ["remote"],
            prompt: "依据 {{ remote.output }}",
            result: { text: "done" },
          }),
        ].join("\n"),
      );
      const { runId } = await adapter.startWorkflow!({ yaml, params: { topic: "X" } });
      await waitFor(events, "workflow.run.completed");

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        prompt: "远端任务 X",
        capability: "coding",
        deadline_sec: 120,
        permission_policy: "standard",
        labels: { team: "alpha" },
      });
      expect(String(seen[0]?.externalRef)).toMatch(
        /^vas:run:.*:step:remote:dispatch:/,
      );

      await waitForTranscriptEvent(stateDir, runId, "run.complete");
      const { events: transcriptEvents } = await loadTranscriptEvents(stateDir, runId);
      const dispatch = transcriptEvents.find(
        (e: { type: string }) => e.type === "awf.dispatch",
      ) as { data?: Record<string, unknown> } | undefined;
      expect(dispatch?.data).toMatchObject({ taskId: "t1", status: "done" });
      const settle = transcriptEvents.find(
        (e: { type: string }) => e.type === "awf.settle",
      ) as { data?: Record<string, unknown> } | undefined;
      expect(settle?.data).toMatchObject({
        taskId: "t1",
        status: "done",
        attempts: 1,
        claimedBy: "node-a",
      });

      const request = transcriptEvents.find(
        (e: { type: string; stepId?: string }) =>
          e.type === "llm.request" && e.stepId === "after",
      ) as { data?: { prompt?: string } } | undefined;
      expect(request?.data?.prompt ?? "").toContain("REMOTE-OK");
    } finally {
      setWorkflowAwfTaskHost(null);
    }
  }, 30_000);

  it("awf-executor Host 未注册 → 步骤失败，不本地兜底", async () => {
    events.length = 0;
    setWorkflowAwfTaskHost(null);
    const yaml = workflowYaml(
      `    - id: remote
      type: task
      dispatch: awf-executor
      on_failure: fail
      prompt: "remote only"`,
    );
    const { runId } = await adapter.startWorkflow!({ yaml });
    const failed = await waitFor(events, "workflow.run.failed");
    expect(String((failed as { error?: string }).error ?? "")).toMatch(
      /host\/awf\/task|Method not supported/i,
    );
    await waitForTranscriptEvent(stateDir, runId, "run.fail");
    const { events: transcriptEvents } = await loadTranscriptEvents(stateDir, runId);
    const settle = transcriptEvents.find(
      (e: { type: string }) => e.type === "awf.settle",
    ) as { data?: Record<string, unknown> } | undefined;
    expect(settle?.data).toMatchObject({ status: "error" });
  }, 30_000);

  describe("transcript 归因（stepId/dispatchId/model/provider）", () => {
    type Tr = {
      type: string;
      stepId?: string;
      dispatchId?: string;
      model?: string;
      provider?: string;
    };

    it("派发与 LLM 调用事件稳定携带归因字段，dispatchId 贯穿 submit→request→response→settle", async () => {
      events.length = 0;
      const yaml = workflowYaml(
        [
          llmStep("attr-a", { model: "testprov/testmodel-a", result: { text: "a" } }),
          llmStep("attr-b", { model: "testprov/testmodel-b", deps: ["attr-a"], result: { text: "b" } }),
        ].join("\n"),
      );
      const { runId } = await adapter.startWorkflow!({ yaml });
      await waitFor(events, "workflow.run.completed");
      await waitForTranscriptEvent(stateDir, runId, "run.complete");
      const { events: t } = await loadTranscriptEvents(stateDir, runId);
      const tr = t as unknown as Tr[];

      const submits = tr.filter((e) => e.type === "dispatch.submit");
      expect(submits.length).toBe(2);
      const subA = submits.find((e) => e.stepId === "attr-a");
      const subB = submits.find((e) => e.stepId === "attr-b");
      expect(subA?.dispatchId).toBeTruthy();
      expect(subB?.dispatchId).toBeTruthy();
      expect(subA?.dispatchId).not.toBe(subB?.dispatchId);
      // 归因：stepId/dispatchId/model/provider 顶层字段
      expect(subA?.model).toBe("testmodel-a");
      expect(subA?.provider).toBe("testprov");
      expect(subB?.model).toBe("testmodel-b");

      for (const [stepId, sub] of [["attr-a", subA], ["attr-b", subB]] as const) {
        const req = tr.find((e) => e.type === "llm.request" && e.stepId === stepId);
        expect(req).toBeTruthy();
        expect(req?.dispatchId).toBe(sub?.dispatchId);
        expect(req?.model).toBe(sub?.model);
        expect(req?.provider).toBe("testprov");
        const res = tr.find((e) => e.type === "llm.response" && e.stepId === stepId);
        expect(res?.dispatchId).toBe(sub?.dispatchId);
        expect(res?.model).toBe(sub?.model);
        const settle = tr.find((e) => e.type === "dispatch.settle" && e.stepId === stepId);
        expect(settle?.dispatchId).toBe(sub?.dispatchId);
        expect(settle?.model).toBe(sub?.model);
        expect(settle?.provider).toBe("testprov");
      }
    }, 30_000);

    it("未钉死模型且无路由命中时归因字段缺省（宁缺毋滥），读取端不受影响", async () => {
      events.length = 0;
      const yaml = workflowYaml([llmStep("attr-none", { result: { text: "x" } })].join("\n"));
      const { runId } = await adapter.startWorkflow!({ yaml });
      await waitFor(events, "workflow.run.completed");
      await waitForTranscriptEvent(stateDir, runId, "run.complete");
      const { events: t } = await loadTranscriptEvents(stateDir, runId);
      const tr = t as unknown as Tr[];

      const sub = tr.find((e) => e.type === "dispatch.submit" && e.stepId === "attr-none");
      expect(sub?.dispatchId).toBeTruthy();
      expect(sub?.model).toBeUndefined();
      expect(sub?.provider).toBeUndefined();
      const req = tr.find((e) => e.type === "llm.request" && e.stepId === "attr-none");
      expect(req?.dispatchId).toBe(sub?.dispatchId);
      expect(req?.model).toBeUndefined();
    }, 30_000);

    it("旧格式 transcript 记录（无归因字段）读取不炸", async () => {
      const legacyRunId = "wf-legacy-attribution";
      const dir = path.join(stateDir, "runs");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${legacyRunId}.transcript.jsonl`),
        `${JSON.stringify({ type: "dispatch.submit", stepId: "legacy", ts: "2026-01-01T00:00:00.000Z" })}\n`,
      );
      const { events: t } = await loadTranscriptEvents(stateDir, legacyRunId);
      const legacy = (t as unknown as Tr[]).find((e) => e.type === "dispatch.submit");
      expect(legacy?.stepId).toBe("legacy");
      expect(legacy?.dispatchId).toBeUndefined();
      expect(legacy?.model).toBeUndefined();
      expect(legacy?.provider).toBeUndefined();
    });
  });

  describe("per-run 成本预算（spec.budget → 超限转 awaiting_input）", () => {
    it("超限转预算门：暂停新派发、transcript 落 budget.exceeded（带已用量/上限与归因），continue 后放行完成", async () => {
      events.length = 0;
      const yaml = workflowYaml(
        [
          llmStep("b-a", { model: "testprov/testmodel-a", result: { text: "a" } }),
          llmStep("b-b", { deps: ["b-a"], result: { text: "b" } }),
        ].join("\n"),
        "  budget:\n    maxTokens: 1\n",
      );
      const { runId } = await adapter.startWorkflow!({ yaml });
      const req = await waitFor(events, "workflow.gate.requested");
      const gate = req.request as GateRequest;
      expect(gate.stepId).toBe("__budget__");
      expect(gate.options).toContain("continue");
      expect(gate.options).toContain("abort");
      expect(gate.question).toContain("tokens");

      // 门未决议：b-b 未派发（dispatchHold 生效）
      expect(events.some((e) => e.type === "workflow.step.dispatched" && e.stepId === "b-b")).toBe(false);

      // transcript：budget.exceeded 带已用量/上限，归因沿用 4.2（stepId/dispatchId/model/provider）
      const exceeded = await waitForTranscriptEvent(stateDir, runId, "budget.exceeded");
      expect(exceeded).toBeTruthy();
      expect(exceeded?.stepId).toBe("b-a");
      expect(typeof exceeded?.dispatchId).toBe("string");
      expect(exceeded?.model).toBe("testmodel-a");
      expect(exceeded?.provider).toBe("testprov");
      const exData = exceeded?.data as { used: { tokens: number }; limits: { maxTokens: number }; over: { kind: string }[] };
      expect(exData.limits.maxTokens).toBe(1);
      expect(exData.used.tokens).toBeGreaterThan(1);
      expect(exData.over.some((o) => o.kind === "tokens")).toBe(true);

      await adapter.resolveGate!({ runId, gateId: gate.id, decision: "continue", token: gate.token });
      await waitFor(events, "workflow.run.completed");
      expect(events.some((e) => e.type === "workflow.step.dispatched" && e.stepId === "b-b")).toBe(true);

      await waitForTranscriptEvent(stateDir, runId, "budget.resolved");
      const { events: t } = await loadTranscriptEvents(stateDir, runId);
      const resolved = t.find((e: { type: string }) => e.type === "budget.resolved") as
        | { data: { waived: boolean; decision: string } }
        | undefined;
      expect(resolved?.data.waived).toBe(true);
      expect(resolved?.data.decision).toBe("continue");
    }, 30_000);

    it("预算门 abort：运行明确失败（非静默），b-b 不派发", async () => {
      events.length = 0;
      const yaml = workflowYaml(
        [
          llmStep("b-x", { result: { text: "x" } }),
          llmStep("b-y", { deps: ["b-x"], result: { text: "y" } }),
        ].join("\n"),
        "  budget:\n    maxTokens: 1\n",
      );
      const { runId } = await adapter.startWorkflow!({ yaml });
      const req = await waitFor(events, "workflow.gate.requested");
      const gate = req.request as GateRequest;
      await adapter.resolveGate!({ runId, gateId: gate.id, decision: "abort", token: gate.token });
      const failed = await waitFor(events, "workflow.run.failed");
      expect(failed.error).toContain("budget exceeded");
      expect(events.some((e) => e.type === "workflow.step.dispatched" && e.stepId === "b-y")).toBe(false);

      await waitForTranscriptEvent(stateDir, runId, "budget.resolved");
      const { events: t } = await loadTranscriptEvents(stateDir, runId);
      const resolved = t.find((e: { type: string }) => e.type === "budget.resolved") as
        | { data: { waived: boolean } }
        | undefined;
      expect(resolved?.data.waived).toBe(false);
    }, 30_000);

    it("未超限时无预算门，run 直接完成", async () => {
      events.length = 0;
      const yaml = workflowYaml(
        [llmStep("b-ok", { result: { text: "ok" } })].join("\n"),
        "  budget:\n    maxTokens: 1000000\n",
      );
      await adapter.startWorkflow!({ yaml });
      await waitFor(events, "workflow.run.completed");
      expect(events.some((e) => e.type === "workflow.gate.requested")).toBe(false);
    }, 30_000);
  });

  describe("工作流 hook 链（spec.hooks，复用壳层 runner 协议）", () => {
    it("step.check deny：目标步骤不派发、下游跳过、Run 失败并点名原因", async () => {
      events.length = 0;
      const hooks = `  hooks:
    - event: step.check
      program: sh
      args:
        - -c
        - 'test "$STEP_ID" = "h1" && echo ''{"decision":"deny","reason":"policy-x"}'' || true'
`;
      const yaml = workflowYaml(
        [
          llmStep("h0", { result: { text: "ok" } }),
          llmStep("h1", { deps: ["h0"], result: { text: "should-not-run" } }),
          llmStep("h2", { deps: ["h1"], result: { text: "downstream" } }),
        ].join("\n"),
        hooks,
      );
      const { runId } = await adapter.startWorkflow!({ yaml });
      const failed = await waitFor(events, "workflow.run.failed");
      expect(failed.error).toContain("policy-x");

      // h0 正常派发；h1 被拒（无 dispatched/settled）；h2 因依赖失败跳过
      expect(events.some((e) => e.type === "workflow.step.dispatched" && e.stepId === "h0")).toBe(true);
      expect(events.some((e) => e.type === "workflow.step.dispatched" && e.stepId === "h1")).toBe(false);
      expect(events.some((e) => e.type === "workflow.step.settled" && e.stepId === "h1")).toBe(false);
      expect(events.some((e) => e.type === "workflow.step.dispatched" && e.stepId === "h2")).toBe(false);
      const blocked = events.find((e) => e.type === "workflow.step.blocked");
      expect(blocked).toBeTruthy();
      expect((blocked as { stepId?: string }).stepId).toBe("h1");

      // transcript 异步落盘：终端事件到达后允许短暂等待，但不断言固定 sleep
      const deny = await waitForTranscriptEvent(stateDir, runId, "hook.deny");
      expect(deny).toBeTruthy();
      expect((deny as { stepId?: string }).stepId).toBe("h1");
    }, 30_000);

    it("step.check modify：patch 仅改本次派发参数（prompt 被改写）", async () => {
      events.length = 0;
      const hooks = `  hooks:
    - event: step.check
      program: sh
      args:
        - -c
        - 'test "$STEP_ID" = "m1" && echo ''{"decision":"modify","patch":{"prompt":"HOOK-REWRITTEN-PROMPT"}}'' || true'
`;
      const yaml = workflowYaml(
        [llmStep("m1", { prompt: "original-prompt", result: { text: "ok" } })].join("\n"),
        hooks,
      );
      const { runId } = await adapter.startWorkflow!({ yaml });
      await waitFor(events, "workflow.run.completed");

      const { events: t } = await loadTranscriptEvents(stateDir, runId);
      const req = t.find(
        (e: { type: string; stepId?: string }) => e.type === "llm.request" && e.stepId === "m1",
      );
      expect(req).toBeTruthy();
      expect(String((req as { data: { prompt: string } }).data.prompt)).toContain(
        "HOOK-REWRITTEN-PROMPT",
      );
      expect(t.some((e: { type: string }) => e.type === "hook.apply")).toBe(true);
    }, 30_000);

    it("gate.resolve：approval 门被 hook 自动决议，不产生人工请求", async () => {
      events.length = 0;
      const hooks = `  hooks:
    - event: gate.resolve
      program: echo
      args: ['{"decision":"modify","patch":{"decision":"approved"}}']
`;
      const yaml = workflowYaml(
        [
          llmStep("before"),
          `    - id: gate-auto\n      type: approval\n      deps: [before]\n      question: 自动决议？\n      options: [approved, rejected]`,
          llmStep("after-auto", { deps: ["gate-auto"], result: { text: "done" } }),
        ].join("\n"),
        hooks,
      );
      const { runId } = await adapter.startWorkflow!({ yaml });
      await waitFor(events, "workflow.run.completed");

      const resolved = events.find((e) => e.type === "workflow.gate.resolved");
      expect(resolved).toBeTruthy();
      expect((resolved as { decision?: string }).decision).toBe("approved");
      expect((resolved as { by?: string }).by).toBe("hook");
      // 未经人工：无 gate.requested
      expect(events.some((e) => e.type === "workflow.gate.requested")).toBe(false);
      expect(events.some((e) => e.type === "workflow.step.settled" && e.stepId === "after-auto")).toBe(true);

      const { events: t } = await loadTranscriptEvents(stateDir, runId);
      const gateRec = t.find(
        (e: { type: string; stepId?: string }) => e.type === "gate.resolve" && e.stepId === "gate-auto",
      );
      expect((gateRec as { data?: { by?: string } })?.data?.by).toBe("hook");
    }, 30_000);

    it("shared.merge：hook 可改写 patch 后再合并进黑板", async () => {
      events.length = 0;
      const hooks = `  hooks:
    - event: shared.merge
      program: echo
      args: ['{"decision":"modify","patch":{"verdict":"rewritten-by-hook"}}']
`;
      const yaml = workflowYaml(
        [llmStep("sh1", { result: { shared: { verdict: "orig" } } })].join("\n"),
        hooks,
      );
      const { runId } = await adapter.startWorkflow!({ yaml });
      await waitFor(events, "workflow.run.completed");

      const sharedEvents = events.filter(
        (e) => e.type === "workflow.shared.updated" && e.runId === runId,
      );
      expect(sharedEvents.length).toBeGreaterThan(0);
      const last = sharedEvents[sharedEvents.length - 1] as { shared: Record<string, unknown> };
      expect(last.shared.verdict).toBe("rewritten-by-hook");
    }, 30_000);

    it("step.settle deny：结果被翻转为失败，Run 失败并点名原因", async () => {
      events.length = 0;
      const hooks = `  hooks:
    - event: step.settle
      program: sh
      args:
        - -c
        - 'test "$STEP_ID" = "d1" && echo ''{"decision":"deny","reason":"settle-block"}'' || true'
`;
      // on_failure: fail 固定失败语义：避免机器级 heal 策略在 deny 后介入改写错误
      const yaml = workflowYaml(
        [
          `    - id: d1\n      type: llm\n      prompt: d1\n      on_failure: fail\n      inputs: {"result":{"text":"ok"}}`,
        ].join("\n"),
        hooks,
      );
      const { runId } = await adapter.startWorkflow!({ yaml });
      const failed = await waitFor(events, "workflow.run.failed");
      expect(failed.error).toContain("settle-block");

      const settled = events.find(
        (e) => e.type === "workflow.step.settled" && e.stepId === "d1",
      ) as { status?: string; error?: string } | undefined;
      expect(settled?.status).toBe("failed");
      expect(String(settled?.error ?? "")).toContain("settle-block");

      const { events: t } = await loadTranscriptEvents(stateDir, runId);
      expect(t.some((e: { type: string }) => e.type === "hook.deny")).toBe(true);
    }, 30_000);
  });
});
