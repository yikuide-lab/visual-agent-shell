/**
 * 「一句话建领域」：L0 规则从描述生成领域 + 角色（+ 可选 routeBindings），
 * 以及 catalog-local / routeBindings 的 fillEmpty 合并纯函数。
 */
import type { WorkflowDomain } from "./domain-catalog";
import { isValidDomainId } from "./domain-catalog";
import {
  isValidCatalogId,
  type CatalogRole,
  type WorkflowCatalogLocal,
} from "./workflow-catalog";

/** 应用前校验错误码（UI 用 t(code) 本地化）。 */
export type DomainBootstrapValidationError =
  | "请填写领域 id 与名称"
  | "领域 id 格式无效（小写字母开头，仅字母数字与 _-）"
  | "请至少保留一个角色"
  | "角色 id 格式无效"
  | "角色 id 重复"
  | "角色名称不能为空";
import {
  DIFFICULTY_TIERS,
  routeBindingKey,
  type WorkflowRouteBinding,
} from "./workflow-settings";
import { proposeDomainBindings } from "./domain-bind-suggest";
import type { ProviderEntry } from "./providers";
import type { UsageLedgerEntry } from "./ipc";
import { capabilityBindingsToRouteBindingsForDomain } from "./workflow-settings";

export interface DomainBootstrapRoleDraft {
  id: string;
  title: string;
}

export interface DomainBootstrapDraft {
  domainId: string;
  domainTitle: string;
  domainDescription?: string;
  roles: DomainBootstrapRoleDraft[];
  /** 可选：domain@difficulty@role → models */
  bindings: WorkflowRouteBinding[];
  layer: "L0" | "L1";
  notice?: string;
}

const DEFAULT_ROLE_SEEDS: DomainBootstrapRoleDraft[] = [
  { id: "coding", title: "编码" },
  { id: "review", title: "评审" },
  { id: "analysis", title: "分析" },
];

/** 从自然语言抽 slug（小写、连字符）；非法则回落 custom-domain。 */
export function slugifyCatalogId(text: string, fallback = "custom-domain"): string {
  const raw = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-")
    .slice(0, 48);
  // 非 ascii 字母数字会被清掉；中文描述常得空串 → 用拼音占位式 fallback + hash 片段
  if (!raw || !/^[a-z]/.test(raw)) {
    const hash = Math.abs(
      [...text].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 7),
    )
      .toString(36)
      .slice(0, 6);
    const candidate = `${fallback}-${hash}`;
    return isValidDomainId(candidate) || isValidCatalogId(candidate)
      ? candidate
      : fallback;
  }
  const id = raw.replace(/[^a-z0-9_.-]/g, "").slice(0, 64);
  if (isValidDomainId(id) || isValidCatalogId(id)) return id;
  const padded = `d-${id}`.slice(0, 64);
  return isValidDomainId(padded) ? padded : fallback;
}

function titleFromDescription(description: string, domainId: string): string {
  const line = description
    .trim()
    .split(/[\n。.!？?]/)[0]
    ?.trim();
  if (line && line.length >= 2 && line.length <= 40) return line;
  return domainId;
}

/** 关键词 → 额外角色（id 合法才纳入）。 */
function rolesFromDescription(description: string): DomainBootstrapRoleDraft[] {
  const text = description.toLowerCase();
  const extra: DomainBootstrapRoleDraft[] = [];
  const push = (id: string, title: string) => {
    if (!isValidCatalogId(id)) return;
    if (extra.some((r) => r.id === id) || DEFAULT_ROLE_SEEDS.some((r) => r.id === id)) return;
    extra.push({ id, title });
  };
  if (/写|文案|稿|writing|copy|docs?/.test(text)) push("writing", "写作");
  if (/测|qa|test|回归/.test(text)) push("testing", "测试");
  if (/法|合同|合规|legal|contract/.test(text)) push("legal-review", "法务审阅");
  if (/译|翻译|translat/.test(text)) push("translate", "翻译");
  if (/运营|营销|market|ops/.test(text)) push("ops", "运营");
  if (/数据|分析|analy|metric/.test(text)) {
    /* analysis 已在默认种子 */
  }
  return extra;
}

