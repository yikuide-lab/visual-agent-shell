import { describe, expect, it } from "vitest";
import {
  checkToolDrop,
  dropSuppressionKey,
  dropTargetKind,
  type ToolDropCompatInput,
} from "../src/shared/workflow-tool-compat";
import {
  clearDropSuppressions,
  isDropSuppressed,
  readDropSuppressions,
  suppressDrop,
} from "../src/shared/workflow-drop-prefs";
import type { CapabilityToolEntry } from "../src/shared/capability-tool-catalog";
import type { ConceptualStep } from "../src/shared/workflow-cdm";

function tool(over: Partial<CapabilityToolEntry> = {}): CapabilityToolEntry {
  return {
    id: "tool://local/web.search",
    kind: "tool",
    title: "web.search",
    domainIds: ["general"],
    category: "工具",
    tags: [],
    uri: "tool://local/web.search",
    availability: "ready",
    ...over,
  };
}

const llmStep: ConceptualStep = {
  id: "plan",
  type: "llm",
  deps: [],
  role: "analysis",
  domain: "general",
};
const scriptStep: ConceptualStep = { id: "run", type: "script", deps: [], run: "echo" };

function check(over: Partial<ToolDropCompatInput>) {
  return checkToolDrop({
    tool: tool(),
    target: { kind: "canvas" },
    steps: [llmStep, scriptStep],
    ...over,
  });
}

describe("tool drop compatibility", () => {
  it("model on LLM node is ok; on script node blocked with insert suggestions", () => {
    const model = tool({
      id: "p1/coder",
      kind: "model",
      title: "P1 / coder",
      uri: undefined,
      modelRoute: "p1/coder",
      category: "模型",
      tags: ["analysis"],
      domainIds: ["general"],
    });
    expect(
      check({ tool: model, target: { kind: "node", step: llmStep } }).level,
    ).toBe("ok");
    const blocked = check({ tool: model, target: { kind: "node", step: scriptStep } });
    expect(blocked.level).toBe("blocked");
    expect(blocked.code).toBe("model.on_non_llm");
    expect(blocked.suggestions.map((s) => s.id)).toContain("add-after");
  });

  it("model with missing key or disabled is blocked", () => {
    const needs = tool({
      id: "p1/x",
      kind: "model",
      modelRoute: "p1/x",
      availability: "needs-config",
      tags: ["analysis"],
    });
    expect(check({ tool: needs }).code).toBe("model.needs_provider_key");
    const off = tool({ id: "p1/y", kind: "model", modelRoute: "p1/y", availability: "disabled" });
    expect(check({ tool: off }).code).toBe("model.disabled");
  });

  it("model role/domain mismatch is a warning", () => {
    const model = tool({
      id: "p1/coder",
      kind: "model",
      modelRoute: "p1/coder",
      tags: ["coding"],
      domainIds: ["software-dev"],
    });
    expect(
      check({ tool: model, target: { kind: "node", step: llmStep } }).code,
    ).toBe("model.capability_mismatch");
    const domain = check({
      tool: model,
      target: { kind: "node", step: { ...llmStep, role: "coding", domain: "finance" } },
    });
    expect(domain.code).toBe("model.domain_mismatch");
  });

  it("tool on LLM node is blocked; on canvas is ok", () => {
    expect(check({ target: { kind: "node", step: llmStep } }).code).toBe("tool.on_llm");
    expect(check({ target: { kind: "canvas" } }).level).toBe("ok");
  });

  it("disabled MCP / unconfigured notifier / duplicate / missing operation", () => {
    const mcp = tool({
      id: "mcp://local/x",
      kind: "mcp",
      title: "x",
      uri: "mcp://local/x",
      availability: "disabled",
      operations: [{ name: "query" }],
    });
    expect(check({ tool: mcp }).code).toBe("tool.mcp_disabled");

    const mail = tool({
      id: "tool://local/notify.email",
      title: "notify.email",
      category: "通知",
      uri: "tool://local/notify.email",
      availability: "needs-config",
    });
    expect(check({ tool: mail }).code).toBe("notifier.unconfigured");

    expect(check({ declaredGrantUris: [] }).code).toBe("tool.mcp_ungranted");
    expect(check({ isGranted: () => false }).code).toBe("tool.mcp_ungranted");

    const dupSteps: ConceptualStep[] = [
      { id: "search-1", type: "use", deps: [], resource: "tool://local/web.search" },
    ];
    expect(check({ steps: dupSteps }).code).toBe("tool.duplicate");

    const mcpNoOps = tool({
      id: "mcp://local/y",
      kind: "mcp",
      title: "y",
      uri: "mcp://local/y",
      operations: [],
    });
    expect(check({ tool: mcpNoOps }).code).toBe("tool.missing_operation");
  });

  it("declared wildcard grants cover concrete resource URIs", () => {
    const mcp = tool({
      id: "mcp://peer-a/postgres",
      kind: "mcp",
      title: "postgres",
      uri: "mcp://peer-a/postgres",
      operations: [{ name: "query" }],
    });
    const r = check({ tool: mcp, declaredGrantUris: ["mcp://peer-a/*"] });
    expect(r.code).not.toBe("tool.mcp_ungranted");
    expect(r.level).toBe("ok");
  });

  it("skill disabled is a warning; ready skill is ok", () => {
    const skill = tool({
      id: "/repo/.agents/skills/review",
      kind: "skill",
      title: "review",
      uri: undefined,
      availability: "disabled",
    });
    expect(check({ tool: skill }).code).toBe("skill.disabled");
    expect(check({ tool: { ...skill, availability: "ready" } }).level).toBe("ok");
  });
});

describe("drop suppression prefs", () => {
  function memStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
  }

  it("suppresses per code+toolKind+targetKind and clears", () => {
    const storage = memStorage();
    expect(isDropSuppressed("tool.on_llm", "mcp", "llm", storage)).toBe(false);
    suppressDrop("tool.on_llm", "mcp", "llm", storage);
    expect(isDropSuppressed("tool.on_llm", "mcp", "llm", storage)).toBe(true);
    expect(isDropSuppressed("tool.on_llm", "tool", "llm", storage)).toBe(false);
    expect(readDropSuppressions(storage).size).toBe(1);
    clearDropSuppressions(storage);
    expect(readDropSuppressions(storage).size).toBe(0);
  });

  it("key and target kind are stable", () => {
    expect(dropSuppressionKey("model.on_non_llm", "model", "script")).toBe(
      "model.on_non_llm|model|script",
    );
    expect(dropTargetKind({ kind: "canvas" })).toBe("canvas");
    expect(dropTargetKind({ kind: "node", step: scriptStep })).toBe("script");
  });
});
