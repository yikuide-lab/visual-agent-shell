/**
 * Magpie 风格路由组：有序候选 providerId/modelId，Host LLM 失败时按策略切换。
 * 策略：inherit（默认，跟随全局成本偏向）+ order / rotate / least_used /
 * free_first / speed_first / value_first / weight / smart。
 */

import type { DesignCostBias } from "./model-pricing";
import { isDesignCostBias } from "./model-pricing";

export type RouteGroupStrategy =
  | "inherit"
  | "order"
  | "rotate"
  | "least_used"
  | "free_first"
  | "speed_first"
  | "value_first"
  | "weight"
  | "smart";

export type OnRateLimitPolicy = "keep" | "move_to_end";
/** preserve=保持候选人序（默认）；其余按窗口筛选/排序 */
export type ContextPolicy = "preserve" | "largest" | "smallest" | "custom";
export type SessionStickiness = "auto" | "conversation" | "turn" | "off" | "strict";
export type RouteGroupIntentCondition = "intent:compress" | "intent:hard" | "intent:easy";

export const ROUTE_GROUP_STRATEGIES: readonly RouteGroupStrategy[] = [
  "inherit",
  "order",
  "rotate",
  "least_used",
  "free_first",
  "speed_first",
  "value_first",
  "weight",
  "smart",
] as const;

export const FIRST_TOKEN_TIMEOUT_PRESETS_MS = [0, 30_000, 60_000, 120_000, 180_000, 300_000] as const;

export interface RouteGroupAllBusy {
  /** 全员可重试失败后的再扫轮数（含首轮），1–8 */
  maxAttempts: number;
  /** 首轮退避基线 ms；指数增长，封顶 10min */
  baseDelayMs: number;
}

export interface RouteGroupRule {
  when: RouteGroupIntentCondition;
  /** 组内候选 providerId/modelId */
  target: string;
}

export interface RouteGroup {
  /** 逻辑 id（小写 slug）；路由键为 group:<id> / rg:<id> */
  id: string;
  /** 可选显示名 */
  label?: string;
  /** 缺省 inherit：跟随全局 modelCostBias；显式策略覆盖 */
  strategy?: RouteGroupStrategy;
  /** providerId/modelId 有序候选 */
  candidates: string[];
  /** 缺省 true */
  enabled?: boolean;
  /** 429 限流时是否把该候选排到队尾 */
  onRateLimit?: OnRateLimitPolicy;
  /** 单次请求超时（非流式≈整请求）；0=不限制 */
  firstTokenTimeoutMs?: number;
  /** 成员全部忙（可重试错误）时的退避再扫 */
  allBusy?: RouteGroupAllBusy;
  /** 按上下文窗口筛选/排序候选 */
  contextPolicy?: ContextPolicy;
  /** contextPolicy=custom 时的目标窗口 tokens */
  customContextTokens?: number;
  /** 会话粘性：尽量固定同一候选 / session */
  sessionStickiness?: SessionStickiness;
  /** strategy=weight 时按 route→权重（正数） */
  weights?: Record<string, number>;
  /** 组内意图规则（在策略排序与粘性之后提权，优先于两者） */
  rules?: RouteGroupRule[];
  /**
   * 组级意图分类模型 providerId/modelId（可选，预留）。
   * 当前运行时以 activeIntentId 映射 + 关键词启发式解析意图；未接独立分类调用。
   */
  classifierModel?: string;
}

/** 候选运行时元数据（由 providers 展开，供策略排序） */
export interface RouteCandidateMeta {
  route: string;
  contextTokens?: number;
  /** 免费档 */
  free?: boolean;
  /** 延迟档：realtime | standard | deliberative 等 */
  cls?: string;
  /** 价签：free | low | mid | high */
  priceTier?: string;
  usagePriority?: number;
}

