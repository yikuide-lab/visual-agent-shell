// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  EFFORT_ORDER,
  acpThoughtLevelWire,
  claudeEffortWire,
  nearestSupportedEffort,
} from "../src/shared/effort-map";

describe("effort-map", () => {
  it("Claude --effort 映射（minimal/max 对齐 CLI 三档）", () => {
    expect(claudeEffortWire("minimal")).toBe("low");
    expect(claudeEffortWire("low")).toBe("low");
    expect(claudeEffortWire("medium")).toBe("medium");
    expect(claudeEffortWire("high")).toBe("high");
    expect(claudeEffortWire("max")).toBe("high");
  });

  it("ACP 默认 wire 与 VAS 同名", () => {
    for (const lv of EFFORT_ORDER) {
      expect(acpThoughtLevelWire(lv)).toBe(lv);
    }
  });

  it("nearestSupportedEffort 在可用列表中向下协商", () => {
    const r = nearestSupportedEffort("max", ["low", "high"]);
    expect(r.downgraded).toBe(true);
    expect(r.wire).toBe("high");
    expect(r.level).toBe("high");
  });

  it("nearestSupportedEffort 无列表时直通", () => {
    const r = nearestSupportedEffort("medium", []);
    expect(r.downgraded).toBe(false);
    expect(r.wire).toBe("medium");
  });
});
