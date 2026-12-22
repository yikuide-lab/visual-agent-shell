/**
 * 自由流会话启动前置：选 VAS workflow 内核新建会话时的五项检查（纯函数）。
 * 1 套餐有效 2 领域确认 3 默认推荐角色能力 4/5 JEV 分类器（含自定义 OpenAI 兼容）
 */

import type { UsageLedgerEntry } from "./ipc";
import type { IntentRouteSettings } from "./intent-routes";
import type { ProviderEntry } from "./providers";
import {
  buildOfflineDomainCatalog,
  findDomain,
  type DomainCatalogCache,
  type WorkflowDomain,
} from "./domain-catalog";
import {
  proposeDomainBindings,
  type DomainBindProposal,
} from "./domain-bind-suggest";
import { assessProvider, type PlanHealth, type RankedProvider } from "./time-master-route";
import {
  capabilityBindingKey,
  capabilityBindingsToRouteBindingsForDomain,
  normalizeCapabilityBindings,
  normalizeRouteBindings,
  resolveDefaultDomain,
  resolveDefaultRole,
  routeBindingKey,
  type WorkflowCapabilityBinding,
  type WorkflowRouteBinding,
  type WorkflowSettings,
} from "./workflow-settings";

export type FreeFlowCheckStatus = "ok" | "warning" | "needsConfirm" | "error";

export interface FreeFlowCheckItem {
  id: "plan" | "domain" | "roleCaps" | "jev";
  status: FreeFlowCheckStatus;
  message: string;
  /** 套餐健康摘要等附加信息 */
  detail?: string;
}

export interface FreeFlowPreflightReport {
  ok: boolean;
  items: FreeFlowCheckItem[];
  domainId: string;
  defaultRole: string;
  domain?: WorkflowDomain;
  /** 该领域推荐绑定（common） */
  proposal: DomainBindProposal | null;
  /** 推荐槽中尚未绑定的 keys（capability@tier） */
  missingCapKeys: string[];
  /** 已绑定的推荐槽数 / 总数 */
  boundCapCount: number;
  proposedCapCount: number;
  planProviders: RankedProvider[];
  fingerprint: string;
}

export interface FreeFlowPreflightInput {
  providers: Record<string, ProviderEntry>;
  kernels: Record<string, { provider?: string; enabled?: boolean }>;
  workflowSettings: WorkflowSettings;
  domainCatalog?: DomainCatalogCache | null;
  intentRoutes?: IntentRouteSettings;
  ledger?: readonly UsageLedgerEntry[];
  now?: Date;
  /** 工作流内核 id（默认 workflow） */
  kernel?: string;
  /** 弹窗内改选领域时覆盖 settings.defaultDomain */
  domainIdOverride?: string;
  /** 弹窗内改选默认角色时覆盖 settings.defaultRole */
  defaultRoleOverride?: string;
}

function providerIdFromModel(model: string): string | undefined {
  const i = model.indexOf("/");
  if (i <= 0) return undefined;
  return model.slice(0, i);
}

/** 收集自由流可能用到的套餐 id：内核绑定 + 默认 triple / 领域绑定模型。 */
export function collectFreeFlowProviderIds(input: {
  kernels: Record<string, { provider?: string; enabled?: boolean }>;
  workflowSettings: WorkflowSettings;
  kernel?: string;
  domainId: string;
}): string[] {
  const ids = new Set<string>();
  const kernel = input.kernel ?? "workflow";
  const bound = input.kernels[kernel]?.provider;
  if (bound) ids.add(bound);

  const wf = input.workflowSettings;
  const role = resolveDefaultRole(wf).toLowerCase();
  const domain = input.domainId.toLowerCase();
  const routes = normalizeRouteBindings(wf.routeBindings);
  for (const b of routes) {
    if (b.domain !== domain && b.domain !== "general") continue;
    for (const m of b.models) {
      const pid = providerIdFromModel(m);
      if (pid) ids.add(pid);
    }
  }
  // 默认 triple 首模型
  const defaultKey = routeBindingKey(domain, "standard", role);
  const hit = routes.find(
    (b) => routeBindingKey(b.domain, b.difficulty, b.role) === defaultKey,
  );
  if (hit?.models[0]) {
    const pid = providerIdFromModel(hit.models[0]);
    if (pid) ids.add(pid);
  }
  // 遗留 capability 模型
  for (const b of normalizeCapabilityBindings(wf.capabilityBindings)) {
    for (const m of b.models ?? []) {
      const pid = providerIdFromModel(m);
      if (pid) ids.add(pid);
    }
  }
  return [...ids];
}

function existingCapKeySet(
  capabilityBindings: WorkflowCapabilityBinding[] | undefined,
  routeBindings: WorkflowRouteBinding[] | undefined,
  domainId: string,
): Set<string> {
  const keys = new Set<string>();
  for (const b of normalizeCapabilityBindings(capabilityBindings)) {
    keys.add(capabilityBindingKey(b.capability, b.difficulty));
  }
  for (const b of normalizeRouteBindings(routeBindings)) {
    if (b.domain !== domainId && b.domain !== "general") continue;
    // route role ≈ capability id for domain wizard proposals
    keys.add(
      capabilityBindingKey(
        b.role,
        b.difficulty === "easy" || b.difficulty === "hard" ? b.difficulty : "standard",
      ),
    );
  }
  return keys;
}

