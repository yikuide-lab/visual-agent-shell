/**
 * 路由建议——纯函数，**只建议不自动**。
 *
 * 定位（刻意为之）：6 内核 × 10 provider 模板 = 60 个组合，模型分化后手工选不可行；
 * 但「没有数据就自动换模型」是在赌用户信任。所以本模块只产出建议 + 理由，
 * 由用户确认后写回 capabilityBindings，复用现有链路。
 *
 * 打分维度（按重要性）：
 * 1. 类别匹配 —— 任务要哪一类模型，就该给哪一类（错配的代价最大）；
 *    difficulty→classHints 解析期望类别，缺档时按难度序回落；
 * 2. 套餐意愿 —— usageIntent.preferFor / avoidFor / preferTiers 加权（L0 离线）；
 * 3. 套餐/模型优先级 —— usagePriority 1–5（越大越优先；缺省中性 0）；
 * 4. 套餐健康 —— 复用时间大师的额度/临期口径，避免把任务派给快打爆的套餐；
 * 5. 价格档 —— 同类里优先便宜档；深度档尤其不能顺手默认选最贵的；
 * 6. 稳定性 —— 同分时偏向 balanced（balanced 是风险调整后的默认选择）。
 */
import type { LatencyClass, ProviderEntry } from "./providers";
import { hasDeliberativeModel, resolveModelClass } from "./providers";
import { assessProvider, type RankedProvider } from "./time-master-route";
import type { UsageLedgerEntry } from "./ipc";
import type { DesignCostBias } from "./model-pricing";
import type { DifficultyTier } from "./workflow-settings";

export interface RouteCandidate {
  providerId: string;
  modelId: string;
  cls: LatencyClass;
  priceTier: string;
  /** 该模型所属套餐的健康得分（时间大师口径，越高越该用） */
  planScore: number;
  /** 套餐 usagePriority（1–5）；缺省 0=中性 */
  planPriority: number;
  /** 模型 usagePriority（1–5）；缺省 0=中性 */
  modelPriority: number;
  usable: boolean;
}

/**
 * 理由片段参数：字符串原样输出；`{ label }` 表示该参数自身是待本地化的中文源文案
 * （如类别名「均衡」），渲染时需再过一次 t()。
 */
export type ReasonParam = string | { label: string };

/** 可本地化理由片段：`template` 为简体中文 i18n 键（可含 `{0}`/`{1}` 占位）。 */
export interface ReasonPart {
  template: string;
  params?: readonly ReasonParam[];
}

/** 理由片段分隔符（本身也是 i18n 键：不同语言标点不同）。 */
export const REASON_SEPARATOR = "；";

/**
 * 渲染理由片段。
 *
 * 模板与 `{label}` 参数都过 t()，普通字符串参数原样 —— 传恒等函数即可得到未翻译的
 * 中文原文（RouteSuggestion.reason 的兼容口径）。
 */
export function renderReasonParts(
  parts: readonly ReasonPart[],
  t: (source: string) => string,
): string {
  return parts
    .map((part) => {
      const params = part.params ?? [];
      return t(part.template).replace(/\{(\d)\}/g, (_m, idx: string) => {
        const param = params[Number(idx)];
        if (param === undefined) return "";
        return typeof param === "string" ? param : t(param.label);
      });
    })
    .join(t(REASON_SEPARATOR));
}

export interface RouteSuggestion {
  /** providerId/modelId */
  model: string;
  cls: LatencyClass;
  /** 人类可读理由，UI 必须展示（建议若不可解释就等于没建议） */
  reason: string;
  /** 同 `reason` 的结构化（可本地化）形态；UI 优先用它 + renderReasonParts */
  reasonParts: ReasonPart[];
  /** 相对当前绑定是否发生变化 */
  changed: boolean;
  current?: string;
  /** 候选总数（供 UI 说明「从 N 个里选的」） */
  candidates: number;
}

/** 未翻译渲染（中文原文）：供 `reason` 兼容字段与日志使用。 */
export function rawReason(parts: readonly ReasonPart[]): string {
  return renderReasonParts(parts, (s) => s);
}

const CLASS_RANK: Record<LatencyClass, number> = { realtime: 0, balanced: 1, deliberative: 2 };
const PRICE_RANK: Record<string, number> = { free: 0, low: 1, mid: 2, high: 3 };

/** 难度缺档时的回落序（先本档，再 standard，再邻档）。 */
const TIER_FALLBACK: Record<DifficultyTier, readonly DifficultyTier[]> = {
  easy: ["easy", "standard", "hard"],
  standard: ["standard", "easy", "hard"],
  hard: ["hard", "standard", "easy"],
};

const TIER_LABEL: Record<DifficultyTier, string> = {
  easy: "easy",
  standard: "standard",
  hard: "hard",
};

