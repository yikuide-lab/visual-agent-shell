import { describe, expect, it, vi } from "vitest";
import {
  extractUiTuneProposalJson,
  mergeUiTune,
  sanitizeUiTune,
} from "../src/shared/ui-tune";
import { applyUiTuneToDocument } from "../src/renderer/ui-tune-apply";

describe("sanitizeUiTune", () => {
  it("裁剪有界数值并剔除未知控件", () => {
    const tune = sanitizeUiTune({
      fontScale: 2,
      density: 0.5,
      radiusScale: 1.1,
      durScale: 5,
      controls: {
        statusbar: { fontScale: 0.9, hidden: true },
        nope: { fontScale: 1 },
      },
    });
    expect(tune?.fontScale).toBe(1.35);
    expect(tune?.density).toBe(0.8);
    expect(tune?.radiusScale).toBe(1.1);
    expect(tune?.durScale).toBe(2);
    expect(tune?.controls?.statusbar?.fontScale).toBe(0.9);
    expect(tune?.controls?.statusbar?.hidden).toBe(true);
    expect((tune?.controls as Record<string, unknown>)?.nope).toBeUndefined();
  });
});

describe("mergeUiTune / extractUiTuneProposalJson", () => {
  it("合并提案覆盖控件字段", () => {
    const merged = mergeUiTune(
      { fontScale: 1, controls: { statusbar: { fontScale: 1 } } },
      { controls: { statusbar: { density: 0.9 } } },
    );
    expect(merged.controls?.statusbar?.fontScale).toBe(1);
    expect(merged.controls?.statusbar?.density).toBe(0.9);
  });

  it("从 fenced JSON 提取 tune", () => {
    const reply = '好的\n```json\n{"tune":{"fontScale":1.1,"controls":{"composer":{"density":1.2}}}}\n```';
    const t = extractUiTuneProposalJson(reply);
    expect(t?.fontScale).toBe(1.1);
    expect(t?.controls?.composer?.density).toBe(1.2);
  });

  it("合并 durScale 提案并按 0.5–2 收敛", () => {
    expect(mergeUiTune({ fontScale: 1 }, { durScale: 0.7 }).durScale).toBe(0.7);
    expect(mergeUiTune({}, { durScale: 9 }).durScale).toBe(2);
    expect(mergeUiTune({}, { durScale: 0.1 }).durScale).toBe(0.5);
  });
});

describe("applyUiTuneToDocument", () => {
  it("durScale 写入 --ui-dur-scale（默认 1）", () => {
    const setProperty = vi.fn();
    const root = { style: { setProperty }, dataset: {} } as unknown as HTMLElement;
    applyUiTuneToDocument({ durScale: 1.4 }, root);
    expect(setProperty).toHaveBeenCalledWith("--ui-dur-scale", "1.4");
    setProperty.mockClear();
    applyUiTuneToDocument(undefined, root);
    expect(setProperty).toHaveBeenCalledWith("--ui-dur-scale", "1");
  });
});
