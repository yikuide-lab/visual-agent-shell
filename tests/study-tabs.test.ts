import { beforeEach, describe, expect, it } from "vitest";
import { resetStudyKvForTests } from "../src/shared/study-kv";
import {
  CLOSED_STACK_MAX,
  closeTabs,
  cycleTab,
  openTab,
  pushClosed,
  readStudyTabsEnabled,
  readStudyViewMode,
  reopenClosed,
  reorderTabs,
  studyTabKeyAction,
  tabByNumber,
  writeStudyTabsEnabled,
  writeStudyViewMode,
  mergeRestoredTabs,
  readStudyTabsSession,
  writeStudyTabsSession,
  type ClosedBatch,
} from "../src/shared/study-tabs";

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetStudyKvForTests();
});

const P = ["/a.pdf", "/b.pdf", "/c.pdf", "/d.pdf"];
const key = (o: Partial<Parameters<typeof studyTabKeyAction>[0]>) =>
  studyTabKeyAction({ key: "", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });

describe("openTab", () => {
  it("重复打开切到已有标签，不重复添加", () => {
    expect(openTab(P, "/b.pdf")).toEqual({ paths: P, active: "/b.pdf" });
    expect(openTab(P, "/e.pdf")).toEqual({ paths: [...P, "/e.pdf"], active: "/e.pdf" });
  });
});

describe("closeTabs / reopenClosed", () => {
  it("关闭当前标签：优先右侧，其次左侧，最后 null", () => {
    expect(closeTabs(P, "/b.pdf", ["/b.pdf"]).active).toBe("/c.pdf");
    expect(closeTabs(P, "/d.pdf", ["/d.pdf"]).active).toBe("/c.pdf");
    expect(closeTabs(["/a.pdf"], "/a.pdf", ["/a.pdf"]).active).toBeNull();
    expect(closeTabs(P, "/a.pdf", ["/a.pdf", "/b.pdf"]).active).toBe("/c.pdf");
  });
  it("关闭非当前标签不改 active", () => {
    expect(closeTabs(P, "/a.pdf", ["/c.pdf"])).toMatchObject({ active: "/a.pdf", paths: ["/a.pdf", "/b.pdf", "/d.pdf"] });
  });
  it("未知路径无副作用", () => {
    expect(closeTabs(P, "/a.pdf", ["/zzz.pdf"]).batch).toEqual([]);
  });
  it("批量关闭后一次重开还原原顺序与位置", () => {
    const c = closeTabs(P, "/b.pdf", ["/b.pdf", "/d.pdf"]);
    const stack = pushClosed([], c.batch);
    const r = reopenClosed(c.paths, stack);
    expect(r.paths).toEqual(P);
    expect(r.active).toBe("/d.pdf");
    expect(r.stack).toEqual([]);
  });
  it("多次关闭后按后进先出重开；已存在的路径跳过", () => {
    let paths = P;
    let stack: ClosedBatch[] = [];
    for (const p of ["/a.pdf", "/c.pdf"]) {
      const c = closeTabs(paths, null, [p]);
      paths = c.paths;
      stack = pushClosed(stack, c.batch);
    }
    expect(paths).toEqual(["/b.pdf", "/d.pdf"]);
    let r = reopenClosed(paths, stack);
    expect(r.paths).toEqual(["/b.pdf", "/c.pdf", "/d.pdf"]);
    r = reopenClosed([...r.paths, "/a.pdf"], r.stack); // 用户已手动重新打开了 a
    expect(r.paths).toEqual(["/b.pdf", "/c.pdf", "/d.pdf", "/a.pdf"]);
    expect(r.active).toBeNull();
  });
  it("栈有上限；空栈重开无变化", () => {
    let stack: ClosedBatch[] = [];
    for (let i = 0; i < CLOSED_STACK_MAX + 5; i += 1) stack = pushClosed(stack, [{ path: `/${i}`, index: 0 }]);
    expect(stack).toHaveLength(CLOSED_STACK_MAX);
    expect(reopenClosed(P, [])).toEqual({ paths: P, active: null, stack: [] });
    expect(pushClosed([], [])).toEqual([]);
  });
});

describe("reorder / cycle / number", () => {
  it("拖动排序", () => {
    expect(reorderTabs(P, 0, 2)).toEqual(["/b.pdf", "/c.pdf", "/a.pdf", "/d.pdf"]);
    expect(reorderTabs(P, 3, 0)).toEqual(["/d.pdf", "/a.pdf", "/b.pdf", "/c.pdf"]);
    expect(reorderTabs(P, 1, 1)).toEqual(P);
    expect(reorderTabs(P, -1, 2)).toEqual(P);
    expect(reorderTabs(P, 0, 9)).toEqual(P);
  });
  it("循环切换", () => {
    expect(cycleTab(P, "/d.pdf", 1)).toBe("/a.pdf");
    expect(cycleTab(P, "/a.pdf", -1)).toBe("/d.pdf");
    expect(cycleTab(P, null, 1)).toBe("/a.pdf");
    expect(cycleTab([], null, 1)).toBeNull();
  });
  it("数字键：1..8 第 n 个，9 最后一个", () => {
    expect(tabByNumber(P, 2)).toBe("/b.pdf");
    expect(tabByNumber(P, 8)).toBeNull();
    expect(tabByNumber(P, 9)).toBe("/d.pdf");
    expect(tabByNumber(P, 0)).toBeNull();
    expect(tabByNumber([], 1)).toBeNull();
  });
});

