#!/usr/bin/env node
/**
 * mcp-vas-shell.mjs — VAS ControlPlane MCP 形态（stdio NDJSON）。
 * 通过 loopback HTTP 调用 VAS API（需启用 ControlPlane API 形态）。
 *
 * 环境变量：
 *   VAS_CP_URL   默认 http://127.0.0.1:3920
 *   VAS_CP_TOKEN Bearer token（必填）
 */
import http from "node:http";
import readline from "node:readline";

const BASE = (process.env.VAS_CP_URL || "http://127.0.0.1:3920").replace(/\/$/, "");
const TOKEN = process.env.VAS_CP_TOKEN || "";

function log(...a) {
  console.error("[mcp-vas-shell]", ...a);
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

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

const TOOLS = [
  {
    name: "vas_status",
    description: "VAS ControlPlane 状态（形态启停、形态镜像）",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "vas_list_sessions",
    description: "列出活动会话",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "vas_arm",
    description: "武装会话模块：designer|executor|harness|community|aspChat|chat",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        module: { type: "string" },
        templateId: { type: "string" },
      },
      required: ["sessionId", "module"],
    },
  },
  {
    name: "vas_reduce",
    description: "还原会话为聊天（或卸下指定模块）",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        to: { type: "string", description: "默认 chat" },
      },
      required: ["sessionId"],
    },
  },
  {
    name: "vas_prompt",
    description: "向会话发送提示",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        text: { type: "string" },
      },
      required: ["sessionId", "text"],
    },
  },
  {
    name: "vas_apply_template",
    description: "应用形态模板（武装 executor 并附 templateId）",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        templateId: { type: "string" },
      },
      required: ["sessionId", "templateId"],
    },
  },
  {
    name: "vas_set_focus",
    description: "切换会话形态焦点：chat|designer|executor|harness|community|aspChat",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        focus: { type: "string" },
      },
      required: ["sessionId", "focus"],
    },
  },
  {
    name: "vas_apply_patch",
    description:
      "提出形态 patch（入队到桌面确认框；用户确认后才 apply，非静默）。",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        modules: { type: "array", items: { type: "string" } },
        focus: { type: "string" },
        templateId: { type: "string" },
      },
      required: ["sessionId", "modules", "focus"],
    },
  },
  {
    name: "vas_set_policy",
    description:
      "提出会话策略变更（permissionMode：default|auto-accept|readonly）。入队到桌面确认框；用户确认后才 apply，非静默。",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        permissionMode: {
          type: "string",
          description: "default | auto-accept | readonly",
        },
        reason: { type: "string" },
      },
      required: ["sessionId", "permissionMode"],
    },
  },
];

async function callTool(name, args) {
  if (!TOKEN) throw new Error("VAS_CP_TOKEN required");
  switch (name) {
    case "vas_status":
      return httpJson("GET", "/v1/status");
    case "vas_list_sessions":
      return httpJson("GET", "/v1/sessions");
    case "vas_arm":
      return httpJson("POST", "/v1/morph/arm", args);
    case "vas_reduce":
      return httpJson("POST", "/v1/morph/reduce", args);
    case "vas_prompt":
      return httpJson("POST", "/v1/prompt", args);
    case "vas_apply_template":
      return httpJson("POST", "/v1/morph/template", args);
    case "vas_set_focus":
      return httpJson("POST", "/v1/morph/focus", args);
    case "vas_apply_patch":
      return httpJson("POST", "/v1/morph/patch", args);
    case "vas_set_policy":
      return httpJson("POST", "/v1/policy", args);
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "vas-shell", version: "0.1.0" },
    });
  }
  if (method === "notifications/initialized") return null;
  if (method === "tools/list") {
    return rpcResult(id, { tools: TOOLS });
  }
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    try {
      const r = await callTool(name, args);
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(r.body ?? r, null, 2) }],
        isError: (r.status ?? 200) >= 400,
      });
    } catch (err) {
      return rpcResult(id, {
        content: [{ type: "text", text: String(err?.message ?? err) }],
        isError: true,
      });
    }
  }
  if (method === "ping") return rpcResult(id, {});
  return rpcError(id, -32601, `Method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    log("bad json", trimmed.slice(0, 120));
    return;
  }
  try {
    const out = await handle(msg);
    if (out) process.stdout.write(JSON.stringify(out) + "\n");
  } catch (err) {
    log("handle error", err);
    if (msg?.id != null) {
      process.stdout.write(JSON.stringify(rpcError(msg.id, -32000, String(err?.message ?? err))) + "\n");
    }
  }
});

log("ready", BASE);