export interface RouteGroupRuntimePolicy {
  groupId: string;
  strategy: RouteGroupStrategy;
  onRateLimit: OnRateLimitPolicy;
  firstTokenTimeoutMs: number;
  allBusy: RouteGroupAllBusy;
  /** 缺省 preserve：不重排 */
  contextPolicy: ContextPolicy;
  customContextTokens?: number;
  sessionStickiness: SessionStickiness;
  weights?: Record<string, number>;
  rules?: RouteGroupRule[];
  classifierModel?: string;
  metaByRoute: Record<string, RouteCandidateMeta>;
  /** strategy=inherit 时使用的全局成本偏向 */
  costBias?: DesignCostBias;
}

const ID_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const ROUTE_RE = /^[^/\s]+\/\S+$/;
const GROUP_KEY_RE = /^(?:group|rg):([a-z][a-z0-9_-]{0,39})$/i;
const INTENT_WHEN = new Set<RouteGroupIntentCondition>([
  "intent:compress",
  "intent:hard",
  "intent:easy",
]);

export function isRouteGroupId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

export function routeGroupKeys(id: string): string[] {
  const slug = id.trim().toLowerCase();
  return [`group:${slug}`, `rg:${slug}`];
}

/** 解析 group:<id> / rg:<id>；非组键返回 null。 */
export function parseRouteGroupRef(routeStr: string): string | null {
  const m = GROUP_KEY_RE.exec(routeStr.trim());
  return m ? m[1]!.toLowerCase() : null;
}

export function isRouteGroupStrategy(v: unknown): v is RouteGroupStrategy {
  return typeof v === "string" && (ROUTE_GROUP_STRATEGIES as readonly string[]).includes(v);
}

function sanitizeAllBusy(v: unknown): RouteGroupAllBusy | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const maxAttempts =
    typeof raw.maxAttempts === "number" && Number.isFinite(raw.maxAttempts)
      ? Math.max(1, Math.min(8, Math.round(raw.maxAttempts)))
      : 3;
  const baseDelayMs =
    typeof raw.baseDelayMs === "number" && Number.isFinite(raw.baseDelayMs)
      ? Math.max(1_000, Math.min(600_000, Math.round(raw.baseDelayMs)))
      : 60_000;
  return { maxAttempts, baseDelayMs };
}

function sanitizeRules(v: unknown, candidates: string[]): RouteGroupRule[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const candSet = new Set(candidates.map((c) => c.toLowerCase()));
  const out: RouteGroupRule[] = [];
  const seenWhen = new Set<string>();
  for (const item of v) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const when = typeof raw.when === "string" ? raw.when.trim().toLowerCase() : "";
    if (!INTENT_WHEN.has(when as RouteGroupIntentCondition) || seenWhen.has(when)) continue;
    const target = typeof raw.target === "string" ? raw.target.trim() : "";
    if (!ROUTE_RE.test(target) || !candSet.has(target.toLowerCase())) continue;
    seenWhen.add(when);
    out.push({ when: when as RouteGroupIntentCondition, target: target.slice(0, 200) });
    if (out.length >= 8) break;
  }
  return out.length ? out : undefined;
}

function sanitizeWeights(
  v: unknown,
  candidates: string[],
): Record<string, number> | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const candSet = new Set(candidates.map((c) => c.toLowerCase()));
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(raw)) {
    const route = k.trim();
    if (!candSet.has(route.toLowerCase())) continue;
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) continue;
    out[route] = Math.min(1000, val);
  }
  return Object.keys(out).length ? out : undefined;
}

