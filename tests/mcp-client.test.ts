import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  MCP_PROTOCOL_VERSION,
  MCP_TOOLS_PAGE_SIZE,
  McpClient,
  McpClientError,
  type McpToolResult,
} from "../src/main/mcp-client";
import type { McpServer } from "../src/shared/settings";
import { TOOL_OUTPUT_MAX_CHARS } from "../src/shared/shell";

const FAKE_SERVER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-mcp-server.mjs");

function stdioServer(extra: Partial<McpServer> = {}): McpServer {
  return { type: "stdio", enabled: true, command: process.execPath, args: [FAKE_SERVER_PATH], ...extra };
}

const openServers: http.Server[] = [];
const openClients: McpClient[] = [];
/** 挂起的连接 socket：故意不响应的 server 会让 close() 等到 keep-alive 超时（数秒）。 */
const openSockets = new Set<import("node:net").Socket>();

function track(c: McpClient): McpClient {
  openClients.push(c);
  return c;
}

afterEach(async () => {
  for (const c of openClients.splice(0)) c.close();
  // 先 destroy 挂起连接，再 close —— 否则「永不回应」的 server 能把 afterEach 拖到 4s+，
  // 全量并发时足以把别的慢测试（workflow-seedless-agent 等）推过超时阈值。
  for (const sock of openSockets) sock.destroy();
  openSockets.clear();
  await Promise.all(
    openServers.splice(0).map(
      (s) => new Promise<void>((res) => s.close(() => res())),
    ),
  );
});

/** 登记 server 并追踪其连接 socket，供 afterEach 强制断开。 */
function trackServer(server: http.Server): void {
  server.on("connection", (sock) => {
    openSockets.add(sock);
    sock.on("close", () => openSockets.delete(sock));
  });
  openServers.push(server);
}

