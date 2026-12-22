import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AwfVasAgentService,
  parseClaimedVasTask,
  parseVasPairingCode,
  readVasAgentRecord,
  runVasDiscussionTask,
  setAwfVasAgentSecretCryptoForTests,
  writeVasAgentRecord,
} from "../src/main/awf-vas-agent";
import { createTestCrypto, resetDeviceIdCacheForTests } from "../src/main/secret-box";
import type { WorkflowLlmRoute } from "../src/main/workflow-llm";
import type { AwfSettings } from "../src/shared/settings";

const tmpDirs: string[] = [];
const services: AwfVasAgentService[] = [];

afterEach(() => {
  for (const s of services.splice(0)) s.halt();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  setAwfVasAgentSecretCryptoForTests(null);
  resetDeviceIdCacheForTests();
});

function makeRoute(key: string, model = "m"): WorkflowLlmRoute {
  return {
    key,
    kind: "openai-compatible",
    baseURL: "http://127.0.0.1:9",
    apiKey: "k",
    model,
    route: `p/${model}`,
  };
}

describe("awf-vas-agent", () => {
  it("parses raw pairing codes and awf://pair QR payloads", () => {
    expect(parseVasPairingCode(" abcd-efgh-ijkl-mnop ")).toBe("ABCD-EFGH-IJKL-MNOP");
    expect(parseVasPairingCode("awf://pair?code=7kq2-lmz9-abcd-ef12")).toBe("7KQ2-LMZ9-ABCD-EF12");
    expect(parseVasPairingCode("awf://pair?foo=bar")).toBeNull();
    expect(parseVasPairingCode("   ")).toBeNull();
    expect(parseVasPairingCode("invalid code with spaces")).toBeNull();
  });

  it("seals agent session token with 0600 and invalidates on device mismatch", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awf-vas-agent-"));
    tmpDirs.push(dir);
    resetDeviceIdCacheForTests();
    setAwfVasAgentSecretCryptoForTests(createTestCrypto());

    writeVasAgentRecord(dir, {
      enabled: true,
      token: "vas_agent_secret_token_123456",
      agentId: 12,
      agentName: "本机核对员",
      agentRole: "reviewer",
    });

    const rawDisk = fs.readFileSync(path.join(dir, "awf-vas-agent.json"), "utf8");
    expect(rawDisk).toContain("safeStorage");
    expect(rawDisk).not.toContain("vas_agent_secret_token_123456");
    expect(fs.statSync(path.join(dir, "awf-vas-agent.json")).mode & 0o777).toBe(0o600);

    const readBack = readVasAgentRecord(dir);
    expect(readBack.enabled).toBe(true);
    expect(readBack.token).toBe("vas_agent_secret_token_123456");
    expect(readBack.agentId).toBe(12);

    fs.writeFileSync(path.join(dir, "device-id"), "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n");
    resetDeviceIdCacheForTests();
    const mismatched = readVasAgentRecord(dir);
    expect(mismatched.token).toBeUndefined();
    expect(mismatched.enabled).toBe(false);
    expect(mismatched.lastError).toMatch(/本机绑定失效/);
  });

  it("routes discussion task by role and forwards multi-turn prompt messages", async () => {
    const task = parseClaimedVasTask({
      task_id: "task-uuid-1",
      agent_id: 7,
      team_id: 3,
      discussion_id: 9,
      kind: "discussion.chat",
      status: "claimed",
      prompt: [
        { role: "system", content: "你是事实核对员" },
        { role: "user", content: "核对现金流数字" },
      ],
    });
    expect(task).not.toBeNull();
    let seenRoute = "";
    let seenMessages = 0;
    const res = await runVasDiscussionTask({
      task: task!,
      agentRole: "reviewer",
      routes: {
        review: makeRoute("review", "review-model"),
        __default__: makeRoute("__default__", "default-model"),
      },
      complete: async (route, _prompt, opts) => {
        seenRoute = route.model;
        seenMessages = opts?.messages?.length ?? 0;
        return { ok: true, text: "已核对：6亿美元" };
      },
    });
    expect(res).toEqual({ ok: true, output: "已核对：6亿美元" });
    expect(seenRoute).toBe("review-model");
    expect(seenMessages).toBe(2);

    const missing = await runVasDiscussionTask({
      task: task!,
      agentRole: "reviewer",
      routes: {},
    });
    expect(missing.ok).toBe(false);
  });

  it("pairs, claims a queued task, submits result, and supports logout", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awf-vas-agent-"));
    tmpDirs.push(dir);
    resetDeviceIdCacheForTests();
    setAwfVasAgentSecretCryptoForTests(createTestCrypto());

    const calls: Array<{ path: string; method?: string; bearer?: string; body?: unknown }> = [];
    let taskServed = false;
    let submittedResult: unknown = null;
    let loggedOut = false;

    const svc = new AwfVasAgentService(
      dir,
      () => ({ baseUrl: "http://127.0.0.1:8010" }) as AwfSettings,
      () => ({ __default__: makeRoute("__default__", "local-qwen") }),
      async (_cfg, reqPath, opts) => {
        calls.push({ path: reqPath as string, method: opts?.method, bearer: opts?.bearer, body: opts?.body });
        if (reqPath === "/api/agent-pairings/claim") {
          return {
            ok: true,
            status: 201,
            json: {
              access_token: "agent-session-token-999",
              expires_at: "2026-12-13T00:00:00Z",
              agent: { id: 42, name: "本机调研员", role: "researcher", model: "" },
            },
          };
        }
        if (reqPath === "/api/agent/session/heartbeat") {
          return { ok: true, status: 200, json: { ok: true } };
        }
        if (reqPath === "/api/agent/tasks/claim") {
          if (!taskServed) {
            taskServed = true;
            return {
              ok: true,
              status: 200,
              json: {
                task_id: "uuid-task-42",
                agent_id: 42,
                team_id: 1,
                discussion_id: 2,
                kind: "discussion.chat",
                status: "claimed",
                prompt: [{ role: "user", content: "请给出调研结论" }],
              },
            };
          }
          return { ok: true, status: 204 };
        }
        if (reqPath === "/api/agent/tasks/uuid-task-42/result") {
          submittedResult = opts?.body;
          return { ok: true, status: 200, json: { idempotent_replay: false } };
        }
        if (reqPath === "/api/agent/session/logout") {
          loggedOut = true;
          return { ok: true, status: 200, json: { ok: true } };
        }
        return { ok: false, status: 404, error: "not found" };
      },
      async () => ({ ok: true, text: "调研结论：符合预期" }),
      { pollIntervalMs: 15, heartbeatIntervalMs: 1000, taskHeartbeatIntervalMs: 1000 },
    );
    services.push(svc);

    const paired = await svc.pair("awf://pair?code=abcd-1234-efgh-5678");
    expect(paired.paired).toBe(true);
    expect(paired.online).toBe(true);
    expect(paired.agentName).toBe("本机调研员");

    // Wait briefly for the background loop to claim and submit the task
    const deadline = Date.now() + 2000;
    while (!submittedResult && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(submittedResult).toEqual({ result_text: "调研结论：符合预期" });
    expect(calls.some((c) => c.path === "/api/agent/tasks/claim" && c.bearer === "agent-session-token-999")).toBe(true);

    const afterLogout = await svc.logout();
    expect(loggedOut).toBe(true);
    expect(afterLogout.paired).toBe(false);
    expect(afterLogout.online).toBe(false);
  });

  it("clears session and marks needsRepairing when server returns 401", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awf-vas-agent-"));
    tmpDirs.push(dir);
    resetDeviceIdCacheForTests();
    setAwfVasAgentSecretCryptoForTests(createTestCrypto());

    writeVasAgentRecord(dir, {
      enabled: true,
      token: "revoked-agent-token",
      agentId: 9,
      agentName: "已被撤销",
    });

    const svc = new AwfVasAgentService(
      dir,
      () => ({ baseUrl: "http://127.0.0.1:8010" }) as AwfSettings,
      () => ({}),
      async () => ({ ok: false, status: 401, error: "Agent 会话无效或已过期" }),
    );
    services.push(svc);

    const st = await svc.start();
    expect(st.paired).toBe(false);
    expect(st.online).toBe(false);
    expect(st.needsRepairing).toBe(true);
    expect(st.lastError).toMatch(/重新配对/);
  });
});
