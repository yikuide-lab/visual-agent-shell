/**
 * 对照合并目录校验步骤角色；缺失时可生成写入 catalog-local 的条目。
 */
import { extractConceptualSteps, type ConceptualStep } from "./workflow-cdm";
import { isValidCatalogId, type CatalogRole, type WorkflowCatalogLocal, type WorkflowCatalogSnapshot } from "./workflow-catalog";
import { WORKFLOW_DOMAIN_MIXED, readWorkflowDomain } from "./workflow-identity";
import * as YAML from "yaml";

const LLM_STEP_TYPES = new Set(["llm", "task"]);

export interface MissingWorkflowRole {
  roleId: string;
  stepIds: string[];
  /** 建议写入 local 的 domainIds */
  domainIds: string[];
}

function stepRoleId(step: ConceptualStep): string | undefined {
  const raw = (step.role ?? step.capability ?? "").trim().toLowerCase();
  return raw || undefined;
}

function suggestDomainIds(
  workflowDomain: string | undefined,
  step: ConceptualStep,
): string[] {
  const wf = workflowDomain?.trim().toLowerCase();
  if (wf && wf !== WORKFLOW_DOMAIN_MIXED) return [wf];
  const stepDom = step.domain?.trim().toLowerCase();
  if (stepDom) return [stepDom];
  return ["general"];
}

/** 收集 YAML 中 llm/task 步骤相对目录缺失的角色。 */
export function findMissingWorkflowRoles(
  yaml: string,
  catalog: WorkflowCatalogSnapshot,
): MissingWorkflowRole[] {
  let parsed: unknown;
  try {
    parsed = YAML.parse(yaml);
  } catch {
    return [];
  }
  const steps = extractConceptualSteps(parsed);
  const known = new Set(catalog.roles.map((r) => r.id.trim().toLowerCase()));
  const workflowDomain = readWorkflowDomain(yaml);
  const byRole = new Map<string, MissingWorkflowRole>();

  for (const step of steps) {
    if (!LLM_STEP_TYPES.has(step.type)) continue;
    const roleId = stepRoleId(step);
    if (!roleId) continue;
    if (known.has(roleId)) continue;
    if (!isValidCatalogId(roleId)) continue;
    const existing = byRole.get(roleId);
    if (existing) {
      if (!existing.stepIds.includes(step.id)) existing.stepIds.push(step.id);
      continue;
    }
    byRole.set(roleId, {
      roleId,
      stepIds: [step.id],
      domainIds: suggestDomainIds(workflowDomain, step),
    });
  }
  return [...byRole.values()].sort((a, b) => a.roleId.localeCompare(b.roleId));
}

/** 由缺失列表生成待写入的本地角色条目。 */
export function catalogRolesFromMissing(missing: readonly MissingWorkflowRole[]): CatalogRole[] {
  return missing.map((m) => ({
    id: m.roleId,
    title: m.roleId,
    domainIds: m.domainIds,
    source: "local" as const,
  }));
}

/** 合并新角色进 catalog-local（同 id 覆盖）。 */
export function mergeRolesIntoCatalogLocal(
  local: WorkflowCatalogLocal,
  roles: readonly CatalogRole[],
): WorkflowCatalogLocal {
  const map = new Map<string, CatalogRole>();
  for (const r of local.roles ?? []) {
    map.set(r.id.trim().toLowerCase(), r);
  }
  for (const r of roles) {
    map.set(r.id.trim().toLowerCase(), { ...r, source: "local" });
  }
  return {
    domains: local.domains ?? [],
    difficulties: local.difficulties ?? [],
    roles: [...map.values()],
  };
}
