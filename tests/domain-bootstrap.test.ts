import { describe, expect, it } from "vitest";
import {
  draftToCatalogRoles,
  draftToWorkflowDomain,
  mergeDomainIntoCatalogLocal,
  mergeRouteBindingsFillEmpty,
  proposeDomainBootstrapL0,
  slugifyCatalogId,
  validateDomainBootstrapDraft,
} from "../src/shared/domain-bootstrap";
import type { WorkflowRouteBinding } from "../src/shared/workflow-settings";

describe("slugifyCatalogId", () => {
  it("ascii 描述生成合法 id", () => {
    expect(slugifyCatalogId("Legal Contract Review")).toMatch(/^legal-contract-review/);
  });

  it("中文描述回落带 hash 的 custom-domain", () => {
    const id = slugifyCatalogId("法律合同审查与条款比对");
    expect(id.startsWith("custom-domain")).toBe(true);
    expect(id.length).toBeGreaterThan("custom-domain".length);
  });
});

describe("proposeDomainBootstrapL0", () => {
  it("生成领域与默认角色", () => {
    const draft = proposeDomainBootstrapL0({
      description: "法律合同审查与条款比对",
      suggestBindings: false,
    });
    expect(draft.domainId).toBeTruthy();
    expect(draft.domainTitle).toContain("法律");
    expect(draft.roles.length).toBeGreaterThanOrEqual(3);
    expect(draft.roles.some((r) => r.id.includes("legal") || r.title.includes("法务"))).toBe(
      true,
    );
    expect(draft.bindings).toEqual([]);
    expect(draft.layer).toBe("L0");
  });

  it("无 providers 时跳过绑定并提示", () => {
    const draft = proposeDomainBootstrapL0({
      description: "software coding helpers",
      suggestBindings: true,
      providers: {},
    });
    expect(draft.bindings).toEqual([]);
    expect(draft.notice).toMatch(/跳过/);
  });
});

describe("mergeRouteBindingsFillEmpty", () => {
  it("不覆盖已有模型", () => {
    const existing: WorkflowRouteBinding[] = [
      { domain: "a", difficulty: "standard", role: "coding", models: ["p/m1"] },
    ];
    const incoming: WorkflowRouteBinding[] = [
      { domain: "a", difficulty: "standard", role: "coding", models: ["p/m2"] },
      { domain: "a", difficulty: "easy", role: "coding", models: ["p/m3"] },
    ];
    const next = mergeRouteBindingsFillEmpty(existing, incoming);
    expect(
      next.find((b) => b.difficulty === "standard" && b.role === "coding")?.models,
    ).toEqual(["p/m1"]);
    expect(next.find((b) => b.difficulty === "easy")?.models).toEqual(["p/m3"]);
  });

  it("空 models 槽可被填充", () => {
    const existing: WorkflowRouteBinding[] = [
      { domain: "a", difficulty: "standard", role: "coding", models: [] },
    ];
    const next = mergeRouteBindingsFillEmpty(existing, [
      { domain: "a", difficulty: "standard", role: "coding", models: ["p/x"] },
    ]);
    expect(next.find((b) => b.role === "coding")?.models).toEqual(["p/x"]);
  });
});

describe("validateDomainBootstrapDraft", () => {
  it("拒绝非法领域 id", () => {
    expect(
      validateDomainBootstrapDraft({
        domainId: "Bad Id",
        domainTitle: "X",
        roles: [{ id: "coding", title: "编码" }],
      }),
    ).toBe("领域 id 格式无效（小写字母开头，仅字母数字与 _-）");
  });

  it("拒绝重复角色 id", () => {
    expect(
      validateDomainBootstrapDraft({
        domainId: "legal-ops",
        domainTitle: "法务",
        roles: [
          { id: "review", title: "A" },
          { id: "review", title: "B" },
        ],
      }),
    ).toBe("角色 id 重复");
  });

  it("合法草稿通过", () => {
    expect(
      validateDomainBootstrapDraft({
        domainId: "legal-ops",
        domainTitle: "法务",
        roles: [{ id: "legal-ops.review", title: "审阅" }],
      }),
    ).toBeNull();
  });
});

describe("mergeDomainIntoCatalogLocal", () => {
  it("同 id 覆盖领域并合并角色", () => {
    const draft = proposeDomainBootstrapL0({
      description: "ops dashboard",
      suggestBindings: false,
    });
    const domain = draftToWorkflowDomain(draft);
    const roles = draftToCatalogRoles(draft);
    const once = mergeDomainIntoCatalogLocal({ domains: [], roles: [] }, domain, roles, "t1");
    expect(once.domains?.some((d) => d.id === draft.domainId)).toBe(true);
    const twice = mergeDomainIntoCatalogLocal(
      once,
      { ...domain, title: "Updated" },
      [{ id: "extra.role", title: "Extra", domainIds: [draft.domainId], source: "local" }],
      "t2",
    );
    expect(twice.domains?.find((d) => d.id === draft.domainId)?.title).toBe("Updated");
    expect(twice.roles?.some((r) => r.id === "extra.role")).toBe(true);
  });
});
