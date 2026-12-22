#!/usr/bin/env node
/**
 * Mock Workflow ACP agent — 工作流演示内核。
 *
 * 实现最小 ACP v1 + 工作流扩展（docs/workflow-kernel-spec.md）：
 * - 标准：initialize / session/new / session/prompt / session/cancel
 * - 扩展通知：agent/event → 统一 AgentEvent（workflow.*）
 * - 扩展方法：workflow/start / workflow/abort / workflow/resolve_gate /
 *   workflow/capabilities
 *
 * 演示：DAG 并发（router → 并行 review×2 → synthesize）、shared vision 合并、
 * 一次 approval gate。
 */

import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const PROTOCOL_VERSION = 1;

let nextId = 1;
const cancelledSessions = new Set();
const pendingGates = new Map();
let activeRun = null;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function agentEvent(event) {
  notify("agent/event", event);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sessionUpdate(sessionId, update) {
  notify("session/update", { sessionId, update });
}

async function runDemoWorkflow(sessionId, userText) {
  const cancelled = () => cancelledSessions.has(sessionId);
  const runId = `wf-run-${nextId++}`;
  activeRun = { runId, sessionId };

  agentEvent({
    type: "workflow.capabilities",
    stepTypes: ["script", "task", "llm", "doc_edit", "approval", "sub_workflow"],
    features: ["shared_vision", "max_concurrency", "gates"],
  });

  agentEvent({
    type: "workflow.run.started",
    runId,
    workflowName: "mock-parallel-review",
    maxConcurrency: 2,
  });

  sessionUpdate(sessionId, {
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: `规划工作流 Run ${runId}：路由 → 并行评审 → 门禁 → 汇总\n` },
  });
  await sleep(120);

  sessionUpdate(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: {
      type: "text",
      text: `已启动工作流演示（请求：「${userText.slice(0, 60)}」）。\n\n`,
    },
  });

  // step: router
  const dRouter = `disp-${nextId++}`;
  agentEvent({
    type: "workflow.step.dispatched",
    runId,
    stepId: "router",
    dispatchId: dRouter,
    stepType: "llm",
  });
  await sleep(180);
  const shared0 = {
    vision_append: `目标：${userText.slice(0, 80) || "（空请求）"}`,
    router: { plan: "parallel-review", match: true },
  };
  agentEvent({
    type: "workflow.step.settled",
    runId,
    stepId: "router",
    dispatchId: dRouter,
    status: "succeeded",
    output: { text: JSON.stringify({ shared: shared0 }), shared: shared0 },
  });
  agentEvent({ type: "workflow.shared.updated", runId, shared: { ...shared0 } });
  if (cancelled()) return "cancelled";

  // parallel reviews (concurrency = 2)
  const reviews = ["security", "quality"];
  const disp = reviews.map(() => `disp-${nextId++}`);
  for (let i = 0; i < reviews.length; i++) {
    agentEvent({
      type: "workflow.step.dispatched",
      runId,
      stepId: `review-${reviews[i]}`,
      dispatchId: disp[i],
      stepType: "llm",
    });
  }
  agentEvent({
    type: "workflow.run.updated",
    runId,
    status: "running",
    steps: [
      { id: "router", type: "llm", status: "succeeded" },
      { id: "review-security", type: "llm", status: "running" },
      { id: "review-quality", type: "llm", status: "running" },
      { id: "gate", type: "approval", status: "pending" },
      { id: "synthesize", type: "llm", status: "pending" },
    ],
  });
  await sleep(220);

  let shared = { ...shared0 };
  for (let i = 0; i < reviews.length; i++) {
    const patch = {
      vision_append: `${reviews[i]} 视角：无阻塞问题`,
      [`review_${reviews[i]}`]: { ok: true, notes: `${reviews[i]} pass` },
    };
    shared = {
      ...shared,
      ...patch,
      vision_append: [shared.vision_append, patch.vision_append].filter(Boolean).join("\n\n"),
    };
    agentEvent({
      type: "workflow.step.settled",
      runId,
      stepId: `review-${reviews[i]}`,
      dispatchId: disp[i],
      status: "succeeded",
      output: { shared: patch },
    });
    agentEvent({ type: "workflow.shared.updated", runId, shared: { ...shared } });
  }
  if (cancelled()) return "cancelled";

  // approval gate
  const gateId = `gate-${nextId++}`;
  agentEvent({
    type: "workflow.run.updated",
    runId,
    status: "awaiting_gate",
    steps: [
      { id: "router", type: "llm", status: "succeeded" },
      { id: "review-security", type: "llm", status: "succeeded" },
      { id: "review-quality", type: "llm", status: "succeeded" },
      { id: "gate", type: "approval", status: "running" },
      { id: "synthesize", type: "llm", status: "pending" },
    ],
  });
  agentEvent({
    type: "workflow.gate.requested",
    request: {
      id: gateId,
      runId,
      stepId: "gate",
      question: "是否合并并行评审结果并继续汇总？",
      options: ["approved", "rejected"],
      token: `tok-${gateId}`,
    },
  });

  sessionUpdate(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "等待人工门禁决议（壳侧 Gate 弹窗）…\n" },
  });

  // 等待壳侧 workflow/resolve_gate（Gate 弹窗）；无人值守（截图/CI）设 VCA_AUTO_GATE=1 自动放行
  let decision;
  if (process.env.VCA_AUTO_GATE === "1") {
    await sleep(300);
    decision = "approved";
  } else {
    decision = await new Promise((resolveGate) => {
      pendingGates.set(gateId, resolveGate);
      const poll = setInterval(() => {
        if (cancelledSessions.has(sessionId)) {
          clearInterval(poll);
          resolveGate(null);
        } else if (!pendingGates.has(gateId)) {
          // 已由 workflow/resolve_gate 解锁（promise 已 resolve），仅需停止轮询
          clearInterval(poll);
        }
      }, 120);
    });
  }
  if (cancelled()) return "cancelled";
  agentEvent({ type: "workflow.gate.resolved", gateId, decision });
  if (decision !== "approved") {
    agentEvent({ type: "workflow.run.failed", runId, error: `gate rejected: ${decision}` });
    activeRun = null;
    return "end_turn";
  }

  const dSyn = `disp-${nextId++}`;
  agentEvent({
    type: "workflow.step.dispatched",
    runId,
    stepId: "synthesize",
    dispatchId: dSyn,
    stepType: "llm",
  });
  await sleep(160);
  const finalShared = {
    ...shared,
    vision_append: `${shared.vision_append}\n\n汇总：并行评审通过，可交付。`,
    verdict: "accept",
  };
  agentEvent({
    type: "workflow.step.settled",
    runId,
    stepId: "synthesize",
    dispatchId: dSyn,
    status: "succeeded",
    output: { text: "Executive summary: all clear.", shared: finalShared },
  });
  agentEvent({ type: "workflow.shared.updated", runId, shared: finalShared });

  agentEvent({ type: "workflow.run.completed", runId, status: "completed" });

  sessionUpdate(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: {
      type: "text",
      text:
        "\n工作流完成。Shared vision 摘要：\n\n```\n" +
        String(finalShared.vision_append) +
        "\n```\n",
    },
  });

  activeRun = null;
  return "end_turn";
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;

  if (id !== undefined && method === undefined) {
    return;
  }

  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: false,
          workflow: {
            start: true,
            abort: true,
            resolveGate: true,
            capabilities: true,
          },
        },
        authMethods: [],
      });
      break;

    case "session/new":
      reply(id, {
        sessionId: `mock-wf-${nextId++}`,
        modes: {
          currentModeId: "workflow",
          availableModes: [{ id: "workflow", name: "工作流" }],
        },
        models: {
          currentModelId: "mock/workflow",
          availableModels: [{ modelId: "mock/workflow", name: "Mock Workflow" }],
        },
      });
      break;

    case "session/set_mode":
    case "session/set_model":
      reply(id, {});
      break;

    case "session/prompt": {
      const sessionId = params?.sessionId ?? "";
      const text = (params?.prompt ?? []).map((b) => (b?.type === "text" ? b.text : "")).join(" ");
      runDemoWorkflow(sessionId, text)
        .then((stopReason) => {
          if (cancelledSessions.delete(sessionId)) {
            reply(id, { stopReason: "cancelled" });
          } else {
            reply(id, { stopReason });
          }
        })
        .catch((err) => replyError(id, -32000, String(err)));
      break;
    }

    case "session/cancel":
      if (params?.sessionId) cancelledSessions.add(params.sessionId);
      break;

    case "workflow/capabilities":
      reply(id, {
        stepTypes: ["script", "task", "llm", "doc_edit", "approval", "sub_workflow"],
        features: ["shared_vision", "max_concurrency", "gates", "sub_workflow"],
      });
      break;

    case "workflow/start": {
      const runId = `wf-run-${nextId++}`;
      reply(id, { runId });
      agentEvent({
        type: "workflow.run.started",
        runId,
        workflowName: params?.workflowName ?? "adhoc",
        maxConcurrency: 4,
      });
      break;
    }

    case "workflow/abort": {
      const runId = params?.runId;
      if (activeRun?.runId === runId) activeRun = null;
      agentEvent({ type: "workflow.run.failed", runId: runId ?? "unknown", error: "aborted" });
      reply(id, {});
      break;
    }

    case "workflow/resolve_gate": {
      const gateId = params?.gateId;
      const decision = params?.decision ?? null;
      if (gateId && pendingGates.has(gateId)) {
        pendingGates.get(gateId)(decision);
        pendingGates.delete(gateId);
      }
      // gate.resolved 由演示流程在决议生效后统一发出（单一事件源）
      reply(id, {});
      break;
    }

    default:
      if (id !== undefined && id !== null) {
        replyError(id, -32601, `Method not found: ${method}`);
      }
  }
});

rl.on("close", () => process.exit(0));
