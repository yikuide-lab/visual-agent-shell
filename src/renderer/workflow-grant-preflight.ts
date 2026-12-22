/**
 * 工作流资源授权的跑前门（preflight）—— 把 `spec.grants[]` 与分层授权比对。
 *
 * 与引擎的分工（**别把两件事混在一起**）：
 * - 引擎 `validateWorkflowGrants` 只校验**语法**（resource 非空、onMissing 合法枚举…），
 *   因为 vendored 引擎不该、也拿不到本机的分层授权状态。
 * - **授权判定在��里**：`grant_missing` / `resource_missing` 都依赖 EffectiveGrants。
 *
 * 两条错误码，语义刻意不同：
 * - `grant_missing`   —— 声明了但**没授权**。用户得去设置/项目/会话里授。onMissing=skip 可降级为 warning。
 * - `resource_missing` —— 授权了但**发现不到**（peer 离线 / TTL 过期 / 签名不过 / 没登记）。
 *   授权没问题，是环境不具备。这条更可能是「等一会儿就好」而非「配置错了」。
 *
 * 两者都 fail loud（与既有 `capability_missing` 一致），除非显式写 `onMissing: skip`。
 */
import * as YAML from "yaml";
import {
  evaluateResourceGrant,
  resolveEffectiveGrants,
  type ManagedGrantPolicy,
  type ResourceGrantLayer,
} from "../shared/resource-grants";
import { parseResourceURI, type ResourceDescriptor, type ResourceKind } from "../shared/resource-registry";
import { rawReason, type ReasonParam, type ReasonPart } from "../shared/route-suggest";

/** 与引擎 `GRANT_ON_MISSING` 对齐；引擎是权威，这里只用于类型收窄。 */
export const GRANT_ON_MISSING = ["deny", "skip", "require-approval"] as const;
export type GrantOnMissing = (typeof GRANT_ON_MISSING)[number];

export interface WorkflowGrant {
  resource: string;
  reason?: string;
  ops?: string[];
  maxCalls?: number;
  distance?: "local" | "remote";
  trust?: "signed";
  onMissing?: GrantOnMissing;
}

/** i18n 模板（简体中文源键）。`{0}`… 由 renderReasonParts 填充。 */
export const GRANT_PREFLIGHT_TEMPLATES = {
  /** {0}=资源 URI */
  grantMissing: "资源「{0}」未授权：请在设置 / 项目 / 本会话中授予",
  /** {0}=资源 URI {1}=判定理由（来自 EffectiveGrants.reasons） */
  grantMissingWhy: "资源「{0}」未授权（{1}）：请在设置 / 项目 / 本会话中授予",
  /** {0}=资源 URI */
  resourceMissing: "资源「{0}」已授权但当前不可达（远端离线 / 清单过期 / 签名未通过）",
  /** {0}=资源 URI {1}=理由 */
  resourceMissingWhy: "资源「{0}」已授权但当前不可达（{1}）：远端离线 / 清单过期 / 签名未通过",
  /** {0}=资源 URI {1}=onMissing 取值 */
  onMissingSkip: "资源「{0}」不可用，按 onMissing=skip 跳过",
  /** {0}=资源 URI {1}=onMissing 取值 */
  onMissingApproval: "资源「{0}」不可用，按 onMissing=require-approval 转人工确认",
  /** {0}=资源 URI（声明与解析后的 kind 不一致） */
  kindMismatch: "资源「{0}」的声明与实际 kind 不一致",
} as const;

export type ResourcePreflightSeverity = "error" | "warning";

export interface ResourcePreflightIssue {
  /** 资源 URI */
  resource: string;
  code: "grant_missing" | "resource_missing" | "grant_kind_mismatch";
  severity: ResourcePreflightSeverity;
  /** 判定理由（来自 EffectiveGrants.reasons，可本地化模板里引用） */
  reason: string;
  /** 可本地化诊断；UI 用 renderReasonParts(parts, t) */
  messageParts: ReasonPart[];
  /** 未翻译中文原文（日志/兼容） */
  message: string;
  /** 显式降级策略（来自 spec.grants[].onMissing） */
  onMissing?: GrantOnMissing;
}

export interface ResourcePreflightResult {
  ok: boolean;
  issues: ResourcePreflightIssue[];
  /** 每条声明的判定，供 UI 展示「为什么不给」 */
  reasons: Map<string, string>;
}

export interface PreflightResourceGrantsOptions {
  layers: readonly ResourceGrantLayer[];
  managed?: ManagedGrantPolicy | null;
  /**
   * 当前**已发现**的资源 URI 集合（含本地与已发现 peer）。
   * 缺省 / 空集合 = 跳过 `resource_missing` 判定（此时只查授权，不查可达性）。
   * 理由：发现能力在 bead 10 才落地；现在拿不到清单不代表资源不存在，
   * 若此时就报 resource_missing 会把所有 grant 全判死。
   */
  discovered?: readonly ResourceDescriptor[] | readonly string[];
}

/** 解析 YAML 里的 `spec.grants`；结构非法返回 null（交由引擎 validateWorkflow 报错）。 */
export function parseWorkflowGrants(yaml: string): WorkflowGrant[] | null {
  let parsed: unknown;
  try {
    parsed = YAML.parse(yaml);
  } catch {
    return null;
  }
  const raw = (parsed as { spec?: { grants?: unknown } } | null)?.spec?.grants;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const out: WorkflowGrant[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const o = item as Record<string, unknown>;
    if (typeof o.resource !== "string" || !o.resource.trim()) return null;
    const g: WorkflowGrant = { resource: o.resource.trim() };
    if (typeof o.reason === "string") g.reason = o.reason;
    if (Array.isArray(o.ops) && o.ops.every((x) => typeof x === "string")) g.ops = o.ops as string[];
    if (typeof o.maxCalls === "number" && Number.isInteger(o.maxCalls) && o.maxCalls > 0) g.maxCalls = o.maxCalls;
    if (o.distance === "local" || o.distance === "remote") g.distance = o.distance;
    if (o.trust === "signed") g.trust = o.trust;
    if (typeof o.onMissing === "string" && (GRANT_ON_MISSING as readonly string[]).includes(o.onMissing)) {
      g.onMissing = o.onMissing as GrantOnMissing;
    }
    out.push(g);
  }
  return out;
}

