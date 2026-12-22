// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createEngineHarness,
  instantOkExecutor,
  type EngineHarness,
} from "./helpers/workflow-engine-harness";

const TWO_STEPS = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: harness-two
spec:
  steps:
    - id: a
      type: llm
      prompt: prompt-a
    - id: b
      type: llm
      prompt: prompt-b
      deps: [a]
`;

/** 派发后永不结算的执行器（poll 恒 running），配虚拟时钟测超时路径。 */
function parkingExecutor() {
  const jobs = new Map<string, string>();
  return {
    submitted: jobs,
    async submit(dispatchId: string, step: { id: string }) {
      jobs.set(dispatchId, step.id);
    },
    async poll(dispatchId: string) {
      const stepId = jobs.get(dispatchId);
      if (!stepId) return { id: dispatchId, stepId: "", status: "failed", error: "unknown dispatch" };
      return { id: dispatchId, stepId, status: "running" };
    },
    async abort() {},
  };
}

async function runTwoSteps(h: EngineHarness): Promise<void> {
  await h.tick(); // dispatch a + poll 结算 a
  await h.tick(); // dispatch b + poll 结算 b → run:complete
}

describe("引擎测试 harness（测试即规范）", () => {
  it("虚拟时钟：dispatch 超时路径不 sleep——advance 后 tick 即按超时失败结算", async () => {
    const h = await createEngineHarness({
      yaml: `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: harness-timeout
spec:
  steps:
    - id: slow
      type: llm
      prompt: never-settles
`,
      executor: parkingExecutor(),
      heartbeatTimeout: 1000,
    });

    await h.tick(); // dispatch slow（startedAt = 虚拟时钟 t0），poll 仍 running
    h.expectEvent("task:dispatch", (r) => r.args[0] === "slow");

    h.clock.advance(2000); // 越过 heartbeatTimeout=1000ms，无需真实等待
    await h.tick(); // hung → abort → 按超时失败结算 → run:fail

    const settle = h.expectEvent("task:settle", (r) => r.args[0] === "slow");
    const result = settle.args[2] as { success: boolean; error?: string };
    expect(result.success).toBe(false);
    expect(result.error).toContain("dispatch timeout");
    h.expectEvent("run:fail");
    h.assertAllAnswered();
  });

  it("hook 垫片：垫在引擎下记录拦截点载荷，modify 改写直达执行器；内部事件序列可按序断言", async () => {
    const submitted: { stepId: string; prompt?: string }[] = [];
    const jobs = new Map<string, string>();
    const executor = {
      async submit(dispatchId: string, step: { id: string; prompt?: string }) {
        jobs.set(dispatchId, step.id);
        submitted.push({ stepId: step.id, prompt: step.prompt });
      },
      async poll(dispatchId: string) {
        const stepId = jobs.get(dispatchId) ?? "";
        jobs.delete(dispatchId);
        return { id: dispatchId, stepId, status: "succeeded", result: { text: "ok" } };
      },
      async abort() {},
    };
    const h = await createEngineHarness({ yaml: TWO_STEPS, executor });

    // 垫片：观察全部 step.check，且只改写 a 的 prompt
    h.shim.on("step.check", (payload) =>
      payload.stepId === "a" ? { decision: "modify", patch: { prompt: "REWRITTEN-BY-SHIM" } } : null,
    );
    await runTwoSteps(h);

    // 垫片看到引擎触达的两个拦截点（按序、带载荷）
    expect(h.shim.calls.map((c) => c.event)).toEqual(["step.check", "step.check"]);
    expect(h.shim.calls.map((c) => c.payload.stepId)).toEqual(["a", "b"]);
    // modify 只作用本次派发：a 被改写、b 原样
    expect(submitted[0]?.prompt).toBe("REWRITTEN-BY-SHIM");
    expect(submitted[1]?.prompt).toBe("prompt-b");

    // 引擎内部事件序列：a 的 step.check 垫片命中（task:hook）先于派发，随后 派发→结算×2→完成
    expect(
      h.events.map((e) => `${e.type}:${typeof e.args[0] === "string" ? e.args[0] : ""}`),
    ).toEqual([
      "task:hook:a",
      "task:dispatch:a",
      "task:settle:a",
      "task:dispatch:b",
      "task:settle:b",
      "run:complete:",
    ]);
  });

  it("未应答事件抛错并点名：无断言应答时收尾报出每个漏测事件（红）", async () => {
    const h = await createEngineHarness({ yaml: TWO_STEPS, executor: instantOkExecutor() });
    await runTwoSteps(h);

    expect(h.unanswered()).toEqual(["task:dispatch", "task:settle", "run:complete"]);
    expect(() => h.assertAllAnswered()).toThrow(/未应答的引擎事件.*task:dispatch/);
    expect(() => h.assertAllAnswered()).toThrow(/task:settle/);
    expect(() => h.assertAllAnswered()).toThrow(/run:complete/);
  });

  it("逐条 expectEvent 应答后收尾转绿；应答不存在的事件同样点名（绿）", async () => {
    const h = await createEngineHarness({ yaml: TWO_STEPS, executor: instantOkExecutor() });
    await runTwoSteps(h);

    h.expectEvent("task:dispatch", (r) => r.args[0] === "a");
    h.expectEvent("task:settle", (r) => r.args[0] === "a");
    h.expectEvent("task:dispatch", (r) => r.args[0] === "b");
    h.expectEvent("task:settle", (r) => r.args[0] === "b");
    h.expectEvent("run:complete");
    expect(h.unanswered()).toEqual([]);
    expect(() => h.assertAllAnswered()).not.toThrow();

    // 应答一个从未发出的事件：点名已见事件，帮助定位漏写/写错
    expect(() => h.expectEvent("task:heal")).toThrow(/task:heal/);
  });
});
