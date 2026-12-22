#!/usr/bin/env node
/**
 * pi RPC 冒烟测试：initialize(get_state) → prompt 一轮 → 打印事件流。
 * 用法：node scripts/smoke-pi.mjs [prompt文本]
 * 需要本机安装 pi（npm i -g @earendil-works/pi-coding-agent）并配置好 provider。
 */
import { spawn } from "node:child_process";

const prompt = process.argv[2] ?? "用一句话介绍你自己，不要使用工具。";
const proc = spawn("pi", ["--mode", "rpc", "--offline"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"], shell: false });
let buf = "";
let nextId = 1;
let settledFlag = false;
const pending = new Map();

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
    if (msg.type === "response" && typeof msg.id === "string") {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        msg.success ? p.resolve(msg) : p.reject(new Error(msg.error ?? "命令失败"));
      }
      return;
    }
    if (typeof msg.type === "string") {
      if (msg.type === "message_update") {
        const d = msg.assistantMessageEvent ?? {};
        if (d.type === "text_delta") process.stdout.write(d.delta ?? "");
      } else if (["agent_start", "agent_settled", "turn_end", "tool_execution_start", "tool_execution_end"].includes(msg.type)) {
        console.log(`\n  [event] ${msg.type}`);
        if (msg.type === "agent_settled") settledFlag = true;
      }
    }
  }
});
proc.stderr.on("data", (c) => process.stderr.write(`  [stderr] ${String(c)}`));
proc.on("exit", (code) => console.log(`\n进程退出 code=${code}`));

const send = (cmd) =>
  new Promise((resolve, reject) => {
    const id = `smoke-${nextId++}`;
    pending.set(id, { resolve, reject });
    proc.stdin.write(JSON.stringify({ ...cmd, id }) + "\n");
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  console.log("== pi: get_state");
  const state = await Promise.race([send({ type: "get_state" }), sleep(15_000).then(() => { throw new Error("get_state 超时"); })]);
  console.log("  model =", JSON.stringify(state.data?.model?.id ?? null), "sessionId =", state.data?.sessionId ?? null);

  console.log("== pi: prompt");
  await send({ type: "prompt", message: prompt });
  // 等待 agent_settled 事件（最多 90s），观察到即完成
  const deadline = Date.now() + 90_000;
  while (!settledFlag && Date.now() < deadline) await sleep(500);
  if (!settledFlag) throw new Error("90s 内未观察到 agent_settled");
  console.log("✅ pi RPC 冒烟通过");
} catch (err) {
  console.log(`❌ pi: ${String(err)}`);
} finally {
  proc.kill("SIGTERM");
  await sleep(300);
  proc.kill("SIGKILL");
  process.exit(0);
}
