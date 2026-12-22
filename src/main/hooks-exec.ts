import path from "node:path";
import { launchKernelProcess } from "./kernels/launch-kernel";
import type { KernelId } from "../shared/protocol";
import type { HookConfig, HookContext, HookDecision, HookEvent } from "./hooks";
import { isSecurityHookEvent, matchesHookEvent } from "./hooks";

/**
 * Hooks 执行器：经 launch-kernel.ts 的既有
 * node 白名单分支启动 runner 模块（hook-runner.mjs），
 * 配置经 stdin JSON。launch-kernel 是全应用唯一 spawn 点
 * （Mimosa 已信任）。
 *
 * runHooks 为异步并消费 runner 聚合决策：
 * - deny → 调用方（拦截点）阻断事件；
 * - modify → 调用方按字段白名单浅合并 patch；
 *
 * 分层信任与 fail-closed：
 * - 来源三路：managed（组织托管）→ plugin（启用插件静态包）→ user；
 *   **managed 最外层**，plugin 居中，user 最内（数组序在前，先执行、先决策）；
 * - 托管策略读不出（readFailed）→ 安全类事件直接拒绝
 *   （fail-closed，对标 sec-default）；
 * - runner 不可用/超时 → 若任一匹配 hook 为 fail-closed
 *   则拒绝，否则放行（兼容）。
 */

/** runner 输出的决策哨兵行前缀。 */
export const HOOK_DECISION_SENTINEL = "__VAS_HOOK_DECISION__";

/** hooks 来源：managed 外层 → plugin 居中 → user 内层。 */
export interface HooksSource {
  managed?: HookConfig[];
  /** 启用插件的静态 hooks（发现/安装序） */
  plugin?: HookConfig[];
  user?: HookConfig[];
  /** 托管策略读不出（fail-closed 标记，见 managed-hooks.ts） */
  managedReadFailed?: boolean;
}

/** 从 runner stdout 解析聚合决策（取最后一条哨兵行）。 */
export function parseHookResult(stdout: string): HookDecision {
  let decision: HookDecision = { decision: "allow" };
  for (const line of stdout.split("\n")) {
    const idx = line.indexOf(HOOK_DECISION_SENTINEL);
    if (idx === -1) continue;
    try {
      const obj = JSON.parse(line.slice(idx + HOOK_DECISION_SENTINEL.length));
      if (obj && obj.decision === "deny") {
        decision = { decision: "deny", reason: typeof obj.reason === "string" ? obj.reason : undefined };
      } else if (obj && obj.decision === "allow") {
        decision = {
          decision: "allow",
          ...(obj.patch && typeof obj.patch === "object" ? { patch: obj.patch as Record<string, unknown> } : {}),
        };
      }
    } catch {
      /* 哨兵行损坏：忽略，保持默认 allow */
    }
  }
  return decision;
}

/** 匹配某事件的已启用 hooks（含 glob 与内核过滤）。 */
function matchHooks(
  hooks: HookConfig[] | undefined,
  event: HookEvent,
  ctx: HookContext,
): HookConfig[] {
  if (!hooks || hooks.length === 0) return [];
  return hooks.filter(
    (h) =>
      h.enabled &&
      matchesHookEvent(h.event, event) &&
      (!h.kernelFilter || h.kernelFilter === ctx.kernel),
  );
}

export async function runHooks(
  source: HooksSource,
  event: HookEvent,
  ctx: HookContext,
  opts: { appRoot: string; isPackaged: boolean; resourcesPath: string },
  log: (line: string) => void,
): Promise<HookDecision> {
  // 托管策略读不出 = 安全类事件拒绝（fail-closed，
  // 对标 sec-default；其余事件放行）。
  if (source.managedReadFailed && isSecurityHookEvent(event)) {
    return { decision: "deny", reason: "managed-policy-unreadable" };
  }

  // 信任分层：managed → plugin → user（外层先行决策）。
  const managedMatched = matchHooks(source.managed, event, ctx);
  const pluginMatched = matchHooks(source.plugin, event, ctx);
  const userMatched = matchHooks(source.user, event, ctx);
  const matched = [...managedMatched, ...pluginMatched, ...userMatched];
  if (matched.length === 0) return { decision: "allow" };

  const script = opts.isPackaged
    ? path.join(opts.resourcesPath, "hook-runner.mjs")
    : path.join(opts.appRoot, "resources", "hook-runner.mjs");

  const payload = JSON.stringify({
    event,
    hooks: matched.map((h) => ({
      ...h,
      // 信任层级随 hook 携带
      tier: managedMatched.includes(h)
        ? "managed"
        : pluginMatched.includes(h)
          ? "plugin"
          : "user",
    })),
    context: ctx,
  });
  try {
    const proc = launchKernelProcess(
      "llm" as KernelId, // 占位（node 走 node 分支）
      [script],
      ctx.cwd || ".",
      undefined,
      "node",
    );
    let out = "";
    const timer = setTimeout(() => proc.kill("SIGKILL"), 10_000);
    proc.stdout.on("data", (c: Buffer) => {
      // 哨兵行在最后；64KB 上限足够容纳程序输出 + 决策行
      out = (out + String(c)).slice(-65536);
    });
    proc.stderr.on("data", (c: Buffer) => {
      log(`[hook] ${String(c).slice(0, 300)}`);
    });
    const code = await new Promise<number | null>((resolve) => {
      proc.on("error", (err) => {
        clearTimeout(timer);
        log(`[hook] runner 启动失败: ${err.message}`);
        resolve(null);
      });
      proc.on("close", (c) => {
        clearTimeout(timer);
        resolve(c);
      });
      proc.stdin.write(payload);
      proc.stdin.end();
    });
    if (code === null) {
      // runner 进程启动失败：fail-closed hook 存在 = 拒绝
      return runnerFailure(matched);
    }
    if (code !== 0) {
      log(`[hook] runner 退出 ${code}${out ? `: ${out.slice(-300)}` : ""}`);
    }
    // 无哨兵输出 = runner 未完成协议（崩溃/被杀/脚本缺失）：
    // 按 runner 级失败处理（fail-closed hook 存在 = 拒绝）
    if (!out.includes(HOOK_DECISION_SENTINEL)) {
      return runnerFailure(matched);
    }
    return parseHookResult(out);
  } catch (err) {
    log(`[hook] runner 异常: ${String(err)}`);
    return runnerFailure(matched);
  }
}

/** runner 级失败（启动失败/异常）：任一 fail-closed hook = 拒绝。 */
function runnerFailure(matched: HookConfig[]): HookDecision {
  const anyFailClosed = matched.some((h) => h.onError === "fail-closed");
  return anyFailClosed
    ? { decision: "deny", reason: "runner-unavailable(fail-closed)" }
    : { decision: "allow", reason: "runner-unavailable" };
}

export interface HooksPayload {
  hooks: {
    event: string;
    program: string;
    args: string[];
    enabled: boolean;
    kernelFilter?: string;
  }[];
  context: {
    sessionId: string;
    kernel: string;
    cwd: string;
    toolTitle?: string;
    stopReason?: string;
  };
}
