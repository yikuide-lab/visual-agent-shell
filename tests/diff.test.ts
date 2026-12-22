import { describe, expect, it } from "vitest";
import { diffLines } from "../src/renderer/diff";

describe("diffLines（行级 LCS diff）", () => {
  it("空输入返回空", () => {
    expect(diffLines("", "")).toEqual([]);
  });

  it("保留空行（回归：filter(Boolean) 丢空行）", () => {
    const rows = diffLines("a\n\nb", "a\n\nc");
    const texts = rows.filter((r) => r.type !== "gap").map((r) => r.text);
    expect(texts).toContain("");
  });

  it("配对增删行号", () => {
    const rows = diffLines("one\ntwo\nthree", "one\n2\nthree");
    const del = rows.find((r) => r.type === "del");
    const add = rows.find((r) => r.type === "add");
    expect(del).toMatchObject({ text: "two", oldNo: 2 });
    expect(add).toMatchObject({ text: "2", newNo: 2 });
    const same = rows.filter((r) => r.type === "same");
    expect(same).toHaveLength(2);
    expect(same[0]).toMatchObject({ oldNo: 1, newNo: 1 });
  });

  it("纯追加只有 add 行", () => {
    const rows = diffLines("a", "a\nb\nc");
    expect(rows.filter((r) => r.type === "add").map((r) => r.text)).toEqual(["b", "c"]);
    expect(rows.filter((r) => r.type === "del")).toHaveLength(0);
  });

  it("长相同区段折叠为 gap 并保留首尾", () => {
    const base = Array.from({ length: 20 }, (_, i) => `line${i}`);
    const rows = diffLines(base.join("\n"), [...base.slice(0, 10), "X", ...base.slice(10)].join("\n"));
    expect(rows.some((r) => r.type === "gap")).toBe(true);
    const same = rows.filter((r) => r.type === "same");
    expect(same.length).toBeLessThan(21);
  });
});
