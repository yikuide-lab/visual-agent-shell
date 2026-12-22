#!/usr/bin/env node
/**
 * Mock Codex agent — `codex exec --json` 演示内核（一次性进程）。
 * 读 stdin 全量 prompt，输出 exec JSONL 事件序列；argv 含 `resume <id>` 时
 * 在回复中回显（验证续会话路径）。经 node 运行（resources/）。
 */
import process from "node:process";

let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  stdin += c;
});
process.stdin.on("end", () => {
  const argv = process.argv.slice(2);
  const resumeIdx = argv.indexOf("resume");
  const resumed = resumeIdx >= 0 ? argv[resumeIdx + 1] : null;
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");

  send({ type: "thread.started", thread_id: "thread-mock-42" });
  send({ type: "item.completed", item: { type: "reasoning", text: "思考中…" } });
  send({
    type: "item.completed",
    item: { type: "command_execution", id: "cmd-1", command: "cat package.json", status: "completed", output: "name = visual-agent-shell" },
  });
  send({
    type: "item.completed",
    item: {
      type: "agent_message",
      text: `已收到：${stdin.trim().slice(0, 50)}${resumed ? `（resume ${resumed}）` : ""}`,
    },
  });
  send({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } });
  process.exit(0);
});
