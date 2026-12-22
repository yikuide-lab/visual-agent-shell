import { describe, expect, it } from "vitest";
import { placeComposerPopup } from "../src/renderer/composer-popup-place";

const viewport = { width: 1200, height: 900 };

describe("placeComposerPopup", () => {
  it("工具行在底部时向上展开，底边贴住芯片而不是按最大高度把顶边抬高", () => {
    const anchor = { left: 280, top: 820, bottom: 846 };
    const place = placeComposerPopup(anchor, viewport, 360);
    expect(place.bottom).toBe(900 - 820 + 8);
    expect(place.top).toBeUndefined();
    expect(place.maxHeight).toBeLessThanOrEqual(820 - 8 - 8);
    expect(place.left).toBe(280);
    expect(place.width).toBe(360);
  });

  it("锚点靠近顶部时向下展开，顶边贴住芯片", () => {
    const anchor = { left: 40, top: 48, bottom: 74 };
    const place = placeComposerPopup(anchor, viewport, 300);
    expect(place.top).toBe(74 + 8);
    expect(place.bottom).toBeUndefined();
    expect(place.maxHeight).toBeLessThanOrEqual(900 - 74 - 8 - 8);
  });

  it("横向贴边，避免弹层超出视口", () => {
    const anchor = { left: 1100, top: 820, bottom: 846 };
    const place = placeComposerPopup(anchor, viewport, 360);
    expect(place.left).toBe(1200 - 360 - 8);
  });
});
