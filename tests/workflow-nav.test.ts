import { describe, expect, it } from "vitest";
import type { ConceptualStep } from "../src/shared/workflow-cdm";
import {
  focusNeighborhood,
  liveFollowStepId,
  navVisibleIds,
  panoramaCriticalPath,
  pickFocusIds,
  relatedWorkflowDesignTargets,
} from "../src/shared/workflow-nav";

const steps: ConceptualStep[] = [
  { id: "a", type: "llm", deps: [] },
  { id: "b", type: "task", deps: ["a"] },
  { id: "c", type: "llm", deps: ["b"] },
  { id: "d", type: "llm", deps: ["a"] },
];

describe("workflow-nav", () => {
  it("pickFocusIds prefers running then failed then pending", () => {
    expect(pickFocusIds(steps, { b: "running" })).toEqual(["b"]);
    expect(pickFocusIds(steps, { b: "failed", c: "pending" })).toEqual(["b"]);
    expect(pickFocusIds(steps, { a: "succeeded", b: "pending" })).toContain("b");
  });

  it("focusNeighborhood includes ancestors and direct successors", () => {
    const nb = focusNeighborhood(steps, ["b"]);
    expect(nb.has("a")).toBe(true);
    expect(nb.has("b")).toBe(true);
    expect(nb.has("c")).toBe(true);
  });

  it("panoramaCriticalPath returns a path from root", () => {
    const { path, remaining } = panoramaCriticalPath(steps, {
      a: "succeeded",
      b: "running",
      c: "pending",
      d: "pending",
    });
    expect(path[0]).toBe("a");
    expect(path).toContain("b");
    expect(remaining.length).toBeGreaterThan(0);
  });

  it("navVisibleIds panorama shows all; focus shrinks", () => {
    const statuses = { a: "succeeded" as const, b: "running" as const, c: "pending" as const };
    const pan = navVisibleIds("panorama", steps, statuses);
    expect(pan.visible.size).toBe(4);
    const focus = navVisibleIds("focus", steps, statuses);
    expect(focus.visible.size).toBeLessThanOrEqual(4);
    expect(focus.focus).toEqual(["b"]);
  });

  it("liveFollowStepId：靠后的 running 优先，否则 queued，否则门禁步骤", () => {
    expect(liveFollowStepId(["a", "b", "c"], { a: "succeeded", b: "running" })).toBe("b");
    expect(liveFollowStepId(["a", "b", "c"], { a: "running", b: "failed", c: "running" })).toBe("c");
    expect(liveFollowStepId(["a", "b"], { a: "queued", b: "queued" })).toBe("b");
    expect(liveFollowStepId(["a", "b"], { a: "queued" })).toBe("a");
    expect(liveFollowStepId(["a", "b"], { a: "succeeded" }, "b")).toBe("b");
    expect(liveFollowStepId(["a"], { a: "succeeded" })).toBeUndefined();
    expect(liveFollowStepId(["a", "b"], { a: "failed", b: "pending" })).toBeUndefined();
  });

  it("superseded 视为 DONE，不作为活跃焦点", () => {
    expect(pickFocusIds(steps, { a: "superseded", b: "pending" })).toEqual(
      expect.arrayContaining(["b"]),
    );
    expect(pickFocusIds(steps, { a: "superseded", b: "superseded", c: "superseded", d: "superseded" })).toEqual([]);
  });

  it("relatedWorkflowDesignTargets：当前工作流 + 子工作流引用", () => {
    expect(
      relatedWorkflowDesignTargets({
        workflowName: "parent",
        order: ["a", "child"],
        steps: {
          a: { stepType: "llm" },
          child: { stepType: "sub_workflow", ref: "child-wf" },
        },
      }),
    ).toEqual([
      { name: "parent", kind: "root" },
      { name: "child-wf", kind: "sub", stepId: "child" },
    ]);
  });
});
