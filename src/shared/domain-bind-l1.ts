/**
 * 领域绑定向导的 L1 层。
 *
 * L1 = 在 L0 规则候选之上，由 AWF 平台侧 design LLM（`POST /api/ai-assist/generate`，
 * kind=`domain_capability_bind`）重排/补全「capability@difficulty → 模型」并补理由。
 *
 * 本模块只做两件纯事（便于单测）：
 * 1. `buildDomainBindL1Context` 构造上送上下文；
 * 2. `parseDomainBindL1Payload` 解析平台返回。
 *
 * 边界（§7.4）：
 * - **绝不外发凭证**：上下文只含 providerId / 模型 id / 类别 / 价格档 / usageIntent /
 *   usagePriority 文本与数字，逐字段显式挑选构造，不 spread `ProviderEntry`
 *   （其 options.apiKey/baseURL 必须留在本机）。
 * - **平台不可信**：返回的模型必须落在本机可用路由白名单（availableModels）内，否则丢弃；
 *   解析失败一律返回 null，由调用方（proposeDomainBindingsWithOptionalL1）回落 L0。
 * - 不静默覆盖用户已钉死绑定：写回策略仍由 applyDomainBindProposal 的 fillEmpty/overwrite 决定。
 */
import type { DomainCapability, WorkflowDomain } from "./domain-catalog";
import type { ProviderEntry } from "./providers";
import { resolveModelClass } from "./providers";
import { routeCandidates } from "./route-suggest";
import { assessProvider } from "./time-master-route";
import type { UsageLedgerEntry } from "./ipc";
import {
  capabilityBindingKey,
  normalizeCapabilityBindings,
  type DifficultyTier,
  type WorkflowCapabilityBinding,
} from "./workflow-settings";
import type { DomainBindProposal } from "./domain-bind-suggest";

/** 上送上下文（字段与 AWF docs/API.md 的 `domain_capability_bind` 契约一致）。 */
export interface DomainBindL1Context {
  domain: {
    id: string;
    title?: string;
    capabilities: Array<{
      id: string;
      title?: string;
      common: boolean;
      classHints?: Partial<Record<DifficultyTier, string>>;
      tags?: string[];
    }>;
  };
  /** 本机可用路由白名单（providerId/modelId）。平台只允许在此集合内挑 */
  availableModels: string[];
  /** 套餐侧信息（无凭证） */
  plans: Array<{
    providerId: string;
    latencyClass?: string;
    priceTier?: string;
    healthy: boolean;
    planScore: number;
    /** 套餐使用优先级 1–5；缺省省略 */
    usagePriority?: number;
    usageIntent?: {
      note?: string;
      preferFor?: string[];
      avoidFor?: string[];
      preferTiers?: DifficultyTier[];
    };
    /** 该套餐下模型的优先级摘要（无密钥） */
    models?: Array<{ modelId: string; usagePriority?: number }>;
  }>;
  /** L0 规则层候选（含理由），供平台重排而非从零生成 */
  l0: Array<{ capability: string; difficulty: DifficultyTier; models: string[]; reason?: string }>;
  options?: { commonOnly?: boolean };
}

/** 上下文 JSON 里**禁止**出现的字段（凭证/端点）。测试据此防回归。 */
export const L1_FORBIDDEN_KEYS = [
  "apikey",
  "api_key",
  "authorization",
  "bearer",
  "token",
  "baseurl",
  "base_url",
  "refreshtoken",
  "refresh_token",
  "secret",
] as const;

function compactCapability(cap: DomainCapability): DomainBindL1Context["domain"]["capabilities"][number] {
  return {
    id: cap.id,
    ...(cap.title ? { title: cap.title } : {}),
    common: cap.common,
    ...(cap.classHints ? { classHints: { ...cap.classHints } } : {}),
    ...(cap.tags && cap.tags.length > 0 ? { tags: [...cap.tags] } : {}),
  };
}

