#!/usr/bin/env node
/**
 * vas-agent-stdio.mjs — VAS Agent 形态（无头 stdin 行协议）。
 * 每行一条 JSON：{ "op":"prompt"|"arm"|"reduce"|"status"|…, ... }
 * 经 loopback ControlPlane HTTP 执行；与 MCP/HTTP 能力矩阵对齐。
 *
 * 环境变量：VAS_CP_URL、VAS_CP_TOKEN、VAS_SESSION_ID（可选默认会话）
 */
import http from "node:http";
import readline from "node:readline";

const BASE = (process.env.VAS_CP_URL || "http://127.0.0.1:3920").replace(/\/$/, "");
const TOKEN = process.env.VAS_CP_TOKEN || "";
const DEFAULT_SESSION = process.env.VAS_SESSION_ID || "";

function httpJson(method, path, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, BASE);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
        method,
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          ...(payload
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
          } catch {
            resolve({ status: res.statusCode, body: text });
          }
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function dispatch(msg) {
  const op = msg.op;
  const sessionId = msg.sessionId || DEFAULT_SESSION;
  switch (op) {
    case "status":
      return httpJson("GET", "/v1/status");
    case "sessions":
      return httpJson("GET", "/v1/sessions");
    case "arm":
      return httpJson("POST", "/v1/morph/arm", {
        sessionId,
        module: msg.module,
        templateId: msg.templateId,
      });
    case "reduce":
      return httpJson("POST", "/v1/morph/reduce", { sessionId, to: msg.to || "chat" });
    case "applyTemplate":
    case "template":
      return httpJson("POST", "/v1/morph/template", {
        sessionId,
        templateId: msg.templateId,
      });
    case "setFocus":
    case "focus":
      return httpJson("POST", "/v1/morph/focus", { sessionId, focus: msg.focus });
    case "applyPatch":
    case "patch":
      return httpJson("POST", "/v1/morph/patch", {
        sessionId,
        modules: msg.modules,
        focus: msg.focus,
        templateId: msg.templateId,
      });
    case "setPolicy":
    case "policy":
      return httpJson("POST", "/v1/policy", {
        sessionId,
        permissionMode: msg.permissionMode ?? msg.policy?.permissionMode,
        reason: msg.reason,
      });
    case "prompt":
      return httpJson("POST", "/v1/prompt", { sessionId, text: msg.text });
    default:
      return { status: 400, body: { error: `unknown op: ${op}` } };
  }
}

console.error("[vas-agent-stdio] ready", BASE);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    process.stdout.write(JSON.stringify({ ok: false, error: "invalid json" }) + "\n");
    return;
  }
  try {
    const r = await dispatch(msg);
    process.stdout.write(JSON.stringify({ ok: (r.status ?? 500) < 400, ...((r.body && typeof r.body === "object") ? r.body : { result: r.body }) }) + "\n");
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(err?.message ?? err) }) + "\n");
  }
});