function prefixRoleId(domainId: string, roleId: string): string {
  if (roleId.startsWith(`${domainId}.`)) return roleId;
  // 通用裸名保留；新建领域用 domain.role 避免与 general 撞车
  if (domainId === "general") return roleId;
  const prefixed = `${domainId}.${roleId}`;
  return isValidCatalogId(prefixed) ? prefixed : roleId;
}

/** 将草稿角色转为领域 capabilities（供 proposeDomainBindings / catalog）。 */
export function draftToWorkflowDomain(
  draft: Pick<DomainBootstrapDraft, "domainId" | "domainTitle" | "domainDescription" | "roles">,
  nowIso = new Date().toISOString(),
): WorkflowDomain {
  return {
    id: draft.domainId,
    title: draft.domainTitle,
    ...(draft.domainDescription ? { description: draft.domainDescription } : {}),
    version: 1,
    updatedAt: nowIso,
    capabilities: draft.roles.map((r) => ({
      id: r.id,
      title: r.title,
      common: true,
      classHints: {
        easy: "realtime" as const,
        standard: "balanced" as const,
        hard: "deliberative" as const,
      },
    })),
  };
}

export function draftToCatalogRoles(
  draft: Pick<DomainBootstrapDraft, "domainId" | "roles">,
): CatalogRole[] {
  return draft.roles.map((r) => ({
    id: r.id,
    title: r.title,
    domainIds: [draft.domainId],
    source: "local" as const,
  }));
}

/**
 * L0：一句话 → 领域 + 角色；可选再跑 proposeDomainBindings 填模型。
 */
export function proposeDomainBootstrapL0(input: {
  description: string;
  suggestBindings?: boolean;
  providers?: Record<string, ProviderEntry>;
  ledger?: readonly UsageLedgerEntry[];
  now?: Date;
}): DomainBootstrapDraft {
  const description = input.description.trim() || "自定义领域";
  const domainId = slugifyCatalogId(description);
  const domainTitle = titleFromDescription(description, domainId);
  const roleSeeds = [...DEFAULT_ROLE_SEEDS, ...rolesFromDescription(description)];
  const roles = roleSeeds.map((r) => ({
    id: prefixRoleId(domainId, r.id),
    title: r.title,
  }));

  const draft: DomainBootstrapDraft = {
    domainId,
    domainTitle,
    domainDescription: description.slice(0, 240),
    roles,
    bindings: [],
    layer: "L0",
  };

  if (!input.suggestBindings) return draft;
  const providers = input.providers ?? {};
  if (Object.keys(providers).length === 0) {
    return { ...draft, notice: "无可用套餐，已跳过模型建议" };
  }

  const domain = draftToWorkflowDomain(draft);
  const proposal = proposeDomainBindings({
    domain,
    providers,
    ledger: input.ledger,
    now: input.now,
    commonOnly: true,
  });
  const routeBindings = capabilityBindingsToRouteBindingsForDomain(
    proposal.bindings,
    domainId,
  );
  return {
    ...draft,
    bindings: routeBindings,
    notice: proposal.notice,
  };
}

/**
 * fillEmpty：仅当键不存在或 models 为空时写入；不覆盖用户已有模型列表。
 */