describe("studyTabKeyAction", () => {
  it("Cmd/Ctrl+W 关闭；Shift+W 不处理", () => {
    expect(key({ key: "w", metaKey: true })).toEqual({ type: "close" });
    expect(key({ key: "W", ctrlKey: true })).toEqual({ type: "close" });
    expect(key({ key: "w", metaKey: true, shiftKey: true })).toBeNull();
  });
  it("Cmd/Ctrl+Shift+T 重开", () => {
    expect(key({ key: "T", metaKey: true, shiftKey: true })).toEqual({ type: "reopen" });
    expect(key({ key: "t", metaKey: true })).toBeNull();
  });
  it("Ctrl+Tab / Ctrl+Shift+Tab 循环", () => {
    expect(key({ key: "Tab", ctrlKey: true })).toEqual({ type: "cycle", dir: 1 });
    expect(key({ key: "Tab", ctrlKey: true, shiftKey: true })).toEqual({ type: "cycle", dir: -1 });
    expect(key({ key: "Tab" })).toBeNull();
  });
  it("Cmd/Ctrl+数字", () => {
    expect(key({ key: "3", metaKey: true })).toEqual({ type: "number", n: 3 });
    expect(key({ key: "9", ctrlKey: true })).toEqual({ type: "number", n: 9 });
    expect(key({ key: "0", ctrlKey: true })).toBeNull();
  });
  it("输入法组合 / Alt 不处理", () => {
    expect(key({ key: "w", metaKey: true, isComposing: true })).toBeNull();
    expect(key({ key: "w", metaKey: true, altKey: true })).toBeNull();
  });
});

describe("持久化", () => {
  it("开关默认关闭，可开可关", () => {
    expect(readStudyTabsEnabled()).toBe(false);
    writeStudyTabsEnabled(true);
    expect(readStudyTabsEnabled()).toBe(true);
    writeStudyTabsEnabled(false);
    expect(readStudyTabsEnabled()).toBe(false);
  });
  it("阅读模式按文档记忆（original 为默认不占空间）", () => {
    expect(readStudyViewMode("/a.pdf")).toBe("original");
    writeStudyViewMode("/a.pdf", "reflow");
    writeStudyViewMode("/b.pdf", "parallel");
    expect(readStudyViewMode("/a.pdf")).toBe("reflow");
    expect(readStudyViewMode("/b.pdf")).toBe("parallel");
    writeStudyViewMode("/a.pdf", "original");
    expect(readStudyViewMode("/a.pdf")).toBe("original");
  });
  it("非法值回落 original", () => {
    (globalThis as { localStorage: Storage }).localStorage.setItem(
      "vas.study-reader.viewmode.v1",
      JSON.stringify({ "/x": { m: "weird", at: 1 } }),
    );
    resetStudyKvForTests();
    expect(readStudyViewMode("/x")).toBe("original");
  });
});

describe("标签会话恢复", () => {
  it("写入后可读回；active 不在列表里则置空；非法数据被清洗", () => {
    expect(readStudyTabsSession()).toEqual({ paths: [], active: null });
    writeStudyTabsSession({ paths: ["/a.pdf", "/b.pdf"], active: "/b.pdf" });
    expect(readStudyTabsSession()).toEqual({ paths: ["/a.pdf", "/b.pdf"], active: "/b.pdf" });
    writeStudyTabsSession({ paths: ["/a.pdf"], active: "/zzz.pdf" });
    expect(readStudyTabsSession()).toEqual({ paths: ["/a.pdf"], active: null });
    (globalThis as { localStorage: Storage }).localStorage.setItem(
      "vas.study-reader.tabs-session.v1",
      JSON.stringify({ paths: ["/a.pdf", 3, "", "/a.pdf", "/c.pdf"], active: "/c.pdf" }),
    );
    resetStudyKvForTests();
    expect(readStudyTabsSession()).toEqual({ paths: ["/a.pdf", "/c.pdf"], active: "/c.pdf" });
  });

  it("最多保留 30 个标签", () => {
    const paths = Array.from({ length: 40 }, (_, i) => `/f${i}.pdf`);
    writeStudyTabsSession({ paths, active: "/f39.pdf" });
    const r = readStudyTabsSession();
    expect(r.paths).toHaveLength(30);
    expect(r.active).toBeNull(); // 被截掉的活动项不保留
  });

  it("mergeRestoredTabs：恢复顺序 + 本次打开的作为当前；已在列表则保持原位", () => {
    expect(mergeRestoredTabs(["/a.pdf", "/b.pdf"], ["/c.pdf"])).toEqual({
      paths: ["/a.pdf", "/b.pdf", "/c.pdf"],
      active: "/c.pdf",
    });
    expect(mergeRestoredTabs(["/a.pdf", "/b.pdf"], ["/b.pdf"])).toEqual({ paths: ["/a.pdf", "/b.pdf"], active: "/b.pdf" });
    expect(mergeRestoredTabs([], ["/x.pdf"])).toEqual({ paths: ["/x.pdf"], active: "/x.pdf" });
  });
});
