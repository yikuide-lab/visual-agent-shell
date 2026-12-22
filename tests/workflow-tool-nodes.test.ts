import { describe, expect, it } from "vitest";
import * as YAML from "yaml";
import {
  addCapabilityToolToYaml,
  allocateToolStepId,
  capabilityToolNodeType,
  upsertWorkflowGrant,
} from "../src/shared/workflow-tool-nodes";
import { hitTestNode } from "../src/shared/workflow-canvas";
import { extractConceptualSteps } from "../src/shared/workflow-cdm";
import type { CapabilityToolEntry } from "../src/shared/capability-tool-catalog";

const baseYaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: plan
`;

function entry(over: Partial<CapabilityToolEntry> = {}): CapabilityToolEntry {
  return {
    id: "tool://local/web.search",
    kind: "tool",
    title: "web.search",
    domainIds: ["general"],
    category: "工具",
    tags: [],
    uri: "tool://local/web.search",
    availability: "ready",
    operations: [{ name: "search", risk: "read" }],
    ...over,
  };
}

function stepsOf(yaml: string) {
  return extractConceptualSteps(YAML.parse(yaml));
}

describe("capability tool → workflow node", () => {
  it("maps kinds to engine step types", () => {
    expect(capabilityToolNodeType(entry())).toBe("use");
    expect(capabilityToolNodeType(entry({ kind: "mcp", id: "mcp://local/x" }))).toBe("use");
    expect(capabilityToolNodeType(entry({ kind: "skill", id: "/s/review" }))).toBe("task");
    expect(capabilityToolNodeType(entry({ kind: "knowledge", id: "step:knowledge" }))).toBe("knowledge");
    expect(capabilityToolNodeType(entry({ kind: "model", id: "p/m" }))).toBe("llm");
  });

  it("creates a use node with operation/args and declares a grant", () => {
    const r = addCapabilityToolToYaml(baseYaml, entry());
    const steps = stepsOf(r.yaml);
    const added = steps.find((s) => s.id === r.id)!;
    expect(added.type).toBe("use");
    expect(added.resource).toBe("tool://local/web.search");
    expect(added.action).toBe("invoke");
    expect(added.with?.operation).toBe("search");
    expect(added.with?.args).toMatchObject({ query: "$PROBLEM" });
    const doc = YAML.parse(r.yaml) as { spec?: { grants?: Array<{ resource: string }> } };
    expect(doc.spec?.grants?.[0]?.resource).toBe("tool://local/web.search");
    expect(r.grantAdded).toBe(true);
  });

  it("mcp node keeps operation empty for the inspector/tools-list", () => {
    const mcp = entry({
      id: "mcp://local/vas-browser",
      kind: "mcp",
      title: "vas-browser",
      uri: "mcp://local/vas-browser",
      operations: undefined,
    });
    const r = addCapabilityToolToYaml(baseYaml, mcp);
    const added = stepsOf(r.yaml).find((s) => s.id === r.id)!;
    expect(added.resource).toBe("mcp://local/vas-browser");
    expect(added.action).toBe("invoke");
    expect(added.with?.operation).toBeUndefined();
  });

  it("skill node becomes task with inputs.skills, relative to cwd", () => {
    const skill = entry({
      id: "/repo/.agents/skills/review",
      kind: "skill",
      title: "review",
      uri: undefined,
      operations: undefined,
    });
    const r = addCapabilityToolToYaml(baseYaml, skill, { cwd: "/repo" });
    const added = stepsOf(r.yaml).find((s) => s.id === r.id)!;
    expect(added.type).toBe("task");
    expect(added.inputs?.skills).toBe(".agents/skills/review");
    expect(added.prompt).toContain("$PROBLEM");
    expect(r.grantAdded).toBe(false);
  });

  it("knowledge node carries query/scope/limit", () => {
    const kb = entry({
      id: "step:knowledge",
      kind: "knowledge",
      title: "知识检索",
      uri: undefined,
      operations: undefined,
      category: "知识",
    });
    const r = addCapabilityToolToYaml(baseYaml, kb);
    const added = stepsOf(r.yaml).find((s) => s.id === r.id)!;
    expect(added.type).toBe("knowledge");
    expect(added.query).toBe("$PROBLEM");
    expect(added.scope).toBe("project");
    expect(added.limit).toBe(5);
  });

  it("model node becomes llm; pin is applied later by the design overlay", () => {
    const model = entry({
      id: "p1/coder",
      kind: "model",
      title: "P1 / coder",
      uri: undefined,
      operations: undefined,
      modelRoute: "p1/coder",
      category: "模型",
    });
    const r = addCapabilityToolToYaml(baseYaml, model);
    const added = stepsOf(r.yaml).find((s) => s.id === r.id)!;
    expect(added.type).toBe("llm");
    expect(added.prompt).toBe("$PROBLEM");
    expect(r.grantAdded).toBe(false);
  });

  it("workflow entry becomes a sub_workflow node with ref, no grant", () => {
    const wf = entry({
      id: "workflow://local/summarize",
      kind: "workflow",
      title: "summarize",
      uri: "workflow://local/summarize",
      operations: [{ name: "invoke" }],
    });
    const r = addCapabilityToolToYaml(baseYaml, wf);
    const added = stepsOf(r.yaml).find((s) => s.id === r.id)!;
    expect(added.type).toBe("sub_workflow");
    expect(added.ref).toBe("summarize");
    expect(r.grantAdded).toBe(false);
    const doc = YAML.parse(r.yaml) as { spec?: { grants?: unknown[] } };
    expect(doc.spec?.grants).toBeUndefined();
  });

  it("agent entry carries its persona into with.prompt and declares a grant", () => {
    const agent = entry({
      id: "agent://local/sub-writer",
      kind: "agent",
      title: "Writer",
      uri: "agent://local/sub-writer",
      operations: [{ name: "prompt" }],
      meta: { rolePrompt: "You are a writer." },
    });
    const r = addCapabilityToolToYaml(baseYaml, agent);
    const added = stepsOf(r.yaml).find((s) => s.id === r.id)!;
    expect(added.type).toBe("use");
    expect(added.resource).toBe("agent://local/sub-writer");
    expect(added.with?.prompt).toContain("You are a writer.");
    expect(added.with?.prompt).toContain("$PROBLEM");
    expect(r.grantAdded).toBe(true);
  });

  it("targetStepId inserts after the node via deps", () => {
    const r = addCapabilityToolToYaml(baseYaml, entry(), { targetStepId: "plan" });
    const added = stepsOf(r.yaml).find((s) => s.id === r.id)!;
    expect(added.deps).toEqual(["plan"]);
  });

  it("allocates prefixed unique ids and dedupes grants", () => {
    expect(allocateToolStepId([{ id: "web-search-2" }], entry())).toBe("web-search-3");
    const once = upsertWorkflowGrant(baseYaml, { resource: "tool://local/web.search" });
    const twice = upsertWorkflowGrant(once, {
      resource: "tool://local/web.search",
      reason: "updated",
    });
    const doc = YAML.parse(twice) as { spec?: { grants?: Array<{ resource: string }> } };
    expect(doc.spec?.grants).toHaveLength(1);
  });
});

describe("hitTestNode", () => {
  const positions = new Map([
    ["a", { x: 0, y: 0 }],
    ["b", { x: 200, y: 0 }],
  ]);

  it("hits inside padded node bounds and picks nearest centre", () => {
    expect(hitTestNode(positions, 100, 60, { x: 50, y: 30 })).toBe("a");
    expect(hitTestNode(positions, 100, 60, { x: 205, y: 30 })).toBe("b");
    // 两节点之间空白：仍命中 a 的 8px 外扩容差之外时应为 null
    expect(hitTestNode(positions, 100, 60, { x: 150, y: 30 })).toBeNull();
  });

  it("returns null outside every node", () => {
    expect(hitTestNode(positions, 100, 60, { x: 500, y: 300 })).toBeNull();
  });
});
