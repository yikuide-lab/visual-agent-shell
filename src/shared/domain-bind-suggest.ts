/**
 * 领域级绑定向导（建议态）。
 *
 * L0：离线规则，基于领域 catalog（capabilities + classHints）+ suggestRoute
 * （usageIntent / 健康度加权）。只产出 DomainBindProposal，不自动写回。
 * 写回经 applyDomainBindProposal：默认仅填空槽；覆盖需显式 mode。
 */
import type { UsageLedgerEntry } from "./ipc";
import type { ProviderEntry } from "./providers";
import { suggestRoute, type ReasonPart } from "./route-suggest";
import type { WorkflowDomain } from "./domain-catalog";
import { mergeRouteBindings } from "./workflow-cdm";
import {
  capabilityBindingKey,
  capabilityBindingsToRouteBindingsForDomain,
  DIFFICULTY_TIERS,
  normalizeCapabilityBindings,
  type DifficultyTier,
  type WorkflowCapabilityBinding,
  type WorkflowRouteBinding,
} from "./workflow-settings";

/** 建议态提案。 */
export interface DomainBindProposal {
  domainId: string;
  bindings: WorkflowCapabilityBinding[];
  /** 键 = capability@difficulty */
  rationale: Record<string, string>;
  /**
   * 同 `rationale` 的结构化（可本地化）形态；仅 L0 规则层产出。
   * UI 优先渲染它（renderReasonParts），缺失时回落 `rationale` 原文（L1 来自平台 LLM，无片段）。
   */
  rationaleParts?: Record<string, ReasonPart[]>;
  /** 固定建议态；非强制执行 */
  suggestionMode: true;
  /** 产出层：L0 规则 / L1 AI（失败回落时仍为 L0） */
  layer: "L0" | "L1";
  /** 可选提示（如 L1 失败已回落 L0） */
  notice?: string;
  /** 同 `notice` 的结构化（可本地化）形态；UI 优先渲染它 */
  noticeParts?: ReasonPart[];
}

export type DomainBindApplyMode = "fillEmpty" | "overwrite";

export interface ProposeDomainBindingsInput {
  domain: WorkflowDomain;
  providers: Record<string, ProviderEntry>;
  ledger?: readonly UsageLedgerEntry[];
  now?: Date;
  /** 默认 true：只绑 common 能力；false 含自定义 */
  commonOnly?: boolean;
  /** 已有绑定，用于 rationale 标注是否与当前不同 */
  existing?: WorkflowCapabilityBinding[];
}

/** 某能力应建议的难度档：至少 standard（common）；其余按 classHints 尽量填满。 */
export function tiersToSuggest(
  cap: { common: boolean; classHints?: Partial<Record<DifficultyTier, string>> },
): DifficultyTier[] {
  const tiers = new Set<DifficultyTier>();
  if (cap.common) tiers.add("standard");
  const hints = cap.classHints;
  if (hints) {
    for (const t of DIFFICULTY_TIERS) {
      if (hints[t]) tiers.add(t);
    }
  }
  if (tiers.size === 0) tiers.add("standard");
  return DIFFICULTY_TIERS.filter((t) => tiers.has(t));
}

function existingModelMap(
  existing: WorkflowCapabilityBinding[] | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const b of normalizeCapabilityBindings(existing)) {
    const key = capabilityBindingKey(b.capability, b.difficulty);
    const model = b.models?.[0];
    if (model) map.set(key, model);
  }
  return map;
}

/**
 * L0：为指定领域生成 DomainBindProposal（纯函数，离线可用）。
 * 每个 common 能力至少有 standard；easy/hard 有 classHints 则尽量填满。
 */
export function proposeDomainBindings(input: ProposeDomainBindingsInput): DomainBindProposal {
  const commonOnly = input.commonOnly !== false;
  const now = input.now ?? new Date();
  const ledger = input.ledger ?? [];
  const current = existingModelMap(input.existing);
  const caps = input.domain.capabilities.filter((c) => (commonOnly ? c.common : true));

  const bindings: WorkflowCapabilityBinding[] = [];
  const rationale: Record<string, string> = {};
  const rationaleParts: Record<string, ReasonPart[]> = {};
  const seen = new Set<string>();

  for (const cap of caps) {
    for (const difficulty of tiersToSuggest(cap)) {
      const key = capabilityBindingKey(cap.id, difficulty);
      if (seen.has(key)) continue;
      const currentModel = current.get(key);
      const suggestion = suggestRoute({
        providers: input.providers,
        ledger,
        now,
        capability: cap.id,
        difficulty,
        domainId: input.domain.id,
        ...(cap.classHints ? { difficultyClassHints: cap.classHints } : {}),
        ...(currentModel ? { currentModel } : {}),
      });
      if (!suggestion?.model.includes("/")) continue;
      seen.add(key);
      bindings.push({
        capability: cap.id,
        difficulty,
        models: [suggestion.model],
      });
      rationale[key] = suggestion.reason;
      rationaleParts[key] = suggestion.reasonParts;
    }
  }

  return {
    domainId: input.domain.id,
    bindings,
    rationale,
    rationaleParts,
    suggestionMode: true,
    layer: "L0",
  };
}

/**
 * 可选 L1 包装：L1 失败或无效时回落 L0，并写入 notice。
 * L1 不得携带 API Key；调用方负责脱敏。
 */
