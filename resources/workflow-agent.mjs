#!/usr/bin/env node
/**
 * Workflow ACP kernel — VAS 内嵌真工作流内核（docs/workflow-kernel-spec.md）。
 *
 * 执行面：resources/workflow-engine（随包内嵌引擎）——真实 DSL 解析/校验、DAG 并发调度、
 * shared vision 合并、approval 门禁、sub_workflow 嵌套、retries/on_failure、
 * transcript JSONL。
 *
 * ACP 表面：
 * - 标准：initialize / session/new / session/prompt / session/cancel
 * - 扩展通知：agent/event → 统一 AgentEvent（workflow.*）
 * - 扩展方法：workflow/start / workflow/abort / workflow/resolve_gate /
 *   workflow/capabilities / workflow/patch（活图 applyLivePatch）
 *
 * llm/task 步骤是 Host hook（与参考引擎同构）：
 * - `inputs.result` 存在 → 结构化脚本结果（可发布 shared / vision_append）
 * - task 步声明 `kernel`（或 inputs.kernel / params.reviewTask）→ Host
 *   `host/run_ephemeral_task` 跑 ephemeral 聊天内核（带工具）；失败回落
 *   `WORKFLOW_TASK_CMD` / Host LLM
 * - `WORKFLOW_LLM_CMD` 环境变量 → 以组合 prompt 走 stdin 调外部命令，stdout 为结果
 * - 其余 → 确定性本地执行器（返回摘要 text）
 * on_failure: heal 走同一套 Host LLM（WORKFLOW_LLM_ROUTES / WORKFLOW_LLM_CMD）修补失败步骤后重派。
 * knowledge 步骤是只读 Host hook（host/knowledge/retrieve）：scope 按步骤声明 →
 * params/shared CollabScope.knowledge → loop.json → Host 设置默认；remote fail-closed → 空。
 * 组合 prompt 按规范分区 `## Shared vision` / `## Upstream step outputs`，
 * 并写入 transcript（llm.request / task.request）供回放校验。
 * params.reviewTask：无种子 __seed__ 时注入首个 tool-capable task 步（用户确认的 kernel/model）。
 *
 * 启动参数：`--state-dir=<dir>`（transcript/state 目录，默认 <cwd>/.vca/workflow-state）
 *          `--max-active-runs=N`（跨 Run 预算，默认 4，sub_workflow 计入）
 *          `--settings-file=<path>`（机器级 settings.json：scriptPolicy / 失败策略 / capability 绑定）
 */

import readline from "node:readline";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Coordinator } from "./workflow-engine/engine/coordinator.js";
import { createDesktopExecutor } from "./workflow-engine/engine/executor.js";
import { computeReady, isGatePass, isRunComplete, readLiveGuards } from "./workflow-engine/engine/engine.js";
import { parseWorkflow, validateWorkflow, engineCapabilities, isSeedlessWorkflow, sanitizeWorkflowHooks } from "./workflow-engine/engine/models.js";
import { createWorkflowHookGate } from "./workflow-hooks.mjs";
import { extractSharedPatch } from "./workflow-engine/engine/shared-vision.js";
import { appendTranscriptEvent, truncateTranscriptText } from "./workflow-engine/engine/transcript.js";
import { composePrompt, collectSucceededStepOutputs, substWorkflowText } from "./workflow-engine/engine/prompt-subst.js";
import {
  completeWithRoute,
  parseRoutes,
  pickRoute,
} from "./workflow-llm-client.mjs";
import { healLiveWorkflow } from "./workflow-heal.mjs";
import {
  prepareDocEdit,
  readWorkspaceDocument,
  stripModelFences,
  writeEditedDocument,
} from "./workflow-doc-edit.mjs";
import { resolveStepRoute } from "./workflow-step-route.mjs";
import { buildUnifyOutputPrompt, scrubOutputTraces } from "./workflow-output-voice.mjs";
import {
  defaultMachineSettings,
  normalizeMachineSettings,
} from "./workflow-machine-settings.mjs";
import {
  scoreSuperviseDifficulty,
  explainSuperviseDifficulty,
  resolveSupervisorRoute,
  supervisorMode,
  supervisorTierEffort,
} from "./workflow-supervisor-route.mjs";
import {
  addBudgetUsage,
  checkBudgetExceeded,
  createBudgetUsage,
  estimateTextTokens,
} from "./workflow-budget.mjs";
import {
  bindCollabPeer,
  readLoopCollabScope,
  resolveCollabRootFromEnv,
} from "./workflow-collab-peer.mjs";

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const PROTOCOL_VERSION = 1;
const AGENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_TEMPLATES_DIR = path.join(AGENT_DIR, "workflow-templates");

let nextId = 1;
const cancelledSessions = new Set();
/** runId → RunContext（父子 lineage / 子 Run 登记 / 已请求门禁） */
const runs = new Map();
/** Host 反向请求 pending：id → { resolve, reject } */
const hostPending = new Map();
let hostReqId = 1;

const stateDirArg = process.argv.find((a) => a.startsWith("--state-dir="));
const maxActiveArg = process.argv.find((a) => a.startsWith("--max-active-runs="));
const settingsFileArg = process.argv.find((a) => a.startsWith("--settings-file="));
const MAX_ACTIVE_RUNS = Math.max(1, Number(maxActiveArg?.split("=")[1]) || 4);

/** Host 注入的 capability→provider 路由（含 apiKey）；缺省空表。 */
const hostLlmRoutes = parseRoutes(process.env.WORKFLOW_LLM_ROUTES);

function loadMachineSettingsSync() {
  const file = settingsFileArg?.split("=").slice(1).join("=");
  if (!file) return defaultMachineSettings();
  try {
    const raw = JSON.parse(fsSync.readFileSync(file, "utf8"));
    return normalizeMachineSettings(raw);
  } catch {
    return defaultMachineSettings();
  }
}

/** 进程启动时读一次；运行中改设置不热更新本进程。 */
const machineSettings = loadMachineSettingsSync();

/**
 * 调度期路由解析的本地绑定：显式传入 host 路由表 / 机器设置 / 本次运行档位。
 * 实现见 ./workflow-step-route.mjs（纯函数，可单测）。
 */
function resolveStepModelRoute(step, tier) {
  return resolveStepRoute(step, { hostRoutes: hostLlmRoutes, machineSettings, tier });
}

/**
 * transcript 归因：llm/task/doc_edit 步骤解析出的 { model, provider }。
 * 路由不可得时留空（宁缺毋滥，旧记录同样无这两个字段）。
 */
function stepModelAttribution(step, tier) {
  if (!step || (step.type !== "llm" && step.type !== "task" && step.type !== "doc_edit")) return {};
  const route = resolveStepModelRoute(step, tier);
  if (!route) return {};
  const out = {};
  if (typeof route.model === "string" && route.model) out.model = route.model;
  if (typeof route.provider === "string" && route.provider) out.provider = route.provider;
  return out;
}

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

