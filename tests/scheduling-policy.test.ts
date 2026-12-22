import { describe, expect, it } from "vitest";
import {
  isLatencyClass,
  sanitizeNodeSchedulingPolicy,
  sanitizeRunSchedulingHint,
  schedulingToLabels,
} from "../src/shared/scheduling-policy";

/** 跨仓调度预留字段——透传不消费，且向后兼容优先。 */

describe("latencyClass 词汇与 CWF capability 体系一致", () => {
  it("三类与 providers 的 LatencyClass 同名（不另起一套 mode 语义）", () => {
    expect(["realtime", "balanced", "deliberative"].every(isLatencyClass)).toBe(true);
    expect(isLatencyClass("fast")).toBe(false);
  });
});

describe("sanitizeNodeSchedulingPolicy：丢弃非法项而非整体拒绝", () => {
  it("缺省 / 非对象 → undefined（老配置行为不变）", () => {
    expect(sanitizeNodeSchedulingPolicy(undefined)).toBeUndefined();
    expect(sanitizeNodeSchedulingPolicy(null)).toBeUndefined();
    expect(sanitizeNodeSchedulingPolicy("x")).toBeUndefined();
    expect(sanitizeNodeSchedulingPolicy([])).toBeUndefined();
    expect(sanitizeNodeSchedulingPolicy({})).toBeUndefined();
  });

  it("合法策略原样保留", () => {
    const p = sanitizeNodeSchedulingPolicy({
      classConcurrency: { realtime: 4, deliberative: 1 },
      isolateDeliberative: true,
      acceptClasses: ["realtime", "balanced"],
    });
    expect(p).toEqual({
      classConcurrency: { realtime: 4, deliberative: 1 },
      isolateDeliberative: true,
      acceptClasses: ["realtime", "balanced"],
    });
  });

  it("非法项被丢掉，好项仍生效（平台容错优先于本地严格性）", () => {
    const p = sanitizeNodeSchedulingPolicy({
      classConcurrency: { realtime: 4, balanced: -1, deliberative: 999 },
      acceptClasses: ["realtime", "不存在的档", 42],
      isolateDeliberative: "yes",
    });
    expect(p?.classConcurrency).toEqual({ realtime: 4 });
    expect(p?.acceptClasses).toEqual(["realtime"]);
    expect(p?.isolateDeliberative).toBeUndefined();
  });

  it("acceptClasses 去重且空数组视为未设", () => {
    expect(sanitizeNodeSchedulingPolicy({ acceptClasses: ["realtime", "realtime"] })?.acceptClasses).toEqual([
      "realtime",
    ]);
    expect(sanitizeNodeSchedulingPolicy({ acceptClasses: [] })).toBeUndefined();
  });
});

describe("sanitizeRunSchedulingHint", () => {
  it("合法提示保留", () => {
    expect(sanitizeRunSchedulingHint({ preferredClass: "deliberative", slowBudgetMs: 60_000 })).toEqual({
      preferredClass: "deliberative",
      slowBudgetMs: 60_000,
    });
  });

  it("全非法 → undefined（Run 不因预留字段失败）", () => {
    expect(sanitizeRunSchedulingHint({ preferredClass: "turbo", slowBudgetMs: -5 })).toBeUndefined();
    expect(sanitizeRunSchedulingHint(undefined)).toBeUndefined();
  });
});

describe("schedulingToLabels：透传给平台，未消费方应忽略", () => {
  it("undefined → 空（注册载荷与今天完全一致）", () => {
    expect(schedulingToLabels(undefined)).toEqual({});
  });

  it("序列化为 labels 字符串", () => {
    expect(
      schedulingToLabels({
        classConcurrency: { realtime: 4, deliberative: 1 },
        isolateDeliberative: true,
        acceptClasses: ["deliberative"],
      }),
    ).toEqual({
      "vas-isolate-deliberative": "true",
      "vas-accept-classes": "deliberative",
      "vas-class-concurrency": "realtime:4,deliberative:1",
    });
  });

  it("顺序稳定（realtime, balanced, deliberative）便于跨端比对", () => {
    expect(
      schedulingToLabels({ classConcurrency: { deliberative: 1, balanced: 2, realtime: 3 } }),
    ).toEqual({ "vas-class-concurrency": "realtime:3,balanced:2,deliberative:1" });
  });
});