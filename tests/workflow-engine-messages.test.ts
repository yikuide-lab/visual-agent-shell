import { describe, expect, it } from "vitest";
import { localizeEngineIssue } from "../src/shared/workflow-engine-messages";
import { renderReasonParts } from "../src/shared/route-suggest";
import { translate } from "../src/renderer/i18n";

describe("localizeEngineIssue", () => {
  it("精确英文句 → 中文模板", () => {
    const loc = localizeEngineIssue({ path: "metadata.name", message: "Name is required" });
    expect(loc.message).toBe("必须填写名称");
    expect(loc.messageParts[0]?.template).toBe("必须填写名称");
  });

  it("带参句：Dependency 前缀容错", () => {
    const loc = localizeEngineIssue({
      path: "spec.steps.a",
      message: 'Dependency "plan" not found',
    });
    expect(loc.message).toBe("找不到依赖「plan」");
    expect(loc.messageParts[0]?.params).toEqual(["plan"]);
  });

  it("code=capability_missing：即使措辞微调仍按前缀捕获能力名", () => {
    const loc = localizeEngineIssue({
      path: "metadata.requires",
      code: "capability_missing",
      message:
        "Capability not available on this engine: livePatch (platform-only types may still sync to AWF; see docs)",
    });
    expect(loc.message).toContain("livePatch");
    expect(loc.messageParts[0]?.template).toContain("本引擎不支持能力");
  });

  it("未知英文 → 兜底「引擎校验：{0}」保留原文", () => {
    const loc = localizeEngineIssue({ path: ".", message: "Totally new engine wording XYZ" });
    expect(loc.message).toBe("引擎校验：Totally new engine wording XYZ");
  });

  it("fr/de/es/ko 渲染后无 CJK", () => {
    const loc = localizeEngineIssue({
      path: "x",
      message: 'LLM step requires "prompt"',
    });
    const HAN = /[一-鿿]/;
    for (const lang of ["fr", "de", "es", "ko"] as const) {
      const text = renderReasonParts(loc.messageParts, (s) => translate(lang, s));
      expect({ lang, han: HAN.test(text) }).toEqual({ lang, han: false });
      expect(text.toLowerCase()).toContain("prompt");
    }
  });
});
