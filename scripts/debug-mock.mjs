// 调试用：手工驱动 mock-agent，观察每一步的收发
import { spawn } from "node:child_process";

const p = spawn("node", ["resources/mock-agent.mjs"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"], shell: false });
let buf = "";
p.stdout.on("data", (c) => {
  buf += String(c);
  let i;
  while ((i = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === "session/request_permission") lastPermissionId = msg.id;
    console.log("<<", JSON.stringify(msg).slice(0, 220));
  }
});
p.stderr.on("data", (c) => console.error("stderr:", String(c)));
const send = (o) => {
  console.log(">>", JSON.stringify(o).slice(0, 160));
  p.stdin.write(JSON.stringify(o) + "\n");
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastPermissionId = null;

await sleep(300);
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } });
await sleep(200);
send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
await sleep(200);
send({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "mock-1", prompt: [{ type: "text", text: "hi" }] } });
await sleep(1500);
send({ jsonrpc: "2.0", id: lastPermissionId ?? 0, result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
await sleep(1500);
p.kill();
process.exit(0);
