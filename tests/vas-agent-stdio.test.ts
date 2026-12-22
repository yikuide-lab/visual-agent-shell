import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";

const ROOT = path.resolve(__dirname, "..");
const AGENT = path.join(ROOT, "resources", "vas-agent-stdio.mjs");

function startFakeCp(routes: Record<string, unknown>) {
  const server = http.createServer((req, res) => {
    const key = `${req.method} ${req.url}`;
    const body = routes[key];
    if (!body) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `no route ${key}` }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  });
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
          }),
      });
    });
  });
}

async function askAgent(
  env: NodeJS.ProcessEnv,
  msg: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const child = spawn("node", [AGENT], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("timeout"));
    }, 8000);
    let buf = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const line = buf.split("\n").find((l) => l.trim().startsWith("{"));
      if (!line) return;
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve(JSON.parse(line.trim()) as Record<string, unknown>);
    });
    child.on("error", reject);
    child.stdin.write(JSON.stringify(msg) + "\n");
  });
}

describe("vas-agent-stdio", () => {
  it("暴露 template/focus/patch/setPolicy 并打到 ControlPlane HTTP", async () => {
    const fake = await startFakeCp({
      "POST /v1/morph/template": { ok: true, command: { op: "applyTemplate" } },
      "POST /v1/morph/focus": { ok: true, command: { op: "setFocus" } },
      "POST /v1/morph/patch": { ok: true, command: { op: "applyPatch" }, pendingConfirm: true },
      "POST /v1/policy": { ok: true, command: { op: "setPolicy" }, pendingConfirm: true },
    });
    try {
      const base = `http://127.0.0.1:${fake.port}`;
      const env = { VAS_CP_URL: base, VAS_CP_TOKEN: "t", VAS_SESSION_ID: "s1" };
      const template = await askAgent(env, { op: "applyTemplate", templateId: "demo.yaml" });
      expect(template.ok).toBe(true);
      expect((template.command as { op?: string })?.op).toBe("applyTemplate");

      const focus = await askAgent(env, { op: "setFocus", focus: "library" });
      expect(focus.ok).toBe(true);
      expect((focus.command as { op?: string })?.op).toBe("setFocus");

      const patch = await askAgent(env, {
        op: "applyPatch",
        modules: ["chat", "library"],
        focus: "library",
      });
      expect(patch.ok).toBe(true);
      expect(patch.pendingConfirm).toBe(true);

      const policy = await askAgent(env, {
        op: "setPolicy",
        permissionMode: "readonly",
        reason: "agent",
      });
      expect(policy.ok).toBe(true);
      expect((policy.command as { op?: string })?.op).toBe("setPolicy");
      expect(policy.pendingConfirm).toBe(true);
    } finally {
      await fake.close();
    }
  });

  it("unknown op 返回错误", async () => {
    const fake = await startFakeCp({});
    try {
      const r = await askAgent(
        { VAS_CP_URL: `http://127.0.0.1:${fake.port}`, VAS_CP_TOKEN: "t" },
        { op: "nope" },
      );
      expect(r.ok).toBe(false);
      expect(String(r.error)).toMatch(/unknown op/);
    } finally {
      await fake.close();
    }
  });

  it("arm / reduce 打到 ControlPlane HTTP", async () => {
    const fake = await startFakeCp({
      "POST /v1/morph/arm": { ok: true, command: { op: "arm", module: "designer" } },
      "POST /v1/morph/reduce": { ok: true, command: { op: "reduce", to: "chat" } },
    });
    try {
      const env = {
        VAS_CP_URL: `http://127.0.0.1:${fake.port}`,
        VAS_CP_TOKEN: "t",
        VAS_SESSION_ID: "s1",
      };
      const arm = await askAgent(env, { op: "arm", module: "designer" });
      expect(arm.ok).toBe(true);
      expect((arm.command as { op?: string })?.op).toBe("arm");

      const reduce = await askAgent(env, { op: "reduce", to: "chat" });
      expect(reduce.ok).toBe(true);
      expect((reduce.command as { op?: string })?.op).toBe("reduce");
    } finally {
      await fake.close();
    }
  });

  it("非法 setPolicy：HTTP 400 时 ok=false", async () => {
    const server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/v1/policy") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "sessionId and valid permissionMode required" }));
        return;
      }
      res.writeHead(404).end();
    });
    const fake = await new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const port = (server.address() as AddressInfo).port;
        resolve({
          port,
          close: () => new Promise((r) => server.close(() => r())),
        });
      });
    });
    try {
      const bad = await askAgent(
        { VAS_CP_URL: `http://127.0.0.1:${fake.port}`, VAS_CP_TOKEN: "t", VAS_SESSION_ID: "s1" },
        { op: "setPolicy", permissionMode: "yolo" },
      );
      expect(bad.ok).toBe(false);
      expect(String(bad.error)).toMatch(/permissionMode|required/i);
    } finally {
      await fake.close();
    }
  });
});