/** 规范化单条；非法返回 null。 */
export function sanitizeRouteGroup(v: unknown): RouteGroup | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const id =
    typeof raw.id === "string" ? raw.id.trim().toLowerCase().slice(0, 40) : "";
  if (!ID_RE.test(id)) return null;
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(raw.candidates) ? raw.candidates : []) {
    if (typeof c !== "string") continue;
    const route = c.trim();
    if (!ROUTE_RE.test(route) || seen.has(route.toLowerCase())) continue;
    seen.add(route.toLowerCase());
    candidates.push(route.slice(0, 200));
    if (candidates.length >= 16) break;
  }
  if (candidates.length === 0) return null;

  const out: RouteGroup = { id, candidates };
  if (typeof raw.label === "string" && raw.label.trim()) {
    out.label = raw.label.trim().slice(0, 80);
  }

  if (raw.strategy === undefined || raw.strategy === "inherit") {
    // 缺省 inherit：不落盘 strategy 字段
    if (raw.strategy === "inherit") out.strategy = "inherit";
  } else if (isRouteGroupStrategy(raw.strategy)) {
    out.strategy = raw.strategy;
  } else {
    return null;
  }

  if (raw.enabled === false) out.enabled = false;

  if (raw.onRateLimit === "keep" || raw.onRateLimit === "move_to_end") {
    out.onRateLimit = raw.onRateLimit;
  }

  if (typeof raw.firstTokenTimeoutMs === "number" && Number.isFinite(raw.firstTokenTimeoutMs)) {
    const ms = Math.max(0, Math.min(600_000, Math.round(raw.firstTokenTimeoutMs)));
    if (ms === 0 || (FIRST_TOKEN_TIMEOUT_PRESETS_MS as readonly number[]).includes(ms)) {
      out.firstTokenTimeoutMs = ms;
    } else {
      // 吸附到最近预设
      let best: number = FIRST_TOKEN_TIMEOUT_PRESETS_MS[0]!;
      let bestDiff = Math.abs(ms - best);
      for (const p of FIRST_TOKEN_TIMEOUT_PRESETS_MS) {
        const d = Math.abs(ms - p);
        if (d < bestDiff) {
          best = p;
          bestDiff = d;
        }
      }
      out.firstTokenTimeoutMs = best;
    }
  }

  const allBusy = sanitizeAllBusy(raw.allBusy);
  if (allBusy) out.allBusy = allBusy;

  if (
    raw.contextPolicy === "preserve" ||
    raw.contextPolicy === "largest" ||
    raw.contextPolicy === "smallest" ||
    raw.contextPolicy === "custom"
  ) {
    out.contextPolicy = raw.contextPolicy;
  }
  if (typeof raw.customContextTokens === "number" && Number.isFinite(raw.customContextTokens)) {
    out.customContextTokens = Math.max(1_000, Math.min(2_000_000, Math.round(raw.customContextTokens)));
  }

  if (
    raw.sessionStickiness === "auto" ||
    raw.sessionStickiness === "conversation" ||
    raw.sessionStickiness === "turn" ||
    raw.sessionStickiness === "off" ||
    raw.sessionStickiness === "strict"
  ) {
    out.sessionStickiness = raw.sessionStickiness;
  }

  const weights = sanitizeWeights(raw.weights, candidates);
  if (weights) out.weights = weights;

  const rules = sanitizeRules(raw.rules, candidates);
  if (rules) out.rules = rules;

  if (typeof raw.classifierModel === "string" && ROUTE_RE.test(raw.classifierModel.trim())) {
    out.classifierModel = raw.classifierModel.trim().slice(0, 200);
  }

  return out;
}

export function sanitizeRouteGroups(v: unknown): RouteGroup[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: RouteGroup[] = [];
  for (const item of v) {
    const g = sanitizeRouteGroup(item);
    if (!g || seen.has(g.id)) continue;
    seen.add(g.id);
    out.push(g);
    if (out.length >= 32) break;
  }
  return out;
}

/** 从 RouteGroup 生成运行时策略（填默认值）。 */
export function toRouteGroupRuntimePolicy(
  group: RouteGroup,
  metaByRoute: Record<string, RouteCandidateMeta> = {},
  opts: { costBias?: DesignCostBias } = {},
): RouteGroupRuntimePolicy {
  const costBias: DesignCostBias = isDesignCostBias(opts.costBias) ? opts.costBias : "balanced";
  return {
    groupId: group.id,
    strategy: group.strategy ?? "inherit",
    onRateLimit: group.onRateLimit ?? "keep",
    firstTokenTimeoutMs: group.firstTokenTimeoutMs ?? 0,
    allBusy: group.allBusy ?? { maxAttempts: 1, baseDelayMs: 60_000 },
    contextPolicy: group.contextPolicy ?? "preserve",
    ...(group.customContextTokens != null ? { customContextTokens: group.customContextTokens } : {}),
    sessionStickiness: group.sessionStickiness ?? "auto",
    ...(group.weights ? { weights: group.weights } : {}),
    ...(group.rules ? { rules: group.rules } : {}),
    ...(group.classifierModel ? { classifierModel: group.classifierModel } : {}),
    metaByRoute,
    costBias,
  };
}

