import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AwfNodeService,
  capabilitiesPayload,
  isAwfUserAuthError,
  paletteNodeBody,
  promptFromExecutorPayload,
  readNodeRecord,
  runExecutorTask,
  sanitizeNodeConfig,
  setAwfNodeSecretCryptoForTests,
  writeNodeRecord,
} from "../src/main/awf-node";
import { createTestCrypto, resetDeviceIdCacheForTests } from "../src/main/secret-box";
import type { WorkflowLlmRoute } from "../src/main/workflow-llm";
import { sanitizeDiscoveryPolicy } from "../src/shared/discovery-policy";
import type { AwfSettings } from "../src/shared/settings";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  setAwfNodeSecretCryptoForTests(null);
  resetDeviceIdCacheForTests();
});

describe("awf-node", () => {
  it("resets the legacy hardcoded Chinese default name so the UI can localize it", () => {
    expect(sanitizeNodeConfig({ name: "VAS 本机" }).name).toBe("");
    expect(sanitizeNodeConfig({}).name).toBe("");
    expect(sanitizeNodeConfig({ name: "My Rig" }).name).toBe("My Rig");
  });

  it("sanitizes capability tendencies and concurrency", () => {
    const cfg = sanitizeNodeConfig({
      name: "  Desk  ",
      capabilities: ["coding", "task", "nope", "coding"],
      concurrency: 99,
      advertisePalette: false,
    });
    expect(cfg.name).toBe("Desk");
    expect(cfg.capabilities).toEqual(["coding", "task"]);
    expect(cfg.concurrency).toBe(32);
    expect(cfg.advertisePalette).toBe(false);
    expect(capabilitiesPayload(cfg.capabilities)).toMatchObject({ desktop: true, vas: true, coding: true, task: true });
  });

  it("builds a palette node that maps to desktop executor", () => {
    const body = paletteNodeBody({
      name: "VAS 本机",
      capabilities: ["task", "review"],
      concurrency: 1,
      advertisePalette: true,
    });
    expect(body.type_key).toBe("vas-desktop");
    expect(body.builtin_type).toBe("task");
    expect((body.defaults as { executor: string; capability: string }).executor).toBe("desktop");
    expect((body.defaults as { capability: string }).capability).toBe("review");
  });

  it("extracts prompt and capability from executor payload", () => {
    const { prompt, capability } = promptFromExecutorPayload({
      prompt: "Fix the bug",
      role: "coding",
      outputs: ["OUT.md"],
      acceptance: ["tests pass"],
    });
    expect(prompt).toContain("Fix the bug");
    expect(prompt).toContain("OUT.md");
    expect(capability).toBe("coding");
  });

  it("persists executor token with 0600 and does not drop it on reread", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awf-node-"));
    tmpDirs.push(dir);
    resetDeviceIdCacheForTests();
    setAwfNodeSecretCryptoForTests(createTestCrypto());
    writeNodeRecord(dir, {
      name: "VAS 本机",
      capabilities: ["task"],
      concurrency: 1,
      advertisePalette: true,
      enabled: true,
      token: "awf_exe_secret-token-value",
      executorId: 7,
    });
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "awf-node.json"), "utf8")) as { token: string };
    expect(onDisk.token).toContain("safeStorage");
    expect(onDisk.token).not.toContain("awf_exe_secret");
    const rec = readNodeRecord(dir);
    expect(rec.token).toBe("awf_exe_secret-token-value");
    expect(rec.executorId).toBe(7);
    const mode = fs.statSync(path.join(dir, "awf-node.json")).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("换 deviceId 后 executor token 失效并关闭节点", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awf-node-"));
    tmpDirs.push(dir);
    resetDeviceIdCacheForTests();
    setAwfNodeSecretCryptoForTests(createTestCrypto());
    writeNodeRecord(dir, {
      name: "VAS",
      capabilities: ["task"],
      concurrency: 1,
      advertisePalette: true,
      enabled: true,
      token: "awf_exe_secret-token-value",
      executorId: 7,
    });
    fs.writeFileSync(path.join(dir, "device-id"), "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n");
    resetDeviceIdCacheForTests();
    const rec = readNodeRecord(dir);
    expect(rec.token).toBeUndefined();
    expect(rec.enabled).toBe(false);
    expect(rec.lastError).toMatch(/本机绑定失效/);
  });

  it("runs a claimed task through the preferred capability route", async () => {
    const route: WorkflowLlmRoute = {
      key: "coding",
      kind: "openai-compatible",
      baseURL: "http://127.0.0.1:9",
      apiKey: "k",
      model: "m",
      route: "p/m",
    };
    const r = await runExecutorTask({
      payload: { prompt: "hi", role: "coding" },
      preferredCaps: ["task", "coding"],
      routes: { coding: route, __default__: route },
      complete: async (_route, prompt) => ({ ok: true, text: `done:${prompt.slice(0, 2)}` }),
    });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("done:hi");
  });

  it("fails clearly when no model binding exists", async () => {
    const r = await runExecutorTask({
      payload: { prompt: "hi" },
      preferredCaps: ["coding"],
      routes: {},
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/capability/);
  });

  it("detects platform user auth errors including 无效令牌", () => {
    expect(isAwfUserAuthError(401)).toBe(true);
    expect(isAwfUserAuthError(403, "forbidden")).toBe(true);
    expect(isAwfUserAuthError(400, "无效令牌")).toBe(true);
    expect(isAwfUserAuthError(400, "Invalid token")).toBe(true);
    expect(isAwfUserAuthError(undefined, "请先登录 AWF 平台账号")).toBe(true);
    expect(isAwfUserAuthError(500, "server boom")).toBe(false);
  });

  it("start without user token asks for relogin", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awf-node-"));
    tmpDirs.push(dir);
    resetDeviceIdCacheForTests();
    setAwfNodeSecretCryptoForTests(createTestCrypto());
    const svc = new AwfNodeService(
      dir,
      () => ({ baseUrl: "http://127.0.0.1:9", token: undefined }) as AwfSettings,
      () => ({}),
    );
    const st = await svc.start({ name: "Desk", capabilities: ["task"], concurrency: 1 });
    expect(st.needsRelogin).toBe(true);
    expect(st.lastError).toMatch(/请先登录/);
    expect(st.enabled).toBe(false);
  });

  it("register 无效令牌 clears user auth and sets needsRelogin", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awf-node-"));
    tmpDirs.push(dir);
    resetDeviceIdCacheForTests();
    setAwfNodeSecretCryptoForTests(createTestCrypto());
    let cleared = false;
    const awf: AwfSettings = { baseUrl: "http://127.0.0.1:9", token: "eyJ-stale" };
    const svc = new AwfNodeService(
      dir,
      () => awf,
      () => ({}),
      async () => ({ ok: false, status: 401, error: "无效令牌" }),
      "testhost",
      () => {
        cleared = true;
        delete awf.token;
      },
    );
    const st = await svc.start({ name: "Desk", capabilities: ["coding"], concurrency: 1 });
    expect(cleared).toBe(true);
    expect(st.needsRelogin).toBe(true);
    expect(st.lastError).toMatch(/无效令牌|重新登录/);
    expect(st.enabled).toBe(false);
  });

  it("register labels include vas-discovery when scope=awf", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awf-node-"));
    tmpDirs.push(dir);
    resetDeviceIdCacheForTests();
    setAwfNodeSecretCryptoForTests(createTestCrypto());
    let registerBody: Record<string, unknown> | undefined;
    const awf: AwfSettings = { baseUrl: "http://127.0.0.1:9", token: "eyJ-ok" };
    const svc = new AwfNodeService(
      dir,
      () => awf,
      () => ({}),
      async (_cfg, pathName, opts) => {
        if (pathName === "/api/executors/register") {
          registerBody = opts?.body as Record<string, unknown>;
          return {
            ok: true,
            status: 200,
            json: { token: "awf_exe_testtoken123456", executor_id: 1 },
          };
        }
        if (pathName === "/api/nodes/custom") return { ok: true, status: 200, json: {} };
        return { ok: false, status: 404, error: "nope" };
      },
      "testhost",
      undefined,
      () =>
        sanitizeDiscoveryPolicy({
          advertise: true,
          scope: "awf",
          aclMode: "open",
        }),
    );
    const st = await svc.start({
      name: "Desk",
      capabilities: ["coding"],
      concurrency: 1,
      advertisePalette: false,
    });
    expect(st.enabled).toBe(true);
    const labels = registerBody?.labels as Record<string, string>;
    expect(labels["vas-discovery"]).toBe("1");
    expect(labels["vas-discovery-scope"]).toBe("awf");
    expect(labels["vas-peer-id"]).toBeTruthy();
    expect(labels.client).toBe("vas");
    svc.halt();
  });
});