/** 向 Host（VAS 主进程）发 JSON-RPC 请求并等待应答。 */
function hostRequest(method, params, timeoutMs = 12 * 60_000) {
  const id = `host-${hostReqId++}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      hostPending.delete(id);
      reject(new Error(`host request timeout: ${method}`));
    }, timeoutMs);
    hostPending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    send({ jsonrpc: "2.0", id, method, params: params ?? {} });
  });
}

function settleHostPending(msg) {
  if (msg?.id === undefined || msg?.method !== undefined) return false;
  const key = String(msg.id);
  const pending = hostPending.get(key);
  if (!pending) return false;
  hostPending.delete(key);
  if (msg.error) {
    pending.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
  } else {
    pending.resolve(msg.result);
  }
  return true;
}

/** 从 step / inputs / run.params.reviewTask 解析聊天内核钩子。 */
function resolveTaskKernelHook(step, context) {
  const inputs = step?.inputs && typeof step.inputs === "object" ? step.inputs : {};
  const params = context?.params ?? context?.run?.params ?? {};
  const review =
    params.reviewTask && typeof params.reviewTask === "object" ? params.reviewTask : null;
  const kernel =
    (typeof step?.kernel === "string" && step.kernel.trim()) ||
    (typeof inputs.kernel === "string" && inputs.kernel.trim()) ||
    (typeof review?.kernel === "string" && review.kernel.trim()) ||
    "";
  if (!kernel) return null;
  const model =
    (typeof step?.model === "string" && step.model.trim()) ||
    (typeof inputs.model === "string" && inputs.model.trim()) ||
    (typeof review?.model === "string" && review.model.trim()) ||
    undefined;
  // 只读策略：步骤 inputs 优先，其次 reviewTask；缺省 auto（历史行为）。
  const policyRaw =
    inputs.permissionPolicy ??
    inputs.permission_policy ??
    step?.permissionPolicy ??
    review?.permissionPolicy;
  const permissionPolicy = policyRaw === "readonly" ? "readonly" : "auto";
  return { kernel, model: model || undefined, permissionPolicy };
}

function buildReviewTaskSeedPatchFromParams(reviewTask, problem) {
  const id = String(reviewTask?.id ?? "review-task")
    .replace(/[^a-z0-9-]/gi, "-")
    .toLowerCase() || "review-task";
  const kernel = String(reviewTask?.kernel ?? "").trim();
  if (!kernel) return null;
  const model =
    typeof reviewTask?.model === "string" && reviewTask.model.trim()
      ? reviewTask.model.trim()
      : undefined;
  const prompt =
    (typeof reviewTask?.prompt === "string" && reviewTask.prompt.trim()) ||
    String(problem ?? "").trim() ||
    "Review the current project with filesystem tools.";
  const target =
    typeof reviewTask?.target === "string" && reviewTask.target.trim()
      ? reviewTask.target.trim()
      : undefined;
  const permissionPolicy =
    reviewTask?.permissionPolicy === "auto" ? "auto" : "readonly";
  return {
    rationale: "inject tool-capable review task (user-confirmed kernel)",
    add: [
      {
        id,
        type: "task",
        deps: [],
        prompt,
        capability: "analysis",
        kernel,
        ...(model ? { model } : {}),
        inputs: {
          kernel,
          ...(model ? { model } : {}),
          ...(target ? { target } : {}),
          review: true,
          permissionPolicy,
        },
      },
    ],
  };
}
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}

/* ---------------- 事件映射（引擎状态 → 统一协议） ---------------- */

function mapRunStatus(status) {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "aborted":
    case "rejected":
      return "cancelled";
    case "running":
      return "running";
    default:
      return "pending";
  }
}

function mapTaskStatus(status) {
  switch (status) {
    case "in_progress":
      return "running";
    case "completed":
      return "succeeded";
    case "failed":
      return "failed";
    case "skipped":
      return "skipped";
    case "superseded":
      return "superseded";
    default:
      return "pending";
  }
}

function pickStepModelRoute(task) {
  const fromResult =
    task?.result && typeof task.result === "object" && typeof task.result.modelRoute === "string"
      ? task.result.modelRoute
      : undefined;
  if (fromResult) return fromResult;
  const hit = task?.dispatches
    ?.slice()
    .reverse()
    .find((d) => d.result && typeof d.result === "object" && typeof d.result.modelRoute === "string");
  return hit?.result?.modelRoute;
}

function stepsSnapshot(run, workflow) {
  return workflow.spec.steps.map((s) => {
    const task = run.tasks[s.id];
    const modelRoute = pickStepModelRoute(task);
    return {
      id: s.id,
      type: s.type,
      status: mapTaskStatus(task?.status),
      title: s.role || s.type,
      deps: Array.isArray(s.deps) ? s.deps : [],
      ...(typeof s.role === "string" && s.role ? { role: s.role } : {}),
      ...(typeof s.capability === "string" && s.capability ? { capability: s.capability } : {}),
      ...(typeof s.model === "string" && s.model ? { model: s.model } : {}),
      ...(s.unify_output === true ? { unifyOutput: true } : {}),
      ...(modelRoute ? { modelRoute } : {}),
      ...(task?.error ? { error: String(task.error) } : {}),
    };
  });
}

/**
 * 聊天通道收到自然语言时，生成最小无种子 YAML（空 steps + 监督者生长）。
 * problem/prompt 由 startRun 的 params 注入，不写入 YAML 字面量以免转义问题。
 */
function seedlessYamlFromNaturalLanguage(problem) {
  // metadata.name 仅允许 [a-z0-9-]+；中文任务名用短 hash，避免校验失败
  const raw = String(problem ?? "").trim();
  let hash = 0;
  for (let i = 0; i < raw.length; i++) hash = (hash * 33 + raw.charCodeAt(i)) >>> 0;
  const name = `nl-${hash.toString(36).slice(0, 10) || "prompt"}`;
  return `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: ${name}
  labels:
    vas-supervisor: "on"
    vas-dynamic: seedless
spec:
  dynamic:
    mode: seedless
    seedless: true
  supervisor:
    enabled: true
    seedless: true
    requireApproval: false
    capability: analysis
    maxSteps: 32
    maxPatchesPerRun: 24
    maxAddsPerPatch: 6
  steps: []
`;
}

function supervisorEnabled(workflow) {
  const labels = workflow?.metadata?.labels ?? {};
  if (labels["vas-supervisor"] === "on" || labels["vas-supervisor"] === true) return true;
  const spec = workflow?.spec?.supervisor;
  return !!(spec && (spec.enabled === true || spec.enabled === "on"));
}

function supervisorCapability(workflow) {
  const spec = workflow?.spec?.supervisor;
  if (spec && typeof spec.capability === "string" && spec.capability) return spec.capability;
  return "analysis";
}

/** 独立监督者子工作流 ref（.vca/workflows 或内置 templates）。 */
function supervisorRef(workflow) {
  const spec = workflow?.spec?.supervisor;
  if (spec && typeof spec.ref === "string" && spec.ref.trim()) return spec.ref.trim();
  const label = workflow?.metadata?.labels?.["vas-supervisor-ref"];
  if (typeof label === "string" && label.trim()) return label.trim();
  return null;
}

function supervisorRequireApproval(workflow) {
  const spec = workflow?.spec?.supervisor;
  return !!(spec && (spec.requireApproval === true || spec.require_approval === true));
}

function emitRunUpdated(ctx, status) {
  const live = ctx.coordinator.getWorkflow?.() ?? ctx.workflow;
  if (live) ctx.workflow = live;
  const run = ctx.coordinator.getRun();
  agentEvent({
    type: "workflow.run.updated",
    runId: ctx.runId,
    status,
    steps: stepsSnapshot(run, ctx.workflow),
  });
}

const SUPERVISOR_SYSTEM = `You are a workflow supervisor for a live (seedless-capable) dynamic graph.
After each settled step — or at seed time (__seed__) on an empty graph — decide whether to grow or reshape the workflow.
Reply with a single JSON object and nothing else (no markdown).
Schema:
{"noop":true}
or
{"rationale":"short reason","add":[{"id":"...","type":"llm|task|script|approval","deps":["..."],"prompt":"...","capability":"analysis"}],"rewrite":[{"id":"...","prompt":"..."}],"remove":["pending-or-aborted-id"],"supersede":["succeeded-id-to-retire"]}
Rules:
- You MAY add new steps that depend on Succeeded or Skipped steps (and on other pending/new ids in the same patch).
- Pending steps: free to add / rewrite / remove.
- Running steps: do not rewrite/remove directly in JSON alone — the runtime aborts them first; you may still request rewrite/remove/supersede and the engine will abort then apply.
- Succeeded steps: NEVER physically delete; use supersede with a new id in add if you need a replacement.
- Prefer noop unless empty seed graph, failure, missing coverage, or clear optimization.
- Keep ids [a-z0-9-]+; no cycles; type in script|task|llm|approval|sub_workflow.
- Do not invent provider/model names; use capability for llm/task.
- Respect guards (maxSteps / maxPatchesPerRun / maxAddsPerPatch) reported in the user message.`;

/**
 * 自反馈监督者：settle 后按需活图改图（空图可生长；达护栏停）。
 * 优先跑 spec.supervisor.ref 子工作流；失败则回落内联 LLM / 启发式。
 * requireApproval 时先发 gate，用户确认后再 apply。
 */
async function maybeRunSupervisor(ctx, settledStepId, result) {
  const releaseHold = () => {
    if (!ctx.pendingSupervisorGate) {
      ctx.coordinator.setGrowthHold?.(false);
    }
  };
  // 已有监督者在跑：保留 hold，由进行中的 finally 释放
  if (ctx.supervisorBusy || ctx.pendingSupervisorGate) return;
  if (ctx.done) {
    releaseHold();
    return;
  }
  const wf = ctx.coordinator.getWorkflow?.() ?? ctx.workflow;
  if (!supervisorEnabled(wf) && !isSeedlessWorkflow(wf)) {
    releaseHold();
    return;
  }
  // 无种子空图：即使未显式 vas-supervisor=on 也允许首包生长
  if (!supervisorEnabled(wf) && !(isSeedlessWorkflow(wf) && settledStepId === "__seed__")) {
    releaseHold();
    return;
  }
  const run = ctx.coordinator.getRun();
  if (!run || run.status === "completed" || run.status === "failed" || run.status === "cancelled" || run.status === "aborted") {
    releaseHold();
    return;
  }
  const guards = readLiveGuards(wf);
  if ((run.livePatchCount ?? 0) >= guards.maxPatchesPerRun) {
    releaseHold();
    return;
  }
  if ((wf.spec?.steps?.length ?? 0) >= guards.maxSteps) {
    releaseHold();
    return;
  }

  ctx.supervisorBusy = true;
  ctx.coordinator.setGrowthHold?.(true);
  try {
    const liveWf = ctx.coordinator.getWorkflow?.() ?? wf;
    const liveRun = ctx.coordinator.getRun() ?? run;
    // 运行难度档（难度维）：步骤按 capability@tier 解析绑定，故该值必须**与监督路径无关**地刷新
    // —— 内联与子工作流两条路径都在这里统一更新（否则 mode=workflow 时档位永远停在基线）。
    // seed 轮次的 hard 表示「空图需强监督」，不是任务难度，故不参与判定。
    if (settledStepId !== "__seed__") {
      ctx.runTier = scoreSuperviseDifficulty({
        settledStepId,
        result,
        run: liveRun,
        workflow: liveWf,
      });
    }
    const topology = stepsSnapshot(liveRun, liveWf);
    const problem = String(liveRun.params?.problem ?? liveRun.params?.prompt ?? "");
    const outcome = result.success ? "succeeded" : "failed";
    const settleError = result.error ? String(result.error).slice(0, 300) : "";
    const user = [
      `Settled step: ${settledStepId}`,
      `Outcome: ${outcome}${settleError ? ` error=${settleError}` : ""}`,
      `Guards: maxSteps=${guards.maxSteps} maxPatchesPerRun=${guards.maxPatchesPerRun} maxAddsPerPatch=${guards.maxAddsPerPatch} livePatchCount=${liveRun.livePatchCount ?? 0} stepCount=${liveWf.spec?.steps?.length ?? 0}`,
      `Current topology:\n${JSON.stringify(topology, null, 2)}`,
      `Shared vision keys: ${Object.keys(liveRun.shared ?? {}).join(", ") || "(none)"}`,
      `Problem/prompt: ${JSON.stringify(problem)}`,
    ].join("\n\n");

    let patch = null;
    const mode = supervisorMode(liveWf);
    const ref = supervisorRef(liveWf);
    const tryRef = mode === "workflow" || (mode === "auto" && !!ref);
    if (mode === "workflow" && !ref) {
      agentEvent({
        type: "notify",
        level: "warning",
        message: "supervisor mode=workflow but ref is empty; falling back to inline",
      });
    }
    if (tryRef && ref) {
      try {
        patch = await runSupervisorSubWorkflow(ctx, {
          ref,
          settledStepId,
          outcome,
          settleError,
          problem,
          topology,
        });
      } catch (err) {
        agentEvent({
          type: "notify",
          level: "warning",
          message: `supervisor sub-workflow failed, falling back: ${String(err?.message ?? err)}`,
        });
      }
    }

    if (!patch && mode !== "workflow") {
      patch = await runSupervisorInline(ctx, liveWf, user, settledStepId, result, liveRun);
    } else if (!patch && mode === "workflow") {
      // workflow 模式强制 ref；失败后再回落内联以免空图卡死
      patch = await runSupervisorInline(ctx, liveWf, user, settledStepId, result, liveRun);
    }
    if (!patch || patch.noop) {
      if (settledStepId === "__seed__" && Object.keys(ctx.coordinator.getRun()?.tasks ?? {}).length === 0) {
        agentEvent({
          type: "notify",
          level: "warning",
          message: "seedless supervisor returned noop on empty graph",
        });
      }
      return;
    }

    if (supervisorRequireApproval(liveWf)) {
      requestSupervisorApproval(ctx, patch);
      // supervisorBusy / growthHold 保持到 gate 决议
      return;
    }
    await applySupervisorResult(ctx, patch);
  } catch (err) {
    agentEvent({
      type: "notify",
      level: "warning",
      message: `supervisor error: ${String(err?.message ?? err)}`,
    });
  } finally {
    if (!ctx.pendingSupervisorGate) {
      ctx.supervisorBusy = false;
      ctx.coordinator.setGrowthHold?.(false);
      void ctx.coordinator.safeTick?.();
    }
  }
}

async function runSupervisorInline(ctx, wf, user, settledStepId, result, run) {
  // 注意：ctx.runTier 已在 maybeRunSupervisor 统一刷新（两条监督路径共用），此处只算
  // 监督者**自身**路由所需的档位。
  const expl = explainSuperviseDifficulty({
    settledStepId,
    result,
    run,
    workflow: wf,
  });
  const tier = expl.tier;
  const resolved = resolveSupervisorRoute({
    workflow: wf,
    tier,
    hostRoutes: hostLlmRoutes,
    pickRoute,
    defaultCapability: supervisorCapability(wf),
  });
  let route = resolved.route;
  if (resolved.synthetic || (route && !route.apiKey && !route.baseURL)) {
    // 钉死但无可用凭证：回落 capability / 默认
    route =
      pickRoute(hostLlmRoutes, { capability: resolved.capability || supervisorCapability(wf) }) ??
      pickRoute(hostLlmRoutes, {});
  }
  void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
    type: "supervisor.route",
    data: {
      tier: resolved.tier,
      via: resolved.via,
      provider: resolved.provider,
      model: resolved.model,
      capability: resolved.capability,
      // effort 档位（tier→VAS 五档映射）与打档理由
      effort: supervisorTierEffort(tier),
      reason: expl.reason,
    },
  });
  let text = "";
  if (route) {
    meterBudget(ctx, { tokens: estimateTextTokens(`${SUPERVISOR_SYSTEM}\n\n${user}`) });
    const completed = await completeWithRoute(route, `${SUPERVISOR_SYSTEM}\n\n${user}`, {
      sessionId: ctx.runId,
    });
    if (!completed.ok) {
      agentEvent({
        type: "notify",
        level: "warning",
        message: `supervisor LLM failed: ${completed.error ?? "unknown"}`,
      });
      return null;
    }
    text = completed.text ?? "";
    meterBudget(ctx, { tokens: estimateTextTokens(text) });
  } else if (process.env.WORKFLOW_LLM_CMD) {
    meterBudget(ctx, { tokens: estimateTextTokens(`${SUPERVISOR_SYSTEM}\n\n${user}`) });
    const out = await runExternalLlm(process.env.WORKFLOW_LLM_CMD, `${SUPERVISOR_SYSTEM}\n\n${user}`, undefined);
    // 外部命令若 stdout 已是 JSON 对象，runExternalLlm 会 parse 成 object
    if (out && typeof out === "object" && (Array.isArray(out.add) || out.noop === true || out.supervisor_patch)) {
      return parseSupervisorPatch(JSON.stringify(out));
    }
    text = llmTextFromExternal(out);
  } else if (!result.success) {
    const retryId = `supervise-retry-${settledStepId}`.replace(/[^a-z0-9-]/gi, "-").toLowerCase();
    if (!run.tasks[retryId]) {
      return {
        rationale: `local heuristic: retry analysis after ${settledStepId} failure`,
        add: [
          {
            id: retryId,
            type: "llm",
            capability: "analysis",
            deps: [settledStepId],
            prompt: `The step "${settledStepId}" failed with: ${String(result.error ?? "unknown").slice(0, 300)}. Propose a recovery plan for $PROBLEM.`,
          },
        ],
      };
    }
    return null;
  } else {
    return null;
  }
  return parseSupervisorPatch(text);
}

async function runSupervisorSubWorkflow(ctx, args) {
  const yaml = await resolveSubWorkflowYaml(args.ref, ctx.coordinator.getRun()?.params ?? {}, ctx.cwd);
  const child = await startRun(ctx.sessionId, {
    yaml,
    params: {
      ...(ctx.coordinator.getRun()?.params ?? {}),
      settledStepId: args.settledStepId,
      outcome: args.outcome,
      settleError: args.settleError,
      problem: args.problem,
      topologyJson: JSON.stringify(args.topology, null, 2),
    },
    parentRunId: ctx.runId,
    rootRunId: ctx.rootRunId,
    cwd: ctx.cwd,
  });
  const result = await child.done;
  if (result.status !== "completed") {
    throw new Error(`supervisor run ${result.status}`);
  }
  const shared = result.shared ?? {};
  if (shared.supervisor_patch && typeof shared.supervisor_patch === "object") {
    const p = shared.supervisor_patch;
    if (p.noop === true) return { noop: true };
    return {
      rationale: typeof p.rationale === "string" ? p.rationale : undefined,
      add: Array.isArray(p.add) ? p.add : [],
      rewrite: Array.isArray(p.rewrite) ? p.rewrite : [],
      remove: Array.isArray(p.remove) ? p.remove : [],
      supersede: Array.isArray(p.supersede) ? p.supersede : [],
    };
  }
  if (typeof shared.text === "string") return parseSupervisorPatch(shared.text);
  return { noop: true };
}

function requestSupervisorApproval(ctx, patch) {
  const id = `gate-supervisor-patch-${Date.now()}`;
  const summary = JSON.stringify({
    rationale: patch.rationale,
    add: (patch.add ?? []).map((s) => s.id),
    rewrite: (patch.rewrite ?? []).map((s) => s.id),
    remove: patch.remove ?? [],
    supersede: patch.supersede ?? [],
  });
  ctx.pendingSupervisorGate = { id, patch, stepId: "__supervisor_patch__" };
  agentEvent({
    type: "workflow.gate.requested",
    request: {
      id,
      runId: ctx.runId,
      stepId: "__supervisor_patch__",
      question: `监督者建议改图：${patch.rationale ?? "（无说明）"}\n${summary.slice(0, 800)}`,
      options: ["apply", "reject"],
      token: `supervisor-${ctx.runId}`,
    },
  });
  emitRunUpdated(ctx, "awaiting_gate");
  void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
    type: "supervisor.gate",
    data: { gateId: id, rationale: patch.rationale },
  });
}

function resolvePendingSupervisorGate(ctx, gateId, decision) {
  const pending = ctx.pendingSupervisorGate;
  if (!pending) return false;
  const gid = String(gateId ?? "");
  const match =
    gid === pending.id ||
    gid === pending.stepId ||
    gid === "supervisor-patch" ||
    gid.startsWith("gate-supervisor-patch");
  if (!match) return false;
  ctx.pendingSupervisorGate = null;
  ctx.supervisorBusy = false;
  agentEvent({
    type: "workflow.gate.resolved",
    gateId: pending.id,
    decision: decision ?? null,
  });
  const ok = /^(apply|approved|approve|pass|yes|ok)$/i.test(String(decision ?? ""));
  if (ok) {
    void applySupervisorResult(ctx, pending.patch).finally(() => {
      ctx.coordinator.setGrowthHold?.(false);
      void ctx.coordinator.safeTick?.();
    });
  } else {
    ctx.coordinator.setGrowthHold?.(false);
    agentEvent({
      type: "notify",
      level: "info",
      message: "监督者改图已拒绝",
    });
    emitRunUpdated(ctx, mapRunStatus(ctx.coordinator.getRun()?.status ?? "running"));
    void ctx.coordinator.safeTick?.();
  }
  void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
    type: "supervisor.gate.resolve",
    data: { gateId: pending.id, decision: decision ?? null, applied: ok },
  });
  return true;
}

/* ---------------- per-run 成本预算 ---------------- */

/** 累计本地估算用量（无 budget 时零开销直通）。 */
function meterBudget(ctx, delta) {
  if (!ctx?.budget || !ctx.budgetUsage) return;
  addBudgetUsage(ctx.budgetUsage, delta);
}

function budgetSnapshot(ctx) {
  return {
    used: { tokens: ctx.budgetUsage.tokens, cost: ctx.budgetUsage.cost },
    limits: { ...ctx.budget },
  };
}

/**
 * settle 边界的预算闸：超限且仍有剩余工作时暂停新派发（dispatchHold），
 * 转 awaiting_input 等用户经 workflow/resolve_gate 决议 —— 不静默失败也不直接 fail。
 */
function maybeBudgetGate(ctx, stepId, dispatchId, attr) {
  if (!ctx.budget || ctx.budgetWaived || ctx.pendingBudgetGate || ctx.done) return;
  const verdict = checkBudgetExceeded(ctx.budget, ctx.budgetUsage);
  if (!verdict.exceeded) return;
  const run = ctx.coordinator.getRun();
  // 没有剩余工作时 run 即将自然收尾，挂门反而得不到决议
  if (!run || isRunComplete(run)) return;
  ctx.coordinator.setDispatchHold?.(true);
  const id = `gate-budget-${Date.now()}`;
  ctx.pendingBudgetGate = { id };
  const overText = verdict.over
    .map((o) => (o.kind === "tokens" ? `tokens 已用 ${o.used} / 上限 ${o.limit}` : `cost 已用 ${o.used} / 上限 ${o.limit}`))
    .join("；");
  agentEvent({
    type: "workflow.gate.requested",
    request: {
      id,
      runId: ctx.runId,
      stepId: "__budget__",
      question: `本次运行已超出成本预算（${overText}，本地估算，不作计费依据）。继续则本次运行不再受预算限制；或中止运行。`,
      options: ["continue", "abort"],
      token: `budget-${ctx.runId}`,
      kind: "budget",
    },
  });
  emitRunUpdated(ctx, "awaiting_input");
  void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
    type: "budget.exceeded",
    stepId,
    ...(dispatchId ? { dispatchId } : {}),
    ...(attr?.model ? { model: attr.model } : {}),
    ...(attr?.provider ? { provider: attr.provider } : {}),
    data: { ...budgetSnapshot(ctx), over: verdict.over },
  });
}

/** 预算门决议：continue = 本次运行放行（不再限）；其余 = 中止。 */
function resolvePendingBudgetGate(ctx, gateId, decision) {
  const pending = ctx.pendingBudgetGate;
  if (!pending) return false;
  const gid = String(gateId ?? "");
  const match = gid === pending.id || gid === "__budget__" || gid.startsWith("gate-budget-");
  if (!match) return false;
  ctx.pendingBudgetGate = null;
  const ok = /^(continue|approved|approve|pass|yes|ok|apply)$/i.test(String(decision ?? ""));
  agentEvent({ type: "workflow.gate.resolved", gateId: pending.id, decision: decision ?? null });
  void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
    type: "budget.resolved",
    data: { ...budgetSnapshot(ctx), decision: decision ?? null, waived: ok },
  });
  if (ok) {
    ctx.budgetWaived = true;
    ctx.coordinator.setDispatchHold?.(false);
    emitRunUpdated(ctx, mapRunStatus(ctx.coordinator.getRun()?.status ?? "running"));
    void ctx.coordinator.safeTick?.();
  } else {
    void abortRunTree(ctx.runId, "budget exceeded");
  }
  return true;
}

function parseSupervisorPatch(text) {  const raw = String(text ?? "").trim();
  if (!raw) return { noop: true };
  let json = raw;
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) json = fence[1].trim();
  try {
    const obj = JSON.parse(json);
    if (!obj || typeof obj !== "object") return { noop: true };
    if (obj.noop === true) return { noop: true };
    if (obj.shared?.supervisor_patch && typeof obj.shared.supervisor_patch === "object") {
      return parseSupervisorPatch(JSON.stringify(obj.shared.supervisor_patch));
    }
    if (obj.supervisor_patch && typeof obj.supervisor_patch === "object") {
      return parseSupervisorPatch(JSON.stringify(obj.supervisor_patch));
    }
    return {
      rationale: typeof obj.rationale === "string" ? obj.rationale : undefined,
      add: Array.isArray(obj.add) ? obj.add : [],
      rewrite: Array.isArray(obj.rewrite) ? obj.rewrite : [],
      remove: Array.isArray(obj.remove) ? obj.remove : [],
      supersede: Array.isArray(obj.supersede) ? obj.supersede : [],
    };
  } catch {
    return { noop: true };
  }
}

async function applySupervisorResult(ctx, patch) {
  const empty =
    (!patch.add || patch.add.length === 0) &&
    (!patch.rewrite || patch.rewrite.length === 0) &&
    (!patch.remove || patch.remove.length === 0) &&
    (!patch.supersede || patch.supersede.length === 0);
  if (empty) return;
  const applied = typeof ctx.coordinator.applyLivePatch === "function"
    ? await ctx.coordinator.applyLivePatch(patch)
    : ctx.coordinator.applySupervisorPatch(patch);
  if (!applied.ok) {
    agentEvent({
      type: "notify",
      level: "warning",
      message: `supervisor patch rejected: ${applied.error}`,
    });
    return;
  }
  ctx.workflow = ctx.coordinator.getWorkflow() ?? ctx.workflow;
  const run = ctx.coordinator.getRun();
  const steps = stepsSnapshot(run, ctx.workflow);
  const diff = {
    add: (patch.add ?? []).map((s) => (typeof s === "string" ? s : s?.id)).filter(Boolean),
    rewrite: (patch.rewrite ?? []).map((s) => (typeof s === "string" ? s : s?.id)).filter(Boolean),
    remove: (patch.remove ?? []).map((s) => (typeof s === "string" ? s : s)).filter(Boolean),
    supersede: (patch.supersede ?? []).map((s) => (typeof s === "string" ? s : s)).filter(Boolean),
  };
  agentEvent({
    type: "workflow.spec.patched",
    runId: ctx.runId,
    rationale: applied.rationale ?? patch.rationale,
    steps,
    diff,
  });
  emitRunUpdated(ctx, mapRunStatus(run.status));
  void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
    type: "supervisor.patch",
    data: {
      rationale: applied.rationale ?? patch.rationale,
      stepIds: steps.map((s) => s.id),
      diff,
    },
  });
}

/* ---------------- llm / task Host hook ---------------- */
// composePrompt：见 workflow-engine/engine/prompt-subst.js（{{param}} / $NAME / 别名）

async function runKernelBackedTask(step, context, prompt, signal) {
  const hook = resolveTaskKernelHook(step, context);
  if (!hook) return null;
  const cwd = context?.cwd || process.cwd();
  // 步骤级技能：`inputs.skills` 是单个目录路径（相对项目 / 绝对）；宿主会再过滤已发现技能。
  const skillsRaw = step?.inputs?.skills;
  const skills =
    typeof skillsRaw === "string" && skillsRaw.trim() ? [skillsRaw.trim()] : [];
  // 1) Host ephemeral 聊天内核（生产路径）
  try {
    const result = await hostRequest(
      "host/run_ephemeral_task",
      {
        kernel: hook.kernel,
        model: hook.model,
        prompt,
        cwd,
        permissionPolicy: hook.permissionPolicy,
        ...(skills.length ? { skills } : {}),
        stepId: step.id,
        ...(context?.runId ? { runId: context.runId } : {}),
        ...(context?.dispatchId ? { dispatchId: context.dispatchId } : {}),
        // 期 4：isolated 步骤由壳分配独立工作树（非 git 项目壳会降级并明示）
        ...(step.workspace === 'isolated' ? { workspace: 'isolated' } : {}),
      },
      12 * 60_000,
    );
    if (result && typeof result === "object") {
      if (result.ok === false) {
        // Host 未配置时回落；其它错误上抛
        if (/not configured/i.test(String(result.error ?? ""))) {
          /* fall through */
        } else {
          return { ok: false, error: String(result.error ?? "ephemeral task failed") };
        }
      } else {
        const text = typeof result.text === "string" ? result.text : JSON.stringify(result);
        return {
          ok: true,
          output: {
            text,
            shared: {
              review: text,
              review_kernel: hook.kernel,
              ...(hook.model ? { review_model: hook.model } : {}),
            },
            vision_append: text,
            kernel: hook.kernel,
            ...(hook.model ? { model: hook.model } : {}),
          },
        };
      }
    }
  } catch (err) {
    const msg = String(err?.message ?? err);
    // 测试/无 Host 应答：继续 WORKFLOW_TASK_CMD
    if (!/timeout|not supported|Method not supported|EPIPE/i.test(msg)) {
      agentEvent({
        type: "notify",
        level: "warning",
        message: `ephemeral task host failed, falling back: ${msg.slice(0, 200)}`,
      });
    }
  }
  // 2) WORKFLOW_TASK_CMD：stdin JSON → stdout JSON/text（单测 / 无 GUI）
  if (process.env.WORKFLOW_TASK_CMD) {
    const payload = JSON.stringify({
      kernel: hook.kernel,
      model: hook.model ?? null,
      prompt,
      cwd,
      stepId: step.id,
    });
    const out = await runExternalLlm(process.env.WORKFLOW_TASK_CMD, payload, signal);
    if (out && typeof out === "object") {
      const text =
        typeof out.text === "string"
          ? out.text
          : typeof out.shared?.review === "string"
            ? out.shared.review
            : JSON.stringify(out);
      return {
        ok: true,
        output: {
          ...out,
          text,
          shared: {
            ...(typeof out.shared === "object" && out.shared ? out.shared : {}),
            review: text,
            review_kernel: hook.kernel,
            ...(hook.model ? { review_model: hook.model } : {}),
          },
          kernel: hook.kernel,
          ...(hook.model ? { model: hook.model } : {}),
        },
      };
    }
    const text = typeof out === "string" ? out : String(out ?? "");
    return {
      ok: true,
      output: {
        text,
        shared: { review: text, review_kernel: hook.kernel },
        kernel: hook.kernel,
      },
    };
  }
  return null;
}

async function runDocEditStep(step, context, signal, tier, meter) {
  const cwd = context.cwd || process.cwd();
  const prepared = prepareDocEdit({
    step,
    params: context.params,
    stepOutputs: context.stepOutputs,
    readDocument: (filePath) => readWorkspaceDocument(cwd, filePath),
  });
  if (prepared.error) return { ok: false, error: prepared.error };
  meter?.({ tokens: estimateTextTokens(prepared.prompt) });
  const route = resolveStepModelRoute(step, tier);
  if (!route?.hostRoute && !process.env.WORKFLOW_LLM_CMD) {
    return { ok: false, error: "文档修改节点需要可用的模型路由" };
  }
  let revised = "";
  if (route?.hostRoute) {
    const completed = await completeWithRoute(route.hostRoute, prepared.prompt, {
      signal,
      sessionId: context.runId,
    });
    if (!completed.ok) return { ok: false, error: completed.error };
    revised = stripModelFences(completed.text);
  } else {
    const external = await runExternalLlm(process.env.WORKFLOW_LLM_CMD, prepared.prompt, signal);
    revised = stripModelFences(typeof external === "string" ? external : external?.text ?? "");
  }
  if (!revised.trim()) return { ok: false, error: "文档修改节点没有得到改写正文" };
  meter?.({ tokens: estimateTextTokens(revised) });
  if (step?.unify_output === true) {
    revised = await unifyVoiceText(revised, route, signal, context.runId);
  }
  let written = "";
  if (prepared.writePath) {
    try {
      written = writeEditedDocument(cwd, prepared.writePath, revised, prepared.sourceKind);
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  }
  return {
    ok: true,
    output: {
      text: revised,
      document: revised,
      suggestions: prepared.suggestions,
      ...(written ? { path: written } : {}),
    },
  };
}

/** 与 src/main/awf-task-dispatch.ts buildAwfExternalRef 保持同一格式（取消 RPC 需要相同 ref）。 */
function awfExternalRef(runId, stepId, dispatchId) {
  const part = (value) => {
    const text = typeof value === "string" ? value : "";
    const safe = text.replace(/[^A-Za-z0-9._:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
    return safe || "na";
  };
  const base = `vas:run:${part(runId)}:step:${part(stepId)}`;
  const ref = dispatchId ? `${base}:dispatch:${part(dispatchId)}` : base;
  return ref.slice(0, 240);
}

/**
 * `dispatch: awf-executor` 的 Host hook：
 * - 只提交远端，不在本机兜底执行；失败即步骤失败；
 * - transcript 落 awf.dispatch / awf.settle（taskId/externalRef/status/attempts…）；
 * - 本地 abort 时额外发 host/awf/cancel，让 Host DELETE queued 远端任务。
 */
async function runAwfTaskStep(kind, step, context, prompt, signal, stateDir) {
  const runId = context.runId;
  const stepId = step.id;
  const dispatchId =
    typeof context.dispatchId === "string" && context.dispatchId ? context.dispatchId : undefined;
  const externalRef = awfExternalRef(runId, stepId, dispatchId);
  const options =
    step.dispatch_options && typeof step.dispatch_options === "object" ? step.dispatch_options : {};
  const capability =
    (typeof step.capability === "string" && step.capability.trim()) ||
    (typeof step.role === "string" && step.role.trim()) ||
    (kind === "task" ? "task" : "coding");
  const deadlineSec =
    typeof options.deadline_sec === "number"
      ? options.deadline_sec
      : typeof step.timeout === "number"
        ? Math.round(step.timeout)
        : undefined;
  const labels =
    options.labels && typeof options.labels === "object" && !Array.isArray(options.labels)
      ? options.labels
      : undefined;
  const permissionPolicy =
    (typeof options.permission_policy === "string" && options.permission_policy.trim()) ||
    (typeof step.inputs?.permission_policy === "string" && step.inputs.permission_policy.trim()) ||
    undefined;

  const params = {
    runId,
    stepId,
    ...(dispatchId ? { dispatchId } : {}),
    externalRef,
    prompt,
    kind,
    capability,
    ...(labels ? { labels } : {}),
    ...(deadlineSec ? { deadline_sec: deadlineSec } : {}),
    ...(permissionPolicy ? { permission_policy: permissionPolicy } : {}),
  };
  const timeoutMs = Math.min(86_400_000, ((deadlineSec ?? 300) + 120) * 1000);
  let aborted = signal?.aborted === true;
  const onAbort = () => {
    aborted = true;
    void hostRequest("host/awf/cancel", { externalRef }).catch(() => {});
  };
  if (!aborted) signal?.addEventListener?.("abort", onAbort, { once: true });

  let res = null;
  let rpcError = null;
  if (!aborted) {
    try {
      res = await hostRequest("host/awf/task", params, timeoutMs);
    } catch (err) {
      rpcError = String(err?.message ?? err).slice(0, 500);
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
    }
  } else {
    res = { ok: false, status: "aborted", error: "aborted", externalRef, attempts: 0 };
  }

  const status = aborted
    ? "aborted"
    : typeof res?.status === "string"
      ? res.status
      : rpcError
        ? "error"
        : res?.ok === false
          ? "failed"
          : "done";
  const taskId = res?.taskId != null ? String(res.taskId) : undefined;
  const attempts = typeof res?.attempts === "number" ? res.attempts : 0;
  const errorText = rpcError ?? (typeof res?.error === "string" ? res.error : undefined);

  await appendTranscriptEvent(stateDir, runId, {
    type: "awf.dispatch",
    stepId,
    ...(dispatchId ? { dispatchId } : {}),
    data: {
      ...(taskId ? { taskId } : {}),
      externalRef,
      ...(capability ? { capability } : {}),
      ...(labels ? { labels } : {}),
      ...(deadlineSec ? { deadlineSec } : {}),
      status,
    },
  });
  await appendTranscriptEvent(stateDir, runId, {
    type: "awf.settle",
    stepId,
    ...(dispatchId ? { dispatchId } : {}),
    data: {
      ...(taskId ? { taskId } : {}),
      externalRef,
      status,
      attempts,
      ...(typeof res?.claimedBy === "string" ? { claimedBy: res.claimedBy } : {}),
      ...(res?.truncated === true ? { truncated: true } : {}),
      ...(errorText ? { error: errorText.slice(0, 400) } : {}),
    },
  });

  if (rpcError) return { ok: false, error: rpcError };
  if (res?.ok !== true || status !== "done") {
    return { ok: false, error: errorText || "远端任务执行失败" };
  }
  return {
    ok: true,
    output: {
      text:
        typeof res?.output === "string"
          ? res.output
          : res?.output != null
            ? JSON.stringify(res.output)
            : "",
      ...(res?.truncated === true ? { truncated: true } : {}),
      awf: {
        externalRef,
        ...(taskId ? { taskId } : {}),
        status,
        attempts,
        ...(typeof res?.claimedBy === "string" ? { claimedBy: res.claimedBy } : {}),
      },
    },
  };
}

async function runAgentStep(kind, step, context, signal, stateDir, tier, meter) {
  const prompt = composePrompt(step, context);
  meter?.({ tokens: estimateTextTokens(prompt) });
  // 跨机器执行：把组合后的 prompt 交给 Host 提交到 AWF；本机不再跑一遍。
  if (step?.dispatch === "awf-executor") {
    return runAwfTaskStep(kind, step, context, prompt, signal, stateDir);
  }
  const route = resolveStepModelRoute(step, tier);
  const modelRouteLabel = route
    ? route.hostRoute?.route ?? `${route.provider}/${route.model}`
    : null;
  const kernelHook = kind === "task" ? resolveTaskKernelHook(step, context) : null;
  // 归因：dispatchId 由 coordinator 经 context 传入；model/provider 取路由解析结果
  const attribution = {
    ...(typeof context?.dispatchId === "string" ? { dispatchId: context.dispatchId } : {}),
    ...(route?.model ? { model: route.model } : {}),
    ...(route?.provider ? { provider: route.provider } : {}),
  };
  await appendTranscriptEvent(stateDir, context.runId, {
    type: kind === "task" ? "task.request" : "llm.request",
    stepId: step.id,
    ...attribution,
    data: {
      prompt: truncateTranscriptText(prompt),
      ...(modelRouteLabel ? { modelRoute: modelRouteLabel } : {}),
      ...(kernelHook
        ? { taskKernel: kernelHook.kernel, taskModel: kernelHook.model ?? null }
        : {}),
      capability: step.capability ?? null,
      // 本次路由所依据的难度档（可解释）：运行难度档由监督者评估刷新
      tier: tier ?? "standard",
    },
  });

  const inputs = step.inputs ?? {};
  let output;
  if (inputs.delay_ms) {
    await sleep(Math.min(Number(inputs.delay_ms) || 0, 60_000), signal);
  }
  if (signal.aborted) return { ok: false, error: "aborted" };

  if (inputs.result !== undefined) {
    // 脚本结果：可为 { shared } / { vision_append } / { text }（§3 语义由引擎 extractSharedPatch 解析）
    output = inputs.result;
  } else if (kind === "task" && kernelHook) {
    const kernelResult = await runKernelBackedTask(step, context, prompt, signal);
    if (kernelResult) {
      if (!kernelResult.ok) return kernelResult;
      output = kernelResult.output;
    } else if (route?.hostRoute) {
      // 无 Host/CMD：回落 Host LLM（无工具），仍写出 review shared
      const completed = await completeWithRoute(route.hostRoute, prompt, {
        signal,
        sessionId: context.runId,
      });
      if (!completed.ok) return { ok: false, error: completed.error };
      output = {
        text: completed.text,
        shared: { review: completed.text, review_kernel: kernelHook.kernel, review_via: "host-llm-fallback" },
        vision_append: completed.text,
        kernel: kernelHook.kernel,
        modelRoute: modelRouteLabel,
      };
    } else if (process.env.WORKFLOW_LLM_CMD) {
      output = await runExternalLlm(process.env.WORKFLOW_LLM_CMD, prompt, signal);
    } else {
      output = {
        text: `[local-task:${step.id} kernel=${kernelHook.kernel}] ${prompt.split("\n")[0].slice(0, 120)}`,
        shared: {
          review: `[local stub] kernel=${kernelHook.kernel}`,
          review_kernel: kernelHook.kernel,
        },
        kernel: kernelHook.kernel,
      };
    }
  } else if (route?.hostRoute) {
    const completed = await completeWithRoute(route.hostRoute, prompt, {
      signal,
      sessionId: context.runId,
    });
    if (!completed.ok) return { ok: false, error: completed.error };
    // 尝试解析 JSON 结构化输出（shared / vision_append）
    try {
      const parsed = JSON.parse(completed.text);
      output = typeof parsed === "object" && parsed !== null ? parsed : { text: completed.text };
    } catch {
      output = { text: completed.text, modelRoute: modelRouteLabel };
    }
    if (modelRouteLabel && typeof output === "object" && output !== null && !output.modelRoute) {
      output = { ...output, modelRoute: modelRouteLabel };
    }
  } else if (process.env.WORKFLOW_LLM_CMD) {
    output = await runExternalLlm(process.env.WORKFLOW_LLM_CMD, prompt, signal);
  } else {
    const routeHint = modelRouteLabel ? ` route=${modelRouteLabel}` : "";
    output = {
      text: `[local:${step.id}${routeHint}] ${prompt.split("\n")[0].slice(0, 120)}`,
      ...(modelRouteLabel ? { modelRoute: modelRouteLabel } : {}),
    };
  }

  if (step?.unify_output === true) {
    output = await applyUnifiedVoice(output, route, signal, context.runId);
  }

  meter?.({ tokens: estimateTextTokens(JSON.stringify(output)) });
  await appendTranscriptEvent(stateDir, context.runId, {
    type: kind === "task" ? "task.response" : "llm.response",
    stepId: step.id,
    ...attribution,
    data: {
      output: truncateTranscriptText(JSON.stringify(output)),
      ...(modelRouteLabel ? { modelRoute: modelRouteLabel } : {}),
      ...(kernelHook
        ? { taskKernel: kernelHook.kernel, taskModel: kernelHook.model ?? null }
        : {}),
    },
  });
  return { ok: true, output };
}

/** 外部 LLM 命令：prompt 走 stdin，stdout 为 text（可为 JSON 结构化结果）。 */
function runExternalLlm(cmd, prompt, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, { shell: true, signal });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`llm cmd exited ${code}: ${err.slice(0, 200)}`));
      const text = out.trim();
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve({ text });
      }
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

async function unifyVoiceText(text, route, signal, sessionId) {
  let next = String(text ?? "");
  if (route?.hostRoute && next.trim()) {
    const completed = await completeWithRoute(route.hostRoute, buildUnifyOutputPrompt(next), {
      signal,
      sessionId,
    });
    if (completed.ok && typeof completed.text === "string" && completed.text.trim()) {
      next = stripModelFences(completed.text);
    }
  }
  return scrubOutputTraces(next);
}

async function applyUnifiedVoice(output, route, signal, sessionId) {
  if (typeof output === "string") return unifyVoiceText(output, route, signal, sessionId);
  if (!output || typeof output !== "object") return output;
  const next = { ...output };
  for (const key of ["text", "markdown", "content", "document"]) {
    if (typeof next[key] === "string" && next[key].trim()) {
      next[key] = await unifyVoiceText(next[key], route, signal, sessionId);
    }
  }
  return next;
}

function llmTextFromExternal(out) {
  if (typeof out === "string") return out;
  if (out && typeof out === "object") {
    if (typeof out.yaml === "string") return out.yaml;
    if (typeof out.text === "string") return out.text;
  }
  return "";
}

async function designHealYaml(prompt, yaml, sessionId) {
  const composed = `${prompt}\n\nCurrent workflow:\n${yaml}`;
  const route = pickRoute(hostLlmRoutes, { capability: "analysis" }) ?? pickRoute(hostLlmRoutes, {});
  if (route) {
    const completed = await completeWithRoute(route, composed, { sessionId });
    if (!completed.ok) throw new Error(completed.error ?? "heal LLM 失败");
    return completed.text;
  }
  if (process.env.WORKFLOW_LLM_CMD) {
    const out = await runExternalLlm(process.env.WORKFLOW_LLM_CMD, composed, undefined);
    const text = llmTextFromExternal(out);
    if (!text.trim()) throw new Error("heal LLM 命令无 YAML 输出");
    return text;
  }
  throw new Error("heal handler unavailable: 未配置 WORKFLOW_LLM_ROUTES 或 WORKFLOW_LLM_CMD");
}

/* ---------------- Run 生命周期 ---------------- */

function activeRunCount() {
  let n = 0;
  for (const ctx of runs.values()) if (!ctx.done) n++;
  return n;
}

/** 把上次成功步骤标成 completed，使 tick 从失败步骤继续。 */
function seedBreakpointResume(run, resume) {
  const tasks = { ...(run.tasks ?? {}) };
  const now = new Date().toISOString();
  for (const item of resume.completed ?? []) {
    const stepId = typeof item?.stepId === "string" ? item.stepId : "";
    if (!stepId || !tasks[stepId]) continue;
    const prev = tasks[stepId];
    tasks[stepId] = {
      ...prev,
      status: "completed",
      error: undefined,
      dispatches: [
        {
          id: `resume-seed-${stepId}`,
          stepId,
          status: "succeeded",
          attempt: 1,
          phase: "execute",
          startedAt: now,
          completedAt: now,
          result: item.output ?? { resumed: true },
        },
      ],
    };
  }
  return {
    ...run,
    tasks,
    shared: { ...(resume.shared ?? {}), ...(run.shared ?? {}) },
    status: "running",
    error: undefined,
    completedAt: undefined,
  };
}

function resolveSubWorkflowYaml(ref, params, cwd) {
  const inline = params?.workflows?.[ref];
  if (typeof inline === "string") return Promise.resolve(inline);
  const localPath = path.join(cwd, ".vca", "workflows", `${ref}.yaml`);
  return fs.readFile(localPath, "utf8").catch(async () => {
    const bundled = path.join(BUNDLED_TEMPLATES_DIR, `${ref}.yaml`);
    try {
      return await fs.readFile(bundled, "utf8");
    } catch {
      throw new Error(`sub_workflow ref not found: ${ref} (tried ${localPath} and bundled templates)`);
    }
  });
}

/**
 * 启动一次 Run。返回 { runId, done }（done 在 run 结束时 resolve）。
 * yaml / workflowName 二选一；sub_workflow 嵌套同样走这里（带 lineage）。
 */
async function startRun(sessionId, { yaml, workflowName, params, parentRunId, rootRunId, cwd, resume }) {
  if (activeRunCount() >= MAX_ACTIVE_RUNS) {
    throw new Error(`capability_denied: maximum active runs (${MAX_ACTIVE_RUNS}) reached`);
  }
  let content = yaml;
  if (!content && workflowName) {
    content = await fs.readFile(path.join(cwd, ".vca", "workflows", `${workflowName}.yaml`), "utf8");
  }
  if (!content) throw new Error("workflow/start 需要 yaml 或 workflowName");

  const workflow = await parseWorkflow(content);
  // 能力协商：metadata.requires 缺失 → 明确 capability_missing，不静默跳过（§8）
  const validation = validateWorkflow(workflow);
  if (!validation.ok) {
    const missing = validation.errors.filter((e) => e.code === "capability_missing");
    if (missing.length > 0) {
      throw new Error(
        `capability_missing: ${missing.map((e) => e.message).join("; ")}`,
      );
    }
    throw new Error(
      `workflow validation failed: ${validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
    );
  }

  const runParams = {
    ...(params ?? {}),
    workspaceRoot: params?.workspaceRoot ?? cwd,
  };
  // 工作流 hook 链：环境变量层（WORKFLOW_HOOKS，组织/测试注入）在前、
  // YAML spec.hooks 在后；首个 deny 短路 → 环境层天然先行决策。
  const envHooks = (() => {
    const raw = process.env.WORKFLOW_HOOKS;
    if (!raw) return [];
    try {
      return sanitizeWorkflowHooks(JSON.parse(raw));
    } catch {
      return [];
    }
  })();
  const hookGate = createWorkflowHookGate([...envHooks, ...(workflow.spec.hooks ?? [])], {
    cwd,
    sessionId,
  });
  const coordinator = new Coordinator({
    maxConcurrency: 8,
    tickInterval: 50,
    heartbeatTimeout: 600_000,
    failurePolicy: {
      defaultRetries: machineSettings.defaultRetries,
      defaultOnFailure: machineSettings.defaultOnFailure,
    },
    hookGate,
  });
  const runId = `wf-run-${nextId++}`;
  const ctx = {
    runId,
    sessionId,
    workflow,
    coordinator,
    hookGate,
    parentRunId,
    rootRunId: rootRunId ?? parentRunId ?? runId,
    children: new Set(),
    requestedGates: new Set(),
    done: false,
    cwd,
    // 本次运行的难度档（难度维）：步骤按 capability@tier 解析绑定。
    // 基线 standard（= 渲染层预览所用的档位），随后由监督者的每次评估刷新。
    runTier: "standard",
    // 归因：dispatchId → 派发时刻的 { stepId, model, provider }，
    // settle/hook 事件据此补齐归因（tier 在 settle 前可能已被监督者刷新）。
    dispatchAttrs: new Map(),
    // per-run 预算：spec.budget（sanitize 后）+ 本地估算用量 + 超限门状态
    budget: workflow.spec?.budget ?? null,
    budgetUsage: createBudgetUsage(),
    budgetWaived: false,
    pendingBudgetGate: null,
    stateDir: stateDirArg ? stateDirArg.split("=")[1] : path.join(cwd, ".vca", "workflow-state"),
  };
  coordinator.setOnHeal(async ({ workflow: live, stepId, error }) => {
    void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
      type: "heal.start",
      stepId,
      data: { error: String(error ?? "").slice(0, 400) },
    });
    const outcome = await healLiveWorkflow({
      workflow: live,
      stepId,
      error,
      designYaml: async (prompt, yaml) => {
        meterBudget(ctx, { tokens: estimateTextTokens(prompt) + estimateTextTokens(yaml) });
        const text = await designHealYaml(prompt, yaml, ctx.runId);
        meterBudget(ctx, { tokens: estimateTextTokens(text) });
        return text;
      },
    });
    if (outcome.workflow) {
      ctx.workflow = outcome.workflow;
      void appendTranscriptEvent(ctx.stateDir, ctx.runId, { type: "heal.apply", stepId });
    } else {
      void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
        type: "heal.fail",
        stepId,
        data: { error: String(outcome.error ?? "heal failed").slice(0, 400) },
      });
    }
    return outcome;
  });

  const name = workflow.metadata?.name ?? workflowName ?? "adhoc";
  const executor = buildExecutor(ctx);
  const run = await coordinator.init(workflow, executor, runParams, {
    parentRunId,
    rootRunId: ctx.rootRunId,
    coordinatorId: `coord-${name}`,
  });
  if (resume && Array.isArray(resume.completed)) {
    const seeded = seedBreakpointResume(run, resume);
    await coordinator.resume(workflow, seeded, executor);
  }
  // run.id 由引擎 createRun 分配，对外事件统一用它
  ctx.runId = run.id;
  runs.set(run.id, ctx);
  if (parentRunId) runs.get(parentRunId)?.children.add(run.id);

  // 统一收尾：run:complete / run:fail / abortRunTree 共用（引擎 abortRun 不发事件）
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const finish = (r, status, error) => {
    if (ctx.done) return;
    ctx.done = true;
    // Run 终结时收回未决议的预算门（否则已完成的 Run 还挂着等待中的审批卡）
    if (ctx.pendingBudgetGate) {
      agentEvent({ type: "workflow.gate.resolved", gateId: ctx.pendingBudgetGate.id, decision: null });
      ctx.pendingBudgetGate = null;
    }
    const sharedSnap = { ...(r?.shared ?? ctx.coordinator.getRun()?.shared ?? {}) };
    if (status === "completed") {
      agentEvent({ type: "workflow.run.completed", runId: r.id, status: "completed" });
      emitRunUpdated(ctx, "completed");
      void appendTranscriptEvent(ctx.stateDir, r.id, { type: "run.complete", data: { status: "completed" } });
    } else {
      const aborted = status === "cancelled";
      const msg = String(error ?? "aborted");
      agentEvent({ type: "workflow.run.failed", runId: r.id, error: msg });
      emitRunUpdated(ctx, mapRunStatus(r.status));
      void appendTranscriptEvent(ctx.stateDir, r.id, {
        type: aborted ? "run.abort" : "run.fail",
        data: { error: msg },
      });
    }
    runs.delete(r.id);
    resolveDone({ runId: r.id, status, shared: sharedSnap });
  };
  ctx.finish = finish;

  {
    coordinator.on("run:complete", (r) => {
      finish(r, "completed");
    });
    coordinator.on("run:fail", (r, error) => {
      // coordinator 完成态 emit 通常只传 run；从 failed tasks 回填真实错误，避免 UI 只见 unknown error
      let msg = error == null ? "" : String(error?.message ?? error);
      if (!msg && r?.tasks && typeof r.tasks === "object") {
        const parts = [];
        for (const [stepId, task] of Object.entries(r.tasks)) {
          if (task?.status !== "failed") continue;
          const detail = task.error != null && String(task.error).trim() ? String(task.error) : "failed";
          parts.push(`${stepId}: ${detail}`);
        }
        if (parts.length > 0) msg = parts.join("; ");
      }
      msg = msg || "unknown error";
      finish(r, msg === "aborted" ? "cancelled" : "failed", msg);
    });
    coordinator.on("task:dispatch", (stepId, dispatchId) => {
      const step = ctx.workflow.spec.steps.find((s) => s.id === stepId);
      const attr = stepModelAttribution(step, ctx.runTier);
      ctx.dispatchAttrs.set(dispatchId, { stepId, ...attr });
      agentEvent({
        type: "workflow.step.dispatched",
        runId: ctx.runId,
        stepId,
        dispatchId,
        stepType: step?.type,
      });
      emitRunUpdated(ctx, "running");
      void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
        type: "dispatch.submit",
        stepId,
        dispatchId,
        ...attr,
      });
    });
    coordinator.on("task:hook", (stepId, info) => {
      if (!info || typeof info !== "object") return;
      const denied = info.decision === "deny";
      const hookDispatchId = typeof info.dispatchId === "string" ? info.dispatchId : undefined;
      const hookAttr = hookDispatchId ? ctx.dispatchAttrs.get(hookDispatchId) : undefined;
      void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
        type: denied ? "hook.deny" : "hook.apply",
        stepId,
        ...(hookDispatchId ? { dispatchId: hookDispatchId } : {}),
        ...(hookAttr?.model ? { model: hookAttr.model } : {}),
        ...(hookAttr?.provider ? { provider: hookAttr.provider } : {}),
        data: {
          event: info.event,
          decision: info.decision,
          ...(info.reason ? { reason: String(info.reason).slice(0, 300) } : {}),
          ...(Array.isArray(info.patchKeys) ? { patchKeys: info.patchKeys } : {}),
        },
      });
      if (denied && info.event === "step.check") {
        agentEvent({
          type: "workflow.step.blocked",
          runId: ctx.runId,
          stepId,
          ...(info.reason ? { reason: String(info.reason).slice(0, 300) } : {}),
        });
      }
    });
    coordinator.on("task:settle", (stepId, dispatchId, result) => {
      const patch = extractSharedPatch(result.output);
      agentEvent({
        type: "workflow.step.settled",
        runId: ctx.runId,
        stepId,
        dispatchId,
        status: result.success ? "succeeded" : "failed",
        ...(result.output !== undefined ? { output: result.output } : {}),
        ...(result.error ? { error: String(result.error) } : {}),
      });
      if (patch) {
        // 引擎已在 settle 前合并进 run.shared，此处向壳侧推送黑板快照
        agentEvent({
          type: "workflow.shared.updated",
          runId: ctx.runId,
          shared: { ...(coordinator.getRun().shared ?? {}) },
        });
      }
      emitRunUpdated(ctx, mapRunStatus(coordinator.getRun().status));
      // 归因快照在派发时刻落盘；settle 时消费并清理（tier 漂移不影响归因）
      const settleAttr = ctx.dispatchAttrs.get(dispatchId);
      ctx.dispatchAttrs.delete(dispatchId);
      // cost 计入 run 级预算用量，随后做超限判定
      meterBudget(ctx, { cost: result.cost });
      void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
        type: "dispatch.settle",
        stepId,
        dispatchId,
        ...(settleAttr?.model ? { model: settleAttr.model } : {}),
        ...(settleAttr?.provider ? { provider: settleAttr.provider } : {}),
        data: {
          status: result.success ? "succeeded" : "failed",
          ...(result.error ? { error: String(result.error) } : {}),
        },
      });
      maybeBudgetGate(ctx, stepId, dispatchId, settleAttr);
      // settle 后检查是否有 approval 门禁到达阻塞位（hook 自动决议为异步，不阻塞 settle）
      void maybeRequestGates(ctx);
      // 同步占住 growthHold，避免同 tick 内 isRunComplete 抢先 completed
      const liveWf = ctx.coordinator.getWorkflow?.() ?? ctx.workflow;
      if (supervisorEnabled(liveWf) || isSeedlessWorkflow(liveWf)) {
        ctx.coordinator.setGrowthHold?.(true);
      }
      void maybeRunSupervisor(ctx, stepId, result);
    });
    coordinator.on("error", (error) => {
      agentEvent({
        type: "notify",
        level: "warning",
        message: `workflow tick error: ${String(error?.message ?? error)}`,
      });
    });
  }

  agentEvent({
    type: "workflow.capabilities",
    stepTypes: engineCapabilities().stepTypes,
    features: engineCapabilities().features,
  });
  // 无种子：首 tick 前强制监督者生长（settledStepId=__seed__）；与产品模式 knobs 对齐
  const seedless = isSeedlessWorkflow(workflow);
  const dynamicMode = seedless ? "seedless" : "conventional";
  agentEvent({
    type: "workflow.run.started",
    runId: run.id,
    workflowName: name,
    maxConcurrency: 8,
    topology: stepsSnapshot(coordinator.getRun() ?? run, workflow),
    dynamicMode,
  });
  const liveShared = coordinator.getRun()?.shared ?? {};
  if (resume && Object.keys(liveShared).length > 0) {
    agentEvent({ type: "workflow.shared.updated", runId: run.id, shared: { ...liveShared } });
  }
  emitRunUpdated(ctx, "running");
  void appendTranscriptEvent(ctx.stateDir, run.id, {
    type: "run.start",
    data: {
      workflowName: name,
      parentRunId,
      params: runParams,
      dynamicMode,
      ...(resume ? { resumeFrom: resume.fromRunId, retryStepId: resume.retryStepId } : {}),
    },
  });

  if (seedless && !resume) {
    ctx.coordinator.setGrowthHold?.(true);
    const reviewTask = runParams?.reviewTask;
    const reviewPatch =
      reviewTask && typeof reviewTask === "object"
        ? buildReviewTaskSeedPatchFromParams(
            reviewTask,
            runParams?.problem ?? runParams?.prompt ?? "",
          )
        : null;
    if (reviewPatch) {
      try {
        await applySupervisorResult(ctx, reviewPatch);
        void appendTranscriptEvent(ctx.stateDir, run.id, {
          type: "review.task.seed",
          data: {
            kernel: reviewTask.kernel ?? null,
            model: reviewTask.model ?? null,
            stepId: reviewPatch.add?.[0]?.id ?? "review-task",
          },
        });
      } catch (err) {
        agentEvent({
          type: "notify",
          level: "warning",
          message: `review task seed failed: ${String(err?.message ?? err)}`,
        });
        await maybeRunSupervisor(ctx, "__seed__", { success: true });
      } finally {
        ctx.coordinator.setGrowthHold?.(false);
      }
    } else {
      await maybeRunSupervisor(ctx, "__seed__", { success: true });
    }
  }

  coordinator.start();
  void maybeRequestGates(ctx);
  return { runId: run.id, done };
}