/** 设置指纹：确认后同指纹可快通。 */
export function freeFlowSettingsFingerprint(input: {
  domainId: string;
  defaultRole: string;
  routeBindings?: WorkflowRouteBinding[];
  capabilityBindings?: WorkflowCapabilityBinding[];
  classifierModel?: string;
  classifierEnabled?: boolean;
}): string {
  const domain = input.domainId.trim().toLowerCase() || "general";
  const role = input.defaultRole.trim().toLowerCase() || "coding";
  const routeKeys = normalizeRouteBindings(input.routeBindings)
    .filter((b) => b.domain === domain || b.domain === "general")
    .map((b) => routeBindingKey(b.domain, b.difficulty, b.role))
    .sort()
    .join(",");
  const capKeys = normalizeCapabilityBindings(input.capabilityBindings)
    .map((b) => capabilityBindingKey(b.capability, b.difficulty))
    .sort()
    .join(",");
  const clf = `${input.classifierEnabled === true ? 1 : 0}:${input.classifierModel ?? ""}`;
  return `${domain}|${role}|${routeKeys}|${capKeys}|${clf}`;
}

export function freeFlowPreflight(input: FreeFlowPreflightInput): FreeFlowPreflightReport {
  const now = input.now ?? new Date();
  const ledger = input.ledger ?? [];
  const catalog = input.domainCatalog ?? buildOfflineDomainCatalog();
  const wf = input.workflowSettings;
  const domainId =
    (input.domainIdOverride?.trim() || resolveDefaultDomain(wf)).toLowerCase() ||
    "general";
  const defaultRole =
    (input.defaultRoleOverride?.trim() || resolveDefaultRole(wf)).toLowerCase() ||
    "coding";
  const domain = findDomain(catalog, domainId) ?? findDomain(catalog, "general");
  const items: FreeFlowCheckItem[] = [];

  // —— 1. 套餐 ——
  const providerIds = collectFreeFlowProviderIds({
    kernels: input.kernels,
    workflowSettings: wf,
    kernel: input.kernel,
    domainId,
  });
  // 若无显式绑定，扫描全部启用套餐
  const scanIds =
    providerIds.length > 0
      ? providerIds
      : Object.values(input.providers)
          .filter((p) => p.enabled)
          .map((p) => p.id);

  const planProviders: RankedProvider[] = [];
  for (const id of scanIds) {
    const entry = input.providers[id];
    if (!entry) continue;
    planProviders.push(assessProvider(entry, ledger, now));
  }

  const usable = planProviders.filter((p) => p.usable);
  const usableWithPlan = usable.filter((p) => p.health !== "no_plan");
  const anyEnabled = Object.values(input.providers).some((p) => p.enabled);

  if (!anyEnabled || planProviders.length === 0) {
    items.push({
      id: "plan",
      status: "error",
      message: "无启用的 LLM 套餐，请先在设置中添加并启用 provider",
    });
  } else if (usable.length === 0) {
    const reasons = planProviders
      .map((p) => `${p.name}（${healthLabel(p.health)}）`)
      .join("；");
    items.push({
      id: "plan",
      status: "error",
      message: "相关套餐均不可用（过期/耗尽/未开始/已禁用）",
      detail: reasons || undefined,
    });
  } else if (usableWithPlan.length === 0) {
    items.push({
      id: "plan",
      status: "warning",
      message: "套餐未配置额度/有效期（可继续，但不参与额度排序）",
      detail: usable.map((p) => p.name).join("、"),
    });
  } else {
    const warnings = usable.filter(
      (p) => p.health === "expiring" || p.health === "critical_quota",
    );
    items.push({
      id: "plan",
      status: warnings.length ? "warning" : "ok",
      message: warnings.length
        ? `套餐可用，但有临期/额度告急：${warnings.map((p) => p.name).join("、")}`
        : `套餐有效（${usableWithPlan.map((p) => p.name).join("、")}）`,
      detail: usable.map((p) => `${p.name}:${p.health}`).join(", "),
    });
  }

  // —— 2. 领域 ——
  if (!domain) {
    items.push({
      id: "domain",
      status: "error",
      message: `领域「${domainId}」不在目录中`,
    });
  } else {
    items.push({
      id: "domain",
      status: "needsConfirm",
      message: `当前默认领域：${domain.title || domain.id}（${domain.id}）`,
      detail: domain.description,
    });
  }

  // —— 3. 推荐角色能力 ——
  let proposal: DomainBindProposal | null = null;
  let missingCapKeys: string[] = [];
  let boundCapCount = 0;
  let proposedCapCount = 0;
  if (domain) {
    proposal = proposeDomainBindings({
      domain,
      providers: input.providers,
      ledger,
      now,
      commonOnly: true,
      existing: wf.capabilityBindings,
    });
    proposedCapCount = proposal.bindings.length;
    const existing = existingCapKeySet(
      wf.capabilityBindings,
      wf.routeBindings,
      domain.id,
    );
    missingCapKeys = proposal.bindings
      .map((b) => capabilityBindingKey(b.capability, b.difficulty))
      .filter((k) => !existing.has(k));
    boundCapCount = proposedCapCount - missingCapKeys.length;
    if (proposedCapCount === 0) {
      items.push({
        id: "roleCaps",
        status: "warning",
        message: "该领域暂无推荐能力绑定建议（请检查本机可用模型）",
      });
    } else if (missingCapKeys.length > 0) {
      items.push({
        id: "roleCaps",
        status: "needsConfirm",
        message: `缺 ${missingCapKeys.length}/${proposedCapCount} 条推荐角色能力绑定，确认后写入`,
        detail: missingCapKeys.slice(0, 12).join(", "),
      });
    } else {
      items.push({
        id: "roleCaps",
        status: "ok",
        message: `领域推荐角色能力已齐（${boundCapCount}/${proposedCapCount}）`,
      });
    }
  } else {
    items.push({
      id: "roleCaps",
      status: "error",
      message: "无法生成推荐角色能力（领域缺失）",
    });
  }

  // —— 4/5. JEV ——
  const clf = input.intentRoutes?.classifier;
  const openaiRoutes = Object.values(input.providers).filter(
    (p) => p.enabled && p.kind === "openai-compatible",
  );
  if (clf?.enabled) {
    const model = clf.model?.trim() ?? "";
    const pid = providerIdFromModel(model);
    const entry = pid ? input.providers[pid] : undefined;
    if (!model.includes("/")) {
      items.push({
        id: "jev",
        status: "error",
        message: "已启用 JEV 分类，但未选择 OpenAI 兼容模型",
      });
    } else if (!entry || !entry.enabled) {
      items.push({
        id: "jev",
        status: "error",
        message: `JEV 模型套餐不可用：${pid ?? model}`,
      });
    } else if (entry.kind !== "openai-compatible") {
      items.push({
        id: "jev",
        status: "error",
        message: "JEV 分类器须使用 openai-compatible 套餐（含本地部署）",
      });
    } else {
      const health = assessProvider(entry, ledger, now);
      if (!health.usable) {
        items.push({
          id: "jev",
          status: "error",
          message: `JEV 套餐不可用：${health.reason}`,
        });
      } else {
        items.push({
          id: "jev",
          status: "ok",
          message: `JEV 难度分类已配置：${model}`,
          detail: entry.options?.baseURL,
        });
      }
    }
  } else if (openaiRoutes.length === 0) {
    items.push({
      id: "jev",
      status: "needsConfirm",
      message: "未配置 OpenAI 兼容套餐，无法启用自定义/本地 JEV；可稍后在设置中添加",
    });
  } else {
    items.push({
      id: "jev",
      status: "needsConfirm",
      message: `可启用 JEV 难度分类（${openaiRoutes.length} 个 OpenAI 兼容套餐可选，含本地）`,
    });
  }

  const hasError = items.some((i) => i.status === "error");
  const fingerprint = freeFlowSettingsFingerprint({
    domainId,
    defaultRole,
    routeBindings: wf.routeBindings,
    capabilityBindings: wf.capabilityBindings,
    classifierModel: clf?.model,
    classifierEnabled: clf?.enabled,
  });

  return {
    ok: !hasError,
    items,
    domainId,
    defaultRole,
    domain: domain ?? undefined,
    proposal,
    missingCapKeys,
    boundCapCount,
    proposedCapCount,
    planProviders,
    fingerprint,
  };
}

