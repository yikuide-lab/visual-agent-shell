import { describe, expect, it } from "vitest";
import { builtinCatalogSnapshot, rolesForWorkflow } from "../src/shared/workflow-catalog";
import {
  readWorkflowDomain,
  setWorkflowDomain,
  WORKFLOW_DOMAIN_MIXED,
  ensureWorkflowUid,
  readWorkflowUid,
} from "../src/shared/workflow-identity";
import {
  catalogRolesFromMissing,
  findMissingWorkflowRoles,
  mergeRolesIntoCatalogLocal,
} from "../src/shared/workflow-role-validate";

const YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      role: coding
      prompt: x
    - id: odd
      type: task
      role: custom-arch
      domain: software-dev
      prompt: y
`;

describe("workflow metadata.domain", () => {
  it("读写 mixed / 单领域，并保留 uid", () => {
    const seeded = ensureWorkflowUid(YAML).yaml;
    const uid = readWorkflowUid(seeded);
    expect(readWorkflowDomain(seeded)).toBeUndefined();
    const mixed = setWorkflowDomain(seeded, WORKFLOW_DOMAIN_MIXED);
    expect(readWorkflowDomain(mixed)).toBe("mixed");
    expect(readWorkflowUid(mixed)).toBe(uid);
    const single = setWorkflowDomain(mixed, "software-dev");
    expect(readWorkflowDomain(single)).toBe("software-dev");
    const cleared = setWorkflowDomain(single, undefined);
    expect(readWorkflowDomain(cleared)).toBeUndefined();
    expect(readWorkflowUid(cleared)).toBe(uid);
  });
});

describe("rolesForWorkflow", () => {
  const catalog = builtinCatalogSnapshot("t");

  it("缺省与 mixed 返回全部；单领域过滤", () => {
    expect(rolesForWorkflow(catalog, undefined).length).toBe(catalog.roles.length);
    expect(rolesForWorkflow(catalog, "mixed").length).toBe(catalog.roles.length);
    const soft = rolesForWorkflow(catalog, "software-dev");
    expect(soft.every((r) => !r.domainIds?.length || r.domainIds.includes("software-dev"))).toBe(
      true,
    );
    expect(soft.some((r) => r.id === "software-dev.coding")).toBe(true);
  });

  it("mixed 下步骤 domain 再过滤", () => {
    const filtered = rolesForWorkflow(catalog, "mixed", "general");
    expect(filtered.every((r) => !r.domainIds?.length || r.domainIds.includes("general"))).toBe(
      true,
    );
  });
});

describe("findMissingWorkflowRoles", () => {
  it("检出目录外角色并建议 domainIds", () => {
    const catalog = builtinCatalogSnapshot("t");
    const withDomain = setWorkflowDomain(YAML, "software-dev");
    const missing = findMissingWorkflowRoles(withDomain, catalog);
    expect(missing.map((m) => m.roleId)).toEqual(["custom-arch"]);
    expect(missing[0].stepIds).toEqual(["odd"]);
    expect(missing[0].domainIds).toEqual(["software-dev"]);
    const roles = catalogRolesFromMissing(missing);
    const local = mergeRolesIntoCatalogLocal({ roles: [] }, roles);
    expect(local.roles?.some((r) => r.id === "custom-arch" && r.source === "local")).toBe(true);
  });
});
