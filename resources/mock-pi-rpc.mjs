#!/usr/bin/env node
/**
 * Mock pi RPC agent — 模拟 `pi --mode rpc` 的 JSONL 协议，供测试使用。
 * 行为：get_available_models 返回固定列表；prompt 命令接受后依次输出
 * agent_start → message_update(thinking/text/toolcall) → tool_execution_* →
 * agent_settled；abort 命令立即结束。
 */
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const MODELS = [
  { id: "test-model", name: "Test Model", provider: "test", reasoning: true, contextWindow: 128000 },
];

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let aborting = false;

rl.on("line", (line) => {
  if (!line.trim()) return;
  let cmd;
  try {
    cmd = JSON.parse(line);
  } catch {
    return;
  }

  switch (cmd.type) {
    case "get_available_models":
      send({ id: cmd.id, type: "response", command: "get_available_models", success: true, data: { models: MODELS } });
      break;

    case "get_state":
      send({
        id: cmd.id, type: "response", command: "get_state", success: true,
        data: { model: MODELS[0], thinkingLevel: "medium", isStreaming: false, sessionId: "test-session" },
      });
      break;

    case "set_model":
      // 模拟真实 pi 对未配置 provider 的拒绝（实测形态）
      if (cmd.provider === "zai") {
        send({
          id: cmd.id, type: "response", command: "set_model", success: false,
          error: `Model not found: ${cmd.provider}/${cmd.modelId}`,
        });
        break;
      }
      MODELS[0] = { ...MODELS[0], id: cmd.modelId, provider: cmd.provider };
      send({ id: cmd.id, type: "response", command: "set_model", success: true });
      break;

    case "prompt": {
      // 消息以 "[fail]" 开头 → 模拟真实 pi 对未认证模型的即席拒绝
      // （success:false + error，如 "No API key found for zai."）
      if (String(cmd.message ?? "").startsWith("[fail]")) {
        send({
          id: cmd.id, type: "response", command: "prompt", success: false,
          error: 'No API key found for mock-provider. Use /login to log into a provider.',
        });
        break;
      }
      // 消息以 "[turn-error]" 开头 → 模拟真实 pi 的静默 turn 级失败：
      // accept（success:true）→ 无任何助手输出 → turn_end(error，载荷为真实形态) → agent_settled
      if (String(cmd.message ?? "").startsWith("[turn-error]")) {
        send({ id: cmd.id, type: "response", command: "prompt", success: true });
        void (async () => {
          send({ type: "agent_start" });
          await sleep(20);
          send({
            type: "turn_end",
            message: {
              stopReason: "error",
              role: "assistant",
              content: [],
              api: "openai-completions",
              provider: "zai",
              model: "glm-5.3-flash",
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
            },
          });
          send({ type: "agent_settled" });
        })();
        break;
      }
      send({ id: cmd.id, type: "response", command: "prompt", success: true });
      void runTurn(cmd.message ?? "");
      break;
    }

    case "abort":
      aborting = true;
      send({ id: cmd.id, type: "response", command: "abort", success: true });
      break;

    default:
      send({ id: cmd.id, type: "response", command: String(cmd.type), success: false, error: "unsupported in mock" });
  }
});

async function runTurn(userText) {
  send({ type: "agent_start" });
  await sleep(30);
  send({
    type: "message_update",
    usage: {},
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "思考中…" },
  });
  await sleep(30);
  send({
    type: "message_update",
    usage: {},
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: `你好，收到：「${userText.slice(0, 40)}」` },
  });
  send({
    type: "message_update",
    usage: {},
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: " 我先看看目录。" },
  });

  send({
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "bash",
    args: { command: "ls" },
  });
  await sleep(30);
  send({
    type: "tool_execution_update",
    toolCallId: "call-1",
    toolName: "bash",
    args: { command: "ls" },
    partialResult: { content: [{ type: "text", text: "src/" }] },
  });
  send({
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "bash",
    result: { content: [{ type: "text", text: "src/\npackage.json" }] },
    isError: false,
  });

  send({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "目录看完了。" }], stopReason: "toolUse" } });
  send({ type: "turn_end", message: { stopReason: "stop" }, toolResults: [] });
  await sleep(30);
  send({ type: "agent_settled" });
  aborting = false;
}
