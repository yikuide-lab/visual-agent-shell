#!/usr/bin/env node
/**
 * Mock ACP agent — 内置演示内核。
 *
 * 实现最小 ACP v1 服务端（JSON-RPC 2.0, ndjson over stdio）：
 * initialize / session/new / session/prompt / session/cancel /
 * fs:read_text_file / fs:write_text_file / session:request_permission。
 *
 * 行为脚本化：收到 prompt 后依次流式输出思考、正文、工具调用、计划、
 * 一次权限请求、一次文件编辑，最后以 end_turn 结束。用于：
 * - 无真实内核环境下的端到端演示
 * - 桌面壳的自动化测试与截图
 */

import readline from "node:readline";
import fs from "node:fs";
import path from "node:path";

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const PROTOCOL_VERSION = 1;

let nextId = 1;
const pendingPermission = new Map();
const pendingServerRequests = new Map();
const cancelledSessions = new Set();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

// MOCK_ACP_CURSOR_AUTO=1：模拟 cursor-agent 形态——模型表含 `default[]`（显示名 Auto），
// 未知值（含 CLI 写法 `auto`）以 -32602 拒绝；MOCK_ACP_CURSOR_REJECT_MODEL=<value> 额外拒绝该值（模拟额度/不可用）。
const CURSOR_MOCK_MODELS = [
  { value: "default[]", name: "Auto" },
  { value: "grok-4.7[context=256k,reasoning_effort=high,fast=true]", name: "grok-4.7" },
  { value: "composer-2.5[fast=true]", name: "composer-2.5" },
];
function cursorModelConfig(current) {
  return {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: current,
    options: CURSOR_MOCK_MODELS,
  };
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sessionUpdate(sessionId, update) {
  notify("session/update", { sessionId, update });
}

/**
 * 压力复现（性能基线用）：MOCK_STREAM_MS>0 时，回合改为持续流式输出指定时长
 * 的仿真任务（正文 chunk + 周期性工具调用），复刻「全程在执行任务」的渲染负载，
 * 配合 scripts/perf-sample.mjs 采样。默认关闭，不影响演示/测试/截图。
 */
function* stressBlocks() {
  let n = 0;
  while (true) {
    n += 1;
    const kind = n % 4;
    if (kind === 1) {
      yield `## 分析阶段 ${n}\n\n`;
    } else if (kind === 2) {
      yield [
        "```ts",
        `export function step${n}(input: string): number {`,
        "  const normalized = input.trim().toLowerCase();",
        `  return normalized.length + ${n};`,
        "}",
        "```",
        "",
        "",
      ].join("\n");
    } else if (kind === 3) {
      yield [
        `- 处理第 ${n} 项：定位与 step${n} 相关的调用点`,
        `- 验证第 ${n} 项：补充边界用例并跑回归`,
        `- 收尾第 ${n} 项：更新对应文档说明`,
        "",
        "",
      ].join("\n");
    } else {
      yield [
        `第 ${n} 段说明：这里模拟真实模型在长任务中的连续输出。`,
        "枚举理由：先对齐接口，再替换实现，最后跑回归，避免一次性大改。",
        `风险与回滚：若第 ${n} 步回归失败，退回上一提交并保留诊断日志。`,
        "",
        "",
      ].join("\n");
    }
  }
}

async function runStressTurn(sessionId, durationMs) {
  const cancelled = () => cancelledSessions.has(sessionId);
  const t0 = Date.now();
  sessionUpdate(sessionId, {
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "压力基线回合开始…\n" },
  });
  const blocks = stressBlocks();
  let block = blocks.next().value;
  let pos = 0;
  let toolSeq = 0;
  let nextToolAt = Date.now() + 15_000;
  const CHUNK = 96;
  while (Date.now() - t0 < durationMs) {
    if (cancelled()) return "cancelled";
    const chunk = block.slice(pos, pos + CHUNK);
    pos += chunk.length;
    sessionUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: chunk },
    });
    if (pos >= block.length) {
      block = blocks.next().value;
      pos = 0;
    }
    if (Date.now() >= nextToolAt) {
      toolSeq += 1;
      const toolId = `stress-tool-${toolSeq}`;
      sessionUpdate(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: toolId,
        title: `读取模块 ${toolSeq}`,
        kind: "read",
        status: "in_progress",
        locations: [{ path: `src/module-${toolSeq}.ts` }],
        rawInput: { command: `rg -n "step${toolSeq}" src` },
      });
      await sleep(120);
      sessionUpdate(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: toolId,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: `src/module-${toolSeq}.ts:12: 命中` } }],
        rawOutput: `src/module-${toolSeq}.ts:12: 命中`,
      });
      nextToolAt = Date.now() + 15_000;
    }
    await sleep(45);
  }
  sessionUpdate(sessionId, {
    sessionUpdate: "plan",
    entries: [{ content: "压力回合收尾", priority: "medium", status: "completed" }],
  });
  sessionUpdate(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: `\n\n压力基线回合完成（${Math.round(durationMs / 1000)}s）。` },
  });
  await sleep(150);
  return "end_turn";
}

