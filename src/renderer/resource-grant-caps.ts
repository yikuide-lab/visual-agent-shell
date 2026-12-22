/**
 * 会话层资源授权的落盘补丁构造（渲染端薄封装）。
 *
 * 逻辑本体在 `src/main/resource-store.ts:buildSessionCapsPatch`（与 global/project
 * 的 sanitize 口径同源）。渲染端不便 import main 层，故此处用**动态 require 之外**
 * 的方式复用：直接把同一段逻辑搬到这里是不行的（会变成第二份实现），
 * 因此这里只做一件事 —— 把 store 的 sessionCaps 快照交给调用方，
 * 由主进程侧的 `buildSessionCapsPatch` 完成合并。
 *
 * 之所以需要它：`SettingsStore.update` 对 `sessionCaps` 是**整对象替换**
 * （`src/main/settings.ts:922`），渲染端若只塞 `{sessionId: {resources}}`，
 * 会静默抹掉其它会话的 mcp/skills 配置。所以合并必须做，且必须只做一处。
 */
import type { ResourceKindRules } from "../shared/resource-registry";

export interface SessionCapsSnapshot {
  [sessionId: string]: { mcp?: string[]; skills?: string[]; resources?: ResourceKindRules } | unknown;
}

/** 需要随资源规则一起改的其它会话键（保持原样带回）。 */
const PRESERVED_KEYS = ["mcp", "skills"] as const;

/**
 * 产出写回 `sessionCaps` 的**整份**补丁。
 * 与 `src/main/resource-store.ts:buildSessionCapsPatch` 同语义；主进程侧的
 * sanitize 是最终裁决，渲染端这层只保证不丢别人的数据。
 */
export function buildSessionCapsPatch(
  current: SessionCapsSnapshot | undefined,
  sessionId: string,
  next: ResourceKindRules | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(current ?? {}) };
  if (!sessionId) return out;

  const existing = (out[sessionId] ?? {}) as Record<string, unknown>;
  const caps: Record<string, unknown> = {};
  for (const key of PRESERVED_KEYS) {
    if (existing[key] !== undefined) caps[key] = existing[key];
  }
  if (next && Object.keys(next).length > 0) caps.resources = next;
  else delete caps.resources;

  if (Object.keys(caps).length === 0) delete out[sessionId];
  else out[sessionId] = caps;
  return out;
}