function buildExecutor(ctx) {
  const { stateDir, cwd } = ctx;
  return createDesktopExecutor({
    cwd,
    // 机器级 settings.scriptPolicy（缺省 workspace-only）
    scriptPolicy: machineSettings.scriptPolicy ?? "workspace-only",
    hooks: {
      runLlm: (step, context, stepCwd, signal) =>
        runAgentStep(
          "llm",
          step,
          { ...context, cwd: stepCwd ?? context?.cwd ?? cwd },
          signal,
          stateDir,
          ctx.runTier,
          (delta) => meterBudget(ctx, delta),
        ),
      runTask: (step, context, stepCwd, signal) =>
        runAgentStep(
          "task",
          step,
          { ...context, cwd: stepCwd ?? context?.cwd ?? cwd },
          signal,
          stateDir,
          ctx.runTier,
          (delta) => meterBudget(ctx, delta),
        ),
      runSubWorkflow: (step, context, signal) => runSubWorkflow(ctx, step, context, signal),
      runCollabPeer: (step, context, _cwd, signal) => runCollabPeerStep(ctx, step, context, signal),
      runUse: (step, context, _cwd, signal) => runUseStep(ctx, step, context, signal),
      runKnowledge: (step, context, _cwd, signal) =>
        runKnowledgeStep(ctx, step, context, signal),
      runDocEdit: (step, context, stepCwd, signal) =>
        runDocEditStep(step, { ...context, cwd: stepCwd ?? context?.cwd ?? cwd }, signal, ctx.runTier, (delta) =>
          meterBudget(ctx, delta),
        ),
    },
  });
}

