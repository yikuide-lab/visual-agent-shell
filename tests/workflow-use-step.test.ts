// @vitest-environment node
/**
 * `use` 步骤（运行时资源轨道）契约测试 —— 真跑引擎的 createDesktopExecutor。
 *
 * 关注三件事：
 * 1. 引擎认得 `use`，且 `validateWorkflow` 对它 fail loud；
 * 2. 引擎**只调度不判定** —— 没有 Host 的 `runUse` hook 时必须明确报错，
 *    而不是悄悄当成功（这正是「声明 ≠ 授权」的引擎侧体现）；
 * 3. hook 收到的参数原样透传（引擎不得改写 resource / with）。
 */
import { describe, expect, it } from "vitest";
import {
  engineCapabilities,
  parseWorkflow,
  StepType,
  validateWorkflow,
  validateWorkflowGrants,
} from "../resources/workflow-engine/engine/models.js";
import { createDesktopExecutor } from "../resources/workflow-engine/engine/executor.js";

const OK = "result";

function wf(step: string): string {
  return `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: use-test
spec:
  steps:
    - id: s1
      type: use
${step}`;
}

describe("StepType.Use", () => {
  it("枚举含 use", () => {
    expect(StepType.Use).toBe("use");
    // 不断言总数：step type 是共享枚举，别处新增类型不该让本用例红。
    expect(Object.values(StepType)).toContain("use");
    expect(Object.values(StepType).length).toBeGreaterThanOrEqual(7);
  });

  it("engineCapabilities.features 认识 resourceUse", () => {
    const caps = engineCapabilities();
    expect(caps.stepTypes).toContain("use");
    expect(caps.features).toContain("resourceUse");
  });
});

describe("normalizeStep / parseWorkflow", () => {
  it("保留 resource / action / with", async () => {
    const p = await parseWorkflow(wf(`      resource: "mcp://peer-a/postgres"
      action: invoke
      with:
        operation: query
        args:
          sql: "select 1"
`));
    const step = (p.spec as { steps: Record<string, unknown>[] }).steps[0];
    expect(step.resource).toBe("mcp://peer-a/postgres");
    expect(step.action).toBe("invoke");
    expect(step.with).toEqual({ operation: "query", args: { sql: "select 1" } });
  });

  it("action 缺省 = 合法（宿主按 invoke 处理）", async () => {
    const p = await parseWorkflow(wf(`      resource: "tool://local/kb.search"
`));
    const step = (p.spec as { steps: Record<string, unknown>[] }).steps[0];
    expect(step.resource).toBe("tool://local/kb.search");
    expect(step.action).toBeUndefined();
  });

  it("缺 resource → 解析期即抛（不留半截步骤）", async () => {
    await expect(parseWorkflow(wf(`      action: invoke
`))).rejects.toThrow(/resource/);
  });

  it("action 非法 → 解析期即抛", async () => {
    await expect(parseWorkflow(wf(`      resource: "tool://local/x"
      action: nope
`))).rejects.toThrow(/discover or invoke/);
  });

  it("with 非对象 → 解析期即抛", async () => {
    await expect(parseWorkflow(wf(`      resource: "tool://local/x"
      with: "str"
`))).rejects.toThrow(/with/);
  });

  it("YAML 往返不丢 use 字段", async () => {
    const p = await parseWorkflow(wf(`      resource: "agent://local/reviewer"
      action: discover
      with:
        selector:
          kinds: [agent]
`));
    const step = (p.spec as { steps: Record<string, unknown>[] }).steps[0];
    expect(step.resource).toBe("agent://local/reviewer");
    expect(step.action).toBe("discover");
  });
});

describe("validateWorkflow — use 步骤 fail loud", () => {
  const base = {
    apiVersion: "workflow-wise/v1",
    kind: "Workflow",
    metadata: { name: "u" },
  };

  it("合法 use 步骤通过", () => {
    const res = validateWorkflow({
      ...base,
      spec: { steps: [{ id: "s1", type: "use", resource: "mcp://peer-a/pg", action: "invoke" }] },
    });
    expect(res.ok).toBe(true);
  });

  it("缺 resource → error", () => {
    const res = validateWorkflow({ ...base, spec: { steps: [{ id: "s1", type: "use" }] } });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => /requires "resource"/.test(e.message))).toBe(true);
  });

  it("action 非法 → error", () => {
    const res = validateWorkflow({ ...base, spec: { steps: [{ id: "s1", type: "use", resource: "mcp://local/a", action: "bogus" }] } });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => /discover or invoke/.test(e.message))).toBe(true);
  });

  it("use 步骤的 grants 仍被校验（声明与运行同一条轨道）", () => {
    const res = validateWorkflow({
      ...base,
      spec: { grants: [{ resource: "" }], steps: [{ id: "s1", type: "use", resource: "mcp://local/a" }] },
    });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.code === "grant_malformed")).toBe(true);
  });

  it("validateWorkflowGrants 与 use 步骤互不干扰", () => {
    expect(validateWorkflowGrants({ spec: { grants: [{ resource: "mcp://local/a" }] } }).ok).toBe(true);
  });
});

