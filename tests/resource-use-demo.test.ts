// @vitest-environment node
/**
 * 示例工作流 `resources/workflow-templates/resource-use-demo.yaml` 的端到端守卫。
 *
 * 它同时演示了两条轨道（声明式 `spec.grants` + 运行时 `use` 步骤），
 * 所以它本身是最有价值的契约样本：示例一坏，用户照着抄就坏了。
 *
 * 四条断言线：
 * 1. 引擎概念校验必须过（YAML 写错立刻暴露）
 * 2. **未授权必须阻断** —— 证明 `spec.grants` 不会自我授权
 * 3. `onMissing: skip` 的那条降级为 warning、其余仍阻断
 * 4. 授权齐全后必须通过
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateWorkflowYamlLive } from "../src/renderer/workflow-live-validate";
import { preflightResourceGrants } from "../src/renderer/workflow-grant-preflight";
import type { ResourceGrantLayer } from "../src/shared/resource-grants";

const YAML_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "resources",
  "workflow-templates",
  "resource-use-demo.yaml",
);
const yaml = fs.readFileSync(YAML_PATH, "utf8");

const layer = (tier: ResourceGrantLayer["tier"], rules: ResourceGrantLayer["rules"]): ResourceGrantLayer => ({ tier, rules });

const ALL_GRANTED = [
  layer("builtin", { tool: { allow: ["tool://local/kb.search"] } }),
  layer("project", { mcp: { allow: ["mcp://peer-a/*"] }, workflow: { allow: ["workflow://local/summarize"] } }),
];
const DISCOVERED = ["tool://local/kb.search", "mcp://peer-a/postgres", "workflow://local/summarize"];

describe("示例工作流：概念校验", () => {
  it("引擎校验必须全过", () => {
    const live = validateWorkflowYamlLive(yaml);
    expect(live.parseError).toBeUndefined();
    expect(live.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(live.ok).toBe(true);
  });

  it("确实同时用到了两类资源（tool 近程 + mcp 远程 + workflow 子工作流）", () => {
    expect(yaml).toContain("type: use");
    expect(yaml).toContain('resource: "tool://local/kb.search"');
    expect(yaml).toContain('resource: "mcp://peer-a/postgres"');
    expect(yaml).toContain('resource: "workflow://local/summarize"');
    expect(yaml).toContain("action: discover");
    expect(yaml).toContain("action: invoke");
  });
});

describe("示例工作流：声明 ≠ 授权", () => {
  it("零授权 → 阻断（示例自身不能成为后门）", () => {
    const r = preflightResourceGrants(yaml, { layers: [] });
    expect(r.ok).toBe(false);
    expect(r.issues.length).toBeGreaterThanOrEqual(3);
    for (const i of r.issues) expect(i.code).toBe("grant_missing");
  });

  it("onMissing=skip 的降级为 warning，其余仍 error", () => {
    const r = preflightResourceGrants(yaml, { layers: [] });
    const pg = r.issues.find((i) => i.resource === "mcp://peer-a/postgres");
    const wf = r.issues.find((i) => i.resource === "workflow://local/summarize");
    expect(pg?.severity).toBe("warning");
    expect(pg?.onMissing).toBe("skip");
    expect(wf?.severity).toBe("error");
    expect(wf?.onMissing).toBe("deny");
    expect(r.ok).toBe(false); // 还有 error 级 → 仍阻断
  });

  it("只授一半 → 仍阻断，且指出缺哪条", () => {
    const r = preflightResourceGrants(yaml, {
      layers: [layer("project", { mcp: { allow: ["mcp://peer-a/*"] } })],
      discovered: DISCOVERED,
    });
    expect(r.ok).toBe(false);
    const missing = r.issues.filter((i) => i.code === "grant_missing").map((i) => i.resource).sort();
    expect(missing).toEqual(["tool://local/kb.search", "workflow://local/summarize"]);
  });
});

describe("示例工作流：授权齐全即可运行", () => {
  it("全授权 + 全部可达 → 通过", () => {
    const r = preflightResourceGrants(yaml, { layers: ALL_GRANTED, discovered: DISCOVERED });
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("全授权但远端离线（不在 discovered）→ 仅报那一条 resource_missing", () => {
    const r = preflightResourceGrants(yaml, {
      layers: ALL_GRANTED,
      discovered: DISCOVERED.filter((u) => !u.startsWith("mcp://")),
    });
    const missing = r.issues.filter((i) => i.code === "resource_missing");
    expect(missing.map((i) => i.resource)).toEqual(["mcp://peer-a/postgres"]);
    // 因为那条声明了 onMissing: skip，整体不阻断
    expect(r.ok).toBe(true);
  });

  it("managed 天花板压掉 workflow 资源 → 阻断", () => {
    const r = preflightResourceGrants(yaml, {
      layers: ALL_GRANTED,
      managed: { rules: { workflow: { allow: ["workflow://local/other"] } } },
      discovered: DISCOVERED,
    });
    expect(r.ok).toBe(false);
    expect(r.reasons.get("workflow://local/summarize")).toBe("not-in-managed-ceiling");
  });
});
