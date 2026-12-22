/**
 * 假 MCP server，供 tests/mcp-client.test.ts 起真实 stdio 子进程用。
 * 按 method 分发，最少实现 initialize / tools/list / tools/call。
 */
const buf = { s: "" };

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf.s += chunk;
  let nl;
  while ((nl = buf.s.indexOf("\n")) >= 0) {
    const line = buf.s.slice(0, nl).trim();
    buf.s = buf.s.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});

function send(o) {
  process.stdout.write(JSON.stringify(o) + "\n");
}

function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake", version: "1" } },
    });
    return;
  }
  if (method === "notifications/initialized") {
    process.stderr.write("initialized\n");
    return;
  }
  if (method === "tools/list") {
    if (params && params.cursor === "p2") {
      send({ jsonrpc: "2.0", id, result: { tools: [{ name: "beta" }] } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      result: { tools: [{ name: "alpha", description: "第一个工具" }], nextCursor: "p2" },
    });
    return;
  }
  if (method === "tools/call") {
    const name = params && params.name;
    if (name === "boom") {
      send({ jsonrpc: "2.0", id, error: { code: -32000, message: "服务端炸了" } });
      return;
    }
    if (name === "echo") {
      send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify((params && params.arguments) || {}) }] },
      });
      return;
    }
    if (name === "tool-error") {
      send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: "业务失败" }] } });
      return;
    }
    if (name === "huge") {
      const CHARS = Number(process.env.FAKE_MCP_HUGE_CHARS || 70000);
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "x".repeat(CHARS) }] } });
      return;
    }
    if (name === "silent") return;
    if (name === "malformed") {
      // 既无 result 也无 error：客户端必须判为 protocol，而不是当成空结果放行。
      send({ jsonrpc: "2.0", id });
      return;
    }
    send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "ok:" + name }] } });
    return;
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found: " + method } });
}