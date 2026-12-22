#!/usr/bin/env node
/**
 * 真实内核 ACP 冒烟测试：initialize → session/new →（可选）一次极小 prompt。
 * 用法：
 *   node scripts/smoke-acp.mjs <opencode|kimi>                 # 协议连通性
 *   node scripts/smoke-acp.mjs <opencode|kimi> --prompt        # 一句话问答
 *   node scripts/smoke-acp.mjs <opencode|kimi> --task [任务文本] # 任务级断言（退出码 0/1）
 * --task 默认任务要求内核读 package.json 再作答：验证「读代码→回答」链路；
 * 断言 stopReason=end_turn 且收到非空回复，工具调用数仅报告（不同内核策略不同）。
 */
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

const kernel = process.argv[2] ?? "opencode";
const mode = process.argv[3] ?? "";
const taskText =
  argvTask() ??
  "读取本目录的 package.json，然后只回答一个数字：name 字段的值包含多少个字符。不要修改任何文件。";

function argvTask() {
  if (mode !== "--task") return undefined;
  const rest = process.argv.slice(4).join(" ");
  return rest.trim() || undefined;
}

const DEFAULT_TASK = mode === "--task";
const cwd = process.cwd();

const CMD = {
  opencode: ["opencode", ["acp", "--cwd", cwd]],
  kimi: ["kimi", ["acp"]],
};
const [program, args] = CMD[kernel] ?? (() => {
  console.error(`未知内核: ${kernel}`);
  process.exit(1);
})();

const proc = spawn(program, args, { cwd, stdio: ["pipe", "pipe", "pipe"], shell: false });
let buf = "";
let nextId = 1;
const pending = new Map();
const stats = { byUpdate: {}, messageText: "", toolCalls: 0, permissions: 0 };
let failed = false;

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
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        msg.error ? p.reject(msg.error) : p.resolve(msg.result);
      }
    } else if (msg.method === "session/update") {
      const u = msg.params?.update ?? {};
      stats.byUpdate[u.sessionUpdate] = (stats.byUpdate[u.sessionUpdate] ?? 0) + 1;
      if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
        stats.messageText += u.content.text ?? "";
      }
      if (u.sessionUpdate === "tool_call") stats.toolCalls += 1;
      console.log(`  [update] ${u.sessionUpdate}`, JSON.stringify(u).slice(0, 140));
    } else if (msg.method === "fs/read_text_file") {
      // 应答内核的读文件请求（限制在本仓库 cwd 内，防越界读取）
      try {
        const target = resolvePath(cwd, msg.params?.path ?? "");
        const real = realpathSync(target);
        if (!real.startsWith(realpathSync(cwd) + "/")) throw new Error("路径越界");
        const result = { content: readFileSync(real, "utf8") };
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
        console.log(`  [fs/read] ${msg.params?.path}`);
      } catch (err) {
        proc.stdin.write(
          JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(err) } }) + "\n",
        );
        console.log(`  [fs/read 拒绝] ${msg.params?.path}: ${err?.message ?? err}`);
      }
    } else if (msg.method === "fs/write_text_file") {
      // 任务级冒烟默认拒绝写入（默认任务承诺不改文件）
      proc.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "smoke: 写入未授权" } }) + "\n",
      );
      console.log(`  [fs/write 拒绝] ${msg.params?.path}`);
    } else if (msg.method === "session/request_permission") {
      stats.permissions += 1;
      proc.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { outcome: { outcome: "selected", optionId: msg.params?.options?.[0]?.optionId ?? "allow_once" } },
        }) + "\n",
      );
    } else if (msg.method) {
      console.log(`  [server->client] ${msg.method}`);
    }
  }
});
proc.stderr.on("data", (c) => process.stderr.write(`  [stderr] ${String(c)}`));
proc.on("exit", (code) => console.log(`进程退出 code=${code}`));

const send = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const timeout = (p, ms, tag) =>
  Promise.race([p, sleep(ms).then(() => Promise.reject(new Error(`${tag} 超时 ${ms}ms`)))]);

try {
  console.log(`== ${kernel}: initialize`);
  const init = await timeout(send("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } } }), 15_000, "initialize");
  console.log("  protocolVersion =", init.protocolVersion, "capabilities =", JSON.stringify(init.agentCapabilities ?? {}).slice(0, 160));

  console.log(`== ${kernel}: session/new`);
  const session = await timeout(send("session/new", { cwd, mcpServers: [] }), 20_000, "session/new");
  console.log("  sessionId =", session.sessionId);
  if (session.models) console.log("  models =", JSON.stringify(session.models).slice(0, 200));
  if (session.modes) console.log("  modes =", JSON.stringify(session.modes).slice(0, 200));

  if (mode === "--prompt" || DEFAULT_TASK) {
    console.log(`== ${kernel}: session/prompt（${DEFAULT_TASK ? "任务级" : "一句话"}）`);
    const text = DEFAULT_TASK
      ? taskText
      : "用一句话介绍你自己，不要使用工具。";
    const result = await timeout(
      send("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text }] }),
      180_000,
      "prompt",
    );
    console.log("  stopReason =", result?.stopReason);
    if (DEFAULT_TASK) {
      console.log("  stats =", JSON.stringify(stats.byUpdate), `toolCalls=${stats.toolCalls} permissions=${stats.permissions}`);
      console.log("  reply =", JSON.stringify(stats.messageText.slice(0, 300)));
      if (result?.stopReason !== "end_turn") {
        console.error("❌ 断言失败：stopReason 不是 end_turn");
        failed = true;
      }
      if (!stats.messageText.trim()) {
        console.error("❌ 断言失败：未收到任何 agent_message 文本");
        failed = true;
      }
      console.log(failed ? "❌ 任务级冒烟未通过" : `✅ 任务级冒烟通过（回复 ${stats.messageText.length} 字符）`);
    }
  }

  if (!failed) console.log(`✅ ${kernel} ACP 冒烟通过`);
} catch (err) {
  failed = true;
  console.log(`❌ ${kernel}: ${JSON.stringify(err)}`);
} finally {
  proc.kill("SIGTERM");
  await sleep(300);
  proc.kill("SIGKILL");
  process.exit(failed ? 1 : 0);
}
