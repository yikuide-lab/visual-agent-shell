/**
 * Hooks 元数据（主进程 sanitize 与设置 UI 共用）。
 * 事件语义与失败策略见 src/main/hooks.ts。
 */

import type { HookEvent } from "./settings";

/** 全部可配置 hook 事件（字面量；glob 如 tool.* 仅运行时匹配，不在此列表）。 */
export const HOOK_EVENTS: readonly HookEvent[] = [
  "turn.started",
  "turn.completed",
  "turn.step",
  "tool.started",
  "tool.completed",
  "tool.check",
  "tool.describe",
  "prompt.submit",
  "permission.requested",
  "permission.resolved",
  "session.created",
  "session.closed",
] as const;

/** hook 可执行程序白名单（与 runner 一致）。 */
export const HOOK_PROGRAMS: readonly string[] = [
  "node",
  "python3",
  "bash",
  "sh",
  "echo",
  "notify-send",
  "paplay",
  "afplay",
  "git",
  "curl",
  "logger",
] as const;

export function isHookProgram(v: unknown): v is string {
  return typeof v === "string" && (HOOK_PROGRAMS as readonly string[]).includes(v);
}

export function isHookEvent(v: unknown): v is HookEvent {
  return typeof v === "string" && (HOOK_EVENTS as readonly string[]).includes(v);
}