/**
 * knowledge 步骤 Host hook：只读检索（绝不写 KB）。
 *
 * CollabScope 解析顺序（与咨询注入同源）：
 *   步骤 `scope`（Host 侧优先）→ params.collabScope → shared.collabScope →
 *   loop.json（params/shared.collabLoopId）→ Host 设置默认。
 * 未配置/未接线层（team 无缓存、remote）由 Host 返回空结果，步骤仍成功。
 */
async function runKnowledgeStep(ctx, step, context, signal) {
  if (signal?.aborted) return { ok: false, error: "aborted" };
  const query = typeof step?.query === "string" ? step.query.trim() : "";
  if (!query) return { ok: false, error: "knowledge 步骤需要非空 query" };
  const params = context?.params ?? {};
  const shared = context?.run?.shared ?? ctx.coordinator?.getRun?.()?.shared ?? {};
  let collabScope = params.collabScope ?? shared.collabScope;
  if (!collabScope || typeof collabScope !== "object") {
    const loopId =
      (typeof params.collabLoopId === "string" && params.collabLoopId.trim()) ||
      (typeof params.loopId === "string" && params.loopId.trim()) ||
      (typeof shared.collabLoopId === "string" && shared.collabLoopId.trim());
    const collabRoot = resolveCollabRootFromEnv();
    if (loopId && collabRoot) collabScope = readLoopCollabScope(collabRoot, loopId);
  }

  try {
    const res = await hostRequest("host/knowledge/retrieve", {
      query,
      ...(step.scope !== undefined ? { scope: step.scope } : {}),
      ...(Array.isArray(step.tags) ? { tags: step.tags } : {}),
      ...(typeof step.limit === "number" ? { limit: step.limit } : {}),
      ...(collabScope && typeof collabScope === "object" ? { collabScope } : {}),
      cwd: context?.cwd ?? ctx.cwd,
      runId: ctx.runId,
      stepId: step.id,
    });
    if (res?.ok === false) {
      return { ok: false, error: String(res?.error ?? "knowledge retrieve failed").slice(0, 500) };
    }
    const text = typeof res?.text === "string" ? res.text : "";
    const hits = Array.isArray(res?.hits) ? res.hits : [];
    return {
      ok: true,
      output: {
        text,
        hits,
        count: typeof res?.count === "number" ? res.count : hits.length,
        miss: res?.miss === true || text.length === 0,
        truncated: res?.truncated === true,
        ...(Array.isArray(res?.scope) ? { scope: res.scope } : {}),
        ...(res?.embedding && typeof res.embedding === "object"
          ? { embedding: res.embedding }
          : {}),
      },
    };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 500) };
  }
}

