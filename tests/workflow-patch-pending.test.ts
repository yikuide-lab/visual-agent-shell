import { describe, expect, it } from "vitest";
import { createRun, patchPendingWorkflow } from "../resources/workflow-engine/engine/engine.js";

const baseWorkflow = {
  apiVersion: "workflow-wise/v1",
  kind: "Workflow",
  metadata: { name: "dyn" },
  spec: {
    steps: [
      { id: "a", type: "llm", prompt: "a", deps: [] },
      { id: "b", type: "llm", prompt: "b", deps: ["a"] },
      { id: "c", type: "llm", prompt: "c", deps: ["b"] },
    ],
  },
};

describe("patchPendingWorkflow", () => {
  it("adds a pending step and rejects cycles", () => {
    const run = createRun(baseWorkflow, {});
    const next = patchPendingWorkflow(run, baseWorkflow, {
      add: [{ id: "d", type: "llm", deps: ["a"], prompt: "extra" }],
      rationale: "cover gap",
    });
    expect(next.workflow.spec.steps.some((s: { id: string }) => s.id === "d")).toBe(true);
    expect(next.run.tasks.d.status).toBe("pending");

    expect(() =>
      patchPendingWorkflow(next.run, next.workflow, {
        rewrite: [{ id: "d", deps: ["c"] }],
        // c depends on b depends on a; if we also make something point back — create cycle via rewrite c deps to include d after making d depend on c
      }),
    ).not.toThrow();

    // force cycle: d→c and c→d
    const withD = next;
    expect(() =>
      patchPendingWorkflow(withD.run, withD.workflow, {
        rewrite: [
          { id: "d", deps: ["c"] },
          { id: "c", deps: ["d"] },
        ],
      }),
    ).toThrow(/cycle/i);
  });

  it("cannot remove non-pending step", () => {
    const run = createRun(baseWorkflow, {});
    run.tasks.a.status = "completed";
    expect(() =>
      patchPendingWorkflow(run, baseWorkflow, { remove: ["a"] }),
    ).toThrow(/completed|supersede|non-pending/i);
  });
});
