import { describe, expect, it } from "vitest";
import { extractBindProposalJson } from "../src/shared/vas-agent-parse";

describe("extractBindProposalJson", () => {
  it("从 fenced JSON 提取 bindings", () => {
    const reply = [
      "建议如下：",
      "```json",
      JSON.stringify({
        domainId: "general",
        bindings: [{ capability: "coding", difficulty: "hard", models: ["openai/gpt-4.1"] }],
        suggestionMode: true,
        layer: "L0",
      }),
      "```",
    ].join("\n");
    const obj = extractBindProposalJson(reply);
    expect(obj?.domainId).toBe("general");
    expect(Array.isArray(obj?.bindings)).toBe(true);
    expect((obj?.bindings as unknown[]).length).toBe(1);
  });

  it("无 bindings 或非法 JSON 返回 null", () => {
    expect(extractBindProposalJson("没有提案")).toBeNull();
    expect(extractBindProposalJson("```json\n{not json}\n```")).toBeNull();
    expect(extractBindProposalJson('```json\n{"domainId":"x"}\n```')).toBeNull();
  });
});
