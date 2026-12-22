import { describe, expect, it } from "vitest";
import {
  scoreSuperviseDifficulty,
  explainSuperviseDifficulty,
  supervisorTierEffort,
  resolveSupervisorRoute,
  supervisorMode,
} from "../resources/workflow-supervisor-route.mjs";
import { pickRoute } from "../resources/workflow-llm-client.mjs";

const routes = {
  analysis: {
    kind: "openai-compatible",
    provider: "openai",
    model: "gpt-analysis",
    baseURL: "https://api.example/v1",
    apiKey: "k1",
  },
  draft: {
    kind: "openai-compatible",
    provider: "openai",
    model: "gpt-draft",
    baseURL: "https://api.example/v1",
    apiKey: "k2",
  },
  reasoning: {
    kind: "openai-compatible",
    provider: "openai",
    model: "gpt-reason",
    baseURL: "https://api.example/v1",
    apiKey: "k3",
  },
  "openai/gpt-pinned": {
    kind: "openai-compatible",
    provider: "openai",
    model: "gpt-pinned",
    baseURL: "https://api.example/v1",
    apiKey: "k4",
  },
  __default__: {
    kind: "openai-compatible",
    provider: "openai",
    model: "gpt-default",
    baseURL: "https://api.example/v1",
    apiKey: "kd",
  },
};

describe("scoreSuperviseDifficulty", () => {
  it("__seed__ / 空图 → hard", () => {
    expect(scoreSuperviseDifficulty({ settledStepId: "__seed__", result: { success: true } })).toBe(
      "hard",
    );
    expect(
      scoreSuperviseDifficulty({
        settledStepId: "a",
        result: { success: true },
        workflow: { spec: { steps: [] } },
        run: { tasks: {} },
      }),
    ).toBe("hard");
  });

  it("失败 → hard", () => {
    expect(
      scoreSuperviseDifficulty({
        settledStepId: "a",
        result: { success: false },
        workflow: { spec: { steps: [{ id: "a" }] } },
        run: { tasks: { a: { status: "failed" } } },
      }),
    ).toBe("hard");
  });

  it("低负载 → easy", () => {
    expect(
      scoreSuperviseDifficulty({
        settledStepId: "a",
        result: { success: true },
        workflow: { spec: { steps: [{ id: "a" }, { id: "b" }] } },
        run: { livePatchCount: 0, tasks: { a: { status: "succeeded" }, b: { status: "pending" } } },
      }),
    ).toBe("easy");
  });
});

describe("resolveSupervisorRoute", () => {
  it("钉死 provider/model 覆盖档位与 capability", () => {
    const wf = {
      spec: {
        supervisor: {
          provider: "openai",
          model: "gpt-pinned",
          capability: "analysis",
          routing: { tiers: { hard: { capability: "reasoning" } } },
        },
      },
    };
    const r = resolveSupervisorRoute({
      workflow: wf,
      tier: "hard",
      hostRoutes: routes,
      pickRoute,
    });
    expect(r.via).toBe("pinned");
    expect(r.route?.model).toBe("gpt-pinned");
  });

  it("无钉死时 hard 档走 reasoning capability", () => {
    const wf = {
      spec: {
        supervisor: {
          capability: "analysis",
          routing: {
            tiers: {
              easy: { capability: "draft" },
              standard: { capability: "analysis" },
              hard: { capability: "reasoning" },
            },
          },
        },
      },
    };
    const r = resolveSupervisorRoute({
      workflow: wf,
      tier: "hard",
      hostRoutes: routes,
      pickRoute,
    });
    expect(r.via).toBe("tier:hard");
    expect(r.capability).toBe("reasoning");
    expect(r.route?.model).toBe("gpt-reason");
  });

  it("无档位时回落 supervisor.capability", () => {
    const wf = { spec: { supervisor: { capability: "draft" } } };
    const r = resolveSupervisorRoute({
      workflow: wf,
      tier: "easy",
      hostRoutes: routes,
      pickRoute,
    });
    expect(r.via).toBe("capability");
    expect(r.route?.model).toBe("gpt-draft");
  });
});

describe("supervisorMode", () => {
  it("缺省 auto；非法值回落 auto", () => {
    expect(supervisorMode({})).toBe("auto");
    expect(supervisorMode({ spec: { supervisor: { mode: "workflow" } } })).toBe("workflow");
    expect(supervisorMode({ spec: { supervisor: { mode: "nope" } } })).toBe("auto");
  });
});

describe("explainSuperviseDifficulty / supervisorTierEffort", () => {
  it("与 scoreSuperviseDifficulty 同档并给出理由", () => {
    expect(explainSuperviseDifficulty({ settledStepId: "__seed__", result: { success: true } })).toEqual({
      tier: "hard",
      reason: "seed step on empty graph",
    });
    const failed = explainSuperviseDifficulty({
      settledStepId: "s1",
      result: { success: false },
      workflow: { spec: { steps: [{}] } },
    });
    expect(failed.tier).toBe("hard");
    expect(failed.reason).toContain("s1");
    const steady = explainSuperviseDifficulty({
      settledStepId: "s1",
      result: { success: true },
      run: { livePatchCount: 0, tasks: { s1: { status: "completed" } } },
      workflow: { spec: { steps: [{}, {}] } },
    });
    expect(steady.tier).toBe("easy");
    expect(steady.reason).toBe("steady state");
  });

  it("tier → VAS effort 五档映射：easy→low / standard→medium / hard→high", () => {
    expect(supervisorTierEffort("easy")).toBe("low");
    expect(supervisorTierEffort("standard")).toBe("medium");
    expect(supervisorTierEffort("hard")).toBe("high");
    expect(supervisorTierEffort("unknown")).toBe("low");
  });
});
