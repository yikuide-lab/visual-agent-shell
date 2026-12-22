/**
 * 协作 Loop 摘要：跨机器导出/导入的纯 JSON 契约。
 *
 * 只做**白名单**序列化：roster / plan / health 的可移植字段。
 * 不含 token / apiKey / secret / 环境变量 / cwd / 文件内容；导入端同样逐字段重建。
 * 导入语义为**只读副本**：不会覆盖本机 loop.json / roster.json / plan.json。
 */

import {
  DEFAULT_COLLAB_SCOPE,
  validateCollabScope,
  type CollabScope,
} from "./collab-scope";

export const LOOP_SUMMARY_SCHEMA = "vas.loop-summary" as const;
export const LOOP_SUMMARY_VERSION = 1 as const;

const LOOP_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SLOT_RE = /^[A-Za-z0-9._-]{1,32}$/;
const JID_RE = /^[^@\s/]+@[^@\s/]+(?:\/[^\s]+)?$/;
const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

const NAME_MAX = 80;
const TITLE_MAX = 200;
const DETAIL_MAX = 2_000;
const REASON_MAX = 500;
const ROLE_MAX = 32;
const MAX_MEMBERS = 64;
const MAX_SUBTASKS = 64;
const MAX_FINDINGS = 64;
const MAX_ACTIONS = 64;

export type LoopSummaryMember = {
  jid?: string;
  slot: string;
  role?: string;
  lifecycle: "vacant" | "active" | "left";
  show?: "ONLINE" | "OFFLINE";
  joinedAt?: string;
  leftAt?: string;
  lastSeenAt?: string;
  paused?: boolean;
};

export type LoopSummarySubtask = {
  id: string;
  title: string;
  dependsOn?: string[];
  preferredRole?: string;
  assignToJid?: string;
  inviteSlot?: string;
};

export type LoopSummaryFinding = {
  jid?: string;
  code: string;
  detail: string;
  severity: "info" | "warn" | "crit";
};

export type LoopSummaryAction = {
  type: "nudge_rejoin" | "invite" | "isolate" | "escalate_admin";
  jid?: string;
  slot?: string;
  role?: string;
  reason?: string;
  message?: string;
};

export type LoopSummary = {
  schema: typeof LOOP_SUMMARY_SCHEMA;
  version: typeof LOOP_SUMMARY_VERSION;
  exportedAt: string;
  loop: {
    loopId: string;
    workflowName: string;
    status: "running" | "closed";
    createdAt: string;
    closedAt?: string;
    adminJid?: string;
    collabScope?: CollabScope;
  };
  roster: {
    updatedAt: string;
    members: LoopSummaryMember[];
  };
  plan: {
    rootGoal: string;
    subtasks: LoopSummarySubtask[];
  } | null;
  health: {
    at: string;
    healthScore: number;
    findings: LoopSummaryFinding[];
    actions: LoopSummaryAction[];
  } | null;
};

export type LoopSummaryParseResult =
  | { ok: true; summary: LoopSummary }
  | { ok: false; error: string };

/** 导出 IPC 结果（保存对话框取消时 canceled=true）。 */
export type LoopSummaryExportResult =
  | { ok: true; summary: LoopSummary; path: string }
  | { ok: false; error?: string; canceled?: boolean };

/** 导入 IPC 结果：永远只写只读副本；conflict 表示本机已有同 id loop。 */
export type LoopSummaryImportOutcome =
  | { ok: true; summary: LoopSummary; conflict: boolean; readOnly: true }
  | { ok: false; error?: string; canceled?: boolean };

export type LoopSummaryGetResult =
  | { ok: true; summary: LoopSummary | null }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function text(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (!s) return undefined;
  return s.slice(0, max);
}

function iso(v: unknown): string | undefined {
  const s = text(v, 64);
  if (!s || !Number.isFinite(Date.parse(s))) return undefined;
  return new Date(s).toISOString();
}

function jid(v: unknown): string | undefined {
  const s = text(v, 160);
  return s && JID_RE.test(s) ? s : undefined;
}

function slot(v: unknown): string | undefined {
  const s = text(v, 32);
  return s && SLOT_RE.test(s) ? s : undefined;
}

function id(v: unknown, re = ID_RE): string | undefined {
  const s = text(v, 80);
  return s && re.test(s) ? s : undefined;
}

function loopId(v: unknown): string | undefined {
  const s = text(v, 64);
  return s && LOOP_ID_RE.test(s) ? s : undefined;
}

function stringList(v: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .slice(0, maxItems)
    .map((x) => text(x, maxLen))
    .filter((x): x is string => !!x);
  return out.length ? [...new Set(out)] : undefined;
}

