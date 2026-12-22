/**
 * Magpie 风格意图/难度分流：意图档案 → domain×difficulty×role → routeBindings 模型。
 * 手动选档、关键词启发式，或可选 OpenAI 兼容 JEV 小模型做难度分类。
 */

import type { DifficultyTier, WorkflowRouteBinding } from "./workflow-settings";
import { routeBindingKey } from "./workflow-settings";

export interface IntentRouteProfile {
  /** 小写 slug，如 chat / coding / review */
  id: string;
  label?: string;
  domain: string;
  difficulty: string;
  role: string;
  /** 大小写不敏感子串；autoDetect 时用于打分 */
  keywords?: string[];
  /** 缺省 true */
  enabled?: boolean;
}

/** OpenAI 兼容 JEV 难度分类器（含本地部署）。 */
export interface IntentJevClassifier {
  enabled: boolean;
  /** `providerId/modelId`，须 openai-compatible */
  model: string;
  /** 分类失败时回落关键词；缺省 true */
  fallbackKeywords?: boolean;
}

export interface IntentRouteSettings {
  /** 当前默认意图（Composer / VAS）；空=不强制改模型 */
  activeIntentId?: string;
  /** 发送前按关键词猜测意图（手动点选优先） */
  autoDetect?: boolean;
  profiles: IntentRouteProfile[];
  /** JEV 难度分类（OpenAI 兼容端点） */
  classifier?: IntentJevClassifier;
}

const ID_RE = /^[a-z][a-z0-9_-]{0,39}$/;

/** 内置五档：闲聊 / 编码 / 审阅 / 调研 / 压缩上下文（服务路由组 intent:compress）。 */
export function defaultIntentRouteProfiles(): IntentRouteProfile[] {
  return [
    {
      id: "chat",
      label: "闲聊",
      domain: "general",
      difficulty: "easy",
      role: "general",
      keywords: ["你好", "谢谢", "thanks", "闲聊", "hello", "hi"],
    },
    {
      id: "coding",
      label: "编码",
      domain: "general",
      difficulty: "standard",
      role: "coding",
      keywords: ["实现", "修复", "bug", "code", "函数", "编译", "refactor"],
    },
    {
      id: "review",
      label: "审阅",
      domain: "general",
      difficulty: "hard",
      role: "review",
      keywords: ["review", "审查", "PR", "code review", "审计"],
    },
    {
      id: "research",
      label: "调研",
      domain: "general",
      difficulty: "standard",
      role: "analysis",
      keywords: ["调研", "分析", "为什么", "原理", "compare", "调研一下"],
    },
    {
      id: "compress",
      label: "压缩上下文",
      domain: "general",
      difficulty: "easy",
      role: "general",
      keywords: ["压缩上下文", "上下文压缩", "summarize context", "压缩对话", "context compress"],
    },
  ];
}

export function defaultIntentRouteSettings(): IntentRouteSettings {
  return { profiles: defaultIntentRouteProfiles() };
}

export function sanitizeIntentRouteProfile(v: unknown): IntentRouteProfile | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase().slice(0, 40) : "";
  if (!ID_RE.test(id)) return null;
  const domain =
    typeof raw.domain === "string" && raw.domain.trim()
      ? raw.domain.trim().toLowerCase().slice(0, 64)
      : "general";
  const difficulty =
    typeof raw.difficulty === "string" && raw.difficulty.trim()
      ? raw.difficulty.trim().toLowerCase().slice(0, 40)
      : "standard";
  const role =
    typeof raw.role === "string" && raw.role.trim()
      ? raw.role.trim().toLowerCase().slice(0, 64)
      : "coding";
  const out: IntentRouteProfile = { id, domain, difficulty, role };
  if (typeof raw.label === "string" && raw.label.trim()) {
    out.label = raw.label.trim().slice(0, 40);
  }
  if (raw.enabled === false) out.enabled = false;
  if (Array.isArray(raw.keywords)) {
    const seen = new Set<string>();
    const keywords: string[] = [];
    for (const k of raw.keywords) {
      if (typeof k !== "string") continue;
      const w = k.trim().slice(0, 40);
      if (!w || seen.has(w.toLowerCase())) continue;
      seen.add(w.toLowerCase());
      keywords.push(w);
      if (keywords.length >= 24) break;
    }
    if (keywords.length) out.keywords = keywords;
  }
  return out;
}

