import { describe, expect, it } from "vitest";
import {
  GRANT_ON_MISSING,
  GRANT_PREFLIGHT_TEMPLATES,
  RESOURCE_KIND_LABELS,
  grantPreflightTemplateKeys,
  parseWorkflowGrants,
  preflightResourceGrants,
} from "../src/renderer/workflow-grant-preflight";
import { preflightWorkflow } from "../src/renderer/workflow-preflight";
import { type ResourceGrantLayer } from "../src/shared/resource-grants";
import { validateWorkflow, validateWorkflowGrants } from "../resources/workflow-engine/engine/models.js";

const layer = (tier: ResourceGrantLayer["tier"], rules: ResourceGrantLayer["rules"]): ResourceGrantLayer => ({ tier, rules });

const BASE_YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: grant-test
spec:
  grants:
    - resource: "mcp://peer-a/postgres"
      reason: 查事实
    - resource: "tool://local/kb.search"
  steps:
    - id: s1
      type: script
      run: "true"
`;

function wf(spec: string, meta = "  name: grant-test"): string {
  return `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
${meta}
spec:
${spec}`;
}

describe("parseWorkflowGrants", () => {
  it("解析完整字段", () => {
    const g = parseWorkflowGrants(wf(`  grants:
    - resource: "mcp://peer-a/pg"
      reason: why
      ops: [query, write]
      maxCalls: 3
      distance: remote
      trust: signed
      onMissing: skip
  steps: []`));
    expect(g).toEqual([
      { resource: "mcp://peer-a/pg", reason: "why", ops: ["query", "write"], maxCalls: 3, distance: "remote", trust: "signed", onMissing: "skip" },
    ]);
  });

  it("缺省 / 空 grants → 空数组", () => {
    expect(parseWorkflowGrants(wf(`  steps: []`))).toEqual([]);
    expect(parseWorkflowGrants(wf(`  steps: []`, "  name: x\n  grants: []"))).toEqual([]);
  });

  it("结构非法 → null（交由引擎报错，不在此处猜测）", () => {
    expect(parseWorkflowGrants(wf(`  grants: notanarray\n  steps: []`))).toBeNull();
    expect(parseWorkflowGrants(wf(`  grants:\n    - "just a string"\n  steps: []`))).toBeNull();
    expect(parseWorkflowGrants(wf(`  grants:\n    - resource: ""\n  steps: []`))).toBeNull();
    expect(parseWorkflowGrants("::: not yaml :::")).toBeNull();
  });

  it("非法可选字段被丢弃而非使整体失败", () => {
    const g = parseWorkflowGrants(wf(`  grants:
    - resource: "mcp://local/fs"
      maxCalls: -5
      onMissing: bogus
  steps: []`));
    expect(g).toEqual([{ resource: "mcp://local/fs" }]);
  });
});

describe("引擎 validateWorkflowGrants（纯语法）", () => {
  const g = (raw: unknown) => validateWorkflowGrants({ spec: { grants: raw } });

  it("合法 grants 通过并回传", () => {
    const r = g([{ resource: "mcp://peer-a/pg", onMissing: "skip" }]);
    expect(r.ok).toBe(true);
    expect(r.grants).toHaveLength(1);
    expect(r.errors).toEqual([]);
  });

  it("缺省 / null 视为无 grants", () => {
    expect(g(undefined).grants).toEqual([]);
    expect(g(null).grants).toEqual([]);
  });

  it("非数组 / 超量 / 非对象条目 → grant_malformed", () => {
    expect(g("x").errors[0].code).toBe("grant_malformed");
    expect(g(Array.from({ length: 65 }, () => ({ resource: "mcp://local/a" }))).errors[0].code).toBe("grant_malformed");
    expect(g(["x"]).errors[0].code).toBe("grant_malformed");
  });

  it("resource 空 / 超长 → grant_malformed", () => {
    expect(g([{ resource: "" }]).errors[0].code).toBe("grant_malformed");
    expect(g([{ resource: "m".repeat(300) }]).errors[0].code).toBe("grant_malformed");
  });

  it("各可选字段类型/枚举校验", () => {
    const bad = (entry: Record<string, unknown>) => g([entry]).errors[0]?.code;
    expect(bad({ resource: "mcp://local/a", reason: 1 })).toBe("grant_malformed");
    expect(bad({ resource: "mcp://local/a", ops: "x" })).toBe("grant_malformed");
    expect(bad({ resource: "mcp://local/a", ops: [""] })).toBe("grant_malformed");
    expect(bad({ resource: "mcp://local/a", maxCalls: 0 })).toBe("grant_malformed");
    expect(bad({ resource: "mcp://local/a", maxCalls: 1.5 })).toBe("grant_malformed");
    expect(bad({ resource: "mcp://local/a", distance: "near" })).toBe("grant_malformed");
    expect(bad({ resource: "mcp://local/a", trust: "insecure" })).toBe("grant_malformed");
    expect(bad({ resource: "mcp://local/a", onMissing: "ignore" })).toBe("grant_malformed");
  });

  it("合法边界值通过", () => {
    const ok = (entry: Record<string, unknown>) => g([entry]).errors.length === 0;
    expect(ok({ resource: "mcp://local/a", maxCalls: 1 })).toBe(true);
    expect(ok({ resource: "mcp://local/a", onMissing: "require-approval" })).toBe(true);
    expect(ok({ resource: "mcp://local/a", ops: [] })).toBe(true);
  });

  it("GRANT_ON_MISSING 三个值", () => {
    expect([...GRANT_ON_MISSING]).toEqual(["deny", "skip", "require-approval"]);
  });
});

describe("引擎 validateWorkflow 集成", () => {
  it("把 grant 语法错误并入 validateWorkflow 结果", () => {
    const res = validateWorkflow({
      apiVersion: "workflow-wise/v1",
      kind: "Workflow",
      metadata: { name: "g" },
      spec: { grants: [{ resource: "" }], steps: [{ id: "s1", type: "script", run: "x" }] },
    });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.code === "grant_malformed")).toBe(true);
  });

  it("合法 grants 不影响 validateWorkflow 通过", () => {
    const res = validateWorkflow({
      apiVersion: "workflow-wise/v1",
      kind: "Workflow",
      metadata: { name: "g" },
      spec: { grants: [{ resource: "mcp://peer-a/pg" }], steps: [{ id: "s1", type: "script", run: "x" }] },
    });
    expect(res.ok).toBe(true);
  });

  it("parseWorkflow 保留 spec.grants（YAML 往返不丢）", async () => {
    const { parseWorkflow } = await import("../resources/workflow-engine/engine/models.js");
    const parsed = await parseWorkflow(`apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: g
