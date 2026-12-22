import { describe, expect, it } from "vitest";
import {
  orderWorkspaceTabCloseIds,
  workspaceTabCloseTargets,
} from "../src/renderer/workspace-tabs-close";

describe("workspaceTabCloseTargets", () => {
  const ids = ["a", "b", "c", "d"];

  it("关闭当前", () => {
    expect(workspaceTabCloseTargets(ids, "b", "close")).toEqual(["b"]);
  });

  it("关闭其他", () => {
    expect(workspaceTabCloseTargets(ids, "b", "others")).toEqual(["a", "c", "d"]);
  });

  it("关闭右侧", () => {
    expect(workspaceTabCloseTargets(ids, "b", "right")).toEqual(["c", "d"]);
    expect(workspaceTabCloseTargets(ids, "d", "right")).toEqual([]);
  });

  it("关闭全部", () => {
    expect(workspaceTabCloseTargets(ids, "b", "all")).toEqual(["a", "b", "c", "d"]);
  });

  it("锚点不在列表时返回空", () => {
    expect(workspaceTabCloseTargets(ids, "z", "others")).toEqual([]);
  });
});

describe("orderWorkspaceTabCloseIds", () => {
  it("同批关闭时子代理排在父会话前", () => {
    const parentById = new Map<string, string | undefined>([
      ["parent", undefined],
      ["child", "parent"],
      ["other", undefined],
    ]);
    expect(orderWorkspaceTabCloseIds(["parent", "child", "other"], parentById)).toEqual([
      "child",
      "parent",
      "other",
    ]);
  });
});
