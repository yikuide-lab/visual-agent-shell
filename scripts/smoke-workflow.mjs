#!/usr/bin/env node
/**
 * 工作流内核冒烟：spawn resources/workflow-agent.mjs → initialize → session/new
 * → session/prompt（内嵌 script-only workflow-wise/v1 YAML）→ 断言 run 完成。
 * 用法：node scripts/smoke-workflow.mjs
 * 可选：带临时 --settings-file 验证机器级 settings 注入不阻断启动。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-wf-smoke-"));
const settingsFile = path.join(tmpDir, "settings.json");
fs.writeFileSync(
  settingsFile,
  JSON.stringify(
    {
      defaultCapability: "coding",
      defaultRetries: 1,
      defaultOnFailure: "skip",
      scriptPolicy: "workspace-only",
      capabilityBindings: [{ capability: "coding", model: "smoke-provider/smoke-model" }],
      maxRetainedRuns: 50,
      maxRunAgeDays: 7,
    },
    null,
    2,
  ),
  "utf8",
);

const proc = spawn(
  "node",
  ["resources/workflow-agent.mjs", `--settings-file=${settingsFile}`],
  {
    stdio: ["pipe", "pipe", "pipe"],
  },
);
let buf = "";
let nextId = 1;
const pending = new Map();
let sawRunCompleted = false;
let sawStepCompleted = false;

const YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: vas-smoke
spec:
  steps:
    - id: s1
      type: script
      run: echo vas-workflow-smoke-ok
    - id: s2
      type: script
      deps: [s1]
      run: echo step2-done
`;

proc.stdout.on("data", (c) => {
  buf += String(c);
  let i;
  while ((i = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    } else if (msg.method === "agent/event") {
      const ev = msg.params ?? {};
      if (ev.type === "workflow.run.completed") sawRunCompleted = true;
      if (ev.type === "workflow.step.settled") sawStepCompleted = true;
    }
  }
});
proc.stderr.on("data", (c) => process.stderr.write(c));

function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => reject(new Error(`timeout: ${method}`)), 30000);
  });
}

try {
  const init = await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
  if (!init.result?.agentCapabilities?.workflow?.start) throw new Error("缺少 workflow 能力声明");
  const { result: sn } = await rpc("session/new", { cwd: process.cwd(), mcpServers: [] });
  const sessionId = sn.sessionId;
  const promptResp = await rpc("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: YAML }],
  });

  const stopReason = promptResp.result?.stopReason;
  console.log(`stopReason=${stopReason} runCompleted=${sawRunCompleted} stepCompleted=${sawStepCompleted}`);
  console.log(`settingsFile=${settingsFile}`);
  if (stopReason !== "end_turn" || !sawRunCompleted || !sawStepCompleted) {
    console.error("工作流冒烟失败");
    process.exitCode = 1;
  } else {
    console.log("工作流冒烟 OK（含 --settings-file）");
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  try {
    proc.stdin.end();
  } catch {
    /* ignore */
  }
  proc.kill();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  // agent 的 readline 可能拖住事件循环
  setTimeout(() => process.exit(process.exitCode ?? 0), 50);
}