spec:
  grants:
    - resource: "mcp://peer-a/pg"
      reason: why
      onMissing: skip
  steps:
    - id: s1
      type: script
      run: "x"
`);
    const grants = (parsed as { spec?: { grants?: unknown[] } }).spec?.grants;
    expect(grants).toEqual([{ resource: "mcp://peer-a/pg", reason: "why", onMissing: "skip" }]);
  });
});

describe("preflightResourceGrants", () => {
  const ALLOW_ALL = [layer("global", { mcp: { allow: ["mcp://peer-a/*"] }, tool: { allow: ["tool://local/kb.search"] } })];

  it("未声明 grants → 无 issue", () => {
    const r = preflightResourceGrants(wf(`  steps: []`), { layers: [] });
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
  });

  it("未授权 → grant_missing(error)，reason 指向具体层", () => {
    const r = preflightResourceGrants(BASE_YAML, { layers: [] });
    expect(r.ok).toBe(false);
    expect(r.issues).toHaveLength(2);
    for (const i of r.issues) {
      expect(i.code).toBe("grant_missing");
      expect(i.severity).toBe("error");
    }
    expect(r.reasons.get("mcp://peer-a/postgres")).toBe("not-granted");
  });

  it("已授权 → 通过", () => {
    const r = preflightResourceGrants(BASE_YAML, { layers: ALLOW_ALL });
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.reasons.get("mcp://peer-a/postgres")).toBe("granted:global");
  });

  it("被 deny 的 URI → reason=denied:<tier>，文案带 why", () => {
    const layers = [
      layer("global", { mcp: { allow: ["mcp://peer-a/*"], deny: ["mcp://peer-a/postgres"] } }),
      layer("tool", undefined),
      layer("project", { tool: { allow: ["tool://local/kb.search"] } }),
    ];
    const r = preflightResourceGrants(BASE_YAML, { layers });
    const pg = r.issues.find((i) => i.resource === "mcp://peer-a/postgres");
    expect(pg?.reason).toBe("denied:global");
    expect(pg?.messageParts[0].template).toBe(GRANT_PREFLIGHT_TEMPLATES.grantMissingWhy);
    expect(r.issues.filter((i) => i.resource === "tool://local/kb.search")).toHaveLength(0);
  });

  it("managed 天花板导致 not-in-managed-ceiling", () => {
    const r = preflightResourceGrants(BASE_YAML, {
      layers: ALLOW_ALL,
      managed: { rules: { mcp: { allow: ["mcp://peer-a/other"] } } },
    });
    const pg = r.issues.find((i) => i.resource === "mcp://peer-a/postgres");
    expect(pg?.reason).toBe("not-in-managed-ceiling");
    const kb = r.issues.find((i) => i.resource === "tool://local/kb.search");
    expect(kb).toBeUndefined();
  });

  it("managed 读失败 → 全部 grant_missing", () => {
    const r = preflightResourceGrants(BASE_YAML, { layers: ALLOW_ALL, managed: { readFailed: true } });
    expect(r.issues).toHaveLength(2);
    expect(r.reasons.get("tool://local/kb.search")).toBe("managed-policy-unreadable");
  });

  it("URI 非法 → grant_missing/fail-closed，不去猜", () => {
    const r = preflightResourceGrants(wf(`  grants:\n    - resource: "not a uri"\n  steps: []`), { layers: [] });
    expect(r.issues[0].reason).toBe("malformed-uri");
    expect(r.issues[0].severity).toBe("error");
  });

  it("distance 与 authority 不自洽 → grant_kind_mismatch", () => {
    const r = preflightResourceGrants(
      wf(`  grants:\n    - resource: "mcp://peer-a/pg"\n      distance: local\n  steps: []`),
      { layers: ALLOW_ALL },
    );
    expect(r.issues[0].code).toBe("grant_kind_mismatch");
    expect(r.issues[0].messageParts[0].template).toBe(GRANT_PREFLIGHT_TEMPLATES.kindMismatch);
  });

  it("distance 自洽时不报 mismatch", () => {
    const r = preflightResourceGrants(
      wf(`  grants:\n    - resource: "mcp://peer-a/pg"\n      distance: remote\n  steps: []`),
      { layers: ALLOW_ALL },
    );
    expect(r.ok).toBe(true);
  });

  it("onMissing=skip / require-approval 把 error 降为 warning", () => {
    const skip = preflightResourceGrants(
      wf(`  grants:\n    - resource: "mcp://peer-a/pg"\n      onMissing: skip\n  steps: []`),
      { layers: [] },
    );
    expect(skip.ok).toBe(true);
    expect(skip.issues[0].severity).toBe("warning");

    const appr = preflightResourceGrants(
      wf(`  grants:\n    - resource: "mcp://peer-a/pg"\n      onMissing: require-approval\n  steps: []`),
      { layers: [] },
    );
    expect(appr.ok).toBe(true);
    expect(appr.issues[0].severity).toBe("warning");

    const deny = preflightResourceGrants(
      wf(`  grants:\n    - resource: "mcp://peer-a/pg"\n      onMissing: deny\n  steps: []`),
      { layers: [] },
    );
    expect(deny.ok).toBe(false);
  });

  it("不传 discovered → 不报 resource_missing（发现能力未落地，见注释）", () => {
    const r = preflightResourceGrants(BASE_YAML, { layers: ALLOW_ALL });
    expect(r.ok).toBe(true);
  });

  it("传 discovered 但资源不在其中 → resource_missing", () => {
    const r = preflightResourceGrants(BASE_YAML, {
      layers: ALLOW_ALL,
      discovered: ["tool://local/kb.search"],
    });
    expect(r.ok).toBe(false);
    const pg = r.issues.find((i) => i.resource === "mcp://peer-a/postgres");
    expect(pg?.code).toBe("resource_missing");
    expect(pg?.reason).toBe("not-discovered");
  });

  it("resource_missing 也受 onMissing 降级", () => {
    const r = preflightResourceGrants(
      wf(`  grants:\n    - resource: "mcp://peer-a/pg"\n      onMissing: skip\n  steps: []`),
      { layers: ALLOW_ALL, discovered: [] },
    );
    expect(r.ok).toBe(true);
    expect(r.issues[0].code).toBe("resource_missing");
    expect(r.issues[0].severity).toBe("warning");
  });

  it("YAML 解析不了时不报错（交由概念阶段处理）", () => {
    expect(preflightResourceGrants("::: bad :::", { layers: [] }).ok).toBe(true);
  });
});

describe("preflightWorkflow 集成", () => {
  const layers = [layer("global", { mcp: { allow: ["mcp://peer-a/*"] }, tool: { allow: ["tool://local/kb.search"] } })];

  it("不传 grants 参数 → 行为与原来一致（不报资源问题）", () => {
    expect(preflightWorkflow(BASE_YAML).ok).toBe(true);
  });

  it("传 grants 且全部授权 → 通过", () => {
    expect(preflightWorkflow(BASE_YAML, undefined, null, { layers }).ok).toBe(true);
  });

  it("传 grants 且有未授权 → concept 阶段失败", () => {
    const r = preflightWorkflow(BASE_YAML, undefined, null, { layers: [] });
    expect(r.ok).toBe(false);
    expect(r.conceptOk).toBe(false);
    expect(r.physicalOk).toBe(false);
    expect(r.issues.some((i) => i.path === "spec.grants")).toBe(true);
  });

  it("issue 携带 messageParts 供 UI 本地化", () => {
    const r = preflightWorkflow(BASE_YAML, undefined, null, { layers: [] });
    const gi = r.issues.find((i) => i.path === "spec.grants");
    expect(gi?.messageParts?.length).toBeGreaterThan(0);
    expect(gi?.message.length).toBeGreaterThan(0);
  });

  it("资源检查在物理阶段之前（资源没授就不必解析路由）", () => {
    const wfSettings = { capabilityBindings: [], routeBindings: [] } as never;
    const r = preflightWorkflow(BASE_YAML, wfSettings, null, { layers: [] });
    expect(r.physicalOk).toBe(false);
    expect(r.issues.every((i) => i.path === "spec.grants")).toBe(true);
  });
});

describe("i18n 源键清单", () => {
  it("模板键与 kind 标签齐全", () => {
    expect(grantPreflightTemplateKeys()).toEqual(Object.values(GRANT_PREFLIGHT_TEMPLATES));
    expect(Object.keys(RESOURCE_KIND_LABELS)).toEqual(["tool", "mcp", "agent", "workflow"]);
    for (const v of Object.values(RESOURCE_KIND_LABELS)) expect(v.length).toBeGreaterThan(0);
  });
});