describe("executor 调度", () => {
  /**
   * 对外只有 submit(dispatchId, step, context) / poll —— 引擎不导出 runStep。
   * submit 内部是 fire-and-forget 的 Promise 链，所以要轮询到终态再断言。
   */
  const runStep = async (step: Record<string, unknown>, hooks: Record<string, unknown>) => {
    const exec = createDesktopExecutor({ cwd: process.cwd(), hooks: hooks as never });
    exec.submit("d1", { ...step, id: "s1", deps: [] }, { params: {}, stepOutputs: {}, env: {} });
    for (let i = 0; i < 200; i += 1) {
      const st = (await exec.poll("d1")) as { status: string; result?: unknown; error?: string };
      if (st.status !== "running") {
        return { ok: st.status === "succeeded", result: st.result, error: st.error };
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("dispatch never settled");
  };

  it("无 runUse hook → 明确报错，不当成功（引擎无权自行放行）", async () => {
    const res = await runStep({ type: "use", resource: "mcp://peer-a/pg" }, {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain("runUse");
    expect(res.error).toContain("Host");
  });

  it("有 hook → 调度并原样透传参数", async () => {
    let seen: unknown = null;
    const res = await runStep(
      { type: "use", resource: "mcp://peer-a/pg", action: "invoke", with: { operation: "query", args: { sql: "select 1" } } },
      {
        runUse: (step: unknown) => {
          seen = step;
          return { ok: true, output: { text: OK } };
        },
      },
    );
    expect(res.ok).toBe(true);
    const step = seen as Record<string, unknown>;
    expect(step.resource).toBe("mcp://peer-a/pg");
    expect(step.action).toBe("invoke");
    expect(step.with).toEqual({ operation: "query", args: { sql: "select 1" } });
  });

  it("hook 失败原样冒泡（不吞）", async () => {
    const res = await runStep(
      { type: "use", resource: "mcp://peer-a/pg" },
      {
        runUse: () => ({ ok: false, error: "denied", code: "denied" }),
      },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe("denied");
    expect(res.error).toBe("denied");
  });

  it("discover 动作也走同一个 hook", async () => {
    let seen: Record<string, unknown> | null = null;
    await runStep(
      { type: "use", resource: "mcp://peer-a/pg", action: "discover" },
      {
        runUse: (step: unknown) => {
          seen = step as Record<string, unknown>;
          return { ok: true, output: { resources: [] } };
        },
      },
    );
    expect((seen as unknown as Record<string, unknown>).action).toBe("discover");
  });

  it("已有 hook 不受影响（llm / task / sub_workflow / collab_peer 仍各走各的）", async () => {
    const calls: string[] = [];
    const hooks = {
      runLlm: () => {
        calls.push("llm");
        return { ok: true, output: { text: "x" } };
      },
      runTask: () => {
        calls.push("task");
        return { ok: true, output: { text: "x" } };
      },
      runSubWorkflow: () => {
        calls.push("sw");
        return { ok: true, output: {} };
      },
      runCollabPeer: () => {
        calls.push("cp");
        return { ok: true, output: {} };
      },
    };
    for (const type of ["llm", "task", "sub_workflow", "collab_peer"] as const) {
      const res = await runStep({ type, prompt: "p", inputs: { a: 1 }, ref: "r", peer: { kind: "session" } }, hooks);
      expect(res.ok, type).toBe(true);
    }
    expect(calls.sort()).toEqual(["cp", "llm", "sw", "task"]);
  });
});

describe("本地化消息覆盖", () => {
  it("use 步骤两条引擎错误有中文模板", async () => {
    const { localizeEngineIssue } = await import("../src/shared/workflow-engine-messages");
    const a = localizeEngineIssue({ path: "spec.steps.s1.resource", message: 'Use step requires "resource"' });
    expect(a.message).toContain("use 步骤");
    const b = localizeEngineIssue({ path: "spec.steps.s1.action", message: "Use step action must be discover or invoke" });
    expect(b.message).toContain("discover");
    expect(b.message).toContain("invoke");
  });
});
describe("use 步骤的 prompt 变量替换", () => {
  it("with.prompt 里的 {{ step.output }} 在进 hook 前被替换", async () => {
    let seenPrompt = "";
    const exec = createDesktopExecutor({
      cwd: process.cwd(),
      hooks: {
        runUse: (step: unknown) => {
          seenPrompt = (step as { with?: { prompt?: string } }).with?.prompt ?? "";
          return { ok: true, output: { text: "x" } };
        },
      } as never,
    });
    exec.submit(
      "d1",
      {
        id: "s1",
        deps: ["up"],
        type: "use",
        resource: "agent://local/reviewer",
        action: "invoke",
        with: { prompt: "看这些：{{ up.output }}" },
      } as never,
      { params: {}, stepOutputs: { up: { text: "KB背景" } }, env: {} } as never,
    );
    for (let i = 0; i < 200; i += 1) {
      const st = (await exec.poll("d1")) as { status: string };
      if (st.status !== "running") break;
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(seenPrompt).toBe("看这些：KB背景");
  });

  it("无 prompt 时 step 原样透传（不做无谓改写）", async () => {
    let seen: unknown = null;
    const exec = createDesktopExecutor({
      cwd: process.cwd(),
      hooks: {
        runUse: (step: unknown) => {
          seen = step;
          return { ok: true, output: {} };
        },
      } as never,
    });
    exec.submit(
      "d2",
      { id: "s2", deps: [], type: "use", resource: "tool://local/x", with: { operation: "search" } } as never,
      { params: {}, stepOutputs: {}, env: {} } as never,
    );
    for (let i = 0; i < 200; i += 1) {
      const st = (await exec.poll("d2")) as { status: string };
      if (st.status !== "running") break;
      await new Promise((r) => setTimeout(r, 5));
    }
    expect((seen as { with?: unknown }).with).toEqual({ operation: "search" });
  });
});
