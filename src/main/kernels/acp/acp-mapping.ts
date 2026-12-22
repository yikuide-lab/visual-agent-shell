import type { PermissionOption, StopReason, ToolCallState } from "../../../shared/protocol";
import { normalizeToolKind } from "../../../shared/shell";

/** ACP → 统一模型的纯映射函数（可单测）。 */

export function generateId(): string {
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function kindFromAcp(kind: string | undefined): ToolCallState["kind"] {
  return normalizeToolKind(kind);
}

export function statusFromAcp(status: string | undefined): ToolCallState["status"] {
  const valid = ["pending", "in_progress", "completed", "failed"];
  return valid.includes(status ?? "") ? (status as ToolCallState["status"]) : "in_progress";
}

export function toStopReason(raw: string | undefined): StopReason {
  switch (raw) {
    case "end_turn":
    case "max_tokens":
    case "max_turn_requests":
    case "refusal":
    case "cancelled":
      return raw;
    default:
      return "unknown";
  }
}

export function mapPermissionKind(kind: string | undefined): PermissionOption["kind"] {
  const valid = ["allow_once", "allow_always", "reject_once", "reject_always"];
  // 未知 kind 一律 fail-closed（拒绝），绝不默认放行
  return valid.includes(kind ?? "") ? (kind as PermissionOption["kind"]) : "reject_once";
}
