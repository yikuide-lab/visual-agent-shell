import { describe, expect, it } from "vitest";
import {
  buildJevClassifyPrompt,
  parseJevDifficultyResponse,
} from "../src/shared/jev-classify";
import {
  sanitizeIntentJevClassifier,
  sanitizeIntentRouteSettings,
} from "../src/shared/intent-routes";

describe("parseJevDifficultyResponse", () => {
  it("解析纯 JSON", () => {
    expect(parseJevDifficultyResponse('{"difficulty":"hard"}')).toBe("hard");
    expect(parseJevDifficultyResponse('{"difficulty":"easy"}')).toBe("easy");
    expect(parseJevDifficultyResponse('{"difficulty":"standard"}')).toBe("standard");
  });

  it("解析 markdown fence 与夹杂文本", () => {
    expect(
      parseJevDifficultyResponse('Here:\n```json\n{"difficulty":"hard"}\n```\n'),
    ).toBe("hard");
    expect(parseJevDifficultyResponse('prefix {"difficulty":"easy"} suffix')).toBe("easy");
  });

  it("裸词回落；非法返回 null", () => {
    expect(parseJevDifficultyResponse("HARD")).toBe("hard");
    expect(parseJevDifficultyResponse("")).toBeNull();
    expect(parseJevDifficultyResponse('{"difficulty":"extreme"}')).toBeNull();
  });
});

describe("buildJevClassifyPrompt", () => {
  it("含 system 与用户问题", () => {
    const p = buildJevClassifyPrompt("实现登录页");
    expect(p).toContain("difficulty");
    expect(p).toContain("实现登录页");
  });
});

describe("sanitizeIntentJevClassifier", () => {
  it("启用需保留 model；双空则 undefined", () => {
    expect(sanitizeIntentJevClassifier(undefined)).toBeUndefined();
    expect(sanitizeIntentJevClassifier({ enabled: false })).toBeUndefined();
    expect(sanitizeIntentJevClassifier({ enabled: true, model: "p/m" })).toEqual({
      enabled: true,
      model: "p/m",
    });
    expect(
      sanitizeIntentJevClassifier({ enabled: true, model: "p/m", fallbackKeywords: false }),
    ).toMatchObject({ fallbackKeywords: false });
  });

  it("sanitizeIntentRouteSettings 透传 classifier", () => {
    const s = sanitizeIntentRouteSettings({
      profiles: [],
      classifier: { enabled: true, model: "local/jev-tiny" },
    });
    expect(s.classifier).toEqual({ enabled: true, model: "local/jev-tiny" });
  });
});
