/**
 * 资源授权的作用域分层解析 —— 纯逻辑层，无 IO。判定「这个 URI 能不能被调用」。
 * 分层（由低到高）：
 * ```
 *   builtin < global < project < session < run
 *   managed  ← 不在链上，是**硬天花板**：只降不升，读失败即整体 fail-closed
 * ```
 * 每层的存储位置见 `src/main/resource-store.ts`（后续 bead）。
 *
 * ## 语义：授权取并集，不是覆盖（设计初稿曾写错，勿改回）
 *
 * 初稿写的是「非空 = 本层仅这些 + 后者覆盖前者 + 跨层 deny 不可上抬」，这三条**自相矛盾**：
 * 若 `global.mcp = [a]` 而 `project.mcp = [b]`，「project 覆盖 global」要求结果只有 `[b]`，
 * 但「上层不含即否决」又要求 `a` 被否 —— 而 `a` 恰恰是被 global 授权过的。
 *
 * 产品诉求是「**逐层增加**可用性」（全局有、项目再加一批、这个会话再加一批），
 * 故定为：
 * 1. **allow 各层取并集**。用户在项目 / 会话里显式加的，不会因为全局配置里没列就消失。
 * 2. **deny 是唯一的收窄手段**，任一层命中即否决，**任何上层都不能上抬**。
 * 3. **denyAll 跨层不可上抬**，等价于 `SessionCaps` 的 `[]`（该 kind 本会话全禁）。
 * 4. **缺省 = 该层对该 kind 无意见**，等价于 `SessionCaps` 的字段缺省。
 *
 * 换言之：`SessionCaps` 的三态仍成立（缺省无意见 / `[]` 全禁 / 非空授权这些），
 * 变的只是「非空」不再意味着**隐式否决其它层**。要否决就显式写 deny。
 *
 * ## run 层只能收窄，不能自我授权（安全硬约束，勿改）
 *
 * 第 1 条的「并集」有一个例外，且是**必须**的例外：
 *
 * `run` 层来自工作流 YAML 的 `spec.grants`，语义是**声明需要什么**，
 * 不是**授予自己什么**。若把 run 的 `allow` 也并入授权并集，任何一份工作流
 * 就能单方面绕过用户的 global/session 配置拿到任意资源 —— 用户点一下「运行」
 * 等于把钥匙交出去了。
 *
 * 故：`run` 的 `deny` / `denyAll` **参与**判定（允许工作流自我收窄），
 * 但 `run` 的 `allow` **不参与**授权并集 —— 它只被 preflight 拿去报
 * `grant_missing`（`src/renderer/workflow-preflight.ts`，bead 5）。
 * 一句话：**声明 ≠ 授权**。
 *
 * ## fail-closed 立场
 *
 * 判不出来一律判否：URI 非法、模式非法、managed 读失败、层数据非法 → 都不许调用。
 * 授权判定只在本模块发生一处，`src/main/resource-invoke.ts` 不得另写一套。
 *
 */

import {
  matchesGrant,
  parseResourceURI,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceKindRule,
  type ResourceKindRules,
} from "./resource-registry";

// 规则形状定义在 registry（数据形状与分层判定分离，避免循环依赖）。
// 这里 re-export 便于调用方一处 import 取全。
export type { ResourceKindRule, ResourceKindRules };

/** 分层标识，由低到高。`managed` 不在此列（它是天花板，不是链上的一环）。 */
export const RESOURCE_GRANT_TIERS = ["builtin", "global", "project", "session", "run"] as const;
export type ResourceGrantTier = (typeof RESOURCE_GRANT_TIERS)[number];

/** 一个作用域层。`rules` 缺省的 kind = 本层对该 kind 无意见。 */
export interface ResourceGrantLayer {
  tier: ResourceGrantTier;
  rules?: ResourceKindRules;
}

/**
 * managed 硬天花板。与 `src/main/managed-hooks.ts` 的 `ManagedPolicy` 同构：
 * **读失败要区分于「文件不存在」** —— 不存在 = 没有策略；存在但读失败 = fail-closed 整体拒绝。
 */
export interface ManagedGrantPolicy {
  /** managed 配置读失败 → 整体 deny（fail-closed）。 */
  readFailed?: boolean;
  /** 对各 kind 求交的上限。某 kind 无规则 = 不额外限制（天花板只降不升）。 */
  rules?: ResourceKindRules;
}

/** 某个 kind 的最终状态快照，供 UI 展示与审计归因。 */
export interface ResourceKindGrantState {
  kind: ResourceKind;
  /** 最终生效的 allow 并集（已剔除非法模式）。 */
  allow: string[];
  /** 生效的 deny 并集（已剔除非法模式）。 */
  deny: string[];
  /** 触发全禁的层（按层序取第一个）；无则 undefined。 */
  denyAllFrom?: ResourceGrantTier;
  /** managed 是否对该 kind 设了上限。 */
  managedCapped: boolean;
}

/** 一次判定的结果与理由。理由字符串会进 preflight 与审计（「为什么不给」）。 */
export interface ResourceGrantDecision {
  allowed: boolean;
  /** 人类可读的判定依据；`allowed` 时为 "granted by <tier>"，否则为拒绝原因。 */
  reason: string;
  /** 实际授予该 URI 的层（仅 allowed 时有值）。 */
  grantedBy?: ResourceGrantTier;
}

export interface EffectiveGrants {
  /** 最终可用的 URI 集合（按输入候选顺序，去重保序）。 */
  allowed: string[];
  /** 逐 kind 的规则快照。 */
  byKind: Record<ResourceKind, ResourceKindGrantState>;
  /** 每个**候选** URI 的判定理由；不在候选里的 URI 无条目。 */
  reasons: Map<string, string>;
}