function healthLabel(h: PlanHealth): string {
  switch (h) {
    case "ok":
      return "健康";
    case "expiring":
      return "临期";
    case "critical_quota":
      return "额度告急";
    case "exhausted":
      return "额度耗尽";
    case "expired":
      return "已过期";
    case "not_started":
      return "未开始";
    case "no_plan":
      return "未配套餐";
    case "disabled":
      return "已禁用";
    default:
      return h;
  }
}

/** 确认结果写回：领域推荐绑定 → capability + routeBindings。 */
export function freeFlowConfirmBindings(
  proposal: DomainBindProposal | null,
  selectedKeys: ReadonlySet<string> | null,
  /** 弹窗确认的领域（可与 proposal.domainId 不同；以确认为准） */
  domainId?: string,
): {
  capabilityBindings: WorkflowCapabilityBinding[];
  routeBindings: WorkflowRouteBinding[];
} {
  if (!proposal) return { capabilityBindings: [], routeBindings: [] };
  const selected = proposal.bindings.filter((b) => {
    if (!selectedKeys) return true;
    return selectedKeys.has(capabilityBindingKey(b.capability, b.difficulty));
  });
  const domain = (domainId ?? proposal.domainId).trim().toLowerCase() || "general";
  return {
    capabilityBindings: selected,
    routeBindings: capabilityBindingsToRouteBindingsForDomain(selected, domain),
  };
}