const CLS_LABEL: Record<LatencyClass, string> = {
  realtime: "实时响应",
  balanced: "均衡",
  deliberative: "深度思考",
};

/**
 * 枚举本机可用的路由候选。
 * 只收 enabled 且有模型的条目；无模型条目的套餐不进候选（绑了也跑不了）。
 */
export function routeCandidates(
  providers: Record<string, ProviderEntry>,
  ledger: readonly UsageLedgerEntry[],
  now: Date,
): RouteCandidate[] {
  const out: RouteCandidate[] = [];
  for (const entry of Object.values(providers ?? {})) {
    if (!entry.enabled) continue;
    const models = Object.keys(entry.models ?? {}).filter(
      (id) => entry.models?.[id]?.enabled !== false,
    );
    if (models.length === 0) continue;
    const ranked: RankedProvider = assessProvider(entry, ledger, now);
    const planPriority =
      typeof entry.plan?.usagePriority === "number" &&
      entry.plan.usagePriority >= 1 &&
      entry.plan.usagePriority <= 5
        ? entry.plan.usagePriority
        : 0;
    for (const modelId of models) {
      const info = entry.models?.[modelId];
      const { cls, priceTier } = resolveModelClass(modelId, info);
      const modelPriority =
        typeof info?.usagePriority === "number" &&
        info.usagePriority >= 1 &&
        info.usagePriority <= 5
          ? info.usagePriority
          : 0;
      out.push({
        providerId: entry.id,
        modelId,
        cls,
        priceTier,
        planScore: ranked.score,
        planPriority,
        modelPriority,
        usable: ranked.usable,
      });
    }
  }
  return out;
}

/** usageIntent 标签是否命中能力 id 或领域 slug。 */
export function intentTagMatches(
  tags: readonly string[] | undefined,
  capability: string,
  domainId?: string,
): boolean {
  if (!tags?.length) return false;
  const cap = capability.trim().toLowerCase();
  const dom = domainId?.trim().toLowerCase();
  for (const raw of tags) {
    const tag = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!tag) continue;
    if (tag === cap) return true;
    if (dom && tag === dom) return true;
    // 领域 slug：software-dev 命中 software-dev.coding
    if (cap === tag || cap.startsWith(`${tag}.`)) return true;
  }
  return false;
}

/**
 * 从 difficulty→classHints 解析期望类别；缺本档时按 TIER_FALLBACK 回落。
 */
export function resolveClassHint(
  hints: Partial<Record<DifficultyTier, LatencyClass>> | undefined,
  difficulty: DifficultyTier,
): { cls?: LatencyClass; usedTier?: DifficultyTier; fellBack: boolean } {
  if (!hints) return { fellBack: false };
  for (const tier of TIER_FALLBACK[difficulty]) {
    const cls = hints[tier];
    if (cls) {
      return { cls, usedTier: tier, fellBack: tier !== difficulty };
    }
  }
  return { fellBack: false };
}

/** 套餐意愿加权分与可解释片段（越高越该用）。 */
export function usageIntentWeight(input: {
  entry: ProviderEntry;
  capability: string;
  difficulty?: DifficultyTier;
  domainId?: string;
}): { score: number; reasonParts: ReasonPart[] } {
  const ui = input.entry.plan?.usageIntent;
  if (!ui) return { score: 0, reasonParts: [] };
  let score = 0;
  const reasonParts: ReasonPart[] = [];
  if (intentTagMatches(ui.preferFor, input.capability, input.domainId)) {
    score += 2;
    reasonParts.push({ template: "套餐意愿：优先匹配" });
  }
  if (intentTagMatches(ui.avoidFor, input.capability, input.domainId)) {
    score -= 2;
    reasonParts.push({ template: "套餐意愿：规避该能力/领域" });
  }
  if (input.difficulty && ui.preferTiers?.includes(input.difficulty)) {
    score += 1;
    reasonParts.push({
      template: "套餐意愿：倾向 {0} 档",
      params: [TIER_LABEL[input.difficulty]],
    });
  }
  return { score, reasonParts };
}

type ScoredCandidate = RouteCandidate & {
  intentScore: number;
  intentReasonParts: ReasonPart[];
};

function compareByCostBias(
  a: ScoredCandidate,
  b: ScoredCandidate,
  costBias: DesignCostBias,
): number {
  const priceCmp = (PRICE_RANK[a.priceTier] ?? 2) - (PRICE_RANK[b.priceTier] ?? 2);
  const intentCmp = b.intentScore - a.intentScore;
  const planP = b.planPriority - a.planPriority;
  const modelP = b.modelPriority - a.modelPriority;
  const planS = b.planScore - a.planScore;
  const nameCmp = a.modelId.localeCompare(b.modelId);
  if (costBias === "cheap") {
    // 便宜优先：同意图下价格档更重要
    return intentCmp || priceCmp || planP || modelP || planS || nameCmp;
  }
  if (costBias === "ignore") {
    return intentCmp || planP || modelP || planS || nameCmp;
  }
  // balanced：与历史一致，价格作末级 tie-break
  return intentCmp || planP || modelP || planS || priceCmp || nameCmp;
}

