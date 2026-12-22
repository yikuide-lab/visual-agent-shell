#!/usr/bin/env node
/**
 * Hook runner：从 stdin 读 JSON
 * {event, hooks, context}，顺序执行白名单程序，收集决策，
 * 输出聚合结果。由 hooks-exec.ts 经 launchKernelProcess
 * （node 白名单分支）启动；工作流引擎 hook 链经
 * resources/workflow-hooks.mjs 以同协议启动。
 *
 * 决策协议：程序 stdout 若为 JSON 且含合法 decision 字段
 * （"allow"|"deny"|"modify"）即视为决策；"modify" 须带 patch 对象。
 * 非 JSON 输出 = 纯旁观 hook（allow）。首个 deny 短路。
 * 最终结果以哨兵行输出：__VAS_HOOK_DECISION__{json}
 *
 * 失败策略：hook.onError = "fail-closed" 时，
 * 程序执行失败/超时 = deny（安全类事件默认）；
 * 否则失败 = 旁观 allow（兼容）。
 * hooks 数组按信任层级排序：managed（组织外层）→ plugin → user，
 * user 在后——首个 deny 即短路，天然实现「外层先行决策」。
 */
import { execFile } from "node:child_process";
import process from "node:process";

const WHITELIST = new Set([
  "node", "python3", "bash", "sh", "echo", "notify-send", "paplay", "afplay",
  "git", "curl", "logger",
]);

const SENTINEL = "__VAS_HOOK_DECISION__";
const PER_HOOK_TIMEOUT_MS = 5000;
const OVERALL_CEILING_MS = 8000;

function interpolate(template, ctx) {
  return template
    .replaceAll("$SESSION_ID", ctx.sessionId ?? "")
    .replaceAll("$KERNEL", ctx.kernel ?? "")
    .replaceAll("$CWD", ctx.cwd ?? "")
    .replaceAll("$TOOL_TITLE", ctx.toolTitle ?? "")
    .replaceAll("$STOP_REASON", ctx.stopReason ?? "")
    .replaceAll("$TOOL_NAME", ctx.toolName ?? "")
    .replaceAll("$TOOL_CALL_ID", ctx.toolCallId ?? "")
    .replaceAll("$PROMPT_TEXT", ctx.promptText ?? "")
    .replaceAll("$ORIGIN_TIER", ctx.origin?.tier ?? "user")
    // 工作流引擎 hook 链上下文
    .replaceAll("$RUN_ID", ctx.runId ?? "")
    .replaceAll("$STEP_ID", ctx.stepId ?? "")
    .replaceAll("$STEP_TYPE", ctx.stepType ?? "")
    .replaceAll("$GATE_ID", ctx.gateId ?? "")
    .replaceAll("\0", "")
    .slice(0, 500);
}

/** 解析单个程序的 stdout 为决策（非法输出 = 旁观 allow）。 */
function parseDecision(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return null;
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      const d = obj.decision;
      if (d === "allow" || d === "deny") return { decision: d, reason: obj.reason };
      if (d === "modify" && obj.patch && typeof obj.patch === "object") {
        return { decision: "modify", patch: obj.patch, reason: obj.reason };
      }
    }
  } catch {
    /* 非 JSON 输出：旁观 */
  }
  return null;
}

function runOne(hook, context) {
  return new Promise((resolve) => {
    const failClosed = hook.onError === "fail-closed";
    const argv = (hook.args ?? []).map((a) => interpolate(a, context));
    execFile(hook.program, argv, {
      cwd: context.cwd || undefined,
      timeout: PER_HOOK_TIMEOUT_MS,
      maxBuffer: 4096,
      encoding: "utf8",
    }, (err, stdout, stderr) => {
      if (stdout) process.stdout.write(stdout);
      if (err) {
        // 失败策略按 hook.onError 分档
        process.stderr.write(`[hook-runner] ${hook.program}: ${err.message}${stderr ? ` ${stderr.slice(0, 200)}` : ""}\n`);
        resolve(failClosed
          ? { decision: "deny", reason: `${hook.tier ?? "user"}:${hook.program} 执行失败(fail-closed)` }
          : { decision: "allow" });
        return;
      }
      resolve(parseDecision(stdout) ?? { decision: "allow" });
    });
  });
}

let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  const finish = (result) => {
    process.stdout.write(SENTINEL + JSON.stringify(result) + "\n");
    process.exit(0);
  };
  let failClosedPending = 0;
  const ceiling = setTimeout(() => {
    // 超时天花板：仍有 fail-closed hook 未跑完 = 拒绝
    finish(failClosedPending > 0
      ? { decision: "deny", reason: "runner-ceiling(fail-closed)" }
      : { decision: "allow", reason: "runner-ceiling" });
  }, OVERALL_CEILING_MS);
  (async () => {
    const result = { decision: "allow", patch: {} };
    try {
      const { hooks, context } = JSON.parse(stdin);
      for (const hook of hooks ?? []) {
        if (!hook.enabled) continue;
        if (!WHITELIST.has(hook.program)) {
          // 白名单外：视同执行失败，按失败策略分档
          process.stderr.write(`[hook-runner] 白名单外: ${hook.program}\n`);
          if (hook.onError === "fail-closed") {
            clearTimeout(ceiling);
            finish({ decision: "deny", reason: `${hook.tier ?? "user"}:${hook.program} 白名单外(fail-closed)` });
            return;
          }
          continue;
        }
        if (hook.onError === "fail-closed") failClosedPending += 1;
        // 每 hook 的插值上下文：origin.tier 取该 hook 的信任层级
        const hookCtx = {
          ...context,
          origin: { tier: hook.tier ?? context.origin?.tier ?? "user" },
        };
        const d = await runOne(hook, hookCtx);
        if (hook.onError === "fail-closed") {
          failClosedPending = Math.max(0, failClosedPending - 1);
        }
        if (d.decision === "deny") {
          clearTimeout(ceiling);
          finish({ decision: "deny", reason: d.reason || `${hook.tier ?? "user"}:${hook.program} denied` });
          return;
        }
        if (d.decision === "modify" && d.patch) {
          Object.assign(result.patch, d.patch);
        }
      }
    } catch (err) {
      process.stderr.write(`[hook-runner] 解析失败: ${err}\n`);
    }
    clearTimeout(ceiling);
    finish(result.patch && Object.keys(result.patch).length
      ? { decision: "allow", patch: result.patch }
      : { decision: "allow" });
  })();
});
