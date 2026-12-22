import { describe, expect, it } from "vitest";
import {
  SETTINGS_SEARCH_INDEX,
  matchingLabelsInSection,
  matchingSections,
  matchesSearch,
  tokenizeQuery,
} from "../src/renderer/settings-search";

describe("settings-search match helpers", () => {
  it("tokenizes and ANDs case-insensitive substrings", () => {
    expect(tokenizeQuery("  API  Key ")).toEqual(["api", "key"]);
    expect(matchesSearch("token 日", "日 Token 上限", "daily budget")).toBe(true);
    expect(matchesSearch("token xyz", "日 Token 上限")).toBe(false);
    expect(matchesSearch("", "anything")).toBe(true);
  });

  it("matches sections by label / keywords", () => {
    expect(matchingSections("语言")).toContain("general");
    expect(matchingSections("language")).toContain("general");
    expect(matchingSections("mcp")).toContain("mcp");
    expect(matchingSections("zzzz-no-hit")).toEqual([]);
  });

  it("lists matching labels within a section", () => {
    const labels = matchingLabelsInSection("语言", "general");
    expect(labels.has("显示语言")).toBe(true);
    expect(labels.has("日 Token 上限")).toBe(false);
  });

  it("routes hub openers and feature toggles to centers / features", () => {
    expect(matchingSections("工作流中心")).toContain("centers");
    expect(matchingSections("内核中心")).toContain("centers");
    expect(matchingSections("时间大师")).toContain("features");
    expect(matchingSections("免费模型")).toContain("features");
    expect(matchingSections("token")).toContain("features");
    expect(matchingSections("中心")).toContain("centers");
    expect(matchingSections("模块")).toContain("features");
  });

  it("routes usagePriority / P5 keywords to providers", () => {
    expect(matchingSections("模型优先级")).toContain("providers");
    expect(matchingSections("P5")).toContain("providers");
    expect(matchingSections("usagePriority")).toContain("providers");
    const labels = matchingLabelsInSection("优先级", "providers");
    expect(labels.has("模型优先级")).toBe(true);
  });

  it("routes network proxy keywords to security / providers", () => {
    expect(matchingSections("网络代理")).toContain("security");
    expect(matchingSections("proxy")).toContain("security");
    expect(matchingSections("socks")).toContain("security");
    expect(matchingSections("useProxy")).toContain("providers");
    const labels = matchingLabelsInSection("代理", "security");
    expect(labels.has("网络代理")).toBe(true);
  });

  it("index covers every nav section id", () => {
    const sections = new Set(SETTINGS_SEARCH_INDEX.map((e) => e.section));
    for (const id of [
      "centers",
      "general",
      "appearance",
      "features",
      "kernels",
      "security",
      "workspace",
      "providers",
      "mcp",
      "skills",
      "plugins",
      "controlplane",
      "about",
    ]) {
      expect(sections.has(id as never)).toBe(true);
    }
  });
});