function sanitizeMember(raw: unknown): LoopSummaryMember | null {
  if (!isRecord(raw)) return null;
  const memberSlot = slot(raw.slot);
  if (!memberSlot) return null;
  const lifecycle =
    raw.lifecycle === "active" || raw.lifecycle === "left" || raw.lifecycle === "vacant"
      ? raw.lifecycle
      : "vacant";
  return {
    slot: memberSlot,
    lifecycle,
    ...(jid(raw.jid) ? { jid: jid(raw.jid)! } : {}),
    ...(text(raw.role, ROLE_MAX) ? { role: text(raw.role, ROLE_MAX)! } : {}),
    ...(raw.show === "ONLINE" || raw.show === "OFFLINE" ? { show: raw.show } : {}),
    ...(iso(raw.joinedAt) ? { joinedAt: iso(raw.joinedAt)! } : {}),
    ...(iso(raw.leftAt) ? { leftAt: iso(raw.leftAt)! } : {}),
    ...(iso(raw.lastSeenAt) ? { lastSeenAt: iso(raw.lastSeenAt)! } : {}),
    ...(typeof raw.paused === "boolean" ? { paused: raw.paused } : {}),
  };
}

function sanitizeSubtask(raw: unknown): LoopSummarySubtask | null {
  if (!isRecord(raw)) return null;
  const subtaskId = id(raw.id);
  const title = text(raw.title, TITLE_MAX);
  if (!subtaskId || !title) return null;
  const dependsOn = stringList(raw.dependsOn, 32, 80);
  return {
    id: subtaskId,
    title,
    ...(dependsOn ? { dependsOn } : {}),
    ...(text(raw.preferredRole, ROLE_MAX) ? { preferredRole: text(raw.preferredRole, ROLE_MAX)! } : {}),
    ...(jid(raw.assignToJid) ? { assignToJid: jid(raw.assignToJid)! } : {}),
    ...(slot(raw.inviteSlot) ? { inviteSlot: slot(raw.inviteSlot)! } : {}),
  };
}

function sanitizeFinding(raw: unknown): LoopSummaryFinding | null {
  if (!isRecord(raw)) return null;
  const code = text(raw.code, 80);
  const detail = text(raw.detail, DETAIL_MAX);
  if (!code || !detail) return null;
  const severity =
    raw.severity === "crit" || raw.severity === "warn" || raw.severity === "info"
      ? raw.severity
      : "info";
  return {
    code,
    detail,
    severity,
    ...(jid(raw.jid) ? { jid: jid(raw.jid)! } : {}),
  };
}

function sanitizeAction(raw: unknown): LoopSummaryAction | null {
  if (!isRecord(raw)) return null;
  if (
    raw.type !== "nudge_rejoin" &&
    raw.type !== "invite" &&
    raw.type !== "isolate" &&
    raw.type !== "escalate_admin"
  ) {
    return null;
  }
  return {
    type: raw.type,
    ...(jid(raw.jid) ? { jid: jid(raw.jid)! } : {}),
    ...(slot(raw.slot) ? { slot: slot(raw.slot)! } : {}),
    ...(text(raw.role, ROLE_MAX) ? { role: text(raw.role, ROLE_MAX)! } : {}),
    ...(text(raw.reason, REASON_MAX) ? { reason: text(raw.reason, REASON_MAX)! } : {}),
    ...(text(raw.message, DETAIL_MAX) ? { message: text(raw.message, DETAIL_MAX)! } : {}),
  };
}

function sanitizeScope(raw: unknown): CollabScope | undefined {
  if (!isRecord(raw)) return undefined;
  if (validateCollabScope(raw) !== null) return undefined;
  // 逐字段重建：即便 CollabScope 里混入 token/cwd 等未知字段也不会进入摘要。
  return {
    visibility: (raw.visibility as CollabScope["visibility"]) ?? DEFAULT_COLLAB_SCOPE.visibility,
    claim: (raw.claim as CollabScope["claim"]) ?? DEFAULT_COLLAB_SCOPE.claim,
    patch: (raw.patch as CollabScope["patch"]) ?? DEFAULT_COLLAB_SCOPE.patch,
    knowledge: raw.knowledge as CollabScope["knowledge"],
  };
}

function sanitizePlan(raw: unknown): LoopSummary["plan"] {
  if (!isRecord(raw)) return null;
  const rootGoal = text(raw.rootGoal, TITLE_MAX);
  if (!rootGoal) return null;
  const subtasks = Array.isArray(raw.subtasks)
    ? raw.subtasks
        .slice(0, MAX_SUBTASKS)
        .map(sanitizeSubtask)
        .filter((x): x is LoopSummarySubtask => x !== null)
    : [];
  return { rootGoal, subtasks };
}

function sanitizeHealth(raw: unknown): LoopSummary["health"] {
  if (!isRecord(raw)) return null;
  const at = iso(raw.at);
  if (!at) return null;
  const score =
    typeof raw.healthScore === "number" && Number.isFinite(raw.healthScore)
      ? Math.max(0, Math.min(100, Math.round(raw.healthScore)))
      : 0;
  const findings = Array.isArray(raw.findings)
    ? raw.findings
        .slice(0, MAX_FINDINGS)
        .map(sanitizeFinding)
        .filter((x): x is LoopSummaryFinding => x !== null)
    : [];
  const actions = Array.isArray(raw.actions)
    ? raw.actions
        .slice(0, MAX_ACTIONS)
        .map(sanitizeAction)
        .filter((x): x is LoopSummaryAction => x !== null)
    : [];
  return { at, healthScore: score, findings, actions };
}

