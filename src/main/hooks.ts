/**
 * 壳层 Hooks 事件系统：类型、白名单、消毒、事件匹配。
 * 执行入口在 hooks-exec.ts（spawn 调用与用户数据隔离在不同文件）。
 * 类型定义已移至 shared/settings.ts（避免跨层 import）。
 *
 * 两类事件（纪律：决策型只在拦截点触发一次，信息型经 broadcast 触发）：
 * - 信息型：turn.started / turn.completed / turn.step / tool.started /
 *   tool.completed / session.created / session.closed / permission.*
 *   —— fire-and-forget，hook 只旁观；
 * - 决策型：tool.check / tool.describe / prompt.submit
 *   —— 在拦截点 await，hook 可返回 {decision:"deny"|"modify"}。
 */

import type { HookConfig, HookEvent } from "../shared/settings";
import {
  HOOK_EVENTS,
  HOOK_PROGRAMS,
  isHookEvent,
  isHookProgram,
} from "../shared/hooks-meta";

export type { HookConfig, HookEvent };
export { HOOK_EVENTS, HOOK_PROGRAMS, isHookEvent, isHookProgram };

/** hook 调用方信任层级（managed 外层；plugin 静态包居中；user 内层）。 */
export type HookOriginTier = "user" | "managed" | "plugin" | "builtin";

export interface HookOrigin {
  tier: HookOriginTier;
}

export interface HookContext {
  sessionId: string;
  kernel: string;
  cwd: string;
  toolTitle?: string;
  stopReason?: string;
  /** 决策型事件附带上下文 */
  toolCallId?: string;
  toolName?: string;
  promptText?: string;
  /** 调用方信任层级（next.origin.tier 等价物） */
  origin: HookOrigin;
}

const VALID_EVENTS = new Set<string>(HOOK_EVENTS);

/**
 * hook 事件匹配：字面量精确匹配；支持 `*` 通配（如 `tool.*` 匹配
 * tool.started/tool.completed/tool.check/tool.describe）。
 * `*` 不跨 `.`（与 Claude Code 的 glob 语义一致：`*` 匹配单段）。
 */
export function matchesHookEvent(pattern: string, event: string): boolean {
  if (pattern === event) return true;
  if (!pattern.includes("*")) return false;
  const pSegs = pattern.split(".");
  const eSegs = event.split(".");
  if (pSegs.length !== eSegs.length) return false;
  return pSegs.every((seg, i) => seg === "*" || seg === eSegs[i]);
}

/** 该会话内核是否配置了某事件（含 glob）的已启用 hooks。 */
export function hookConfigured(
  hooks: HookConfig[] | undefined,
  event: HookEvent,
  kernel?: string,
): boolean {
  if (!hooks || hooks.length === 0) return false;
  return hooks.some(
    (h) =>
      h.enabled &&
      matchesHookEvent(h.event, event) &&
      (!h.kernelFilter || !kernel || h.kernelFilter === kernel),
  );
}

/**
 * 安全类 hook 事件：拦截「执行/输入」关口
 * （tool.check 拦工具可见性、prompt.submit 拦用户输入）。
 * 这类事件的 hook 失败策略默认 fail-closed（hook 跑不起来
 * = 拒绝）；其余事件（含 tool.describe 展示过滤）默认
 * fail-open，保持兼容。显式配置 onError 可双向覆盖。
 */
const SECURITY_HOOK_EVENTS = new Set<string>([
  "tool.check", "prompt.submit",
]);

export function isSecurityHookEvent(event: string): boolean {
  return SECURITY_HOOK_EVENTS.has(event);
}

/** 解析 hook 失败策略默认值（sanitize 时固化到配置）。 */
function resolveOnError(
  configured: unknown,
  event: string,
): "fail-open" | "fail-closed" {
  if (configured === "fail-open" || configured === "fail-closed") {
    return configured;
  }
  return isSecurityHookEvent(event) ? "fail-closed" : "fail-open";
}

/** 拒绝通知去重（told Set，对标 sec-default）：
 * 同一会话同一事件类型的拒绝通知只发一次，不刷屏。 */
const toldDenyNotify = new Set<string>();

export function shouldNotifyDeny(key: string): boolean {
  if (toldDenyNotify.has(key)) return false;
  toldDenyNotify.add(key);
  return true;
}

/** 测试用：清拒绝通知去重集。 */
export function resetToldDenyNotifyForTest(): void {
  toldDenyNotify.clear();
}

/** hook 决策（runner 协议输出经 hooks-exec 解析后的归一结果）。 */
export interface HookDecision {
  decision: "allow" | "deny";
  reason?: string;
  /** modify 补丁（浅合并；字段由拦截点按白名单消费） */
  patch?: Record<string, unknown>;
}

/** 决策型事件的拦截门（index.ts 注入 SessionManager）。 */
export interface EventHookGate {
  /** 快速预判：避免无 hooks 时产生无谓 await（保事件顺序零开销） */
  hasHooks(sessionId: string, hookEvent: HookEvent): boolean;
  /** 运行决策型 hooks 并返回决策 */
  run(
    sessionId: string,
    hookEvent: HookEvent,
    ctx: Omit<HookContext, "origin">,
  ): Promise<HookDecision>;
}

/** 校验并裁剪 hooks 配置（sanitize）。 */
export function sanitizeHooks(v: unknown): HookConfig[] {
  if (!Array.isArray(v)) return [];
  const out: HookConfig[] = [];
  for (const item of v) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.event !== "string" || !VALID_EVENTS.has(r.event)) continue;
    if (!isHookProgram(r.program)) continue;
    if (!Array.isArray(r.args) || !r.args.every((a) => typeof a === "string") || r.args.length > 16) continue;
    const hook: HookConfig = {
      event: r.event as HookEvent,
      program: r.program,
      args: (r.args as string[]).map((a) => a.slice(0, 500)),
      enabled: r.enabled !== false,
      // 失败策略默认值按事件类别固化
      // （安全类默认 fail-closed，其余 fail-open；显式配置优先）
      onError: resolveOnError(r.onError, r.event as string),
    };
    if (typeof r.kernelFilter === "string" && r.kernelFilter) {
      hook.kernelFilter = r.kernelFilter.slice(0, 40);
    }
    out.push(hook);
    if (out.length >= 32) break;
  }
  return out;
}
