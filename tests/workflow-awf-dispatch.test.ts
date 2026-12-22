// @vitest-environment node
/**
 * dispatch=awf-executor：YAML 解析/校验/往返 + executor 调度契约。
 */
import { describe, expect, it } from "vitest";
import {
  engineCapabilities,
  parseWorkflow,
  validateWorkflow,
} from "../resources/workflow-engine/engine/models.js";
import { createDesktopExecutor } from "../resources/workflow-engine/engine/executor.js";
import { upsertConceptualStep } from "../src/shared/workflow-cdm";

function wf(step: string): string {
  return `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: awf-dispatch
spec:
  steps:
    - id: remote
${step}`;
}

describe("dispatch=awf-executor 解析", () => {
  it("保留 dispatch 与 dispatch_options", async () => {
    const parsed = await parseWorkflow(
      wf(`      type: task
      dispatch: awf-executor
      prompt: "remote task"
      capability: coding
      dispatch_options:
        labels:
          team: alpha
          "cap.coding": "1"
        deadline_sec: 600
        permission_policy: standard
`),
    );
    const step = (parsed.spec as { steps: Record<string, unknown>[] }).steps[0]!;
    expect(step.dispatch).toBe("awf-executor");
    expect(step.dispatch_options).toEqual({
      labels: { team: "alpha", "cap.coding": "1" },
      deadline_sec: 600,
      permission_policy: "standard",
    });
  });

  it("local / 缺省都合法；非法值解析期抛错", async () => {
    const local = await parseWorkflow(
      wf(`      type: llm
      dispatch: local
      prompt: p
`),
    );
    const step = (local.spec as { steps: Record<string, unknown>[] }).steps[0]!;
    expect(step.dispatch).toBe("local");
    await expect(
      parseWorkflow(
        wf(`      type: llm
      dispatch: awf-remote
      prompt: p
`),
      ),
    ).rejects.toThrow(/local or awf-executor/);
  });

  it("upsertConceptualStep 往返不丢 dispatch", async () => {
    const yaml = wf(`      type: task
      dispatch: awf-executor
      prompt: p
      dispatch_options:
        deadline_sec: 120
`);
    const next = upsertConceptualStep(yaml, { id: "remote", deps: ["seed"] });
    const parsed = await parseWorkflow(next);
    const step = (parsed.spec as { steps: Record<string, unknown>[] }).steps[0]!;
    expect(step.dispatch).toBe("awf-executor");
    expect(step.dispatch_options).toEqual({ deadline_sec: 120 });
    expect(step.deps).toEqual(["seed"]);
  });
});

describe("dispatch 校验", () => {
  const base = {
    apiVersion: "workflow-wise/v1",
    kind: "Workflow",
    metadata: { name: "d" },
  };
  const validate = (step: Record<string, unknown>) =>
    validateWorkflow({ ...base, spec: { steps: [{ id: "s1", ...step }] } });

  it("engineCapabilities 声明 awfDispatch，合法步骤通过", () => {
    expect(engineCapabilities().features).toContain("awfDispatch");
    expect(
      validate({ type: "task", dispatch: "awf-executor", prompt: "p" }).ok,
    ).toBe(true);
  });

  it("script + dispatch → 拒绝", () => {
    const res = validate({ type: "script", run: "echo x", dispatch: "awf-executor" });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => /only supported on llm\/task/.test(e.message))).toBe(true);
  });

  it("非法 dispatch（程序化绕过解析）→ 拒绝", () => {
    const res = validate({ type: "llm", prompt: "p", dispatch: "remote" });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => /local or awf-executor/.test(e.message))).toBe(true);
  });

  it("dispatch_options 缺少 dispatch / deadline 越界 / labels 非法 → 拒绝", () => {
    const missing = validate({
      type: "llm",
      prompt: "p",
      dispatch_options: { deadline_sec: 600 },
    });
    expect(missing.ok).toBe(false);
    expect(missing.errors.some((e) => /requires dispatch=awf-executor/.test(e.message))).toBe(true);

    const badDeadline = validate({
      type: "llm",
      prompt: "p",
      dispatch: "awf-executor",
      dispatch_options: { deadline_sec: 5 },
    });
    expect(badDeadline.ok).toBe(false);

    const badLabels = validate({
      type: "llm",
      prompt: "p",
      dispatch: "awf-executor",
      dispatch_options: { labels: { "bad key": "v" } },
    });
    expect(badLabels.ok).toBe(false);
  });
});

describe("executor 调度", () => {
  const runStep = async (step: Record<string, unknown>, hooks: Record<string, unknown>) => {
    const exec = createDesktopExecutor({ cwd: process.cwd(), hooks: hooks as never });
    exec.submit(
      "d1",
      { ...step, id: "s1", deps: [] },
      { params: {}, stepOutputs: {}, env: {} },
    );
    for (let i = 0; i < 200; i += 1) {
      const st = (await exec.poll("d1")) as { status: string; result?: unknown; error?: string };
      if (st.status !== "running") return { ok: st.status === "succeeded", result: st.result, error: st.error };
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("dispatch never settled");
  };

  it("engine 只调度：runTask hook 收到 dispatch 字段，本机不额外执行", async () => {
    let seen: Record<string, unknown> | null = null;
    const res = await runStep(
      {
        type: "task",
        dispatch: "awf-executor",
        prompt: "remote",
        dispatch_options: { deadline_sec: 600 },
      },
      {
        runTask: (step: unknown) => {
          seen = step as Record<string, unknown>;
          return { ok: true, output: { text: "from-host" } };
        },
      },
    );
    expect(res.ok).toBe(true);
    expect(seen).toMatchObject({ dispatch: "awf-executor", dispatch_options: { deadline_sec: 600 } });
  });

  it("Host 未注册 → 明确失败（不本地兜底）", async () => {
    const res = await runStep(
      { type: "task", dispatch: "awf-executor", prompt: "remote" },
      {},
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("Host");
  });
});

describe("本地化消息覆盖", () => {
  it("dispatch 校验消息有中文模板", async () => {
    const { localizeEngineIssue } = await import("../src/shared/workflow-engine-messages");
    expect(
      localizeEngineIssue({
        path: "spec.steps.s.dispatch",
        message: "Dispatch is only supported on llm/task steps",
      }).message,
    ).toContain("llm / task");
    expect(
      localizeEngineIssue({
        path: "spec.steps.s.dispatch_options.deadline_sec",
        message: "dispatch_options.deadline_sec must be an integer between 30 and 86400",
      }).message,
    ).toContain("30");
  });
});