function requestPermission(sessionId, toolCall, options) {
  const id = nextId++;
  return new Promise((resolve) => {
    pendingPermission.set(id, resolve);
    // JSON-RPC 请求必须携带 id，客户端应答时回显该 id
    send({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId, toolCall, options, kind: "select" } });
  });
}

/** 经壳写文件（ACP 正道）：客户端应答即写入结果（触发壳的写前快照）。 */
function requestFsWrite(sessionId, file, content) {
  const id = nextId++;
  return new Promise((resolve) => {
    pendingServerRequests.set(id, resolve);
    send({ jsonrpc: "2.0", id, method: "fs/write_text_file", params: { sessionId, path: file, content } });
  });
}

async function runScriptedTurn(sessionId, userText) {
  const stressMs = Number.parseInt(process.env.MOCK_STREAM_MS ?? "", 10);
  if (Number.isFinite(stressMs) && stressMs > 0) return runStressTurn(sessionId, stressMs);
  const cancelled = () => cancelledSessions.has(sessionId);

  sessionUpdate(sessionId, {
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: `分析请求:「${userText.slice(0, 80)}」…\n` },
  });
  await sleep(200);

  sessionUpdate(sessionId, {
    sessionUpdate: "plan",
    entries: [
      { content: "读取项目结构", priority: "high", status: "completed" },
      { content: "定位修改点", priority: "high", status: "in_progress" },
      { content: "实施修改并验证", priority: "medium", status: "pending" },
    ],
  });

  sessionUpdate(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "好的，我来处理这个请求。\n\n" },
  });
  await sleep(200);

  const tool1 = "mock-tool-1";
  sessionUpdate(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId: tool1,
    title: "读取目录结构",
    kind: "read",
    status: "in_progress",
    locations: [{ path: "." }],
    rawInput: { command: "ls -la" },
  });
  await sleep(350);
  sessionUpdate(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: tool1,
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "src/\npackage.json\nREADME.md" } }],
    rawOutput: "src/\npackage.json\nREADME.md",
  });
  if (cancelled()) return "cancelled";

  const tool2 = "mock-tool-2";
  sessionUpdate(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId: tool2,
    title: "编辑 src/demo.ts",
    kind: "edit",
    status: "in_progress",
    locations: [{ path: "src/demo.ts", line: 12 }],
    rawInput: { path: "src/demo.ts" },
  });

  const outcome = await requestPermission(sessionId, { id: tool2, title: "编辑 src/demo.ts" }, [
    { optionId: "allow_once", name: "允许本次修改", kind: "allow_once" },
    { optionId: "allow_always", name: "本次会话内允许", kind: "allow_always" },
    { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
  ]);
  const selected = outcome?.outcome === "selected" ? outcome.optionId : "reject_once";
  if (selected.startsWith("reject") || cancelled()) {
    sessionUpdate(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: tool2,
      status: "failed",
      content: [{ type: "content", content: { type: "text", text: "用户拒绝了本次修改" } }],
    });
    sessionUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "已按要求取消修改。" },
    });
    return "end_turn";
  }

  // 经壳真实写文件（触发写前快照），失败视同用户取消
  const writeOk = await requestFsWrite(sessionId, "src/demo.ts", "const x = 42; // mock 修改\n");
  if (!writeOk || cancelled()) {
    sessionUpdate(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: tool2,
      status: "failed",
      content: [{ type: "content", content: { type: "text", text: "文件写入被拒绝" } }],
    });
    sessionUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "已按要求取消修改。" },
    });
    return "end_turn";
  }

  sessionUpdate(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: tool2,
    status: "completed",
    content: [
      { type: "diff", path: "src/demo.ts", oldText: "const x = 1;", newText: "const x = 42; // mock 修改" },
    ],
  });

  sessionUpdate(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: {
      type: "text",
      text: "\n修改完成：\n\n- 读取了项目结构\n- 更新了 `src/demo.ts`\n\n一切就绪 ✅",
    },
  });

  sessionUpdate(sessionId, {
    sessionUpdate: "plan",
    entries: [
      { content: "读取项目结构", priority: "high", status: "completed" },
      { content: "定位修改点", priority: "high", status: "completed" },
      { content: "实施修改并验证", priority: "medium", status: "completed" },
    ],
  });
  await sleep(150);
  return "end_turn";
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;

  // 客户端对服务端请求（权限 / fs 写入）的应答
  if (id !== undefined && method === undefined) {
    if (pendingPermission.has(id)) {
      const resolver = pendingPermission.get(id);
      pendingPermission.delete(id);
      // ACP：result = { outcome: { outcome: "selected", optionId } | { outcome: "cancelled" } }
      const payload = (msg.result ?? {}).outcome ?? {};
      resolver(
        payload.outcome === "selected" && payload.optionId
          ? { outcome: "selected", optionId: payload.optionId }
          : { outcome: "cancelled" },
      );
    } else if (pendingServerRequests.has(id)) {
      const resolver = pendingServerRequests.get(id);
      pendingServerRequests.delete(id);
      resolver(!msg.error);
    }
    return;
  }

  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        // MOCK_ACP_RESUME_ONLY=1：模拟 dsh 形态——不支持 session/load、
        // 只支持 session/resume（不回放历史），测适配器两级 resume 回落
        agentCapabilities:
          process.env.MOCK_ACP_RESUME_ONLY === "1"
            ? { sessionCapabilities: { resume: {} } }
            : { loadSession: true },
        authMethods: [],
      });
      break;

    case "session/load":
    case "session/resume": {
      const sid = params?.sessionId ?? "";
      if (typeof sid === "string" && sid) {
        // 恢复路径同样带配置（对齐真内核，探测：opencode/kimi load、dsh resume
        // 均返回 configOptions）—— MOCK_ACP_CONFIG_OPTIONS=1 时走 configOptions 形态
        if (process.env.MOCK_ACP_CONFIG_OPTIONS === "1") {
          reply(id, {
            sessionId: sid,
            configOptions: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: '["mock-group","mock-pro"]',
                options: [
                  { value: '["mock-group","mock-pro"]', name: "Mock Pro" },
                  { value: '["mock-group","mock-lite"]', name: "Mock Lite" },
                  { value: "flat/flat-model", name: "Flat Model" },
                ],
              },
            ],
          });
        } else {
          reply(id, {
            sessionId: sid,
            modes: {
              currentModeId: "code",
              availableModes: [
                { id: "code", name: "编码" },
                { id: "plan", name: "计划" },
              ],
            },
            models: {
              currentModelId: "mock/mock-pro",
              availableModels: [
                { modelId: "mock/mock-pro", name: "Mock Pro" },
                { modelId: "mock/mock-lite", name: "Mock Lite" },
              ],
            },
          });
        }
      } else {
        replyError(id, -32602, `${method} 需要 sessionId`);
      }
      break;
    }

    case "session/new":
      if (process.env.MOCK_ACP_CURSOR_AUTO === "1") {
        reply(id, {
          sessionId: `mock-${nextId++}`,
          configOptions: [cursorModelConfig("default[]")],
        });
        break;
      }
      // MOCK_ACP_CONFIG_OPTIONS=1：模拟真内核（opencode/kimi/dsh）形态——
      // 不返回旧 models 字段，模型表走 configOptions（dsh 为分组 + JSON 编码二元组值）
      if (process.env.MOCK_ACP_CONFIG_OPTIONS === "1") {
        reply(id, {
          sessionId: `mock-${nextId++}`,
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: '["mock-group","mock-pro"]',
              options: [
                {
                  group: "mock-group",
                  name: "Mock Group",
                  options: [
                    { value: '["mock-group","mock-pro"]', name: "Mock Pro" },
                    { value: '["mock-group","mock-lite"]', name: "Mock Lite" },
                  ],
                },
                { group: "plain", name: "Plain", options: [{ value: "flat/flat-model", name: "Flat Model" }] },
              ],
            },
            {
              id: "reasoning_effort",
              category: "thought_level",
              type: "select",
              currentValue: "high",
              options: [
                { value: "low", name: "Low" },
                { value: "high", name: "High" },
              ],
            },
          ],
        });
        break;
      }
      reply(id, {
        sessionId: `mock-${nextId++}`,
        modes: {
          currentModeId: "code",
          availableModes: [
            { id: "code", name: "编码" },
            { id: "plan", name: "计划" },
            { id: "review", name: "评审" },
          ],
        },
        models: {
          currentModelId: "mock/mock-pro",
          availableModels: [
            { modelId: "mock/mock-pro", name: "Mock Pro" },
            { modelId: "mock/mock-lite", name: "Mock Lite" },
          ],
        },
      });
      break;

    case "session/set_mode":
    case "session/set_model":
      reply(id, {});
      break;

    case "session/set_config_option": {
      // 返回全量 configOptions（真内核行为）；值原样回填 currentValue
      const configId = params?.configId ?? "model";
      const value = typeof params?.value === "string" ? params.value : String(params?.value ?? "");
      if (process.env.MOCK_ACP_CURSOR_AUTO === "1" && configId === "model") {
        const known = CURSOR_MOCK_MODELS.some((m) => m.value === value);
        if (!known) {
          replyError(id, -32602, `Invalid model value: ${value}`);
          break;
        }
        if (process.env.MOCK_ACP_CURSOR_REJECT_MODEL === value) {
          replyError(id, -32000, `model ${value} unavailable (quota exhausted)`);
          break;
        }
        reply(id, { configOptions: [cursorModelConfig(value)] });
        break;
      }
      if (process.env.MOCK_ACP_CONFIG_OPTIONS === "1") {
        const modelValue = configId === "model" ? value : '["mock-group","mock-pro"]';
        const effortValue = configId === "reasoning_effort" ? value : "high";
        reply(id, {
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: modelValue,
              options: [
                {
                  group: "mock-group",
                  name: "Mock Group",
                  options: [
                    { value: '["mock-group","mock-pro"]', name: "Mock Pro" },
                    { value: '["mock-group","mock-lite"]', name: "Mock Lite" },
                  ],
                },
                { group: "plain", name: "Plain", options: [{ value: "flat/flat-model", name: "Flat Model" }] },
              ],
            },
            {
              id: "reasoning_effort",
              category: "thought_level",
              type: "select",
              currentValue: effortValue,
              options: [
                { value: "low", name: "Low" },
                { value: "high", name: "High" },
              ],
            },
          ],
        });
        break;
      }
      reply(id, {
        configOptions: [
          {
            id: configId,
            name: "Model",
            category: "model",
            type: "select",
            currentValue: value,
            options: [
              { value: '["mock-group","mock-pro"]', name: "Mock Pro" },
              { value: '["mock-group","mock-lite"]', name: "Mock Lite" },
              { value: "flat/flat-model", name: "Flat Model" },
            ],
          },
        ],
      });
      break;
    }

    case "session/prompt": {
      const sessionId = params?.sessionId ?? "";
      // 多 text 块以换行连接（与 workflow-agent 一致；附件/多行内容不被压扁）
      const text = (params?.prompt ?? []).map((b) => (b?.type === "text" ? b.text : "")).join("\n");
      runScriptedTurn(sessionId, text)
        .then((stopReason) => {
          if (cancelledSessions.delete(sessionId)) {
            reply(id, { stopReason: "cancelled" });
          } else {
            reply(id, { stopReason });
          }
        })
        .catch((err) => replyError(id, -32000, String(err)));
      break;
    }

    case "session/cancel":
      if (params?.sessionId) cancelledSessions.add(params.sessionId);
      break;

    case "fs/read_text_file": {
      try {
        const target = path.resolve(params.path);
        let content = fs.readFileSync(target, "utf8");
        if (params.line !== undefined || params.limit !== undefined) {
          const lines = content.split("\n");
          const start = Math.max(0, (params.line ?? 1) - 1);
          content = lines
            .slice(start, params.limit === undefined ? lines.length : start + params.limit)
            .join("\n");
        }
        reply(id, { content });
      } catch (err) {
        replyError(id, -32000, String(err));
      }
      break;
    }

    case "fs/write_text_file":
      try {
        const target = path.resolve(params.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, params.content ?? "");
        reply(id, null);
      } catch (err) {
        replyError(id, -32000, String(err));
      }
      break;

    default:
      if (id !== undefined && id !== null) {
        replyError(id, -32601, `Method not found: ${method}`);
      }
  }
});

rl.on("close", () => process.exit(0));
