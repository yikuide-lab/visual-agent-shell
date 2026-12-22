/**
 * 跨会话 / 跨机器协作作用域。
 * 纯类型 + 校验；不引入网络或存储。
 */

import type { KnowledgeScope } from "./knowledge";

/** 谁能看见 loop / 关联任务摘要。 */
export type CollabVisibility = "private" | "project" | "team" | "org";

/** 谁能认领子任务或经 AWF executor claim。 */
export type CollabClaimPolicy = "owner" | "roster" | "team" | "any-executor";

/** 谁能改 plan / 活图 patch / shared vision 写回。 */
export type CollabPatchPolicy = "owner" | "admin" | "roster-writer" | "deny";

/**
 * 任务协作范围：可见性 × 认领 × 补丁权 × 默认知识检索层。
 * 与 CollabRoster / AWF 账号 / beads assignee 映射，不另造权限服务。
 */
export type CollabScope = {
  visibility: CollabVisibility;
  claim: CollabClaimPolicy;
  patch: CollabPatchPolicy;
  /** 该协作上下文默认知识检索层；未实现的 team/remote 由 store fail-closed。 */
  knowledge: KnowledgeScope | KnowledgeScope[] | "all";
};

/** 本机单人默认：仅自己可见可改；知识跟项目走。 */
export const DEFAULT_COLLAB_SCOPE: CollabScope = {
  visibility: "private",
  claim: "owner",
  patch: "owner",
  knowledge: "project",
};

/** 开放 roster 协作时的推荐默认（仍非 any-executor）。 */
export const ROSTER_COLLAB_SCOPE: CollabScope = {
  visibility: "project",
  claim: "roster",
  patch: "roster-writer",
  knowledge: "project",
};

const VISIBILITY = new Set<string>(["private", "project", "team", "org"]);
const CLAIM = new Set<string>(["owner", "roster", "team", "any-executor"]);
const PATCH = new Set<string>(["owner", "admin", "roster-writer", "deny"]);
const KNOWLEDGE = new Set<string>(["project", "global", "team", "remote", "all"]);

function isKnowledgeField(v: unknown): v is CollabScope["knowledge"] {
  if (typeof v === "string") return KNOWLEDGE.has(v);
  if (!Array.isArray(v) || v.length === 0) return false;
  return v.every((x) => typeof x === "string" && KNOWLEDGE.has(x) && x !== "all");
}

/** 宽松解析；非法字段丢弃并回落默认，不抛（便于 IPC）。 */
export function parseCollabScope(raw: unknown): CollabScope {
  const base = { ...DEFAULT_COLLAB_SCOPE };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const o = raw as Record<string, unknown>;
  if (typeof o.visibility === "string" && VISIBILITY.has(o.visibility)) {
    base.visibility = o.visibility as CollabVisibility;
  }
  if (typeof o.claim === "string" && CLAIM.has(o.claim)) {
    base.claim = o.claim as CollabClaimPolicy;
  }
  if (typeof o.patch === "string" && PATCH.has(o.patch)) {
    base.patch = o.patch as CollabPatchPolicy;
  }
  if (isKnowledgeField(o.knowledge)) {
    base.knowledge = o.knowledge;
  }
  return base;
}

/** 严格校验：任一字段非法则返回错误文案。 */
export function validateCollabScope(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return "CollabScope 须为对象";
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.visibility !== "string" || !VISIBILITY.has(o.visibility)) {
    return "visibility 无效";
  }
  if (typeof o.claim !== "string" || !CLAIM.has(o.claim)) {
    return "claim 无效";
  }
  if (typeof o.patch !== "string" || !PATCH.has(o.patch)) {
    return "patch 无效";
  }
  if (!isKnowledgeField(o.knowledge)) {
    return "knowledge 无效";
  }
  return null;
}

/**
 * 轻量任务流引用（issue ↔ loop ↔ run ↔ AWF task）。
 * 仅约定字段形状；持久化位置由调用方决定（beads 描述 / Run meta）。
 */
export type VasTaskRef = {
  issueId?: string;
  loopId?: string;
  runId?: string;
  workflowRef?: string;
  awfTaskId?: number;
  collabScope?: CollabScope;
  knowledgeScope?: KnowledgeScope | "all";
};

