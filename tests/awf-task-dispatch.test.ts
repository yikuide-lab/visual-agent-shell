// @vitest-environment node
/**
 * `dispatch: awf-executor` 宿主：create → 409 幂等 → 长轮询终态 / 中止 / 超时。
 * 所有网络与等待均注入 fake，不联网、不真 sleep。
 */
import { describe, expect, it } from "vitest";
import type { AwfSettings } from "../src/shared/settings";
import type { AwfProxyResult } from "../src/main/awf";
import {
  buildAwfExternalRef,
  dispatchAwfTask,
  parseAwfTaskJson,
  type AwfTaskRequest,
} from "../src/main/awf-task-dispatch";

const CFG = { baseUrl: "https://awf.example", token: "jwt-token" } as AwfSettings;
const INPUT = {
  runId: "wf-run-3",
  stepId: "remote-step",
  dispatchId: "d-7",
  prompt: "请在远端执行这个任务",
  capability: "coding",
  labels: { team: "alpha" },
  deadlineSec: 600,
  permissionPolicy: "standard",
};

type Call = { method: string; path: string; body?: unknown };

function makeRequest(
  handler: (call: Call) => AwfProxyResult | Promise<AwfProxyResult>,
): { request: AwfTaskRequest; calls: Call[] } {
  const calls: Call[] = [];
  const request: AwfTaskRequest = async (_cfg, path, opts) => {
    const call = {
      method: opts?.method ?? "GET",
      path,
      ...(opts?.body !== undefined ? { body: opts.body } : {}),
    };
    calls.push(call);
    return handler(call);
  };
  return { request, calls };
}

const CREATED: AwfProxyResult = {
  ok: true,
  status: 201,
  json: { id: 7, status: "queued", external_ref: "x" },
};

describe("buildAwfExternalRef", () => {
  it("uses run/step/dispatch and falls back when dispatchId is missing", () => {
    expect(
      buildAwfExternalRef({ runId: "wf-run-3", stepId: "s1", dispatchId: "d-7" }),
    ).toBe("vas:run:wf-run-3:step:s1:dispatch:d-7");
    expect(buildAwfExternalRef({ runId: "wf-run-3", stepId: "s1" })).toBe(
      "vas:run:wf-run-3:step:s1",
    );
    expect(buildAwfExternalRef({ runId: "a b", stepId: "s/1", dispatchId: "d#1" })).toBe(
      "vas:run:a-b:step:s-1:dispatch:d-1",
    );
    expect(buildAwfExternalRef({})).toBe("vas:run:na:step:na");
  });
});

describe("parseAwfTaskJson", () => {
  it("accepts flat and nested result shapes", () => {
    expect(
      parseAwfTaskJson({
        id: 1,
        status: "done",
        result: { ok: true, output: "hi", truncated: true },
        claimed_by: "node-a",
      }),
    ).toEqual({ id: "1", status: "done", output: "hi", truncated: true, claimedBy: "node-a" });
    expect(parseAwfTaskJson({ id: "2", status: "failed", error: "boom" })).toEqual({
      id: "2",
      status: "failed",
      error: "boom",
    });
    expect(parseAwfTaskJson({})).toBeNull();
  });
});