/**
 * 把 YAML 里的 grants 逐条对照分层授权与已发现清单。
 *
 * 判定顺序（固定，便于写对照测试）：
 * 1. URI 非法 → `grant_missing`（fail closed，不去猜它想指向什么）
 * 2. `distance` 与解析出的 authority 不自洽 → `grant_kind_mismatch`
 * 3. 未授权 → `grant_missing`，reason 取 EffectiveGrants.reasons
 * 4. 已授权但不在 `discovered` 里 → `resource_missing`（仅当调用方提供了 discovered）
 * 5. 通过 → 无 issue
 *
 * `onMissing` 降级：`skip` → warning；`require-approval` → warning 并提示转人工；
 * `deny`/缺省 → error。
 */
export function preflightResourceGrants(
  yaml: string,
  opts: PreflightResourceGrantsOptions,
): ResourcePreflightResult {
  const grants = parseWorkflowGrants(yaml);
  if (grants === null) return { ok: true, issues: [], reasons: new Map() };
  if (grants.length === 0) return { ok: true, issues: [], reasons: new Map() };

  const uris = grants.map((g) => g.resource);
  const eff = resolveEffectiveGrants(opts.layers, opts.managed ?? null, uris);
  // 已发现清单：接受 descriptor[] 或 uri[]（preflight 只关心「找得到吗」）
  const discoveredSet = opts.discovered
    ? new Set(opts.discovered.map((d) => (typeof d === "string" ? d : d.uri)))
    : null;
  const issues: ResourcePreflightIssue[] = [];

  const emit = (
    grant: WorkflowGrant,
    code: ResourcePreflightIssue["code"],
    reason: string,
    defaultSeverity: ResourcePreflightSeverity,
    template: (reason: string) => ReasonPart[],
  ): void => {
    const severity = severityFor(grant, defaultSeverity);
    const parts = template(reason);
    issues.push({
      resource: grant.resource,
      code,
      severity,
      reason,
      messageParts: parts,
      message: rawReason(parts),
      ...(grant.onMissing ? { onMissing: grant.onMissing } : {}),
    });
  };

  for (const grant of grants) {
    const parsed = parseResourceURI(grant.resource);

    if (!parsed) {
      emit(grant, "grant_missing", "malformed-uri", "error", (reason) =>
        reason === "malformed-uri"
          ? [{ template: GRANT_PREFLIGHT_TEMPLATES.grantMissing, params: [grant.resource] }]
          : [{ template: GRANT_PREFLIGHT_TEMPLATES.grantMissingWhy, params: [grant.resource, reason] }],
      );
      continue;
    }

    // 声明的 distance 与句柄里的 authority 自相矛盾 → 清单/声明有一方是错的，不猜。
    if (grant.distance && grant.distance !== (parsed.authority === "local" ? "local" : "remote")) {
      emit(grant, "grant_kind_mismatch", `distance=${grant.distance} but authority=${parsed.authority}`, "error", () => [
        { template: GRANT_PREFLIGHT_TEMPLATES.kindMismatch, params: [grant.resource] },
      ]);
      continue;
    }

    const decision = evaluateResourceGrant(grant.resource, opts.layers, opts.managed ?? null);
    const why = eff.reasons.get(grant.resource) ?? decision.reason;

    if (!decision.allowed) {
      emit(grant, "grant_missing", why, "error", (reason) =>
        reason && reason !== "not-granted"
          ? [{ template: GRANT_PREFLIGHT_TEMPLATES.grantMissingWhy, params: [grant.resource, reason] }]
          : [{ template: GRANT_PREFLIGHT_TEMPLATES.grantMissing, params: [grant.resource] }],
      );
      continue;
    }

    if (discoveredSet && !discoveredSet.has(grant.resource)) {
      emit(grant, "resource_missing", "not-discovered", "error", (reason) =>
        reason && reason !== "not-discovered"
          ? [{ template: GRANT_PREFLIGHT_TEMPLATES.resourceMissingWhy, params: [grant.resource, reason] }]
          : [{ template: GRANT_PREFLIGHT_TEMPLATES.resourceMissing, params: [grant.resource] }],
      );
      continue;
    }
  }

  return { ok: issues.every((i) => i.severity !== "error"), issues, reasons: eff.reasons };
}

/** onMissing 降级：skip / require-approval 把 error 降为 warning；deny 与缺省维持 error。 */
function severityFor(grant: WorkflowGrant, base: ResourcePreflightSeverity): ResourcePreflightSeverity {
  if (base !== "error") return base;
  if (grant.onMissing === "skip") return "warning";
  if (grant.onMissing === "require-approval") return "warning";
  return "error";
}

/** 四类 kind 的中文名，供 UI 展示与 i18n。 */
export const RESOURCE_KIND_LABELS: Record<ResourceKind, string> = {
  tool: "工具",
  mcp: "MCP 服务器",
  agent: "Agent",
  workflow: "工作流",
};

/** i18n 清单：新增模板键（测试用，防止漏译）。 */
export function grantPreflightTemplateKeys(): string[] {
  return Object.values(GRANT_PREFLIGHT_TEMPLATES);
}

export type { ReasonParam };