/** 已接线的可检索层：project/global 可写，team 只读缓存；remote 仍 fail-closed。 */
export function isReadableKnowledgeScope(scope: KnowledgeScope): boolean {
  return scope === "project" || scope === "global" || scope === "team";
}

/** 可落盘层（team 只读，写入仍拒绝）。 */
export function isWritableKnowledgeScope(scope: KnowledgeScope): boolean {
  return scope === "project" || scope === "global";
}

/**
 * 兼容旧名：已接线的知识检索层（team 只读缓存已接线）。
 * 写入校验请用 `isWritableKnowledgeScope`。
 */
export function isImplementedKnowledgeScope(scope: KnowledgeScope): boolean {
  return isReadableKnowledgeScope(scope);
}

/** 将 CollabScope.knowledge 展开为检索用 scope 列表（含 all → 全部可读层）。 */
export function resolveKnowledgeScopesForRetrieve(
  knowledge: CollabScope["knowledge"],
): Array<KnowledgeScope | "all"> {
  if (knowledge === "all") return ["all"];
  if (typeof knowledge === "string") {
    return isReadableKnowledgeScope(knowledge) ? [knowledge] : [];
  }
  return knowledge.filter(isReadableKnowledgeScope);
}

/** 协作名册成员（与 CollabRosterMember 字段对齐的最小形状）。 */
export type CollabActorContext = {
  /** 操作者 JID；缺省视为非 roster。 */
  actorJid?: string;
  /** loop 管理员 JID。 */
  adminJid?: string;
  /** 名册中 lifecycle=active 的 jid 列表。 */
  activeRosterJids?: string[];
  /** 操作者是否具备 roster-writer 角色（由 Host/角色映射提供）。 */
  isRosterWriter?: boolean;
};

function isActiveOnRoster(ctx: CollabActorContext): boolean {
  const jid = ctx.actorJid?.trim();
  if (!jid) return false;
  return (ctx.activeRosterJids ?? []).includes(jid);
}

function isOwnerOrAdmin(ctx: CollabActorContext): boolean {
  const jid = ctx.actorJid?.trim();
  if (!jid) return false;
  const admin = ctx.adminJid?.trim();
  return !!admin && jid === admin;
}

/**
 * 认领策略：本机 MVP 只强制 owner / roster；team / any-executor 放行标签（由 AWF 侧再收口）。
 */
export function actorMayClaim(scope: CollabScope, ctx: CollabActorContext): boolean {
  switch (scope.claim) {
    case "owner":
      return isOwnerOrAdmin(ctx);
    case "roster":
      return isOwnerOrAdmin(ctx) || isActiveOnRoster(ctx);
    case "team":
    case "any-executor":
      return true;
    default:
      return false;
  }
}

/** 补丁策略：deny 一律拒绝；其余按角色。 */
export function actorMayPatch(scope: CollabScope, ctx: CollabActorContext): boolean {
  switch (scope.patch) {
    case "deny":
      return false;
    case "owner":
      return isOwnerOrAdmin(ctx);
    case "admin":
      return isOwnerOrAdmin(ctx);
    case "roster-writer":
      return isOwnerOrAdmin(ctx) || (!!ctx.isRosterWriter && isActiveOnRoster(ctx));
    default:
      return false;
  }
}

/** grant 列表含 patch 时，若 scope.patch=deny 则拒绝（fail-closed）。 */
export function grantAllowedByScope(
  scope: CollabScope,
  grant: string[] | undefined,
): string | null {
  if (!grant || grant.length === 0) return null;
  if (scope.patch === "deny" && grant.some((g) => g === "patch" || g === "write")) {
    return "CollabScope.patch=deny，拒绝授予 patch";
  }
  return null;
}

const TASKREF_MARKER_RE = /<!--\s*vas\.taskref\s*([\s\S]*?)\s*-->/i;