export function sanitizeIntentJevClassifier(v: unknown): IntentJevClassifier | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const model =
    typeof raw.model === "string" && raw.model.includes("/")
      ? raw.model.trim().slice(0, 200)
      : "";
  const enabled = raw.enabled === true;
  if (!enabled && !model) return undefined;
  const out: IntentJevClassifier = {
    enabled,
    model: model || "",
  };
  if (raw.fallbackKeywords === false) out.fallbackKeywords = false;
  return out;
}

export function sanitizeIntentRouteSettings(v: unknown): IntentRouteSettings {
  const fallback = defaultIntentRouteSettings();
  if (typeof v !== "object" || v === null || Array.isArray(v)) return fallback;
  const raw = v as Record<string, unknown>;
  const profiles: IntentRouteProfile[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw.profiles) ? raw.profiles : []) {
    const p = sanitizeIntentRouteProfile(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    profiles.push(p);
    if (profiles.length >= 24) break;
  }
  const out: IntentRouteSettings = {
    profiles: profiles.length > 0 ? profiles : fallback.profiles,
  };
  if (typeof raw.activeIntentId === "string" && raw.activeIntentId.trim()) {
    const id = raw.activeIntentId.trim().toLowerCase().slice(0, 40);
    if (out.profiles.some((p) => p.id === id && p.enabled !== false)) {
      out.activeIntentId = id;
    }
  }
  if (raw.autoDetect === true) out.autoDetect = true;
  const classifier = sanitizeIntentJevClassifier(raw.classifier);
  if (classifier) out.classifier = classifier;
  return out;
}

export function findIntentProfile(
  settings: IntentRouteSettings | undefined,
  id: string | undefined,
): IntentRouteProfile | undefined {
  if (!id?.trim()) return undefined;
  const want = id.trim().toLowerCase();
  return (settings?.profiles ?? []).find((p) => p.id === want && p.enabled !== false);
}

/** 在 routeBindings 中解析意图对应的首个 provider/model。 */
export function resolveIntentModel(
  profile: IntentRouteProfile,
  routeBindings: readonly WorkflowRouteBinding[] | undefined,
): string | undefined {
  const key = routeBindingKey(profile.domain, profile.difficulty, profile.role);
  const exact = (routeBindings ?? []).find(
    (b) => routeBindingKey(b.domain, b.difficulty, b.role) === key,
  );
  if (exact?.models[0]?.trim()) return exact.models[0].trim();
  // 回落：同 role + difficulty（忽略 domain）
  const byRoleTier = (routeBindings ?? []).find(
    (b) =>
      b.role.trim().toLowerCase() === profile.role &&
      (b.difficulty.trim().toLowerCase() || "standard") ===
        (profile.difficulty || "standard"),
  );
  if (byRoleTier?.models[0]?.trim()) return byRoleTier.models[0].trim();
  // 再回落：裸 role
  const byRole = (routeBindings ?? []).find(
    (b) => b.role.trim().toLowerCase() === profile.role,
  );
  return byRole?.models[0]?.trim() || undefined;
}

/** 意图档案能否从当前 routeBindings 解析出模型。 */
export function intentHasBoundModel(
  profile: IntentRouteProfile,
  routeBindings: readonly WorkflowRouteBinding[] | undefined,
): boolean {
  return Boolean(resolveIntentModel(profile, routeBindings));
}

export function profileDifficultyTier(profile: IntentRouteProfile): DifficultyTier {
  return profile.difficulty === "easy" || profile.difficulty === "hard"
    ? profile.difficulty
    : "standard";
}

/**
 * 关键词启发式：返回得分最高的意图 id；无命中则 undefined。
 * 同档得分取先出现的 profile（稳定）。
 */
export function detectIntentFromText(
  text: string,
  profiles: readonly IntentRouteProfile[],
): string | undefined {
  const hay = text.toLowerCase();
  if (!hay.trim()) return undefined;
  let bestId: string | undefined;
  let bestScore = 0;
  for (const p of profiles) {
    if (p.enabled === false) continue;
    let score = 0;
    for (const kw of p.keywords ?? []) {
      if (kw && hay.includes(kw.toLowerCase())) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = p.id;
    }
  }
  return bestScore > 0 ? bestId : undefined;
}