/**
 * use Host hook：把 `use` 步骤转成对 Host 的 `resource/use` 反向 RPC。
 *
 * 授权判定**完全在 Host 侧**（`src/main/resource-invoke.ts` → `resource-grants.ts`）。
 * 内核这一步只是转发 —— 它刻意不持有任何授权状态，也不做任何本地判断，
 * 以免出现「引擎侧认为有权、Host 侧认为无权」的第二套真相。
 *
 * action:
 * - `discover` → `resource/discover`：按 selector 查候选，返回 descriptor 列表
 * - `invoke`（缺省）→ `resource/invoke`：调用 `with.operation` + `with.args`
 */
/** use.with.args / selector 的递归变量替换（与 script.run 同一套语法）。 */
function substUseValue(value, params, stepOutputs, depth = 0) {
  if (depth > 6) return value;
  if (typeof value === "string") return substWorkflowText(value, params, stepOutputs);
  if (Array.isArray(value)) return value.map((v) => substUseValue(v, params, stepOutputs, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[k] = substUseValue(v, params, stepOutputs, depth + 1);
    }
    return out;
  }
  return value;
}

async function runUseStep(ctx, step, context, signal) {
  const action = step?.action === "discover" ? "discover" : "invoke";
  const with_ = step?.with && typeof step.with === "object" ? step.with : {};
  const params = context?.params ?? {};
  const stepOutputs = context?.stepOutputs ?? {};
  if (signal?.aborted) return { ok: false, error: "aborted" };

  try {
    if (action === "discover") {
      const res = await hostRequest("host/resource/discover", {
        resource: step?.resource ?? null,
        selector: substUseValue(with_.selector ?? with_ ?? {}, params, stepOutputs),
      });
      const list = Array.isArray(res?.resources) ? res.resources : [];
      // discover 的产出结构化，便于后续步骤按 uri 引用
      return {
        ok: true,
        output: {
          resources: list.map((r) => ({
            uri: r?.uri ?? "",
            kind: r?.kind ?? "",
            distance: r?.distance ?? "local",
            title: r?.title ?? "",
            summary: r?.summary ?? "",
          })),
          count: list.length,
        },
      };
    }

    const res = await hostRequest("host/resource/invoke", {
      uri: step?.resource ?? null,
      operation: typeof with_.operation === "string" ? substWorkflowText(with_.operation, params, stepOutputs) : "",
      args: substUseValue(with_.args ?? {}, params, stepOutputs),
      prompt: typeof with_.prompt === "string" ? with_.prompt : undefined,
      timeoutMs: step?.timeout != null ? step.timeout * 1000 : undefined,
      outputs: Array.isArray(step?.outputs) ? step.outputs : undefined,
    });
    if (res?.ok === false) {
      return { ok: false, error: res?.error ?? "resource invoke failed", code: res?.errorCode };
    }
    return {
      ok: true,
      output: {
        text: typeof res?.text === "string" ? res.text : "",
        truncated: res?.truncated === true,
        isError: res?.isError === true,
        shared: res?.shared && typeof res.shared === "object" ? res.shared : undefined,
      },
    };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 500) };
  }
}