/** 只在指定类别里挑；返回 undefined 表示该类别本机没有可用模型。 */
function bestOfClass(
  cands: ScoredCandidate[],
  cls: LatencyClass,
  costBias: DesignCostBias = "balanced",
): ScoredCandidate | undefined {
  return cands
    .filter((c) => c.cls === cls && c.usable)
    .sort((a, b) => compareByCostBias(a, b, costBias))[0];
}

function scoreCandidates(
  cands: RouteCandidate[],
  providers: Record<string, ProviderEntry>,
  capability: string,
  difficulty: DifficultyTier | undefined,
  domainId: string | undefined,
): ScoredCandidate[] {
  return cands.map((c) => {
    const entry = providers[c.providerId];
    const { score, reasonParts } = entry
      ? usageIntentWeight({ entry, capability, difficulty, domainId })
      : { score: 0, reasonParts: [] };
    return { ...c, intentScore: score, intentReasonParts: reasonParts };
  });
}

/**
 * 给一个概念能力推荐物理模型。
 *
 * @param preferredClass 任务期望的模型类别；不给则按 balanced → realtime → deliberative 依次回落
 * @param difficultyClassHints 领域 capability.classHints（difficulty→类别）；与 preferredClass 并存时本字段优先
 * @param difficulty 难度档（解析 classHints / preferTiers；缺省 standard）
 * @param currentModel 该能力当前绑定的模型（用于判断 changed）
 */
export function suggestRoute(input: {
  providers: Record<string, ProviderEntry>;
  ledger: readonly UsageLedgerEntry[];
  now: Date;
  capability: string;
  preferredClass?: LatencyClass;
  /** 难度 → 类别提示（DomainCapability.classHints） */
  difficultyClassHints?: Partial<Record<DifficultyTier, LatencyClass>>;
  /** 难度档；缺省 standard（仅当提供 difficultyClassHints 或参与 preferTiers 时有意义） */
  difficulty?: DifficultyTier;
  /** 领域 slug，供 usageIntent 匹配 */
  domainId?: string;
  currentModel?: string;
  /** 成本偏向：影响同类候选排序；缺省 balanced */
  costBias?: DesignCostBias;
}): RouteSuggestion | null {
  const cands = routeCandidates(input.providers, input.ledger, input.now);
  const usable = cands.filter((c) => c.usable);
  if (usable.length === 0) return null;

  const difficulty: DifficultyTier = input.difficulty ?? "standard";
  const hintResolved = resolveClassHint(input.difficultyClassHints, difficulty);
  const preferredClass = hintResolved.cls ?? input.preferredClass;
  const costBias: DesignCostBias = input.costBias ?? "balanced";

  const scored = scoreCandidates(
    usable,
    input.providers,
    input.capability,
    input.difficulty ?? (input.difficultyClassHints ? difficulty : undefined),
    input.domainId,
  );

  // 期望类别优先；该类别没有可用模型时按类别序回落，并如实说明回落到了什么
  const order: LatencyClass[] = preferredClass
    ? [preferredClass, "balanced", "realtime", "deliberative"]
    : ["balanced", "realtime", "deliberative"];
  let picked: ScoredCandidate | undefined;
  let usedClass: LatencyClass | undefined;
  let classFellBack = false;
  for (const cls of order) {
    picked = bestOfClass(scored, cls, costBias);
    if (picked) {
      usedClass = cls;
      classFellBack = !!preferredClass && cls !== preferredClass;
      break;
    }
  }
  if (!picked || !usedClass) return null;

  const model = `${picked.providerId}/${picked.modelId}`;
  // 理由以结构化片段为准（可本地化）；reason 为未翻译的中文原文（兼容字段/日志）
  const reasonParts: ReasonPart[] = [];

  if (hintResolved.cls && hintResolved.usedTier) {
    if (hintResolved.fellBack) {
      reasonParts.push({
        template: "难度 {0} 无类别提示，回落到 {1}→{2}档",
        params: [
          TIER_LABEL[difficulty],
          TIER_LABEL[hintResolved.usedTier],
          { label: CLS_LABEL[hintResolved.cls] },
        ],
      });
    } else {
      reasonParts.push({
        template: "难度 {0}→{1}档",
        params: [TIER_LABEL[difficulty], { label: CLS_LABEL[hintResolved.cls] }],
      });
    }
    if (classFellBack) {
      reasonParts.push({
        template: "本机没有可用的{0}档模型，回落到{1}档",
        params: [{ label: CLS_LABEL[preferredClass!] }, { label: CLS_LABEL[usedClass] }],
      });
    } else {
      reasonParts.push({ template: "匹配{0}档", params: [{ label: CLS_LABEL[usedClass] }] });
    }
  } else if (preferredClass) {
    reasonParts.push(
      classFellBack
        ? {
            template: "本机没有可用的{0}档模型，回落到{1}档",
            params: [{ label: CLS_LABEL[preferredClass] }, { label: CLS_LABEL[usedClass] }],
          }
        : { template: "匹配{0}档", params: [{ label: CLS_LABEL[preferredClass] }] },
    );
  } else {
    reasonParts.push({
      template: "未指定类别，按默认{0}档",
      params: [{ label: CLS_LABEL[usedClass] }],
    });
  }

  // 可解释：理由串必须含「套餐意愿」或「健康度」之一（§0.3 / §7.5）
  if (picked.intentReasonParts.length > 0) {
    reasonParts.push(...picked.intentReasonParts);
  }
  if (picked.planPriority > 0) {
    reasonParts.push({
      template: "套餐优先级 {0}",
      params: [String(picked.planPriority)],
    });
  }
  if (picked.modelPriority > 0) {
    reasonParts.push({
      template: "模型优先级 {0}",
      params: [String(picked.modelPriority)],
    });
  }
  reasonParts.push({
    template: "{0}模型中健康度最高",
    params: [{ label: CLS_LABEL[picked.cls] }],
  });

  if (costBias === "cheap") {
    reasonParts.push({ template: "成本偏向：优先便宜档" });
  } else if (costBias === "ignore") {
    reasonParts.push({ template: "成本偏向：忽略价格档" });
  } else if (picked.priceTier === "high") {
    reasonParts.push({ template: "价格档偏高，深度任务成本敏感时留意" });
  }
  if (hasDeliberativeModel(input.providers[picked.providerId] ?? { models: {} })) {
    reasonParts.push({ template: "该套餐含深度思考档，成本主要在思考时长" });
  }

  return {
    model,
    cls: picked.cls,
    reason: rawReason(reasonParts),
    reasonParts,
    changed: input.currentModel != null && input.currentModel !== model,
    ...(input.currentModel ? { current: input.currentModel } : {}),
    candidates: usable.length,
  };
}

