// @vitest-environment node
import { describe, expect, it } from "vitest";
import { validateAwfPath } from "../src/main/awf";
import type { AwfSettings } from "../src/shared/settings";
import {
  mapAwfRunJson,
  parseAwfWorkflowId,
  remoteRunAndWait,
} from "../src/main/awf-remote-run";

const CFG: AwfSettings = { baseUrl: "http://awf.test" };

describe("parseAwfWorkflowId", () => {
  it("只接受正整数 / 数字字符串", () => {
    expect(parseAwfWorkflowId(9)).toBe(9);
    expect(parseAwfWorkflowId("31")).toBe(31);
    expect(parseAwfWorkflowId(0)).toBeNull();
    expect(parseAwfWorkflowId(-1)).toBeNull();
    expect(parseAwfWorkflowId("9/../x")).toBeNull();
    expect(parseAwfWorkflowId("/api/workflows/9/runs")).toBeNull();
    expect(parseAwfWorkflowId("")).toBeNull();
  });
});

describe("mapAwfRunJson", () => {
  it("映射终态与 runner UUID", () => {
    expect(
      mapAwfRunJson({
        id: 31,
        runner_run_id: "run_x",
        status: "completed",
        result_text: "ok",
      }),
    ).toMatchObject({ status: "completed", runId: 31, runnerRunId: "run_x", resultText: "ok" });
    expect(mapAwfRunJson({ status: "waiting_gate", runner_run_id: "run_uuid" })?.status).toBe("waiting_gate");
    expect(mapAwfRunJson({})).toBeNull();
  });
});

describe("remoteRunAndWait", () => {
  it("非法 id 不发请求", async () => {
    let n = 0;
    const r = await remoteRunAndWait(
      CFG,
      { workflowId: "../etc" },
      {
        request: async () => {
          n += 1;
          return { ok: true, json: {} };
        },
      },
    );
    expect(r.ok).toBe(false);
    expect(r.error).toContain("非法");
    expect(n).toBe(0);
  });

  it("createRun 路径合法且默认 auto_approve:false；立即 completed 不轮询", async () => {
    const calls: Array<{ path: unknown; method?: unknown; body?: unknown }> = [];
    const r = await remoteRunAndWait(
      CFG,
      { workflowId: 9, params: { PROMPT: "hi" } },
      {
        request: async (_cfg, path, opts) => {
          calls.push({ path, method: opts?.method, body: opts?.body });
          expect(validateAwfPath(path)).toBe(path);
          return {
            ok: true,
            json: { id: 31, runner_run_id: "run_x", status: "completed", result_text: "ok" },
          };
        },
      },
    );
    expect(r).toMatchObject({ ok: true, status: "completed", runnerRunId: "run_x", resultText: "ok" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe("/api/workflows/9/runs");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toMatchObject({ auto_approve: false, params: { PROMPT: "hi" } });
  });

  it("轮询 GET /api/workflows/runs/{uuid} 直到 waiting_gate", async () => {
    const calls: string[] = [];
    let polls = 0;
    const r = await remoteRunAndWait(
      CFG,
      { workflowId: 9, timeoutMs: 5_000, pollIntervalMs: 0 },
      {
        sleep: async () => undefined,
        request: async (_cfg, path) => {
          calls.push(String(path));
          expect(validateAwfPath(path)).toBe(path);
          if (String(path).endsWith("/runs") && !String(path).includes("/runs/")) {
            return { ok: true, json: { id: 31, runner_run_id: "run_uuid", status: "running" } };
          }
          polls += 1;
          return {
            ok: true,
            json: {
              id: 31,
              runner_run_id: "run_uuid",
              status: polls >= 2 ? "waiting_gate" : "running",
              gates: [{ token: "t1", resolved: false }],
            },
          };
        },
      },
    );
    expect(r.ok).toBe(true);
    expect(r.status).toBe("waiting_gate");
    expect(r.gates?.[0]?.token).toBe("t1");
    expect(calls[0]).toBe("/api/workflows/9/runs");
    expect(calls.slice(1).every((p) => p === "/api/workflows/runs/run_uuid")).toBe(true);
  });

  it("超时保留末次状态", async () => {
    let t = 0;
    const r = await remoteRunAndWait(
      CFG,
      { workflowId: 9, timeoutMs: 10, pollIntervalMs: 0 },
      {
        now: () => {
          t += 20;
          return t;
        },
        sleep: async () => undefined,
        request: async (_cfg, path) => {
          if (String(path).endsWith("/api/workflows/9/runs")) {
            return { ok: true, json: { id: 1, runner_run_id: "run_z", status: "running" } };
          }
          return { ok: true, json: { id: 1, runner_run_id: "run_z", status: "running" } };
        },
      },
    );
    expect(r.ok).toBe(false);
    expect(r.error).toContain("超时");
    expect(r.status).toBe("running");
  });

  it("failed 映射为错误", async () => {
    const r = await remoteRunAndWait(
      CFG,
      { workflowId: 9 },
      {
        request: async () => ({
          ok: true,
          json: { id: 2, runner_run_id: "run_f", status: "failed", error_text: "boom" },
        }),
      },
    );
    expect(r.ok).toBe(false);
    expect(r.status).toBe("failed");
    expect(r.error).toBe("boom");
  });
});
