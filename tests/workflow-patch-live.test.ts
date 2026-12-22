import { describe, expect, it } from "vitest";
import {
  createRun,
  patchLiveWorkflow,
  patchPendingWorkflow,
  isRunComplete,
  isAwaitingGrowth,
  computeReady,
  readLiveGuards,
} from "../resources/workflow-engine/engine/engine.js";
import { parseWorkflow, validateWorkflow, isSeedlessWorkflow } from "../resources/workflow-engine/engine/models.js";

const seedlessEmpty = {
  apiVersion: "workflow-wise/v1",
  kind: "Workflow",
  metadata: { name: "seedless-demo", labels: { "vas-dynamic": "seedless" } },
  spec: {
    supervisor: {
      enabled: true,
      maxSteps: 16,
      maxPatchesPerRun: 8,
      maxAddsPerPatch: 4,
    },
    steps: [] as Array<Record<string, unknown>>,
  },
};

describe("patchLiveWorkflow / seedless", () => {
  it("空图起步 → add → 下游 ready；isRunComplete/isAwaitingGrowth", async () => {
    expect(isSeedlessWorkflow(seedlessEmpty)).toBe(true);
    const run = createRun(seedlessEmpty, {});
    expect(Object.keys(run.tasks)).toHaveLength(0);
    expect(isRunComplete(run)).toBe(false);
    expect(isAwaitingGrowth(run, seedlessEmpty)).toBe(true);

    const grown = patchLiveWorkflow(run, seedlessEmpty, {
      add: [
        { id: "a", type: "llm", deps: [], prompt: "seed" },
        { id: "b", type: "llm", deps: ["a"], prompt: "next" },
      ],
      rationale: "grow",
    });
    expect(grown.workflow.spec.steps.map((s: { id: string }) => s.id)).toEqual(["a", "b"]);
    expect(grown.run.livePatchCount).toBe(1);
    expect(isAwaitingGrowth(grown.run, grown.workflow)).toBe(false);
    expect(computeReady(grown.run, grown.workflow)).toEqual(["a"]);

    grown.run.tasks.a.status = "completed";
    expect(computeReady(grown.run, grown.workflow)).toEqual(["b"]);
  });

  it("abort Running 后允许 rewrite", () => {
    const wf = {
      ...seedlessEmpty,
      spec: {
        ...seedlessEmpty.spec,
        steps: [{ id: "a", type: "llm", prompt: "a", deps: [] }],
      },
    };
    const run = createRun(wf, {});
    run.tasks.a.status = "in_progress";
    expect(() =>
      patchLiveWorkflow(run, wf, { rewrite: [{ id: "a", prompt: "rewritten" }] }),
    ).toThrow(/without abort/i);

    const next = patchLiveWorkflow(
      run,
      wf,
      { rewrite: [{ id: "a", prompt: "rewritten" }] },
      { abortedRunning: new Set(["a"]) },
    );
    expect(next.workflow.spec.steps[0].prompt).toBe("rewritten");
    expect(next.run.tasks.a.status).toBe("pending");
  });

  it("supersede 成功步骤并允许新 id；禁止物理删除", () => {
    const wf = {
      ...seedlessEmpty,
      spec: {
        ...seedlessEmpty.spec,
        steps: [{ id: "a", type: "llm", prompt: "a", deps: [] }],
      },
    };
    const run = createRun(wf, {});
    run.tasks.a.status = "completed";
    expect(() => patchLiveWorkflow(run, wf, { remove: ["a"] })).toThrow(/supersede/i);

    const next = patchLiveWorkflow(run, wf, {
      supersede: ["a"],
      add: [{ id: "a2", type: "llm", deps: [], prompt: "replacement" }],
    });
    expect(next.run.tasks.a.status).toBe("superseded");
    expect(next.run.tasks.a2.status).toBe("pending");
    expect(computeReady(next.run, next.workflow)).toContain("a2");
  });

  it("环拒绝与护栏", () => {
    const wf = {
      ...seedlessEmpty,
      spec: {
        ...seedlessEmpty.spec,
        supervisor: { enabled: true, maxSteps: 3, maxPatchesPerRun: 2, maxAddsPerPatch: 1 },
        steps: [
          { id: "a", type: "llm", prompt: "a", deps: [] },
          { id: "b", type: "llm", prompt: "b", deps: ["a"] },
        ],
      },
    };
    const run = createRun(wf, {});
    expect(readLiveGuards(wf).maxAddsPerPatch).toBe(1);
    expect(() =>
      patchLiveWorkflow(run, wf, {
        add: [
          { id: "c", type: "llm", deps: [], prompt: "c" },
          { id: "d", type: "llm", deps: [], prompt: "d" },
        ],
      }),
    ).toThrow(/maxAddsPerPatch/i);

    const one = patchLiveWorkflow(run, wf, {
      add: [{ id: "c", type: "llm", deps: ["b"], prompt: "c" }],
    });
    expect(() =>
      patchLiveWorkflow(one.run, one.workflow, {
        rewrite: [
          { id: "b", deps: ["c"] },
          { id: "c", deps: ["b"] },
        ],
      }),
    ).toThrow(/cycle/i);

    expect(() =>
      patchLiveWorkflow(one.run, one.workflow, {
        add: [{ id: "overflow", type: "llm", deps: [], prompt: "x" }],
      }),
    ).toThrow(/maxSteps/i);
  });

  it("仅 supervisor.seedless 亦视为无种子（允许空图）", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: seedless-sup-only
spec:
  supervisor:
    seedless: true
  steps: []
`;
    const wf = await parseWorkflow(yaml);
    expect(isSeedlessWorkflow(wf)).toBe(true);
    const v = validateWorkflow(wf);
    expect(v.ok).toBe(true);
    expect(v.errors.some((e: { code?: string }) => e.code === "seedless_empty")).toBe(true);
  });

  it("常规空图：解析拒绝", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: conventional-empty
spec:
  steps: []
`;
    await expect(parseWorkflow(yaml)).rejects.toThrow(/non-empty|seedless/i);
  });

  it("监督者启用但无显式 seedless knobs：空图仍拒绝（≠产品无种子）", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: supervisor-empty-not-seedless
  labels:
    vas-supervisor: on
spec:
  supervisor:
    enabled: true
  steps: []
`;
    await expect(parseWorkflow(yaml)).rejects.toThrow(/supervisor-on alone is not seedless/i);
    const obj = {
      apiVersion: "workflow-wise/v1",
      kind: "Workflow",
      metadata: { name: "sup-empty", labels: { "vas-supervisor": "on" } },
      spec: { supervisor: { enabled: true }, steps: [] as unknown[] },
    };
    expect(isSeedlessWorkflow(obj)).toBe(false);
    const v = validateWorkflow(obj as never);
    expect(v.ok).toBe(false);
    expect(
      v.errors.some(
        (e: { message?: string; code?: string }) =>
          e.code === "conventional_empty" && /supervisor-on alone is not seedless/i.test(e.message ?? ""),
      ),
    ).toBe(true);
  });

  it("parse/validate 空图 seedless；pending-only 回归", async () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: empty-seed
  labels:
    vas-dynamic: seedless
spec:
  supervisor:
    enabled: true
  steps: []
`;
    const wf = await parseWorkflow(yaml);
    expect(wf.spec.supervisor?.enabled).toBe(true);
    expect(isSeedlessWorkflow(wf)).toBe(true);
    const v = validateWorkflow(wf);
    expect(v.ok).toBe(true);
    expect(v.errors.some((e: { code?: string }) => e.code === "seedless_empty")).toBe(true);

    const base = {
      apiVersion: "workflow-wise/v1",
      kind: "Workflow",
      metadata: { name: "pend" },
      spec: {
        steps: [
          { id: "a", type: "llm", prompt: "a", deps: [] },
          { id: "b", type: "llm", prompt: "b", deps: ["a"] },
        ],
      },
    };
    const run = createRun(base, {});
    run.tasks.a.status = "completed";
    expect(() => patchPendingWorkflow(run, base, { remove: ["a"] })).toThrow(/completed|supersede/i);
    const ok = patchPendingWorkflow(run, base, {
      add: [{ id: "c", type: "llm", deps: ["a"], prompt: "extra" }],
    });
    expect(ok.run.tasks.c.status).toBe("pending");
  });
});