/**
 * collab_peer Host hook：对接本机 collab loop/roster（WORKFLOW_COLLAB_DIR）。
 * 闭槽（peer.jid）立即 bind；开槽在 join gate 放行后 bind（可复用名册或合成 JID）。
 */
async function runCollabPeerStep(ctx, step, context, signal) {
  if (signal?.aborted) return { ok: false, error: "aborted" };
  const peer = step?.peer;
  if (!peer || typeof peer !== "object") {
    return { ok: false, error: "collab_peer step missing peer" };
  }
  const collabRoot = resolveCollabRootFromEnv();
  if (!collabRoot) {
    return {
      ok: false,
      error: "collab_peer 需要 Host 注入 WORKFLOW_COLLAB_DIR（与 userData/workflow/collab 对齐）",
    };
  }

  const params = context?.params ?? {};
  const shared = context?.run?.shared ?? ctx.coordinator?.getRun?.()?.shared ?? {};
  const loopId =
    (typeof params.collabLoopId === "string" && params.collabLoopId.trim()) ||
    (typeof shared.collabLoopId === "string" && shared.collabLoopId.trim()) ||
    `run-${String(ctx.runId).replace(/[^A-Za-z0-9._-]/g, "").slice(0, 12) || "local"}`;

  const slot = typeof peer.slot === "string" && peer.slot.trim() ? peer.slot.trim() : step.id;
  const role = typeof peer.role === "string" && peer.role.trim() ? peer.role.trim() : peer.kind || "peer";
  const jidFromPeer = typeof peer.jid === "string" ? peer.jid : undefined;
  const jidFromParams =
    typeof params.collabPeerJid === "string" && params.collabPeerJid.trim()
      ? params.collabPeerJid.trim()
      : undefined;
  const open = peer.open !== false && !jidFromPeer;
  const grant = Array.isArray(peer.grant) ? peer.grant.filter((g) => typeof g === "string") : undefined;

  // CollabScope：params / shared 可选；patch=deny 时拒绝 grant 含 patch
  const scopeRaw = params.collabScope ?? shared.collabScope;
  if (scopeRaw && typeof scopeRaw === "object" && scopeRaw.patch === "deny") {
    if (grant?.some((g) => g === "patch" || g === "write")) {
      return { ok: false, error: "CollabScope.patch=deny，拒绝授予 patch" };
    }
  }

  const bound = bindCollabPeer(collabRoot, {
    loopId,
    workflowName: ctx.workflow?.metadata?.name ?? ctx.runId,
    slot,
    role,
    jid: jidFromPeer || jidFromParams,
    open,
    rejoin: peer.rejoin,
    collabScope: scopeRaw && typeof scopeRaw === "object" ? scopeRaw : undefined,
  });
  if (!bound.ok) return { ok: false, error: bound.error ?? "bind collab peer failed" };

  // 回写 shared：供后续步骤 / 续跑附着
  try {
    const run = ctx.coordinator?.getRun?.();
    if (run && typeof ctx.coordinator.mergeShared === "function") {
      ctx.coordinator.mergeShared({
        collabLoopId: bound.loop.loopId,
        collabPeer: { slot: bound.slot, jid: bound.jid, role: bound.role, kind: peer.kind },
      });
    } else if (run) {
      run.shared = {
        ...(run.shared ?? {}),
        collabLoopId: bound.loop.loopId,
        collabPeer: { slot: bound.slot, jid: bound.jid, role: bound.role, kind: peer.kind },
      };
    }
  } catch {
    /* best-effort */
  }

  agentEvent({
    type: "workflow.collab.peer.bound",
    runId: ctx.runId,
    stepId: step.id,
    loopId: bound.loop.loopId,
    slot: bound.slot,
    jid: bound.jid,
    kind: peer.kind,
    grant: grant ?? [],
  });
  void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
    type: "collab.peer.bound",
    stepId: step.id,
    data: {
      loopId: bound.loop.loopId,
      slot: bound.slot,
      jid: bound.jid,
      kind: peer.kind,
      open,
    },
  });

  return {
    ok: true,
    output: {
      loopId: bound.loop.loopId,
      slot: bound.slot,
      jid: bound.jid,
      role: bound.role,
      kind: peer.kind ?? "agent",
      grant: grant ?? [],
      open,
      goals: Array.isArray(peer.goals) ? peer.goals : [],
    },
  };
}