/** 从本机 loop/roster/plan/health 构造白名单摘要（不可移植字段一律不拷）。 */
export function buildLoopSummary(input: {
  loop: {
    loopId: string;
    workflowName: string;
    status: "running" | "closed";
    createdAt: string;
    closedAt?: string;
    adminJid?: string;
    collabScope?: CollabScope;
  };
  roster?: { updatedAt: string; members: unknown[] } | null;
  plan?: { rootGoal: string; subtasks: unknown[] } | null;
  health?: { at: string; healthScore: number; findings: unknown[]; actions: unknown[] } | null;
}): LoopSummary {
  const members = Array.isArray(input.roster?.members)
    ? input.roster!.members
        .slice(0, MAX_MEMBERS)
        .map(sanitizeMember)
        .filter((x): x is LoopSummaryMember => x !== null)
    : [];
  return {
    schema: LOOP_SUMMARY_SCHEMA,
    version: LOOP_SUMMARY_VERSION,
    exportedAt: new Date().toISOString(),
    loop: {
      loopId: loopId(input.loop.loopId) ?? "imported",
      workflowName: text(input.loop.workflowName, NAME_MAX) ?? "untitled",
      status: input.loop.status === "closed" ? "closed" : "running",
      createdAt: iso(input.loop.createdAt) ?? new Date().toISOString(),
      ...(iso(input.loop.closedAt) ? { closedAt: iso(input.loop.closedAt)! } : {}),
      ...(jid(input.loop.adminJid) ? { adminJid: jid(input.loop.adminJid)! } : {}),
      ...(sanitizeScope(input.loop.collabScope) ? { collabScope: sanitizeScope(input.loop.collabScope)! } : {}),
    },
    roster: {
      updatedAt: iso(input.roster?.updatedAt) ?? new Date().toISOString(),
      members,
    },
    plan: sanitizePlan(input.plan),
    health: sanitizeHealth(input.health),
  };
}

/**
 * 导入校验：版本/schema 严格匹配；所有字段经白名单重建。
 * 未知字段（token、cwd、env、文件内容等）在结果中不会出现。
 */
export function parseLoopSummary(raw: unknown): LoopSummaryParseResult {
  if (!isRecord(raw)) return { ok: false, error: "摘要必须是 JSON 对象" };
  if (raw.schema !== LOOP_SUMMARY_SCHEMA) return { ok: false, error: "不是 VAS loop 摘要文件" };
  if (raw.version !== LOOP_SUMMARY_VERSION) {
    return { ok: false, error: `不支持的摘要版本：${String(raw.version)}` };
  }
  if (!isRecord(raw.loop)) return { ok: false, error: "摘要缺少 loop 字段" };
  const idValue = loopId(raw.loop.loopId);
  if (!idValue) return { ok: false, error: "摘要 loopId 非法" };
  const workflowName = text(raw.loop.workflowName, NAME_MAX);
  if (!workflowName) return { ok: false, error: "摘要缺少工作流名称" };
  const status = raw.loop.status === "closed" ? "closed" : raw.loop.status === "running" ? "running" : null;
  if (!status) return { ok: false, error: "摘要 status 非法" };
  const createdAt = iso(raw.loop.createdAt);
  if (!createdAt) return { ok: false, error: "摘要 createdAt 非法" };
  const members = isRecord(raw.roster) && Array.isArray(raw.roster.members)
    ? raw.roster.members
        .slice(0, MAX_MEMBERS)
        .map(sanitizeMember)
        .filter((x): x is LoopSummaryMember => x !== null)
    : [];
  const loopScope = sanitizeScope(raw.loop.collabScope);
  return {
    ok: true,
    summary: {
      schema: LOOP_SUMMARY_SCHEMA,
      version: LOOP_SUMMARY_VERSION,
      exportedAt: iso(raw.exportedAt) ?? new Date().toISOString(),
      loop: {
        loopId: idValue,
        workflowName,
        status,
        createdAt,
        ...(iso(raw.loop.closedAt) ? { closedAt: iso(raw.loop.closedAt)! } : {}),
        ...(jid(raw.loop.adminJid) ? { adminJid: jid(raw.loop.adminJid)! } : {}),
        ...(loopScope ? { collabScope: loopScope } : {}),
      },
      roster: {
        updatedAt:
          isRecord(raw.roster) && iso(raw.roster.updatedAt)
            ? iso(raw.roster.updatedAt)!
            : new Date().toISOString(),
        members,
      },
      plan: sanitizePlan(raw.plan),
      health: sanitizeHealth(raw.health),
    },
  };
}

/** JSON 文本 → 校验后的摘要。 */
export function parseLoopSummaryJson(textValue: string): LoopSummaryParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(textValue);
  } catch {
    return { ok: false, error: "摘要 JSON 解析失败" };
  }
  return parseLoopSummary(raw);
}

/** 稳定输出（2 空格缩进 + 结尾换行），便于 diff / 邮件/IM 传输。 */
export function serializeLoopSummary(summary: LoopSummary): string {
  return `${JSON.stringify(summary, null, 2)}\n`;
}
