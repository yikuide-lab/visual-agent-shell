#!/usr/bin/env node
/**
 * Mock Claude Code agent — stream-json 演示内核。
 *
 * 模拟 `claude --print --input-format stream-json --output-format stream-json
 * --verbose`：stdin 收 user 帧（可多轮）；stdout 流出 system(init) →
 * assistant(text) → assistant(tool_use) → control_request(permission) →
 * （等 control_response）→ user(tool_result) → assistant(text) → result。
 * 用于 ClaudeKernelAdapter 的自动化测试（resources/，经 node 运行）。
 */

import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, terminal: false });
let turnNo = 0;
const pendingControls = new Map();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runTurn(userText) {
  turnNo += 1;
  const sid = `mock-claude-${turnNo}`;

  send({
    type: "system",
    subtype: "init",
    session_id: "mock-claude-session-1",
    model: "mock-claude/model-x",
    tools: ["Read", "Write", "Bash"],
    cwd: process.cwd(),
  });
  await sleep(80);

  send({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text: `分析请求：${userText.slice(0, 60)}\n` }] },
  });
  await sleep(60);

  // 工具调用 → 权限请求 → 等待 control_response
  send({
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: "tu-1", name: "Write", input: { path: "src/demo.ts", content: "x" } }],
    },
  });
  const allowed = await new Promise((resolve) => {
    const requestId = `cr-${turnNo}`;
    pendingControls.set(requestId, resolve);
    send({
      type: "control_request",
      request_id: requestId,
      request: { type: "permission_request", tool_name: "Write", input_summary: "写 src/demo.ts" },
    });
  });
  if (!allowed) {
    send({ type: "result", subtype: "error_during_execution", result: "用户拒绝了写入" });
    return;
  }

  send({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tu-1", content: "已写入 src/demo.ts" }],
    },
  });
  await sleep(60);
  send({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text: `第 ${turnNo} 回合完成。` }] },
  });
  send({ type: "result", subtype: "success", result: `第 ${turnNo} 回合完成。`, total_cost_usd: 0.001 });
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  // control_response 应答（权限）
  if (msg.type === "control_response" && typeof msg.request_id === "string") {
    const resolve = pendingControls.get(msg.request_id);
    if (resolve) {
      pendingControls.delete(msg.request_id);
      resolve((msg.response ?? {}).behavior === "allow");
    }
    return;
  }
  if (msg.type === "user") {
    const text = (msg.message?.content ?? [])
      .map((c) => (c?.type === "text" ? c.text : ""))
      .join("");
    runTurn(text).catch((err) => {
      send({ type: "result", subtype: "error_during_execution", result: String(err) });
    });
  }
});

rl.on("close", () => process.exit(0));
