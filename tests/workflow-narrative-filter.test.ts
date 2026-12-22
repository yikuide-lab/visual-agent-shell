import { describe, expect, it } from "vitest";
import {
  collectNarrativeModelOptions,
  collectNarrativeStepOptions,
  filterNarrativeEntries,
  narrativeModelKey,
} from "../src/renderer/workflow-narrative-filter";

const entries = [
  { id: "run-start", stepId: undefined },
  { id: "a-submit", stepId: "attr-a", dispatchId: "d-1", model: "m-a", provider: "p" },
  { id: "a-settle", stepId: "attr-a", dispatchId: "d-1", model: "m-a", provider: "p" },
  { id: "b-submit", stepId: "attr-b", dispatchId: "d-2", model: "m-b", provider: "p" },
  { id: "legacy", stepId: "attr-b" },
  { id: "bare-model", stepId: "attr-c", model: "m-solo" },
];

describe("workflow-narrative-filter", () => {
  it("narrativeModelKey：provider/model 组合，缺 provider 时裸 model", () => {
    expect(narrativeModelKey({ model: "m-a", provider: "p" })).toBe("p/m-a");
    expect(narrativeModelKey({ model: "m-solo" })).toBe("m-solo");
    expect(narrativeModelKey({ provider: "p" })).toBeUndefined();
    expect(narrativeModelKey({})).toBeUndefined();
  });

  it("选项收集：去重 + 字典序", () => {
    expect(collectNarrativeStepOptions(entries)).toEqual(["attr-a", "attr-b", "attr-c"]);
    expect(collectNarrativeModelOptions(entries)).toEqual(["m-solo", "p/m-a", "p/m-b"]);
  });

  it("无过滤时返回全量", () => {
    expect(filterNarrativeEntries(entries, {})).toHaveLength(entries.length);
    expect(filterNarrativeEntries(entries, { stepId: null, model: null })).toHaveLength(entries.length);
  });

  it("按步骤过滤：命中步骤 + 无 stepId 的 run 级条目保留", () => {
    const out = filterNarrativeEntries(entries, { stepId: "attr-a" });
    expect(out.map((e) => e.id)).toEqual(["run-start", "a-submit", "a-settle"]);
  });

  it("按模型过滤：命中组合 key；无归因条目（旧记录）保留", () => {
    const out = filterNarrativeEntries(entries, { model: "p/m-a" });
    expect(out.map((e) => e.id)).toEqual(["run-start", "a-submit", "a-settle", "legacy"]);
  });

  it("两个维度同时过滤取交集", () => {
    const out = filterNarrativeEntries(entries, { stepId: "attr-a", model: "p/m-a" });
    expect(out.map((e) => e.id)).toEqual(["run-start", "a-submit", "a-settle"]);
    const empty = filterNarrativeEntries(entries, { stepId: "attr-a", model: "p/m-b" });
    expect(empty.map((e) => e.id)).toEqual(["run-start"]);
  });
});
