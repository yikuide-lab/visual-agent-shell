import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ControlPlane } from "../src/main/control-plane";
import { ControlPlaneHttpServer } from "../src/main/control-plane-http";

function getJson(url: string, token: string): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: "GET",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null });
          } catch {
            resolve({ status: res.statusCode ?? 0, body: text });
          }
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function postJson(
  url: string,
  token: string,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const raw = JSON.stringify(body);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(raw),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null });
          } catch {
            resolve({ status: res.statusCode ?? 0, body: text });
          }
        });
      },
    );
    req.on("error", reject);
    req.write(raw);
    req.end();
  });
}

async function bootSmoke(): Promise<{
  plane: ControlPlane;
  httpServer: ControlPlaneHttpServer;
  baseUrl: string;
  dir: string;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-http-morph-"));
  const port = 21000 + Math.floor(Math.random() * 2000);
  const plane = new ControlPlane(dir);
  plane.applyConfig({
    api: { enabled: true, port, token: "smoke-token" },
    mcp: { enabled: false },
    agent: { enabled: false },
  });
  const httpServer = new ControlPlaneHttpServer(plane);
  await httpServer.syncFromConfig();
  const st = httpServer.status();
  if (!st.listening || !st.baseUrl) throw new Error("HTTP server failed to listen");
  return { plane, httpServer, baseUrl: st.baseUrl, dir };
}

describe("ControlPlane HTTP smoke（无 Electron）", () => {
  let httpServer: ControlPlaneHttpServer | null = null;
  let dir = "";

  afterEach(async () => {
    httpServer?.halt();
    httpServer = null;
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("启用 API 后 /v1/status 返回表面状态", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-http-"));
    const plane = new ControlPlane(dir);
    plane.applyConfig({
      api: { enabled: true, port: 0, token: "smoke-token" },
      mcp: { enabled: true },
      agent: { enabled: false },
    });
    // port 0 在 applyConfig 会被当成无效回退 3920；用高位临时端口避免冲突
    const port = 19000 + Math.floor(Math.random() * 1000);
    plane.applyConfig({
      api: { enabled: true, port, token: "smoke-token" },
      mcp: { enabled: true },
      agent: { enabled: false },
    });
    httpServer = new ControlPlaneHttpServer(plane);
    await httpServer.syncFromConfig();
    const st = httpServer.status();
    expect(st.listening).toBe(true);
    expect(st.baseUrl).toBeTruthy();

    const res = await getJson(`${st.baseUrl}/v1/status`, "smoke-token");
    expect(res.status).toBe(200);
    const body = res.body as { surfaces?: Array<{ kind: string; running: boolean; enabled: boolean }> };
    expect(Array.isArray(body.surfaces)).toBe(true);
    const api = body.surfaces?.find((s) => s.kind === "api");
    expect(api?.running).toBe(true);
    const mcp = body.surfaces?.find((s) => s.kind === "mcp");
    expect(mcp?.enabled).toBe(true);
    expect(mcp?.running).toBe(true);
  });

  it("autoRestart：API enabled 且意外停止后 tickWatchdog 可拉起", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-http-ar-"));
    const port = 20000 + Math.floor(Math.random() * 1000);
    const plane = new ControlPlane(dir);
    plane.applyConfig({
      api: { enabled: true, port, token: "ar-token" },
      autoRestart: { enabled: true, intervalMs: 1000 },
    });
    httpServer = new ControlPlaneHttpServer(plane);
    await httpServer.syncFromConfig();
    expect(httpServer.status().listening).toBe(true);

    // 模拟异常：直接 close 底层 server，但不走 intentional stop
    const raw = (httpServer as unknown as { server: import("node:http").Server | null }).server;
    expect(raw).toBeTruthy();
    await new Promise<void>((resolve) => raw!.close(() => resolve()));
    // 等 close 事件处理完
    await new Promise((r) => setTimeout(r, 50));
    expect(httpServer.status().listening).toBe(false);

    await httpServer.tickWatchdog();
    expect(httpServer.status().listening).toBe(true);
  });

  it("POST morph template/focus/patch/policy 入队；ack 后清空；非法 policy 400", async () => {
    const boot = await bootSmoke();
    httpServer = boot.httpServer;
    dir = boot.dir;
    const { plane, baseUrl } = boot;
    const token = "smoke-token";

    const template = await postJson(`${baseUrl}/v1/morph/template`, token, {
      sessionId: "s1",
      templateId: "demo.yaml",
    });
    expect(template.status).toBe(200);
    expect((template.body as { ok?: boolean; command?: { id?: string; op?: string } }).ok).toBe(true);
    expect((template.body as { command?: { op?: string } }).command?.op).toBe("applyTemplate");

    const focus = await postJson(`${baseUrl}/v1/morph/focus`, token, {
      sessionId: "s1",
      focus: "library",
    });
    expect(focus.status).toBe(200);
    expect((focus.body as { command?: { op?: string } }).command?.op).toBe("setFocus");

    const patch = await postJson(`${baseUrl}/v1/morph/patch`, token, {
      sessionId: "s1",
      modules: ["chat", "designer"],
      focus: "designer",
    });
    expect(patch.status).toBe(200);
    const patchBody = patch.body as {
      ok?: boolean;
      pendingConfirm?: boolean;
      command?: { id: string; op: string };
    };
    expect(patchBody.ok).toBe(true);
    expect(patchBody.pendingConfirm).toBe(true);
    expect(patchBody.command?.op).toBe("applyPatch");

    const policy = await postJson(`${baseUrl}/v1/policy`, token, {
      sessionId: "s1",
      permissionMode: "readonly",
      reason: "smoke",
    });
    expect(policy.status).toBe(200);
    expect((policy.body as { pendingConfirm?: boolean }).pendingConfirm).toBe(true);
    expect((policy.body as { command?: { op?: string } }).command?.op).toBe("setPolicy");

    const bad = await postJson(`${baseUrl}/v1/policy`, token, {
      sessionId: "s1",
      permissionMode: "yolo",
    });
    expect(bad.status).toBe(400);

    const pendingBefore = plane.snapshot().pendingCommands;
    expect(pendingBefore.length).toBeGreaterThanOrEqual(4);
    const ids = pendingBefore.map((c) => c.id);
    for (const id of ids) plane.ackCommand(id);
    expect(plane.snapshot().pendingCommands).toEqual([]);
  });

  it("query token 不再鉴权；超过 1 MiB 的请求体返回 413", async () => {
    const boot = await bootSmoke();
    httpServer = boot.httpServer;
    dir = boot.dir;

    const queryToken = await getJson(`${boot.baseUrl}/v1/status?token=smoke-token`, "");
    expect(queryToken.status).toBe(401);

    const oversized = await postJson(`${boot.baseUrl}/v1/prompt`, "smoke-token", {
      sessionId: "s1",
      text: "x".repeat(1024 * 1024),
    });
    expect(oversized.status).toBe(413);
  });
});
