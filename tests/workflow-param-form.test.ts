import { describe, expect, it } from "vitest";
import {
  applyParamTemplate,
  paramsJsonFromRows,
  parseWorkflowParamsJson,
  rowsFromParamsJson,
} from "../src/shared/workflow-param-form";

describe("workflow-param-form", () => {
  it("rowsFromParamsJson 解析对象；非法 JSON 返回 null", () => {
    expect(rowsFromParamsJson('{"CONTEXT":"a","n":2}')).toEqual([
      { key: "CONTEXT", value: "a" },
      { key: "n", value: "2" },
    ]);
    expect(rowsFromParamsJson("{")).toBeNull();
    expect(rowsFromParamsJson("[]")).toBeNull();
  });

  it("paramsJsonFromRows 跳过空键并 pretty 输出", () => {
    expect(paramsJsonFromRows([{ key: "", value: "x" }, { key: "BRANCH", value: "main" }])).toBe(
      JSON.stringify({ BRANCH: "main" }, null, 2),
    );
    expect(paramsJsonFromRows([])).toBe("{}");
  });

  it("paramsJsonFromRows 还原数字/布尔字面量", () => {
    const json = paramsJsonFromRows([
      { key: "depth", value: "2" },
      { key: "flag", value: "true" },
    ]);
    expect(JSON.parse(json)).toEqual({ depth: 2, flag: true });
  });

  it("applyParamTemplate 返回副本", () => {
    const a = applyParamTemplate("branch");
    const b = applyParamTemplate("branch");
    a[0].value = "dev";
    expect(b[0].value).toBe("main");
  });

  it("parseWorkflowParamsJson 拒绝非对象", () => {
    expect(parseWorkflowParamsJson('{"a":1}')).toEqual({ a: 1 });
    expect(() => parseWorkflowParamsJson("[]")).toThrow();
  });
});
