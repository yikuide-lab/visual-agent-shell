import { describe, expect, it } from "vitest";
import {
  applySubAgentProposal,
  enrichSubAgentProposal,
  extractSubAgentProposalJson,
  formatSubAgentModelContext,
  formatSubAgentsContext,
  groupSubAgentsByDomain,
  highlightSearchMatch,
  listProviderModelEntries,
  mergeSubAgentsProposal,
  removeVasSubAgent,
  sanitizeVasSubAgents,
  searchVasAgentHistory,
  SUBAGENT_DOMAIN_UNGROUPED,
  upsertVasSubAgent,
} from "../src/shared/vas-agent-subagents";

describe("vas-agent subagents", () => {
  it("sanitize 接受 rolePrompt / systemPrompt / preferredModels 别名", () => {
    const list = sanitizeVasSubAgents([
      {
        id: "sub-a",
        name: "文案子代理",
        systemPrompt: "写清爽文案",
        preferredModels: ["openai/gpt-4.1"],
        role: "文案",
        tags: ["writing"],
      },
      { name: "坏", rolePrompt: "" },
    ]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: "sub-a",
      name: "文案子代理",
      rolePrompt: "写清爽文案",
      preferredModel: "openai/gpt-4.1",
      role: "文案",
      tags: ["writing"],
    });
  });

  it("extract 提案 JSON 与 merge/replace", () => {
    const reply = `好的，建议如下：\n\`\`\`json\n{"subAgents":[{"id":"sub-dev","name":"开发子代理","rolePrompt":"写稳健代码","preferredModel":"anthropic/claude"}],"mode":"merge"}\n\`\`\``;
    const proposal = extractSubAgentProposalJson(reply);
    expect(proposal?.subAgents).toHaveLength(1);
    expect(proposal?.mode).toBe("merge");

    const merged = applySubAgentProposal(
      [{ id: "sub-old", name: "旧", rolePrompt: "x" }],
      proposal!,
    );
    expect(merged.map((s) => s.id).sort()).toEqual(["sub-dev", "sub-old"]);

    const replaced = mergeSubAgentsProposal([], proposal!.subAgents, "replace");
    expect(replaced).toHaveLength(1);
  });

  it("listProviderModelEntries：Record 可用；禁止对 Record 调 filter", () => {
    const record = {
      "gpt-4.1": { enabled: true, priceTier: "standard" },
      "o3-mini": { enabled: false },
    };
    // 回归：旧写法 `(e.models ?? []).filter` 在 Record 上会 TypeError
    expect(() => (record as unknown as unknown[]).filter(() => true)).toThrow(/filter is not a function|not a function/);
    const entries = listProviderModelEntries(record);
    expect(entries.map(([id]) => id).sort()).toEqual(["gpt-4.1", "o3-mini"]);
    expect(listProviderModelEntries([{ id: "legacy-a" }, "legacy-b"]).map(([id]) => id)).toEqual([
      "legacy-a",
      "legacy-b",
    ]);
    expect(listProviderModelEntries(null)).toEqual([]);
    expect(listProviderModelEntries("x")).toEqual([]);
  });

  it("formatSubAgentsContext 接受 Record 形态 models（非数组）", () => {
    const text = formatSubAgentsContext({
      providers: {
        openai: {
          id: "openai",
          enabled: true,
          plan: {
            usagePriority: 4,
            usageIntent: { preferFor: ["writing", "coding"], note: "均衡" },
          },
          models: {
            "gpt-4.1": { enabled: true, priceTier: "standard", capabilities: ["writing"] },
            "o3-mini": { enabled: false, priceTier: "premium" },
            "gpt-4o-mini": { priceTier: "free", tags: ["coding"] },
          },
        },
      },
      modelRoutes: [{ value: "openai/gpt-4.1", label: "gpt-4.1" }],
      subAgents: [{ id: "sub-copy", name: "文案", rolePrompt: "写文案" }],
    });
    expect(text).toContain("已保存子代理=1");
    expect(text).toContain("prefer=writing,coding");
    expect(text).toContain("模型 openai/gpt-4.1: priceTier=standard tags=writing");
    expect(text).toContain("模型 openai/gpt-4o-mini: priceTier=free tags=coding");
    expect(text).not.toContain("o3-mini");
    // 面板入口同样不因 Record 崩溃
    expect(() =>
      formatSubAgentModelContext(
        {
          openai: {
            id: "openai",
            enabled: true,
            models: { "gpt-4.1": { enabled: true, priceTier: "standard" } },
          },
        },
        [{ value: "openai/gpt-4.1" }],
      ),
    ).not.toThrow();
  });

  it("sanitize 接受可选 domain / domainId；非法或缺失则省略", () => {
    const list = sanitizeVasSubAgents([
      {
        id: "sub-a",
        name: "文案",
        rolePrompt: "写文案",
        domain: "software-dev",
      },
      {
        id: "sub-b",
        name: "通用",
        rolePrompt: "通用",
        domainId: "General",
      },
      {
        id: "sub-c",
        name: "坏域",
        rolePrompt: "x",
        domain: "Not Valid!",
      },
      { id: "sub-d", name: "无域", rolePrompt: "y" },
    ]);
    expect(list.find((a) => a.id === "sub-a")?.domain).toBe("software-dev");
    expect(list.find((a) => a.id === "sub-b")?.domain).toBe("general");
    expect(list.find((a) => a.id === "sub-c")).not.toHaveProperty("domain");
    expect(list.find((a) => a.id === "sub-d")).not.toHaveProperty("domain");
  });

  it("groupSubAgentsByDomain 按目录顺序分组，未分类殿后", () => {
    const groups = groupSubAgentsByDomain(
      [
        { id: "a", name: "A", rolePrompt: "a", domain: "software-dev" },
        { id: "b", name: "B", rolePrompt: "b" },
        { id: "c", name: "C", rolePrompt: "c", domain: "general" },
        { id: "d", name: "D", rolePrompt: "d", domain: "custom-x" },
      ],
      ["general", "software-dev"],
    );
    expect(groups.map((g) => g.domainId)).toEqual([
      "general",
      "software-dev",
      "custom-x",
      SUBAGENT_DOMAIN_UNGROUPED,
    ]);
    expect(groups[0]!.agents.map((a) => a.id)).toEqual(["c"]);
    expect(groups[groups.length - 1]!.agents.map((a) => a.id)).toEqual(["b"]);
  });

  it("upsert 整项覆盖：清空可选字段从持久化删除", () => {
    const existing = [
      {
        id: "sub-a",
        name: "文案",
        rolePrompt: "写文案",
        icon: "✍️",
        tags: ["writing"],
        preferredModel: "openai/gpt-4.1",
        preferredModels: ["openai/gpt-4.1"],
        description: "旧描述",
      },
    ];
    const next = upsertVasSubAgent(existing, {
      id: "sub-a",
      name: "文案改",
      rolePrompt: "更简洁",
    });
    expect(next).toHaveLength(1);
    expect(next[0]).toEqual({
      id: "sub-a",
      name: "文案改",
      rolePrompt: "更简洁",
    });
    expect(next[0]).not.toHaveProperty("tags");
    expect(next[0]).not.toHaveProperty("icon");
    expect(next[0]).not.toHaveProperty("preferredModel");
    expect(next[0]).not.toHaveProperty("domain");

    const withDomain = upsertVasSubAgent(existing, {
      id: "sub-a",
      name: "文案",
      rolePrompt: "写文案",
      domain: "general",
    });
    expect(withDomain[0]).toMatchObject({ domain: "general" });
    const cleared = upsertVasSubAgent(withDomain, {
      id: "sub-a",
      name: "文案",
      rolePrompt: "写文案",
    });
    expect(cleared[0]).not.toHaveProperty("domain");
  });

  it("removeVasSubAgent 按 id 删除；缺失 id 原样", () => {
    const list = [
      { id: "sub-a", name: "A", rolePrompt: "a" },
      { id: "sub-b", name: "B", rolePrompt: "b" },
    ];
    expect(removeVasSubAgent(list, "sub-a").map((s) => s.id)).toEqual(["sub-b"]);
    expect(removeVasSubAgent(list, "missing")).toHaveLength(2);
  });

  it("局部 patch 提案：仅 id+字段可更新已有子代理", () => {
    const existing = [
      {
        id: "sub-dev",
        name: "开发子代理",
        rolePrompt: "写稳健代码",
        preferredModel: "anthropic/claude",
        tags: ["coding"],
      },
    ];
    const reply =
      '更新\n```json\n{"subAgents":[{"id":"sub-dev","name":"资深开发","tags":["coding","review"]}],"mode":"merge"}\n```';
    const raw = extractSubAgentProposalJson(reply);
    expect(raw).toBeTruthy();
    expect(raw!.subAgents).toHaveLength(0);
    expect(raw!.rawItems).toHaveLength(1);
    const enriched = enrichSubAgentProposal(existing, raw!);
    expect(enriched.subAgents[0]).toMatchObject({
      id: "sub-dev",
      name: "资深开发",
      rolePrompt: "写稳健代码",
      preferredModel: "anthropic/claude",
      tags: ["coding", "review"],
    });
    const applied = applySubAgentProposal(existing, raw!);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({
      id: "sub-dev",
      name: "资深开发",
      rolePrompt: "写稳健代码",
      tags: ["coding", "review"],
    });
  });

  it("全局搜索历史与高亮", () => {
    const hits = searchVasAgentHistory(
      [
        {
          threadKey: "chat",
          mode: "chat",
          messages: [
            { role: "user", content: "请做调研" },
            { role: "assistant", content: "调研计划：先扫竞品" },
          ],
        },
        {
          threadKey: "sub:sub-dev",
          mode: "chat",
          subAgentId: "sub-dev",
          messages: [{ role: "user", content: "重构模块" }],
        },
      ],
      "调研",
    );
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]!.snippet).toContain("调研");
    expect(highlightSearchMatch("调研计划", "调研")).toContain("<mark>调研</mark>");
  });
});
