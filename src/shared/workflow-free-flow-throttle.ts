/**
 * 自由流节流模式（对话层）：启发式识别工作计划 / 阶段成果，
 * 供 turn.completed 后弹窗征得同意，并可走 review 路由 Host LLM 一次性审核。
 */

export type FreeFlowThrottleKind = "plan" | "stage";

export interface FreeFlowThrottleSettings {
  /** 缺省 false：不打断自由流 */
  enabled: boolean;
  /** true（默认）先问是否审核；false 命中后直接跑审核再批准/驳回 */
  askBeforeReview: boolean;
  /** 同一会话至少间隔 N 个 user turn 才再弹；缺省 1 */
  cooldownTurns: number;
}

export interface FreeFlowThrottleHit {
  matched: true;
  kind: FreeFlowThrottleKind;
  /** 截断后的助手正文，供弹窗与审核 */
  excerpt: string;
  /** 稳定指纹（session 去重 / cooldown） */
  fingerprint: string;
}

export interface FreeFlowThrottleMiss {
  matched: false;
}

export type FreeFlowThrottleResult = FreeFlowThrottleHit | FreeFlowThrottleMiss;

export const DEFAULT_FREE_FLOW_THROTTLE: FreeFlowThrottleSettings = {
  enabled: false,
  askBeforeReview: true,
  cooldownTurns: 1,
};

export const FREE_FLOW_THROTTLE_EXCERPT_MAX = 4000;
export const FREE_FLOW_THROTTLE_MIN_CHARS = 40;

const PLAN_RE =
  /(?:工作计划|实施计划|执行计划|开发计划|下一步计划|行动计划|任务拆解|里程碑计划|\bwork\s*plan\b|\bimplementation\s*plan\b|\baction\s*plan\b|\bnext\s*steps?\b|\broadmap\b)/i;

const STAGE_RE =
  /(?:阶段成果|阶段完成|本阶段|阶段小结|验收|请确认|请审核|请批准|里程碑达成|交付确认|\bstage\s*(?:done|complete|result|summary)\b|\bmilestone\b|\bplease\s*confirm\b|\bready\s*for\s*review\b|\bacceptance\b)/i;

/** 归一化设置；非法输入回落默认。 */
export function normalizeFreeFlowThrottleSettings(
  raw: unknown,
): FreeFlowThrottleSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_FREE_FLOW_THROTTLE };
  }
  const r = raw as Record<string, unknown>;
  const cooldownRaw = r.cooldownTurns;
  let cooldownTurns = DEFAULT_FREE_FLOW_THROTTLE.cooldownTurns;
  if (typeof cooldownRaw === "number" && Number.isFinite(cooldownRaw)) {
    cooldownTurns = Math.max(0, Math.min(20, Math.round(cooldownRaw)));
  }
  return {
    enabled: r.enabled === true,
    askBeforeReview: r.askBeforeReview !== false,
    cooldownTurns,
  };
}

/** settings patch 用：仅写出合法字段；全非法则 undefined。 */
export function sanitizeFreeFlowThrottlePatch(
  raw: unknown,
): FreeFlowThrottleSettings | undefined {
  if (raw === null) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const hasAny =
    Object.prototype.hasOwnProperty.call(r, "enabled") ||
    Object.prototype.hasOwnProperty.call(r, "askBeforeReview") ||
    Object.prototype.hasOwnProperty.call(r, "cooldownTurns");
  if (!hasAny) return undefined;
  return normalizeFreeFlowThrottleSettings(raw);
}

function fingerprintOf(kind: FreeFlowThrottleKind, excerpt: string): string {
  const body = `${kind}:${excerpt}`;
  let hash = 0;
  for (let i = 0; i < body.length; i++) hash = (hash * 33 + body.charCodeAt(i)) >>> 0;
  return `fft-${hash.toString(36)}`;
}

export function truncateThrottleExcerpt(
  text: string,
  max = FREE_FLOW_THROTTLE_EXCERPT_MAX,
): string {
  const t = String(text ?? "").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * 扫描助手正文：工作计划优先于阶段成果；过短 / YAML 工作流文档不命中。
 */
export function detectFreeFlowThrottleIntent(text: string): FreeFlowThrottleResult {
  const raw = String(text ?? "").trim();
  if (raw.length < FREE_FLOW_THROTTLE_MIN_CHARS) return { matched: false };
  if (raw.includes("apiVersion: workflow-wise/v1")) return { matched: false };

  let kind: FreeFlowThrottleKind | null = null;
  if (PLAN_RE.test(raw)) kind = "plan";
  else if (STAGE_RE.test(raw)) kind = "stage";
  if (!kind) return { matched: false };

  const excerpt = truncateThrottleExcerpt(raw);
  return {
    matched: true,
    kind,
    excerpt,
    fingerprint: fingerprintOf(kind, excerpt),
  };
}

/** Host LLM 审核用固定 system；限制输出长度。 */
export const FREE_FLOW_THROTTLE_REVIEW_SYSTEM = `You are a concise workflow reviewer for a coding agent free-flow session.
Review the user's plan or stage outcome. Reply in the same language as the excerpt.
Cover: (1) executability, (2) risks/gaps, (3) approve or revise recommendation.
Keep under 400 Chinese characters or 250 English words. No tools. No YAML.`;

export function buildFreeFlowThrottleReviewUserPrompt(
  kind: FreeFlowThrottleKind,
  excerpt: string,
): string {
  const label = kind === "plan" ? "work plan" : "stage outcome";
  return `Kind: ${label}\n\n---\n${truncateThrottleExcerpt(excerpt)}\n---\nReview now.`;
}

/**
 * 从 routeBindings 解析 review 路由；依次回落 analysis → coding → 任意首条。
 */
export function resolveFreeFlowThrottleReviewRoute(
  routeBindings: ReadonlyArray<{ role: string; models: string[] }> | undefined,
  preferredRole = "review",
): string | undefined {
  const list = routeBindings ?? [];
  const roles = [preferredRole, "analysis", "coding"];
  for (const role of roles) {
    const want = role.toLowerCase();
    const hit = list.find((b) => b.role.trim().toLowerCase() === want && b.models[0]?.includes("/"));
    if (hit?.models[0]) return hit.models[0].trim();
  }
  for (const b of list) {
    const m = b.models[0]?.trim();
    if (m?.includes("/")) return m;
  }
  return undefined;
}

/** cooldown：距上次弹窗的 user turn 数是否已满足间隔。 */
export function freeFlowThrottleCooldownReady(args: {
  cooldownTurns: number;
  lastPromptUserTurn: number | undefined;
  currentUserTurn: number;
}): boolean {
  const n = Math.max(0, Math.round(args.cooldownTurns));
  if (args.lastPromptUserTurn == null) return true;
  return args.currentUserTurn - args.lastPromptUserTurn >= n;
}