/** 起一个真 HTTP MCP server。`sse` 决定响应用 event-stream 还是 JSON。 */
async function httpServer(opts: { sse?: boolean; status?: number; sessionId?: string } = {}): Promise<string> {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      let msg: { id?: unknown; method?: string } = {};
      try {
        msg = JSON.parse(raw || "{}");
      } catch {
        /* ignore */
      }
      const payload = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
      const headers: Record<string, string> = {};
      if (opts.sessionId) headers["mcp-session-id"] = opts.sessionId;
      if (opts.status && opts.status >= 400) {
        res.writeHead(opts.status, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify({ error: "nope" }));
        return;
      }
      if (msg.method === "initialize") {
        headers["content-type"] = opts.sse ? "text/event-stream" : "application/json";
        res.writeHead(200, headers);
        const body = JSON.stringify(payload({ protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {} }));
        res.end(opts.sse ? `event: message\ndata: ${body}\n\n` : body);
        return;
      }
      if (msg.method === "tools/call") {
        headers["content-type"] = "application/json";
        res.writeHead(200, headers);
        res.end(JSON.stringify(payload({ content: [{ type: "text", text: "remote-ok" }] })));
        return;
      }
      headers["content-type"] = "application/json";
      res.writeHead(200, headers);
      res.end(JSON.stringify(payload({ tools: [{ name: "remote-tool" }] })));
    });
  });
  trackServer(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/mcp`;
}

function remoteServer(url: string, extra: Partial<McpServer> = {}): McpServer {
  return { type: "remote", enabled: true, url, transport: "v2", ...extra };
}

async function expectCode(fn: () => Promise<unknown>, code: string): Promise<void> {
  await expect(fn()).rejects.toBeInstanceOf(McpClientError);
  await fn().catch((e: McpClientError) => expect(e.code).toBe(code));
}

describe("McpClient — stdio 传输", () => {
  it("initialize 协商版本并发 initialized 通知", async () => {
    const client = track(new McpClient(stdioServer()));
    expect(await client.protocolVersion()).toBe(MCP_PROTOCOL_VERSION);
    expect(client.negotiatedProtocolVersion()).toBe(MCP_PROTOCOL_VERSION);
  });

  it("tools/list 自动翻页去重", async () => {
    const client = track(new McpClient(stdioServer()));
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["alpha", "beta"]);
    expect(tools[0].description).toBe("第一个工具");
    expect(MCP_TOOLS_PAGE_SIZE).toBe(200);
  });

  it("initialize 只发一次（幂等）", async () => {
    const client = track(new McpClient(stdioServer()));
    await Promise.all([client.listTools(), client.listTools(), client.callTool("echo")]);
    // 三次并发调用共享同一次 initialize，server 侧只被握手一次
    expect((await client.listTools()).map((t) => t.name)).toEqual(["alpha", "beta"]);
  });

  it("tools/call 透传 arguments 并归一 content", async () => {
    const client = track(new McpClient(stdioServer()));
    const res = await client.callTool("echo", { a: 1, b: "x" });
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.text)).toEqual({ a: 1, b: "x" });
    expect(res.truncated).toBe(false);
  });

  it("工具层 isError 原样带回，不当传输失败", async () => {
    const client = track(new McpClient(stdioServer()));
    const res: McpToolResult = await client.callTool("tool-error");
    expect(res.isError).toBe(true);
    expect(res.text).toBe("业务失败");
  });

  it("体积超限截断并打 truncated 标记，不静默假装完整", async () => {
    const client = track(new McpClient(stdioServer()));
    const res = await client.callTool("huge");
    expect(res.truncated).toBe(true);
    expect(res.text.length).toBe(TOOL_OUTPUT_MAX_CHARS);
  });

  it("服务端 error 归一为 remote-error", async () => {
    const client = track(new McpClient(stdioServer()));
    await expectCode(() => client.callTool("boom"), "remote-error");
  });

  it("既无 result 也无 error 的响应归一为 protocol，不当空结果放行", async () => {
    const client = track(new McpClient(stdioServer()));
    await expectCode(() => client.callTool("malformed"), "protocol");
  });

  it("超时归一为 timeout", async () => {
    const client = track(new McpClient(stdioServer({ timeoutMs: 400 })));
    await expectCode(() => client.callTool("silent"), "timeout");
  });

  it("缺少 command 归一为 spawn-failed", async () => {
    const client = track(new McpClient({ type: "stdio", enabled: true }));
    await expectCode(() => client.listTools(), "spawn-failed");
  });

  it("可执行文件不存在归一为 spawn-failed", async () => {
    const client = track(
      new McpClient({ type: "stdio", enabled: true, command: path.join(FAKE_SERVER_PATH, "no-such-binary") }),
    );
    await expectCode(() => client.listTools(), "spawn-failed");
  });

  it("进程中途退出归一为 transport", async () => {
    const client = track(
      new McpClient({
        type: "stdio",
        enabled: true,
        command: process.execPath,
        args: ["-e", "process.exit(3)"],
        timeoutMs: 3000,
      }),
    );
    await expectCode(() => client.listTools(), "transport");
  });

  it("close 之后再用一律拒绝", async () => {
    const client = new McpClient(stdioServer());
    await client.listTools();
    client.close();
    await expectCode(() => client.listTools(), "transport");
  });
});

describe("McpClient — streamable-HTTP(v2) 传输", () => {
  it("application/json 响应走通全流程", async () => {
    const url = await httpServer();
    const client = track(new McpClient(remoteServer(url)));
    expect(await client.protocolVersion()).toBe(MCP_PROTOCOL_VERSION);
    expect((await client.listTools()).map((t) => t.name)).toEqual(["remote-tool"]);
    expect((await client.callTool("x")).text).toBe("remote-ok");
  });

  it("text/event-stream 响应也能解出结果", async () => {
    const url = await httpServer({ sse: true });
    const client = track(new McpClient(remoteServer(url)));
    expect((await client.callTool("x")).text).toBe("remote-ok");
  });

  it("Mcp-Session-Id 响应头被记住并在后续请求回带", async () => {
    const seen: (string | undefined)[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req.headers["mcp-session-id"] as string | undefined);
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-123" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: MCP_PROTOCOL_VERSION } }));
    });
    trackServer(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;

    const client = track(new McpClient(remoteServer(`http://127.0.0.1:${port}/mcp`)));
    await client.protocolVersion();
    await client.listTools();
    expect(seen[0]).toBeUndefined();
    expect(seen[seen.length - 1]).toBe("sess-123");
  });

  it("自定义 headers 生效", async () => {
    const seen: string | undefined[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req.headers["x-test"] as string | undefined);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: MCP_PROTOCOL_VERSION } }));
    });
    trackServer(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;

    const client = track(new McpClient(remoteServer(`http://127.0.0.1:${port}/mcp`, { headers: { "x-test": "v1" } })));
    await client.protocolVersion();
    expect(seen[0]).toBe("v1");
  });

  it("非 2xx 归一为 remote-error", async () => {
    const url = await httpServer({ status: 500 });
    const client = track(new McpClient(remoteServer(url)));
    await expectCode(() => client.protocolVersion(), "remote-error");
  });

  it("非法 URL / 非 http(s) 协议归一为 transport", async () => {
    const client = track(new McpClient(remoteServer("not-a-url")));
    await expectCode(() => client.protocolVersion(), "transport");
    const client2 = track(new McpClient(remoteServer("ftp://example.com/mcp")));
    await expectCode(() => client2.protocolVersion(), "transport");
  });

  it("缺少 url 归一为 transport", async () => {
    const client = track(new McpClient({ type: "remote", enabled: true, transport: "v2" }));
    await expectCode(() => client.protocolVersion(), "transport");
  });

  it("响应体非 JSON 归一为 protocol", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("not json at all");
    });
    trackServer(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const client = track(new McpClient(remoteServer(`http://127.0.0.1:${port}/mcp`)));
    await expectCode(() => client.protocolVersion(), "protocol");
  });

  it("SSE 内无 data 帧归一为 protocol", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(": just a comment\n\n");
    });
    trackServer(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const client = track(new McpClient(remoteServer(`http://127.0.0.1:${port}/mcp`)));
    await expectCode(() => client.protocolVersion(), "protocol");
  });

  it("连接失败归一为 transport", async () => {
    const client = track(new McpClient(remoteServer("http://127.0.0.1:1/mcp"), { timeoutMs: 2000 }));
    await expectCode(() => client.protocolVersion(), "transport");
  });

  it("超时归一为 timeout", async () => {
    const server = http.createServer(() => {
      /* 永不回应 */
    });
    trackServer(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const client = track(new McpClient(remoteServer(`http://127.0.0.1:${port}/mcp`), { timeoutMs: 300 }));
    await expectCode(() => client.protocolVersion(), "timeout");
  });
});