describe("dispatchAwfTask", () => {
  it("creates, long-polls to done and returns output/attribution", async () => {
    const { request, calls } = makeRequest((call) => {
      if (call.method === "POST") return CREATED;
      return {
        ok: true,
        status: 200,
        json: {
          id: 7,
          status: "done",
          claimed_by: "node-a",
          result: { ok: true, output: "REMOTE OK" },
        },
      };
    });
    const result = await dispatchAwfTask(CFG, INPUT, {
      request,
      sleep: async () => {},
      now: () => 1_000,
    });
    expect(result).toMatchObject({
      ok: true,
      status: "done",
      output: "REMOTE OK",
      taskId: "7",
      attempts: 1,
      claimedBy: "node-a",
      externalRef: "vas:run:wf-run-3:step:remote-step:dispatch:d-7",
    });

    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/executor-tasks" });
    const body = calls[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      external_ref: "vas:run:wf-run-3:step:remote-step:dispatch:d-7",
      deadline_sec: 600,
      audience: { kind: "owner" },
      labels: { team: "alpha", "cap.coding": "1" },
    });
    const payload = body.payload as Record<string, unknown>;
    expect(payload).toMatchObject({
      kind: "workflow-step",
      prompt: INPUT.prompt,
      capability: "coding",
      permission_policy: "standard",
      run_id: "wf-run-3",
      step_id: "remote-step",
      dispatch_id: "d-7",
    });
    expect(calls[1]?.path).toBe("/api/executor-tasks/7?wait_sec=30");
  });

  it("treats 409 with id as idempotent hit (no list lookup)", async () => {
    const { request, calls } = makeRequest((call) => {
      if (call.method === "POST") {
        return { ok: false, status: 409, json: { detail: "exists", id: 9, status: "queued" } };
      }
      return {
        ok: true,
        status: 200,
        json: { id: 9, status: "done", result: { ok: true, output: "existing" } },
      };
    });
    const result = await dispatchAwfTask(CFG, INPUT, { request, now: () => 0 });
    expect(result).toMatchObject({ ok: true, taskId: "9", output: "existing" });
    expect(calls.filter((call) => call.path.includes("external_ref="))).toHaveLength(0);
  });

  it("resolves 409 without id via GET ?external_ref=", async () => {
    const { request, calls } = makeRequest((call) => {
      if (call.method === "POST") return { ok: false, status: 409, json: { detail: "exists" } };
      if (call.path.startsWith("/api/executor-tasks?external_ref=")) {
        return { ok: true, status: 200, json: { tasks: [{ id: 11, status: "queued" }] } };
      }
      return {
        ok: true,
        status: 200,
        json: { id: 11, status: "done", result: { ok: true, output: "looked-up" } },
      };
    });
    const result = await dispatchAwfTask(CFG, INPUT, { request, now: () => 0 });
    expect(result).toMatchObject({ ok: true, taskId: "11", output: "looked-up" });
    expect(calls.some((call) => call.path.startsWith("/api/executor-tasks?external_ref="))).toBe(
      true,
    );
  });

  it.each([
    ["failed", "远端炸了", "远端炸了"],
    ["expired", undefined, "远程任务过期（无人领取或超时）"],
    ["cancelled", undefined, "远程任务已取消"],
  ])("maps terminal %s", async (status, remoteError, expectedError) => {
    const { request } = makeRequest((call) => {
      if (call.method === "POST") return CREATED;
      return {
        ok: true,
        status: 200,
        json: {
          id: 7,
          status,
          result: { ok: false, ...(remoteError ? { error: remoteError } : {}) },
        },
      };
    });
    const result = await dispatchAwfTask(CFG, INPUT, { request, now: () => 0 });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(status);
    expect(result.error).toBe(expectedError);
  });

  it("aborts locally and DELETEs the remote task", async () => {
    const controller = new AbortController();
    let polls = 0;
    const { request, calls } = makeRequest((call) => {
      if (call.method === "POST") return CREATED;
      if (call.method === "DELETE") return { ok: true, status: 200, json: {} };
      polls += 1;
      controller.abort();
      return { ok: true, status: 200, json: { id: 7, status: "running" } };
    });
    const result = await dispatchAwfTask(CFG, INPUT, {
      request,
      now: () => 0,
      signal: controller.signal,
    });
    expect(polls).toBe(1);
    expect(result).toMatchObject({ ok: false, status: "aborted", taskId: "7" });
    expect(result.error).toContain("本地中止");
    expect(calls.some((call) => call.method === "DELETE" && call.path.endsWith("/7"))).toBe(true);
  });

  it("times out and best-effort DELETEs", async () => {
    let clock = 0;
    const { request, calls } = makeRequest((call) => {
      if (call.method === "POST") return CREATED;
      if (call.method === "DELETE") return { ok: true, status: 200, json: {} };
      clock += 400_000;
      return { ok: true, status: 200, json: { id: 7, status: "queued" } };
    });
    const result = await dispatchAwfTask(CFG, INPUT, {
      request,
      now: () => clock,
      timeoutMs: 300_000,
    });
    expect(result).toMatchObject({ ok: false, status: "timeout" });
    expect(result.error).toContain("超时");
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });

  it("fails explicitly when AWF is not configured (no request)", async () => {
    const { request, calls } = makeRequest(() => CREATED);
    const result = await dispatchAwfTask(
      { baseUrl: "", token: "" } as AwfSettings,
      INPUT,
      { request },
    );
    expect(result).toMatchObject({ ok: false, status: "not-configured" });
    expect(result.error).toContain("未配置 AWF");
    expect(calls).toHaveLength(0);
  });

  it("rejects payloads above 256KB before POST", async () => {
    const { request, calls } = makeRequest(() => CREATED);
    const result = await dispatchAwfTask(
      CFG,
      { ...INPUT, prompt: "x".repeat(300 * 1024) },
      { request },
    );
    expect(result).toMatchObject({ ok: false, status: "invalid" });
    expect(result.error).toContain("256KB");
    expect(calls).toHaveLength(0);
  });

  it("propagates output truncation", async () => {
    const { request } = makeRequest((call) => {
      if (call.method === "POST") return CREATED;
      return {
        ok: true,
        status: 200,
        json: { id: 7, status: "done", result: { ok: true, output: "cut", truncated: true } },
      };
    });
    const result = await dispatchAwfTask(CFG, INPUT, { request, now: () => 0 });
    expect(result).toMatchObject({ ok: true, truncated: true, output: "cut" });
  });

  it("clamps deadline and labels; encodes capability", async () => {
    const { request, calls } = makeRequest((call) =>
      call.method === "POST" ? CREATED : { ok: true, status: 200, json: { id: 7, status: "done" } },
    );
    await dispatchAwfTask(
      CFG,
      {
        ...INPUT,
        deadlineSec: 5,
        labels: { "bad key": "x", ok: "v", "cap.coding": "custom" },
      },
      { request, now: () => 0 },
    );
    const body = calls[0]?.body as Record<string, unknown>;
    expect(body.deadline_sec).toBe(30);
    expect(body.labels).toEqual({ ok: "v", "cap.coding": "custom" });
  });
});