/** 批量给一组能力出建议（capability → 建议模型）。未命中的能力不进结果。 */
export function suggestRoutes(
  input: Omit<
    Parameters<typeof suggestRoute>[0],
    "capability" | "preferredClass" | "currentModel" | "difficultyClassHints" | "difficulty"
  > & {
    bindings: readonly {
      capability: string;
      model?: string;
      /** 该条绑定的难度；缺省用 input.difficulty 或 standard */
      difficulty?: DifficultyTier;
    }[];
    /** capability → 期望的模型类别（旧路径）；未列出的按默认回落 */
    classHints?: Record<string, LatencyClass>;
    /**
     * capability → difficulty→类别（DomainCapability.classHints）。
     * 与 classHints 并存时本字段优先（按 binding/input.difficulty 解析）。
     */
    capabilityClassHints?: Record<string, Partial<Record<DifficultyTier, LatencyClass>>>;
    /** 默认难度（绑定时未指定则用此值；缺省 standard） */
    difficulty?: DifficultyTier;
  },
): Record<string, RouteSuggestion> {
  const out: Record<string, RouteSuggestion> = {};
  const defaultDifficulty: DifficultyTier = input.difficulty ?? "standard";
  for (const b of input.bindings) {
    const cap = b.capability.trim().toLowerCase();
    if (!cap) continue;
    const difficulty = b.difficulty ?? defaultDifficulty;
    const diffHints = input.capabilityClassHints?.[cap];
    const s = suggestRoute({
      providers: input.providers,
      ledger: input.ledger,
      now: input.now,
      capability: cap,
      difficulty,
      ...(input.domainId ? { domainId: input.domainId } : {}),
      ...(diffHints ? { difficultyClassHints: diffHints } : {}),
      ...(!diffHints && input.classHints?.[cap] ? { preferredClass: input.classHints[cap] } : {}),
      ...(b.model ? { currentModel: b.model } : {}),
      ...(input.costBias ? { costBias: input.costBias } : {}),
    });
    if (s) out[cap] = s;
  }
  return out;
}

/** 供 UI 分组：按「期望类别是否被满足」标注，命中才是好建议。 */
export function routeSatisfaction(
  suggestion: RouteSuggestion,
  preferredClass?: LatencyClass,
): "exact" | "fallback" {
  if (!preferredClass) return "exact";
  return suggestion.cls === preferredClass ? "exact" : "fallback";
}

export { CLASS_RANK, TIER_FALLBACK };
