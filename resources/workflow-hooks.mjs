#!/usr/bin/env node
/**
 * 工作流引擎 hook 链（Host 侧执行器）。
 *
 * 与壳层 hooks 统一执行模型：本模块把「事件 + 匹配 hooks + 上下文」经
 * stdin 交给 resources/hook-runner.mjs（同一白名单/决策协议/失败策略），
 * 解析哨兵行 `__VAS_HOOK_DECISION__{json}` 得到聚合决策。
 *
 * 事件面（拦截点见 engine/coordinator.js 与 workflow-agent.mjs）：
 * - step.check   派发前：deny = 步骤判失败并跳过不可达下游；patch = 仅本次派发改写参数
 * - step.settle  结算前：deny = 翻转为失败；patch = 改写 success/output/error/cost
 * - gate.resolve 决议前：deny = 自动拒绝；patch.decision = 自动决议为指定选项
 * - shared.merge 黑板合并前：deny = 丢弃 patch；patch = 改写字段
 *
 * 失败策略：runner 不可启动 / 超时 / 无哨兵输出时，任一匹配 hook 为
 * fail-closed → deny（与壳层 hooks-exec 同语义），否则 allow（兼容）。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), "hook-runner.mjs");
const SENTINEL = "__VAS_HOOK_DECISION__";
/** 略大于 runner 的 8s 总天花板，留出启动与解析余量。 */
const GATE_TIMEOUT_MS = 10_000;

/**
 * hook 事件匹配：字面量精确匹配；支持 `*` 单段通配（`*` 不跨 `.`，
 * 与壳层 matchesHookEvent 同语义）。
 */
export function matchesWorkflowHookEvent(pattern, event) {
  if (pattern === event) return true;
  if (typeof pattern !== "string" || !pattern.includes("*")) return false;
  const pSegs = pattern.split(".");
  const eSegs = String(event).split(".");
  if (pSegs.length !== eSegs.length) return false;
  return pSegs.every((seg, i) => seg === "*" || seg === eSegs[i]);
}

/** 解析 runner 哨兵行（非法/缺失 = null，交由失败策略处置）。 */
export function parseWorkflowHookSentinel(stdout) {
  for (const line of String(stdout ?? "").split("\n")) {
    const idx = line.indexOf(SENTINEL);
    if (idx < 0) continue;
    try {
      const obj = JSON.parse(line.slice(idx + SENTINEL.length));
      if (!obj || typeof obj !== "object") return null;
      if (obj.decision === "deny") {
        return { decision: "deny", reason: typeof obj.reason === "string" ? obj.reason : undefined };
      }
      if (obj.decision === "allow") {
        return {
          decision: "allow",
          ...(obj.patch && typeof obj.patch === "object" && !Array.isArray(obj.patch)
            ? { patch: obj.patch }
            : {}),
        };
      }
      return null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 创建工作流 hook 门（注入 Coordinator.options.hookGate）。
 *
 * @param {object[]} rawHooks spec.hooks（已 sanitize）+ 环境变量层
 * @param {{ cwd?: string, sessionId?: string, runnerPath?: string }} [opts]
 * @returns {{ has: (event: string) => boolean, run: (event: string, context?: object) => Promise<{decision: "allow"|"deny", reason?: string, patch?: object}>, hooks: object[] }}
 */
export function createWorkflowHookGate(rawHooks, opts = {}) {
  const hooks = Array.isArray(rawHooks)
    ? rawHooks.filter((h) => h && typeof h.event === "string" && typeof h.program === "string")
    : [];
  const runnerPath = typeof opts.runnerPath === "string" && opts.runnerPath ? opts.runnerPath : RUNNER;
  const matching = (event) =>
    hooks.filter((h) => h.enabled !== false && matchesWorkflowHookEvent(h.event, event));

  const has = (event) => matching(event).length > 0;

  function run(event, context = {}) {
    const sel = matching(event);
    if (sel.length === 0) return Promise.resolve({ decision: "allow" });
    const failClosed = sel.some((h) => h.onError === "fail-closed");
    const payload = JSON.stringify({
      event,
      hooks: sel,
      context: {
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
        ...context,
      },
    });
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(process.execPath, [runnerPath], { stdio: ["pipe", "pipe", "pipe"] });
      } catch (err) {
        resolve(failClosed
          ? { decision: "deny", reason: `workflow-hook-runner-unavailable(fail-closed): ${err?.message ?? err}` }
          : { decision: "allow", reason: "workflow-hook-runner-unavailable" });
        return;
      }
      let out = "";
      let done = false;
      const settle = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      };
      const failResult = (tag) =>
        failClosed
          ? { decision: "deny", reason: `${tag}(fail-closed)` }
          : { decision: "allow", reason: tag };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* best-effort */
        }
        settle(failResult("workflow-hook-timeout"));
      }, GATE_TIMEOUT_MS);
      child.on("error", (err) => settle(failResult(`workflow-hook-spawn-failed: ${err?.message ?? err}`)));
      child.stdout.on("data", (c) => {
        out += c;
      });
      child.stderr.on("data", () => {
        /* runner 侧日志丢弃（决策走哨兵行） */
      });
      child.on("close", (code) => {
        const parsed = parseWorkflowHookSentinel(out);
        if (parsed) settle(parsed);
        else settle(failResult(`workflow-hook-runner-failed(code=${code})`));
      });
      child.stdin.on("error", () => {
        /* EPIPE 等：close 事件统一收尾 */
      });
      child.stdin.end(payload);
    });
  }

  return { has, run, hooks };
}
