import { describe, expect, it } from "vitest";
import {
  detectTextContentType,
  looksLikeMarkdown,
  tryParseJsonValue,
} from "../src/shared/content-type-detect";

describe("content-type-detect", () => {
  it("JSON 对象/数组优先识别为 json", () => {
    expect(detectTextContentType('{"a":1}')).toBe("json");
    expect(detectTextContentType("[\n  1,\n  2\n]")).toBe("json");
    expect(tryParseJsonValue('{"ok":true}')).toEqual({ ok: true });
  });

  it("JSON 标量与非法 JSON 不视为 json", () => {
    expect(detectTextContentType('"just a string"')).toBe("plain");
    expect(detectTextContentType("42")).toBe("plain");
    expect(detectTextContentType("{not json")).toBe("plain");
    expect(tryParseJsonValue("{not")).toBeUndefined();
  });

  it("Markdown 启发：标题 / 列表 / 围栏", () => {
    expect(looksLikeMarkdown("# 报告\n\n正文")).toBe(true);
    expect(
      looksLikeMarkdown("- 一项\n- 二项\n"),
    ).toBe(true);
    expect(
      detectTextContentType("```ts\nconst x = 1;\n```\n"),
    ).toBe("markdown");
  });

  it("短纯文本为 plain；字段名 markdown 可兜底", () => {
    expect(detectTextContentType("已生成报告")).toBe("plain");
    expect(detectTextContentType("hello world")).toBe("plain");
    expect(detectTextContentType("一段普通说明文字", "markdown")).toBe("markdown");
  });
});