/** 构造 L1 上送上下文（纯函数；不含任何凭证）。 */
export function buildDomainBindL1Context(input: {
  domain: WorkflowDomain;
  providers: Record<string, ProviderEntry>;
  ledger?: readonly UsageLedgerEntry[];
  now?: Date;
  l0: DomainBindProposal;
  commonOnly?: boolean;
  /** 只要这些能力（默认全部）；用于「仅常见能力」时收敛上下文体积 */
  capabilityIds?: readonly string[];
}): DomainBindL1Context {
  const candidates = routeCandidates(input.providers ?? {}, input.ledger ?? [], input.now ?? new Date());
  const usable = candidates.filter((c) => c.usable);
  const availableModels = [...new Set(usable.map((c) => `${c.providerId}/${c.modelId}`))];

  // 套餐：逐字段显式挑选（不 spread，避免 options/凭证混入）。
  // 列出**全部已启用**套餐（含健康度不佳者）——平台需要知道哪些套餐该避开；
  // 而 availableModels 仍是「可用」白名单，二者口径刻意不同。
  const plans: DomainBindL1Context["plans"] = [];
  for (const entry of Object.values(input.providers ?? {})) {
    if (!entry?.enabled) continue;
    const ranked = assessProvider(entry, input.ledger ?? [], input.now ?? new Date());
    const modelIds = Object.keys(entry.models ?? {}).filter(
      (id) => entry.models?.[id]?.enabled !== false,
    );
    const repModel =
      (entry.defaultModelId && entry.models?.[entry.defaultModelId]?.enabled !== false
        ? entry.defaultModelId
        : undefined) ?? modelIds[0];
    const rep = repModel ? resolveModelClass(repModel, entry.models?.[repModel]) : undefined;
    const ui = entry.plan?.usageIntent;
    const planPri = entry.plan?.usagePriority;
    const modelPriSummaries = modelIds
      .map((modelId) => {
        const pri = entry.models?.[modelId]?.usagePriority;
        if (typeof pri !== "number" || pri < 1 || pri > 5) {
          return { modelId };
        }
        return { modelId, usagePriority: pri };
      })
      .filter((m) => m.usagePriority !== undefined);
    plans.push({
      providerId: entry.id,
      ...(rep?.cls ? { latencyClass: rep.cls } : {}),
      ...(rep?.priceTier ? { priceTier: rep.priceTier } : {}),
      healthy: ranked.usable,
      planScore: ranked.score,
      ...(typeof planPri === "number" && planPri >= 1 && planPri <= 5
        ? { usagePriority: planPri }
        : {}),
      ...(ui
        ? {
            usageIntent: {
              ...(ui.note ? { note: ui.note } : {}),
              ...(ui.preferFor?.length ? { preferFor: [...ui.preferFor] } : {}),
              ...(ui.avoidFor?.length ? { avoidFor: [...ui.avoidFor] } : {}),
              ...(ui.preferTiers?.length ? { preferTiers: [...ui.preferTiers] } : {}),
            },
          }
        : {}),
      ...(modelPriSummaries.length > 0 ? { models: modelPriSummaries } : {}),
    });
  }

  const wantCaps = input.capabilityIds ? new Set(input.capabilityIds) : null;
  const capabilities = input.domain.capabilities
    .filter((c) => !wantCaps || wantCaps.has(c.id))
    .map(compactCapability);

  const l0 = input.l0.bindings.map((b) => {
    const key = capabilityBindingKey(b.capability, b.difficulty);
    const reason = input.l0.rationale[key];
    return {
      capability: b.capability,
      difficulty: (b.difficulty ?? "standard") as DifficultyTier,
      models: [...(b.models ?? [])],
      ...(reason ? { reason } : {}),
    };
  });

  return {
    domain: {
      id: input.domain.id,
      ...(input.domain.title ? { title: input.domain.title } : {}),
      capabilities,
    },
    availableModels,
    plans,
    l0,
    ...(input.commonOnly ? { options: { commonOnly: input.commonOnly } } : {}),
  };
}

/**
 * 解析平台返回。
 *
 * 接受两种形态：`{result: {...}, raw}`（AWF 信封）或直接的 `{bindings, rationale}`。
 * 任何不合法都返回 null，由调用方回落 L0。
 */
export function parseDomainBindL1Payload(
  payload: unknown,
  availableModels: readonly string[],
): { bindings: WorkflowCapabilityBinding[]; rationale: Record<string, string> } | null {
  if (!payload || typeof payload !== "object") return null;
  const outer = payload as Record<string, unknown>;
  const raw = outer.result && typeof outer.result === "object" ? outer.result : outer;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.bindings)) return null;

  const allowed = new Set(availableModels.map((m) => m.trim()));
  const kept: WorkflowCapabilityBinding[] = [];
  for (const entry of obj.bindings) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const capability = typeof rec.capability === "string" ? rec.capability.trim() : "";
    if (!capability) continue;
    const models = (Array.isArray(rec.models) ? rec.models : [])
      .filter((m): m is string => typeof m === "string")
      .map((m) => m.trim())
      // 白名单：平台不得让本机用未启用的 provider/model
      .filter((m) => allowed.has(m));
    if (models.length === 0) continue;
    // LLM 输出大小写不可控（"Hard" / "STANDARD"），统一小写后再判定，避免被静默降级为 standard
    const rawDifficulty =
      typeof rec.difficulty === "string" ? rec.difficulty.trim().toLowerCase() : "";
    const difficulty: DifficultyTier =
      rawDifficulty === "easy" || rawDifficulty === "hard" ? rawDifficulty : "standard";
    kept.push({ capability, difficulty, models });
  }
  // 复用既有归一化（去重键 cap@tier、模型须含 "/"）
  const bindings = normalizeCapabilityBindings(kept);
  if (bindings.length === 0) return null;

  const rationale: Record<string, string> = {};
  if (obj.rationale && typeof obj.rationale === "object") {
    for (const [key, value] of Object.entries(obj.rationale as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim()) rationale[key] = value.trim();
    }
  }
  return { bindings, rationale };
}

/** 本机可用路由白名单（供调用方在构造上下文后传给解析器）。 */
export function availableModelRoutes(
  providers: Record<string, ProviderEntry>,
  ledger: readonly UsageLedgerEntry[] = [],
  now: Date = new Date(),
): string[] {
  return [
    ...new Set(
      routeCandidates(providers ?? {}, ledger, now)
        .filter((c) => c.usable)
        .map((c) => `${c.providerId}/${c.modelId}`),
    ),
  ];
}