/**
 * Host LLM 错误是否值得换 Key / 换候选。
 * completeWorkflowLlm 失败文案形如 `${url} ${status}: …`。
 */
export function isRetriableLlmFailure(error: string): boolean {
  const msg = error.trim();
  if (!msg) return false;
  const statusMatch = / (\d{3}): /.exec(msg);
  if (statusMatch) {
    const status = Number(statusMatch[1]);
    if (status === 401 || status === 403 || status === 408 || status === 429) return true;
    if (status >= 500 && status <= 599) return true;
    return false;
  }
  // 不含裸 aborted：父级取消不可当 failover；首字超时用 first_token_timeout 标记
  return /timeout|first_token_timeout|etimedout|econnreset|econnrefused|enotfound|network|fetch failed|socket hang up/i.test(
    msg,
  );
}

export function isRateLimitFailure(error: string): boolean {
  return / 429: /.test(error) || /rate.?limit/i.test(error);
}

/** 去重后的 Key 尝试序列：当前 Key 优先，再备用。 */
export function orderedApiKeyAttempts(
  primary: string,
  alternates?: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const k of [primary, ...(alternates ?? [])]) {
    const t = typeof k === "string" ? k.trim() : "";
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** 粗估 prompt tokens（chars/4）。 */
export function estimatePromptTokens(text: string): number {
  const n = text.length;
  return Math.max(1, Math.ceil(n / 4));
}

/** 限流时把 route 移到队尾。 */
export function moveRouteToEnd(order: string[], route: string): string[] {
  const key = route.toLowerCase();
  const rest = order.filter((r) => r.toLowerCase() !== key);
  const hit = order.find((r) => r.toLowerCase() === key);
  return hit ? [...rest, hit] : [...order];
}

/**
 * 按上下文策略过滤/排序候选 route 列表。
 * preserve：仅过滤明显装不下的（有窗口元数据时），保持相对序。
 * 缺元数据时不跳过。
 */
export function applyContextPolicy(
  routes: string[],
  metaByRoute: Record<string, RouteCandidateMeta>,
  policy: ContextPolicy,
  estimatedTokens: number,
  customContextTokens?: number,
): string[] {
  const withMeta = routes.map((r) => {
    const meta = metaByRoute[r] ?? metaByRoute[r.toLowerCase()];
    return { route: r, ctx: meta?.contextTokens };
  });

  const fit = withMeta.filter((x) => {
    if (x.ctx == null || !Number.isFinite(x.ctx) || x.ctx <= 0) return true;
    return estimatedTokens <= x.ctx;
  });
  const pool = fit.length > 0 ? fit : withMeta;

  if (policy === "preserve") {
    return pool.map((x) => x.route);
  }
  if (policy === "smallest") {
    return [...pool]
      .sort((a, b) => (a.ctx ?? Number.MAX_SAFE_INTEGER) - (b.ctx ?? Number.MAX_SAFE_INTEGER))
      .map((x) => x.route);
  }
  if (policy === "custom" && customContextTokens != null) {
    const target = customContextTokens;
    return [...pool]
      .sort((a, b) => {
        const da = Math.abs((a.ctx ?? target) - target);
        const db = Math.abs((b.ctx ?? target) - target);
        return da - db;
      })
      .map((x) => x.route);
  }
  // largest：大窗口优先
  return [...pool]
    .sort((a, b) => (b.ctx ?? 0) - (a.ctx ?? 0))
    .map((x) => x.route);
}

function clsRank(cls?: string): number {
  const c = (cls ?? "").toLowerCase();
  if (c === "realtime" || c === "fast" || c === "low") return 0;
  if (c === "standard" || c === "balanced" || c === "mid") return 1;
  if (c === "deliberative" || c === "slow" || c === "high") return 2;
  return 1;
}

function priceRank(tier?: string, free?: boolean): number {
  if (free || (tier ?? "").toLowerCase() === "free") return 0;
  const t = (tier ?? "").toLowerCase();
  if (t === "low") return 1;
  if (t === "mid" || t === "medium") return 2;
  if (t === "high") return 3;
  return 2;
}

/**
 * 按策略重排候选（不含 intent rules / stickiness）。
 * rotateIndex / usageCounts 由调用方维护。
 * inherit：跟随 costBias（cheap≈free_first；balanced=优先级再价格；ignore=保持序）。
 */
export function orderCandidatesByStrategy(
  routes: string[],
  policy: Pick<RouteGroupRuntimePolicy, "strategy" | "weights" | "metaByRoute" | "costBias">,
  state: { rotateIndex?: number; usageCounts?: Record<string, number> } = {},
): string[] {
  const list = [...routes];
  if (list.length <= 1) return list;
  const strategy = policy.strategy;
  const meta = policy.metaByRoute;

  if (strategy === "inherit") {
    const bias: DesignCostBias = isDesignCostBias(policy.costBias) ? policy.costBias : "balanced";
    if (bias === "ignore") return list;
    if (bias === "cheap") {
      return [...list].sort((a, b) => {
        const ma = meta[a] ?? meta[a.toLowerCase()];
        const mb = meta[b] ?? meta[b.toLowerCase()];
        const pr = priceRank(ma?.priceTier, ma?.free) - priceRank(mb?.priceTier, mb?.free);
        if (pr !== 0) return pr;
        return list.indexOf(a) - list.indexOf(b);
      });
    }
    // balanced：usagePriority 优先，价格次之，再回落原序
    return [...list].sort((a, b) => {
      const ma = meta[a] ?? meta[a.toLowerCase()];
      const mb = meta[b] ?? meta[b.toLowerCase()];
      const ua = ma?.usagePriority ?? 3;
      const ub = mb?.usagePriority ?? 3;
      if (ub !== ua) return ub - ua;
      const pr = priceRank(ma?.priceTier, ma?.free) - priceRank(mb?.priceTier, mb?.free);
      if (pr !== 0) return pr;
      return list.indexOf(a) - list.indexOf(b);
    });
  }

  if (strategy === "rotate") {
    const idx = ((state.rotateIndex ?? 0) % list.length + list.length) % list.length;
    return [...list.slice(idx), ...list.slice(0, idx)];
  }

  if (strategy === "least_used") {
    const counts = state.usageCounts ?? {};
    return [...list].sort((a, b) => (counts[a] ?? counts[a.toLowerCase()] ?? 0) - (counts[b] ?? counts[b.toLowerCase()] ?? 0));
  }

  if (strategy === "free_first") {
    return [...list].sort((a, b) => {
      const ma = meta[a] ?? meta[a.toLowerCase()];
      const mb = meta[b] ?? meta[b.toLowerCase()];
      return priceRank(ma?.priceTier, ma?.free) - priceRank(mb?.priceTier, mb?.free);
    });
  }

  if (strategy === "speed_first") {
    return [...list].sort((a, b) => {
      const ma = meta[a] ?? meta[a.toLowerCase()];
      const mb = meta[b] ?? meta[b.toLowerCase()];
      return clsRank(ma?.cls) - clsRank(mb?.cls);
    });
  }

  if (strategy === "value_first") {
    return [...list].sort((a, b) => {
      const ma = meta[a] ?? meta[a.toLowerCase()];
      const mb = meta[b] ?? meta[b.toLowerCase()];
      const pa = priceRank(ma?.priceTier, ma?.free);
      const pb = priceRank(mb?.priceTier, mb?.free);
      if (pa !== pb) return pa - pb;
      const ua = ma?.usagePriority ?? 3;
      const ub = mb?.usagePriority ?? 3;
      return ub - ua;
    });
  }

  if (strategy === "weight") {
    const w = policy.weights ?? {};
    return [...list].sort((a, b) => {
      const wa = w[a] ?? w[a.toLowerCase()] ?? 1;
      const wb = w[b] ?? w[b.toLowerCase()] ?? 1;
      return wb - wa;
    });
  }

  // order | smart（smart 的意图分流在 applyIntentRules）
  return list;
}

/** 组内意图规则：命中则把 target 提到队首。 */
export function applyIntentRules(
  routes: string[],
  rules: RouteGroupRule[] | undefined,
  intent: RouteGroupIntentCondition | undefined,
): string[] {
  if (!intent || !rules?.length) return routes;
  const rule = rules.find((r) => r.when === intent);
  if (!rule) return routes;
  const target = rule.target.toLowerCase();
  const hit = routes.find((r) => r.toLowerCase() === target);
  if (!hit) return routes;
  return [hit, ...routes.filter((r) => r.toLowerCase() !== target)];
}

/** 会话粘性。auto≈conversation；strict 仅保留粘性候选（若仍在列表）。 */
export function applySessionStickiness(
  routes: string[],
  stickyRoute: string | undefined,
  mode: SessionStickiness,
): string[] {
  if (!stickyRoute || mode === "off") return routes;
  const effective: SessionStickiness = mode === "auto" ? "conversation" : mode;
  const key = stickyRoute.toLowerCase();
  const hit = routes.find((r) => r.toLowerCase() === key);
  if (!hit) return routes;
  if (effective === "strict") return [hit];
  return [hit, ...routes.filter((r) => r.toLowerCase() !== key)];
}

/** 启发式：从文本推断组内意图条件（无分类器时）。 */
export function inferGroupIntentFromText(text: string): RouteGroupIntentCondition | undefined {
  const t = text.toLowerCase();
  if (/压缩上下文|context.?compress|summarize.?context|压缩对话/.test(t)) return "intent:compress";
  if (/设计|架构|调试|debug|规划|plan|refactor|难题|复杂/.test(t)) return "intent:hard";
  if (/快问|小改|lookup|查一下|简单|hello|你好|thanks|谢谢/.test(t)) return "intent:easy";
  return undefined;
}

/** 将全局意图档案 id 映射为组内条件。 */
export function mapIntentProfileToGroupCondition(
  activeIntentId: string | undefined,
): RouteGroupIntentCondition | undefined {
  const id = activeIntentId?.trim().toLowerCase();
  if (!id) return undefined;
  if (id === "compress") return "intent:compress";
  if (id === "review") return "intent:hard";
  if (id === "chat") return "intent:easy";
  return undefined;
}

/**
 * 解析组内意图：显式 > 档案 id 映射 >（有规则或 smart 时）文本启发式。
 */
export function resolveGroupIntentCondition(args: {
  explicit?: RouteGroupIntentCondition;
  activeIntentId?: string;
  promptText?: string;
  strategy?: RouteGroupStrategy;
  hasRules?: boolean;
}): RouteGroupIntentCondition | undefined {
  if (args.explicit) return args.explicit;
  const fromProfile = mapIntentProfileToGroupCondition(args.activeIntentId);
  if (fromProfile) return fromProfile;
  if (args.hasRules || args.strategy === "smart") {
    return inferGroupIntentFromText(args.promptText ?? "");
  }
  return undefined;
}

// —— 进程内轻量状态（不落盘） ——

const rateLimitOrders = new Map<string, string[]>();
const stickyRoutes = new Map<string, string>();
const usageCounts = new Map<string, Map<string, number>>();
const rotateIndexes = new Map<string, number>();
const turnSticky = new Map<string, string>();

export function resetRouteGroupRuntimeState(): void {
  rateLimitOrders.clear();
  stickyRoutes.clear();
  usageCounts.clear();
  rotateIndexes.clear();
  turnSticky.clear();
}

export function getRateLimitOrder(groupId: string, fallback: string[]): string[] {
  const cached = rateLimitOrders.get(groupId);
  if (!cached?.length) return [...fallback];
  // 保留仍存在的顺序，追加新候选
  const set = new Set(fallback.map((r) => r.toLowerCase()));
  const kept = cached.filter((r) => set.has(r.toLowerCase()));
  for (const r of fallback) {
    if (!kept.some((k) => k.toLowerCase() === r.toLowerCase())) kept.push(r);
  }
  return kept;
}

export function noteRateLimitMoveToEnd(groupId: string, order: string[], failedRoute: string): string[] {
  const next = moveRouteToEnd(order, failedRoute);
  rateLimitOrders.set(groupId, next);
  return next;
}

export function stickyKey(groupId: string, sessionId: string | undefined, mode: SessionStickiness): string | undefined {
  if (mode === "off") return undefined;
  const effective: SessionStickiness = mode === "auto" ? "conversation" : mode;
  if (effective === "turn") return `turn:${groupId}:${sessionId ?? "anon"}`;
  // conversation | strict
  return `conv:${groupId}:${sessionId ?? "anon"}`;
}

export function getStickyRoute(key: string | undefined): string | undefined {
  if (!key) return undefined;
  if (key.startsWith("turn:")) return turnSticky.get(key) ?? stickyRoutes.get(key);
  return stickyRoutes.get(key);
}

export function setStickyRoute(key: string | undefined, route: string, mode: SessionStickiness): void {
  if (!key || mode === "off") return;
  const effective: SessionStickiness = mode === "auto" ? "conversation" : mode;
  if (effective === "turn") {
    turnSticky.set(key, route);
    return;
  }
  stickyRoutes.set(key, route);
}

export function bumpUsage(groupId: string, route: string): void {
  let m = usageCounts.get(groupId);
  if (!m) {
    m = new Map();
    usageCounts.set(groupId, m);
  }
  m.set(route, (m.get(route) ?? 0) + 1);
}

export function getUsageCounts(groupId: string): Record<string, number> {
  const m = usageCounts.get(groupId);
  if (!m) return {};
  return Object.fromEntries(m.entries());
}

export function nextRotateIndex(groupId: string, len: number): number {
  const cur = rotateIndexes.get(groupId) ?? 0;
  const next = len > 0 ? (cur + 1) % len : 0;
  rotateIndexes.set(groupId, next);
  return cur;
}

/**
 * 组装一次请求的候选顺序。
 * 优先级：限流队列 → 上下文 → 策略排序 → 粘性 → 意图规则（规则最后提权，压过策略/粘性）。
 */
export function planCandidateOrder(args: {
  baseRoutes: string[];
  policy: RouteGroupRuntimePolicy;
  promptText: string;
  sessionId?: string;
  intent?: RouteGroupIntentCondition;
  activeIntentId?: string;
}): string[] {
  const { policy } = args;
  let routes = getRateLimitOrder(policy.groupId, args.baseRoutes);

  const estimated = estimatePromptTokens(args.promptText);
  routes = applyContextPolicy(
    routes,
    policy.metaByRoute,
    policy.contextPolicy ?? "preserve",
    estimated,
    policy.customContextTokens,
  );

  const rotateIndex =
    policy.strategy === "rotate" ? nextRotateIndex(policy.groupId, routes.length) : undefined;
  routes = orderCandidatesByStrategy(routes, policy, {
    rotateIndex,
    usageCounts: getUsageCounts(policy.groupId),
  });

  const sKey = stickyKey(policy.groupId, args.sessionId, policy.sessionStickiness);
  routes = applySessionStickiness(routes, getStickyRoute(sKey), policy.sessionStickiness);

  const intent = resolveGroupIntentCondition({
    explicit: args.intent,
    activeIntentId: args.activeIntentId,
    promptText: args.promptText,
    strategy: policy.strategy,
    hasRules: !!policy.rules?.length,
  });
  routes = applyIntentRules(routes, policy.rules, intent);

  return routes;
}
