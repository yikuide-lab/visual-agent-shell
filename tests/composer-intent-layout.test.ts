/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import {
  INTENT_DROPDOWN_HYSTERESIS_PX,
  computeIntentAvailablePx,
  isToolbarFlexSpacer,
  shouldUseIntentDropdown,
} from "../src/renderer/composer-intent-layout";

describe("shouldUseIntentDropdown", () => {
  it("宽敞时用 chips（false）", () => {
    expect(shouldUseIntentDropdown(400, 220)).toBe(false);
    expect(shouldUseIntentDropdown(220, 220)).toBe(false);
  });

  it("可用宽度小于 chips 所需时用下拉", () => {
    expect(shouldUseIntentDropdown(180, 220)).toBe(true);
    expect(shouldUseIntentDropdown(0, 220)).toBe(true);
  });

  it("无芯片宽度需求时保持 chips", () => {
    expect(shouldUseIntentDropdown(100, 0)).toBe(false);
    expect(shouldUseIntentDropdown(0, 0)).toBe(false);
  });

  it("已在下拉态时需滞回余量才切回 chips", () => {
    const needed = 200;
    const barelyFits = needed + INTENT_DROPDOWN_HYSTERESIS_PX - 1;
    expect(shouldUseIntentDropdown(barelyFits, needed, true)).toBe(true);
    expect(shouldUseIntentDropdown(needed + INTENT_DROPDOWN_HYSTERESIS_PX, needed, true)).toBe(
      false,
    );
  });

  it("非下拉态无滞回：刚好够或差 1px 立即判", () => {
    expect(shouldUseIntentDropdown(200, 200, false)).toBe(false);
    expect(shouldUseIntentDropdown(199, 200, false)).toBe(true);
  });
});

describe("computeIntentAvailablePx", () => {
  it("默认宽行：排除 spacer 后仍够四档 chips", () => {
    // 工具行 ~860：固定控件合计 ~430（不含 flex spacer），4 chips ~280
    const fixed = [70, 62, 130, 22, 110, 72];
    const available = computeIntentAvailablePx(860, fixed, 8, 6);
    // 8 items（含意图组+spacer）→ 7 gaps
    expect(available).toBe(860 - fixed.reduce((a, b) => a + b, 0) - 7 * 6);
    expect(available).toBeGreaterThan(280);
    expect(shouldUseIntentDropdown(available, 280)).toBe(false);
  });

  it("若误把 flex spacer 大宽度算进 fixed，会假性挤爆", () => {
    const fixed = [70, 62, 130, 22, 110, 72];
    const ok = computeIntentAvailablePx(860, fixed, 8, 6);
    const withSpacerBug = computeIntentAvailablePx(860, [...fixed, 280], 8, 6);
    expect(shouldUseIntentDropdown(ok, 280)).toBe(false);
    expect(withSpacerBug).toBeLessThan(280);
    expect(shouldUseIntentDropdown(withSpacerBug, 280)).toBe(true);
  });

  it("窄行：固定控件后不够 chips → 下拉", () => {
    const available = computeIntentAvailablePx(480, [70, 62, 130, 22, 90, 72], 7, 6);
    expect(shouldUseIntentDropdown(available, 280)).toBe(true);
  });
});

describe("isToolbarFlexSpacer", () => {
  it("识别 .composer-spacer 与 flex-grow>0", () => {
    const spacer = document.createElement("span");
    spacer.className = "composer-spacer";
    document.body.appendChild(spacer);
    expect(isToolbarFlexSpacer(spacer)).toBe(true);

    const grow = document.createElement("span");
    grow.style.flexGrow = "1";
    document.body.appendChild(grow);
    expect(isToolbarFlexSpacer(grow)).toBe(true);

    const chip = document.createElement("button");
    chip.className = "composer-chip";
    document.body.appendChild(chip);
    expect(isToolbarFlexSpacer(chip)).toBe(false);

    spacer.remove();
    grow.remove();
    chip.remove();
  });
});