/** sub_workflow：按 ref 加载内嵌/工作区工作流，带 lineage 嵌套执行（§2 跨 Run）。 */
async function runSubWorkflow(ctx, step, context, signal) {
  const ref = step.ref;
  if (!ref) return { ok: false, error: "sub_workflow step missing ref" };
  let child;
  try {
    const yaml = await resolveSubWorkflowYaml(ref, context.params, ctx.cwd);
    child = await startRun(ctx.sessionId, {
      yaml,
      params: context.params,
      parentRunId: ctx.runId,
      rootRunId: ctx.rootRunId,
      cwd: ctx.cwd,
    });
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
  const onAbort = () => void abortRunTree(child.runId, "parent aborted");
  signal?.addEventListener("abort", onAbort, { once: true });
  const result = await child.done;
  signal?.removeEventListener("abort", onAbort);
  if (result.status !== "completed") {
    return { ok: false, error: result.status === "cancelled" ? "aborted" : `sub_workflow ${result.status}` };
  }
  const shared = result.shared ?? {};
  return { ok: true, output: { ref, runId: child.runId, shared } };
}

/* ---------------- approval 门禁 ---------------- */

/** approval 步骤到达阻塞位（deps 全完成）时推送 workflow.gate.requested（每门禁一次）。 */
async function maybeRequestGates(ctx) {
  const run = ctx.coordinator.getRun();
  if (!run || ctx.done) return;
  const ready = new Set(computeReady(run, ctx.workflow));
  for (const [stepId, gate] of Object.entries(run.gates ?? {})) {
    if (gate.resolved || ctx.requestedGates.has(stepId)) continue;
    if (!ready.has(stepId)) continue;
    ctx.requestedGates.add(stepId);
    const stepOutputs = collectSucceededStepOutputs(run);
    const question = substWorkflowText(gate.question, run.params, stepOutputs);
    // gate.resolve：approval 门可被 hook 自动决议
    //（deny = 自动拒绝；patch.decision = 决议为指定选项，须在 options 内）
    if (ctx.hookGate?.has?.("gate.resolve") && (gate.kind ?? "approval") === "approval") {
      const d = await ctx.hookGate.run("gate.resolve", {
        runId: ctx.runId,
        stepId,
        gateId: gate.id,
        question,
        options: gate.options,
      });
      let auto = null;
      if (d?.decision === "deny") {
        auto = gate.options.find((o) => !isGatePass(gate, o)) ?? gate.options[0];
      } else if (d?.patch && typeof d.patch === "object" && typeof d.patch.decision === "string") {
        if (gate.options.includes(d.patch.decision)) auto = d.patch.decision;
      }
      if (auto) {
        try {
          ctx.coordinator.resolveGate(stepId, auto, "hook", gate.token);
        } catch {
          auto = null; // 竞态/异常：回落人工请求
        }
      }
      if (auto) {
        const passed = isGatePass(gate, auto);
        agentEvent({
          type: "workflow.gate.resolved",
          gateId: gate.id,
          decision: auto,
          by: "hook",
        });
        // 对齐 shell 决议路径：补发 approval 步骤 settle，保持事件序列完整
        agentEvent({
          type: "workflow.step.settled",
          runId: ctx.runId,
          stepId,
          dispatchId: `gate-${stepId}`,
          status: passed ? "succeeded" : "failed",
          ...(passed ? {} : { error: `gate decision: ${auto}` }),
        });
        emitRunUpdated(ctx, "running");
        void appendTranscriptEvent(ctx.stateDir, ctx.runId, {
          type: "gate.resolve",
          stepId,
          data: {
            gateId: gate.id,
            decision: auto,
            by: "hook",
            ...(d.reason ? { reason: String(d.reason).slice(0, 300) } : {}),
          },
        });
        void ctx.coordinator.safeTick?.();
        continue;
      }
    }
    agentEvent({
      type: "workflow.gate.requested",
      request: {
        id: gate.id,
        runId: ctx.runId,
        stepId,
        question,
        options: gate.options,
        token: gate.token,
        ...(gate.kind ? { kind: gate.kind } : {}),
      },
    });
    emitRunUpdated(ctx, "awaiting_gate");
  }
}

/* ---------------- 中止级联 ---------------- */

async function abortRunTree(runId, reason) {
  const ctx = runs.get(runId);
  if (!ctx) return false;
  // 级联：先停子 Run（§2 跨 Run：停父 abort 子）
  for (const childId of [...ctx.children]) {
    await abortRunTree(childId, reason);
  }
  if (ctx.done) return true;
  try {
    await ctx.coordinator.abortRun(reason);
  } catch {
    // 引擎 best-effort
  }
  // 引擎 abortRun 只标记状态不发事件，此处统一收尾
  const r = ctx.coordinator.getRun();
  if (r) ctx.finish(r, "cancelled", reason);
  return true;
}

/* ---------------- ACP 方法 ---------------- */

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  // Host 应答（无 method）：结算 hostRequest pending
  if (settleHostPending(msg)) return;
  const { id, method, params } = msg;
  if (id !== undefined && method === undefined) return;

  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: false,
          workflow: { start: true, abort: true, resolveGate: true, capabilities: true, patch: true },
        },
        authMethods: [],
      });
      break;

    case "session/new":
      reply(id, {
        sessionId: `wf-${nextId++}`,
        modes: { currentModeId: "workflow", availableModes: [{ id: "workflow", name: "工作流" }] },
        models: {
          currentModelId: "workflow/engine",
          availableModels: [{ modelId: "workflow/engine", name: "Workflow Engine" }],
        },
      });
      break;

    case "session/set_mode":
    case "session/set_model":
      reply(id, {});
      break;

    case "session/prompt": {
      const sessionId = params?.sessionId ?? "";
      const text = (params?.prompt ?? [])
        .map((b) => (b?.type === "text" ? b.text : ""))
        .join("\n")
        .trim();
      if (!text) {
        reply(id, { stopReason: "end_turn" });
        notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: "请输入任务说明，或粘贴 workflow-wise/v1 YAML，或在工具栏选用已有工作流。",
            },
          },
        });
        break;
      }
      const isYaml = text.includes("apiVersion: workflow-wise/v1");
      // 自然语言：自动落无种子动态图（监督者生长），避免「只能贴 YAML」硬拒
      const yaml = isYaml ? text : seedlessYamlFromNaturalLanguage(text);
      const runParams = isYaml ? undefined : { problem: text, prompt: text };
      if (!isYaml) {
        notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text:
                "已将自然语言任务转为「无种子动态工作流」并启动（由监督者生长步骤）。也可在工具栏选用已有工作流（含全局库）。",
            },
          },
        });
      }
      startRun(sessionId, { yaml, cwd: process.cwd(), params: runParams })
        .then(({ done }) => done)
        .then((result) => {
          if (cancelledSessions.delete(sessionId)) {
            reply(id, { stopReason: "cancelled" });
          } else {
            reply(id, { stopReason: result.status === "completed" ? "end_turn" : "refusal" });
          }
        })
        .catch((err) => replyError(id, -32000, String(err?.message ?? err)));
      break;
    }

    case "session/cancel":
      if (params?.sessionId) {
        cancelledSessions.add(params.sessionId);
        for (const ctx of runs.values()) {
          if (ctx.sessionId === params.sessionId) void abortRunTree(ctx.runId, "cancelled");
        }
      }
      break;

    case "workflow/capabilities":
      reply(id, engineCapabilities());
      break;

    case "workflow/patch": {
      const { runId, patch } = params ?? {};
      const ctx = runs.get(runId);
      if (!ctx) {
        replyError(id, -32001, `run not found: ${runId}`);
        break;
      }
      ctx.coordinator.setGrowthHold?.(true);
      applySupervisorResult(ctx, patch ?? {})
        .then(() => {
          ctx.coordinator.setGrowthHold?.(false);
          void ctx.coordinator.safeTick?.();
          reply(id, { ok: true });
        })
        .catch((err) => {
          ctx.coordinator.setGrowthHold?.(false);
          replyError(id, -32000, String(err?.message ?? err));
        });
      break;
    }

    case "workflow/start": {
      const sessionId = params?.sessionId ?? "";
      startRun(sessionId, {
        yaml: params?.yaml,
        workflowName: params?.workflowName,
        params: params?.params,
        resume: params?.resume,
        cwd: process.cwd(),
      })
        .then(({ runId }) => reply(id, { runId }))
        .catch((err) => replyError(id, -32000, String(err?.message ?? err)));
      break;
    }

    case "workflow/abort": {
      const runId = params?.runId;
      abortRunTree(runId, "aborted").then((found) => {
        if (!found) replyError(id, -32001, `run not found: ${runId}`);
        else reply(id, {});
      });
      break;
    }

    case "workflow/resolve_gate": {
      const { runId, gateId, decision } = params ?? {};
      const ctx = runs.get(runId);
      if (!ctx) {
        replyError(id, -32001, `run not found: ${runId}`);
        break;
      }
      try {
        // 预算门（非引擎 approval 步骤）
        if (resolvePendingBudgetGate(ctx, gateId, decision ?? null)) {
          reply(id, {});
          break;
        }
        // 监督者改图审批门（非引擎 approval 步骤）
        if (resolvePendingSupervisorGate(ctx, gateId, decision ?? null)) {
          reply(id, {});
          break;
        }
        const run = ctx.coordinator.getRun();
        // gateId 兼容 gate.id（gate-<stepId>）与裸 stepId
        const stepId =
          Object.keys(run.gates ?? {}).find(
            (s) => s === gateId || run.gates[s].id === gateId,
          ) ?? String(gateId).replace(/^gate-/, "");
        const gate = run.gates?.[stepId];
        if (!gate) throw new Error(`gate not found: ${gateId}`);
        // collab_join：只放行门禁，不完成步骤；随后 tick 才会 dispatch runCollabPeer
        if (gate.kind === "collab_join") {
          if (decision && decision !== "joined" && !isGatePass(gate, decision)) {
            throw new Error(`collab join gate rejected: ${decision}`);
          }
          ctx.coordinator.resolveCollabJoinGate(stepId, params?.token ?? gate.token, "shell");
          // 可选：决议时附带 peer JID，供随后 bind 使用
          const peerJid =
            typeof params?.peerJid === "string" && params.peerJid.trim()
              ? params.peerJid.trim()
              : typeof params?.jid === "string" && params.jid.trim()
                ? params.jid.trim()
                : undefined;
          if (peerJid && run) {
            run.params = { ...(run.params ?? {}), collabPeerJid: peerJid };
          }
          agentEvent({
            type: "workflow.gate.resolved",
            gateId: gate.id,
            decision: "joined",
            kind: "collab_join",
          });
          emitRunUpdated(ctx, "running");
          void appendTranscriptEvent(ctx.stateDir, runId, {
            type: "gate.resolve",
            stepId,
            data: { gateId: gate.id, decision: "joined", kind: "collab_join", peerJid },
          });
          void ctx.coordinator.safeTick?.();
          reply(id, {});
          break;
        }
        ctx.coordinator.resolveGate(stepId, decision ?? null, "shell", params?.token ?? gate.token);
        agentEvent({
          type: "workflow.gate.resolved",
          gateId: gate.id,
          decision: decision ?? null,
        });
        // 门禁完成后补发 approval 步骤的 settle，保持事件序列完整
        const passed = isGatePass(gate, decision ?? "");
        agentEvent({
          type: "workflow.step.settled",
          runId,
          stepId,
          dispatchId: `gate-${stepId}`,
          status: passed ? "succeeded" : "failed",
          ...(passed ? {} : { error: `gate decision: ${decision}` }),
        });
        emitRunUpdated(ctx, "running");
        void appendTranscriptEvent(ctx.stateDir, runId, {
          type: "gate.resolve",
          stepId,
          data: { gateId: gate.id, decision: decision ?? null, passed },
        });
        reply(id, {});
      } catch (err) {
        replyError(id, -32000, String(err?.message ?? err));
      }
      break;
    }

    default:
      if (id !== undefined && id !== null) {
        replyError(id, -32601, `Method not found: ${method}`);
      }
  }
});

rl.on("close", () => process.exit(0));
