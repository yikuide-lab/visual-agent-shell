import { beforeEach, describe, expect, it } from "vitest";
import {
  STUDY_USAGE_IDLE_MS,
  addStudyReadingSeconds,
  formatReadingTime,
  isReadingActive,
  readStudyUsage,
} from "../src/shared/study-usage";
import { resetStudyKvForTests } from "../src/shared/study-kv";

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetStudyKvForTests();
});

describe("isReadingActive", () => {
  const base = { now: 1_000_000, lastActivityAt: 1_000_000 - 1000, visible: true, focused: true };
  it("可见+聚焦+近期有交互才算在读", () => {
    expect(isReadingActive(base)).toBe(true);
    expect(isReadingActive({ ...base, visible: false })).toBe(false);
    expect(isReadingActive({ ...base, focused: false })).toBe(false);
    expect(isReadingActive({ ...base, lastActivityAt: base.now - STUDY_USAGE_IDLE_MS - 1 })).toBe(false);
    expect(isReadingActive({ ...base, lastActivityAt: base.now - STUDY_USAGE_IDLE_MS })).toBe(true);
  });
});

describe("addStudyReadingSeconds", () => {
  it("按文档累加；单次上限防时钟跳变；非法输入忽略", () => {
    expect(addStudyReadingSeconds("a", 15, 1)).toBe(15);
    expect(addStudyReadingSeconds("a", 15, 2)).toBe(30);
    expect(addStudyReadingSeconds("a", 99999, 3)).toBe(60); // 单次最多 30s
    expect(addStudyReadingSeconds("b", 15, 4)).toBe(15);
    expect(addStudyReadingSeconds("a", -5, 5)).toBe(60);
    expect(addStudyReadingSeconds("", 15, 6)).toBe(0);
    expect(Object.keys(readStudyUsage()).sort()).toEqual(["a", "b"]);
  });

  it("文档数量有上限，淘汰最久未读的", () => {
    for (let i = 0; i < 502; i += 1) addStudyReadingSeconds(`d${i}`, 15, i + 1);
    const map = readStudyUsage();
    expect(Object.keys(map)).toHaveLength(500);
    expect(map.d0).toBeUndefined();
    expect(map.d501).toBeDefined();
  });

  it("读取时丢弃损坏记录", () => {
    (globalThis as { localStorage: Storage }).localStorage.setItem(
      "vas.study-reader.usage.v1",
      JSON.stringify({ ok: { seconds: 10, lastAt: 1 }, bad: { seconds: "x" }, neg: { seconds: -1, lastAt: 1 } }),
    );
    resetStudyKvForTests();
    expect(readStudyUsage()).toEqual({ ok: { seconds: 10, lastAt: 1 } });
  });
});

describe("formatReadingTime", () => {
  it("H:MM", () => {
    expect(formatReadingTime(0)).toBe("0:00");
    expect(formatReadingTime(59)).toBe("0:00");
    expect(formatReadingTime(60)).toBe("0:01");
    expect(formatReadingTime(3725)).toBe("1:02");
    expect(formatReadingTime(-5)).toBe("0:00");
  });
});
