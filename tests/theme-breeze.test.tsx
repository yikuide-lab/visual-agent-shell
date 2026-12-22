// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, THEME_LIST, THEME_SURFACE_VARS } from "../src/renderer/components/ThemePanel";
import { translate } from "../src/renderer/i18n";

const SURFACE_KEYS = THEME_SURFACE_VARS;

describe("breeze（清新）主题", () => {
  afterEach(() => {
    const ocean = THEME_LIST.find((t) => t.id === "ocean")!;
    applyTheme(ocean);
  });

  it("注册 breeze：低饱和 accent、outline、表面 token", () => {
    const breeze = THEME_LIST.find((t) => t.id === "breeze");
    expect(breeze).toBeDefined();
    expect(breeze!.label).toBe("清新");
    expect(breeze!.accent).toBe("#6ea89c");
    expect(breeze!.iconStyle).toBe("outline");
    expect(breeze!.surfaces?.["--bg-0"]).toBe("#0a0f14");
    expect(breeze!.surfaces?.["--bg-1"]).toBe("#18202a");
    expect(breeze!.surfaces?.["--bg-2"]).toBe("#1e2733");
    expect(breeze!.surfaces?.["--bg-3"]).toBe("#252f3c");
    expect(breeze!.surfaces?.["--border-card"]).toBe("#3a4759");
    // 比港湾默认 accent 更克制（饱和度更低、软层更淡）
    const ocean = THEME_LIST.find((t) => t.id === "ocean")!;
    expect(breeze!.accent).not.toBe(ocean.accent);
    expect(breeze!.accentSoft).toBe("rgba(110, 168, 156, 0.10)");
  });

  it("applyTheme 写入 data-theme 与表面；切回 ocean 时清除表面覆盖", () => {
    const breeze = THEME_LIST.find((t) => t.id === "breeze")!;
    const ocean = THEME_LIST.find((t) => t.id === "ocean")!;
    const root = document.documentElement;

    applyTheme(breeze);
    expect(root.dataset.theme).toBe("breeze");
    expect(root.style.getPropertyValue("--accent")).toBe("#6ea89c");
    for (const key of SURFACE_KEYS) {
      expect(root.style.getPropertyValue(key)).toBe(breeze.surfaces![key]!);
    }

    applyTheme(ocean);
    expect(root.dataset.theme).toBe("ocean");
    expect(root.style.getPropertyValue("--accent")).toBe("#3ecfc4");
    for (const key of SURFACE_KEYS) {
      expect(root.style.getPropertyValue(key)).toBe("");
    }
  });

  it("各语言有「清新」译文", () => {
    expect(translate("en", "清新")).toBe("Breeze");
    expect(translate("zh-TW", "清新")).toBe("清新");
    expect(translate("fr", "清新")).toBe("Fraîcheur");
    expect(translate("de", "清新")).toBe("Frisch");
    expect(translate("es", "清新")).toBe("Fresco");
    expect(translate("ko", "清新")).toBe("청량");
    expect(translate("ja", "清新")).toBe("ブリーズ");
  });
});