/** 从 beads 描述 / Run meta 文本中解析 VasTaskRef（JSON 块）。 */
export function parseVasTaskRef(raw: unknown): VasTaskRef | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    const m = raw.match(TASKREF_MARKER_RE);
    if (m?.[1]) {
      try {
        return parseVasTaskRef(JSON.parse(m[1].trim()));
      } catch {
        return null;
      }
    }
    try {
      return parseVasTaskRef(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const out: VasTaskRef = {};
  if (typeof o.issueId === "string" && o.issueId.trim()) out.issueId = o.issueId.trim();
  if (typeof o.loopId === "string" && o.loopId.trim()) out.loopId = o.loopId.trim();
  if (typeof o.runId === "string" && o.runId.trim()) out.runId = o.runId.trim();
  if (typeof o.workflowRef === "string" && o.workflowRef.trim()) {
    out.workflowRef = o.workflowRef.trim();
  }
  if (typeof o.awfTaskId === "number" && Number.isFinite(o.awfTaskId)) {
    out.awfTaskId = o.awfTaskId;
  }
  if (o.collabScope !== undefined) out.collabScope = parseCollabScope(o.collabScope);
  if (o.knowledgeScope === "all" || o.knowledgeScope === "project" || o.knowledgeScope === "global"
    || o.knowledgeScope === "team" || o.knowledgeScope === "remote") {
    out.knowledgeScope = o.knowledgeScope;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 生成可粘贴进 beads description 的 HTML 注释标记。 */
export function formatVasTaskRefMarker(ref: VasTaskRef): string {
  return `<!-- vas.taskref ${JSON.stringify(ref)} -->`;
}

/** 合并附着：后者非空字段覆盖前者。 */
export function mergeVasTaskRef(base: VasTaskRef | null | undefined, patch: VasTaskRef): VasTaskRef {
  const a = base ?? {};
  return {
    ...a,
    ...Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined && v !== null && v !== ""),
    ),
  } as VasTaskRef;
}

/**
 * 从显式参数 / VasTaskRef / loop 解析咨询用 CollabScope.knowledge。
 * 优先级：explicit → taskRef.knowledgeScope → taskRef.collabScope.knowledge → loop.collabScope.knowledge。
 */
export function pickCollabKnowledgeForConsult(input: {
  explicit?: CollabScope["knowledge"];
  taskRef?: VasTaskRef | null;
  loop?: { collabScope?: CollabScope } | null;
}): CollabScope["knowledge"] | undefined {
  if (input.explicit !== undefined) return input.explicit;
  const ref = input.taskRef;
  if (ref?.knowledgeScope !== undefined) return ref.knowledgeScope;
  if (ref?.collabScope?.knowledge !== undefined) return ref.collabScope.knowledge;
  if (input.loop?.collabScope?.knowledge !== undefined) return input.loop.collabScope.knowledge;
  return undefined;
}

/** beads / 其它 tracker 的「已关闭」态（关 issue 不 abort Run）。 */
export function isClosedIssueStatus(status: string | undefined | null): boolean {
  const s = (status ?? "").trim().toLowerCase().replace(/_/g, "-");
  return s === "closed" || s === "done" || s === "cancelled" || s === "canceled";
}

export type IssueResumeHint = {
  level: "info" | "warn";
  /** 中文文案（i18n 源键）；占位符已替换。 */
  message: string;
  /** 契约：永远 false——关闭 issue 不强制中止 Run。 */
  abortRun: false;
};

/**
 * Run resume / shared vision 与附着 issue 的联动提示。
 * 关 issue → warn 但仍允许续跑；无 issueId → null。
 */
export function buildIssueResumeHint(input: {
  issueId?: string | null;
  issueStatus?: string | null;
  runId?: string | null;
}): IssueResumeHint | null {
  const issueId = typeof input.issueId === "string" ? input.issueId.trim() : "";
  if (!issueId) return null;
  const status = typeof input.issueStatus === "string" ? input.issueStatus.trim() : "";
  if (!status) {
    return {
      level: "info",
      message: `已附着 issue ${issueId}；续跑前可核对 beads 状态（关闭 issue 不会中止 Run）`,
      abortRun: false,
    };
  }
  if (isClosedIssueStatus(status)) {
    return {
      level: "warn",
      message: `关联 issue ${issueId} 已关闭（${status}）；仍可 resume Run，不会因此中止运行`,
      abortRun: false,
    };
  }
  return {
    level: "info",
    message: `关联 issue ${issueId} 状态为 ${status}；可与 Run resume / shared vision 一并续跑`,
    abortRun: false,
  };
}