const EMPTY_STATE = (kind: ResourceKind): ResourceKindGrantState => ({
  kind,
  allow: [],
  deny: [],
  managedCapped: false,
});

/**
 * 核心原语：判定单个 URI 是否被授权。
 *
 * 判定顺序刻意固定（便于写对照测试）：
 * 1. URI 非法 → 否
 * 2. 任一层 `denyAll` → 否（**含 run 层**：工作流可自我封禁）
 * 3. 任一层 `deny` 命中 → 否（**含 run 层**）
 * 4. managed 天花板：`readFailed` → 否；该 kind 有规则 → 必须命中其 allow
 * 5. builtin..session 的 allow 并集命中 → 是（记录授予层，取层序最靠后 = 最具体的那层）
 *    —— **run 层的 allow 不参与并集**，理由见模块头「run 层只能收窄」。
 */
export function evaluateResourceGrant(
  uri: string,
  layers: readonly ResourceGrantLayer[],
  managed: ManagedGrantPolicy | null = null,
): ResourceGrantDecision {
  const target = parseResourceURI(uri);
  if (!target) return { allowed: false, reason: "malformed-uri" };

  const kind = target.kind;

  for (const layer of layers) {
    if (layer.rules?.[kind]?.denyAll) {
      return { allowed: false, reason: `deny-all:${layer.tier}` };
    }
  }

  for (const layer of layers) {
    const deny = layer.rules?.[kind]?.deny;
    if (deny && hitsAny(deny, uri)) {
      return { allowed: false, reason: `denied:${layer.tier}` };
    }
  }

  if (managed) {
    if (managed.readFailed) {
      return { allowed: false, reason: "managed-policy-unreadable" };
    }
    const mRule = managed.rules?.[kind];
    if (mRule) {
      if (mRule.denyAll || mRule.deny?.some((p) => safeMatches(p, uri))) {
        return { allowed: false, reason: "managed-denied" };
      }
      const allow = mRule.allow ?? [];
      if (!allow.some((p) => safeMatches(p, uri))) {
        return { allowed: false, reason: "not-in-managed-ceiling" };
      }
    }
  }

  let grantedBy: ResourceGrantTier | undefined;
  for (const layer of layers) {
    // run 层是「声明需要什么」，不是授予 —— 把它排除，否则工作流可自我授权。
    if (layer.tier === "run") continue;
    const allow = layer.rules?.[kind]?.allow;
    if (allow && hitsAny(allow, uri)) grantedBy = layer.tier;
  }
  if (grantedBy) return { allowed: true, reason: `granted:${grantedBy}`, grantedBy };
  return { allowed: false, reason: "not-granted" };
}

/**
 * 聚合一批候选资源，得到有效授权集。
 *
 * `candidates` 传空数组时只返回规则快照（不产出 `allowed`/`reasons` 内容），
 * 供 UI 在「还没有任何已发现资源」时也能展示规则。
 */
export function resolveEffectiveGrants(
  layers: readonly ResourceGrantLayer[],
  managed: ManagedGrantPolicy | null = null,
  candidates: readonly string[] = [],
): EffectiveGrants {
  const byKind = buildKindStates(layers, managed);
  const allowed: string[] = [];
  const reasons = new Map<string, string>();
  const seen = new Set<string>();

  for (const uri of candidates) {
    const decision = evaluateResourceGrant(uri, layers, managed);
    reasons.set(uri, decision.reason);
    if (decision.allowed && !seen.has(uri)) {
      seen.add(uri);
      allowed.push(uri);
    }
  }

  return { allowed, byKind, reasons };
}

/**
 * 授权某个 URI —— 便捷判定，供 `resource-invoke.ts` 在每次调用前拦一道。
 * 与 `evaluateResourceGrant` 同源，不另写一套判定。
 */
export function isResourceGrantAuthorized(
  uri: string,
  layers: readonly ResourceGrantLayer[],
  managed: ManagedGrantPolicy | null = null,
): boolean {
  return evaluateResourceGrant(uri, layers, managed).allowed;
}

function buildKindStates(
  layers: readonly ResourceGrantLayer[],
  managed: ManagedGrantPolicy | null,
): Record<ResourceKind, ResourceKindGrantState> {
  const out = {} as Record<ResourceKind, ResourceKindGrantState>;
  for (const kind of RESOURCE_KINDS) out[kind] = EMPTY_STATE(kind);

  for (const layer of layers) {
    for (const kind of RESOURCE_KINDS) {
      const rule = layer.rules?.[kind];
      if (!rule) continue;
      const state = out[kind];
      if (rule.denyAll && state.denyAllFrom === undefined) state.denyAllFrom = layer.tier;
      pushPatterns(state.allow, rule.allow);
      pushPatterns(state.deny, rule.deny);
    }
  }

  if (managed?.rules) {
    for (const kind of RESOURCE_KINDS) {
      const mRule = managed.rules[kind];
      if (!mRule) continue;
      out[kind].managedCapped = true;
      pushPatterns(out[kind].allow, mRule.allow);
      pushPatterns(out[kind].deny, mRule.deny);
    }
  }

  return out;
}

function pushPatterns(sink: string[], raw: readonly string[] | undefined): void {
  for (const p of raw ?? []) {
    if (typeof p !== "string") continue;
    const s = p.trim();
    if (s && !sink.includes(s)) sink.push(s);
  }
}

function hitsAny(patterns: readonly string[], uri: string): boolean {
  return patterns.some((p) => safeMatches(p, uri));
}

/** 模式非法时视为不命中（fail-closed），不让一条脏数据把判定整体炸掉。 */
function safeMatches(pattern: string, uri: string): boolean {
  try {
    return matchesGrant(pattern, uri);
  } catch {
    return false;
  }
}