export async function proposeDomainBindingsWithOptionalL1(
  input: ProposeDomainBindingsInput & {
    l1Assist?: () => Promise<DomainBindProposal | null>;
  },
): Promise<DomainBindProposal> {
  const l0 = proposeDomainBindings(input);
  if (!input.l1Assist) return l0;
  try {
    const l1 = await input.l1Assist();
    if (
      l1 &&
      l1.domainId === input.domain.id &&
      Array.isArray(l1.bindings) &&
      l1.bindings.length > 0 &&
      l1.rationale &&
      typeof l1.rationale === "object"
    ) {
      const normalized = normalizeCapabilityBindings(l1.bindings);
      if (normalized.length === 0) {
        return {
          ...l0,
          notice: "L1 建议无有效绑定，已回落 L0 规则建议",
          noticeParts: [{ template: "L1 建议无有效绑定，已回落 L0 规则建议" }],
        };
      }
      return {
        domainId: input.domain.id,
        bindings: normalized,
        rationale: l1.rationale,
        suggestionMode: true,
        layer: "L1",
      };
    }
    return {
      ...l0,
      notice: "L1 协助不可用，已回落 L0 规则建议",
      noticeParts: [{ template: "L1 协助不可用，已回落 L0 规则建议" }],
    };
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    return {
      ...l0,
      notice: `L1 失败（${msg}），已回落 L0 规则建议`,
      noticeParts: [{ template: "L1 失败（{0}），已回落 L0 规则建议", params: [msg] }],
    };
  }
}

/** 提案中会覆盖已有槽位的键（供 UI 二次确认）。 */
export function occupiedKeysInProposal(
  existing: WorkflowCapabilityBinding[] | undefined,
  proposal: DomainBindProposal,
  selectedKeys?: ReadonlySet<string> | readonly string[],
): string[] {
  const occupied = new Set(existingModelMap(existing).keys());
  const selected =
    selectedKeys == null
      ? null
      : selectedKeys instanceof Set
        ? selectedKeys
        : new Set(selectedKeys);
  const out: string[] = [];
  for (const b of proposal.bindings) {
    const key = capabilityBindingKey(b.capability, b.difficulty);
    if (selected && !selected.has(key)) continue;
    if (occupied.has(key)) out.push(key);
  }
  return out;
}

/**
 * 将提案写回绑定表（纯函数）。
 * - fillEmpty：仅填充空槽，已占用键跳过
 * - overwrite：覆盖选中键（调用方应对占用槽二次确认）
 * 取消 = 不调用本函数（零写入）。
 */
export function applyDomainBindProposal(
  existing: WorkflowCapabilityBinding[] | undefined,
  proposal: DomainBindProposal,
  opts: {
    mode: DomainBindApplyMode;
    /** 用户勾选的 capability@difficulty；缺省=提案全部 */
    selectedKeys?: ReadonlySet<string> | readonly string[];
  },
): WorkflowCapabilityBinding[] {
  const map = new Map<string, WorkflowCapabilityBinding>();
  for (const b of normalizeCapabilityBindings(existing)) {
    map.set(capabilityBindingKey(b.capability, b.difficulty), b);
  }

  const selected =
    opts.selectedKeys == null
      ? null
      : opts.selectedKeys instanceof Set
        ? opts.selectedKeys
        : new Set(opts.selectedKeys);

  for (const b of normalizeCapabilityBindings(proposal.bindings)) {
    const key = capabilityBindingKey(b.capability, b.difficulty);
    if (selected && !selected.has(key)) continue;
    if (opts.mode === "fillEmpty" && map.has(key)) continue;
    map.set(key, {
      capability: b.capability,
      difficulty: b.difficulty ?? "standard",
      models: b.models ?? [],
    });
  }

  return normalizeCapabilityBindings([...map.values()]);
}

/**
 * 提案中实际将写入的条目（fillEmpty 跳过已占用槽；overwrite 为勾选的提案项）。
 * 用于 merge 进 routeBindings，避免整表 migrate 覆盖手写三元组。
 */
export function domainBindProposalDelta(
  existing: WorkflowCapabilityBinding[] | undefined,
  proposal: DomainBindProposal,
  opts: {
    mode: DomainBindApplyMode;
    selectedKeys?: ReadonlySet<string> | readonly string[];
  },
): WorkflowCapabilityBinding[] {
  const occupied = new Set(
    normalizeCapabilityBindings(existing).map((b) =>
      capabilityBindingKey(b.capability, b.difficulty),
    ),
  );
  const selected =
    opts.selectedKeys == null
      ? null
      : opts.selectedKeys instanceof Set
        ? opts.selectedKeys
        : new Set(opts.selectedKeys);

  const out: WorkflowCapabilityBinding[] = [];
  for (const b of normalizeCapabilityBindings(proposal.bindings)) {
    const key = capabilityBindingKey(b.capability, b.difficulty);
    if (selected && !selected.has(key)) continue;
    if (opts.mode === "fillEmpty" && occupied.has(key)) continue;
    out.push({
      capability: b.capability,
      difficulty: b.difficulty ?? "standard",
      models: b.models ?? [],
    });
  }
  return out;
}

/**
 * 领域提案写回：capabilityBindings 全表 apply；routeBindings 仅 merge 增量（按 proposal.domainId）。
 */
export function applyDomainBindProposalMerged(
  existing: {
    capabilityBindings?: WorkflowCapabilityBinding[];
    routeBindings?: WorkflowRouteBinding[];
  },
  proposal: DomainBindProposal,
  opts: {
    mode: DomainBindApplyMode;
    selectedKeys?: ReadonlySet<string> | readonly string[];
  },
): {
  capabilityBindings: WorkflowCapabilityBinding[];
  routeBindings: WorkflowRouteBinding[];
} {
  const capabilityBindings = applyDomainBindProposal(
    existing.capabilityBindings,
    proposal,
    opts,
  );
  const delta = domainBindProposalDelta(existing.capabilityBindings, proposal, opts);
  const incoming = capabilityBindingsToRouteBindingsForDomain(delta, proposal.domainId);
  return {
    capabilityBindings,
    routeBindings: mergeRouteBindings(existing.routeBindings, incoming),
  };
}