export function mergeRouteBindingsFillEmpty(
  existing: WorkflowRouteBinding[] | undefined,
  incoming: readonly WorkflowRouteBinding[],
): WorkflowRouteBinding[] {
  const map = new Map<string, WorkflowRouteBinding>();
  for (const b of existing ?? []) {
    const domain = (b.domain || "general").trim().toLowerCase();
    const difficulty = (b.difficulty || "standard").trim().toLowerCase();
    const role = b.role.trim().toLowerCase();
    if (!role) continue;
    map.set(routeBindingKey(domain, difficulty, role), {
      domain,
      difficulty,
      role,
      models: [...(b.models ?? [])],
    });
  }
  for (const b of incoming) {
    const domain = (b.domain || "general").trim().toLowerCase();
    const difficulty = (b.difficulty || "standard").trim().toLowerCase();
    const role = b.role.trim().toLowerCase();
    if (!role || !b.models?.length) continue;
    const key = routeBindingKey(domain, difficulty, role);
    const cur = map.get(key);
    if (cur && cur.models.length > 0) continue;
    map.set(key, { domain, difficulty, role, models: [...b.models] });
  }
  return [...map.values()];
}

/** 合并领域 + 角色进 catalog-local（同 id 覆盖，标 source=local）。 */
export function mergeDomainIntoCatalogLocal(
  local: WorkflowCatalogLocal,
  domain: WorkflowDomain,
  roles: readonly CatalogRole[],
  nowIso = new Date().toISOString(),
): WorkflowCatalogLocal {
  const domains = [...(local.domains ?? [])];
  const di = domains.findIndex((d) => d.id === domain.id);
  const nextDomain: WorkflowDomain = {
    ...domain,
    updatedAt: nowIso,
  };
  if (di >= 0) domains[di] = nextDomain;
  else domains.push(nextDomain);

  const roleMap = new Map<string, CatalogRole>();
  for (const r of local.roles ?? []) {
    roleMap.set(r.id.trim().toLowerCase(), r);
  }
  for (const r of roles) {
    roleMap.set(r.id.trim().toLowerCase(), { ...r, source: "local" });
  }

  return {
    domains,
    difficulties: local.difficulties ?? [],
    roles: [...roleMap.values()],
    updatedAt: nowIso,
  };
}

/** 应用进 catalog-local / 草稿前校验；通过返回 null。 */
export function validateDomainBootstrapDraft(
  draft: Pick<DomainBootstrapDraft, "domainId" | "domainTitle" | "roles">,
): DomainBootstrapValidationError | null {
  const domainId = draft.domainId.trim().toLowerCase();
  const domainTitle = draft.domainTitle.trim();
  if (!domainId || !domainTitle) return "请填写领域 id 与名称";
  if (!isValidDomainId(domainId)) {
    return "领域 id 格式无效（小写字母开头，仅字母数字与 _-）";
  }
  if (draft.roles.length === 0) return "请至少保留一个角色";
  const seen = new Set<string>();
  for (const role of draft.roles) {
    const id = role.id.trim().toLowerCase();
    const title = role.title.trim();
    if (!title) return "角色名称不能为空";
    if (!isValidCatalogId(id)) return "角色 id 格式无效";
    if (seen.has(id)) return "角色 id 重复";
    seen.add(id);
  }
  return null;
}

/** 预览表格用：保证每个角色 × 三档都有格子（无模型则为空数组）。 */
export function ensureRoleDifficultyGrid(
  domainId: string,
  roles: readonly DomainBootstrapRoleDraft[],
  bindings: readonly WorkflowRouteBinding[],
  difficulties: readonly string[] = DIFFICULTY_TIERS as unknown as string[],
): WorkflowRouteBinding[] {
  const map = new Map<string, WorkflowRouteBinding>();
  for (const b of bindings) {
    if ((b.domain || "").toLowerCase() !== domainId.toLowerCase()) continue;
    map.set(routeBindingKey(b.domain, b.difficulty, b.role), b);
  }
  const out: WorkflowRouteBinding[] = [];
  for (const role of roles) {
    for (const difficulty of difficulties) {
      const key = routeBindingKey(domainId, difficulty, role.id);
      const existing = map.get(key);
      out.push(
        existing ?? {
          domain: domainId,
          difficulty,
          role: role.id,
          models: [],
        },
      );
    }
  }
  return out;
}
