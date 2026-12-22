/**
 * MCP 客户端 —— 壳**第一个**真正的 MCP 客户端。
 *
 * 现状：`src/main/mcp.ts` 只是**配置中介** —— 读 6 种第三方配置格式（opencode/kimi/
 * claude/.agents）→ 合并去重 → 写回各家格式 → 一次性 `initialize` 探测可达性。
 * 它从不 `tools/list`、不 `tools/call`。所以「让工作流能用工具」这件事，
 * 实质缺口是这个文件，不是授权抽象。
 *
 * 两种传输：
 * - **stdio**：spawn 子进程，换行分隔 JSON-RPC（与 mcp.ts:509 探测握手同形，但保留进程）。
 * - **streamable-HTTP（v2）**：POST `{jsonrpc}`，响应可能是 `application/json` 或
 *   `text/event-stream`（SSE 帧），两种都要认；会话 id 走 `Mcp-Session-Id` 响应头。
 *   `compat`（旧版 HTTP+SSE）**不在本客户端支持范围** —— 它已被 MCP 2025-03-26 取代，
 *   `src/main/mcp.ts` 的 compat 探测分支保留给「只探活不调用」的旧路径。
 *
 * 刻意不做的事（边界写死，别在调用点绕过）：
 * 1. **不做授权判定**。授权只发生在 `src/shared/resource-grants.ts` 一处；本文件假设
 *    「能调到这里 = 已被授权」，调用方负责先判。
 * 2. **不做自动重试**。远端调用失败要如实冒泡给 workflow 的 on_failure 策略（fail/skip/
 *    compensate/heal），客户端替它重试会让归因失真。
 * 3. **不做并发限流**。并发/日调用上限按 `ResourceDescriptor.limits` 落在调用器层。
 *
 * 出网走 `resolveFetch`（按调用 opt-in，不设全局代理），与仓库既有口径一致。
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { McpServer } from "../shared/settings";
import { isAllowedMcpStdioCommand } from "../shared/mcp-stdio-policy";
import { TOOL_OUTPUT_MAX_CHARS } from "../shared/shell";
import { resolveFetch, type FetchLike } from "./network-proxy";

/** 首选协议版本；服务端回了别的版本也接受（协商降级，不因此失败）。 */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

/** 默认超时：比 mcp.ts 探测的 8s 宽，因为要跑真实工具。 */
export const MCP_DEFAULT_TIMEOUT_MS = 30_000;

/** 单次 JSON-RPC 响应的字节上限，防止远端把整张清单塞进内存。 */
export const MCP_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** `tools/list` 单页条数上限（协议默认 pageSize）。 */
export const MCP_TOOLS_PAGE_SIZE = 200;

export interface McpToolDef {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpContentBlock {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface McpToolResult {
  /** 工具是否报 `isError`。注意 isError 是**工具层**的业务失败，不是传输失败。 */
  isError: boolean;
  content: McpContentBlock[];
  /** 供 UI / workflow 展示的扁平文本（各 content 块拼接，截断到 TOOL_OUTPUT_MAX_CHARS）。 */
  text: string;
  /** 是否因体积超限被截断。 */
  truncated: boolean;
}

/** 归一后的失败原因。`code` 供调用方决定 on_failure 行为。 */
export type McpErrorCode =
  | "spawn-failed"
  | "transport"
  | "timeout"
  | "protocol"
  | "remote-error"
  | "tool-not-found"
  | "too-large";

export class McpClientError extends Error {
  constructor(
    readonly code: McpErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "McpClientError";
  }
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/** 传输层抽象 —— stdio 与 HTTP 各实现一份，公开 API 对上层完全一致。 */
interface McpTransport {
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown>;
  notify(method: string, params: unknown): void;
  close(): void;
  readonly describe: string;
}

export interface McpClientOptions {
  /** 覆盖 McpServer.timeoutMs。 */
  timeoutMs?: number;
  /** 注入 fetch（测试用；生产走 resolveFetch）。 */
  fetchImpl?: FetchLike;
  /** 是否允许经网络代理发出远端请求（默认 false = 直连）。 */
  useProxy?: boolean;
}

function resolveTimeout(server: McpServer, opts: McpClientOptions): number {
  const raw = opts.timeoutMs ?? server.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : MCP_DEFAULT_TIMEOUT_MS;
}

/** stdio 传输：spawn 子进程 + 换行分隔 JSON。 */
class StdioTransport implements McpTransport {
  readonly describe: string;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  /** id → 等待中的 resolver。 */
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private failure: Error | null = null;

  constructor(private readonly server: McpServer) {
    this.describe = `stdio:${server.command ?? ""}`;
  }

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    if (!this.server.command) throw new McpClientError("spawn-failed", "缺少 command");
    if (!isAllowedMcpStdioCommand(this.server.command)) {
      throw new McpClientError(
        "spawn-failed",
        "stdio command 不在允许列表（npx/node/uvx 等）",
      );
    }

    // spawn 纪律对齐 src/main/mcp.ts:513：shell:false + 参数数组，env 叠加而非替换。
    // 注意：命令路径非法（如 ENOTDIR / 含 NUL）时 spawn **同步抛**，不走 'error' 事件，
    // 必须 try/catch 兜住，否则会漏一个原始 Error 给调用方，破坏错误归一。
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.server.command, this.server.args ?? [], {
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        env: { ...process.env, ...(this.server.env ?? {}) },
      }) as ChildProcessWithoutNullStreams;
    } catch (err) {
      throw new McpClientError("spawn-failed", String(err));
    }
    this.child = child;

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onData(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", () => {
      /* 部分 server 把日志写 stderr；忽略，不参与判定 */
    });
    // stdin 写失败与 child 'error' 是同一件事；不监听会变成未处理的 socket error 直接抛出进程。
    child.stdin.on("error", (err) => this.failAll(new McpClientError("spawn-failed", String(err))));
    child.on("error", (err) => this.failAll(new McpClientError("spawn-failed", String(err))));
    child.on("exit", (code) => {
      this.child = null;
      this.failAll(new McpClientError("transport", `MCP server 退出 code=${code ?? "?"}`));
    });
    return child;
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    if (this.buf.length > MCP_MAX_RESPONSE_BYTES) {
      this.failAll(new McpClientError("too-large", "stdio 响应超出体积上限"));
      return;
    }
    let nl = this.buf.indexOf("\n");
    while (nl >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      nl = this.buf.indexOf("\n");
      if (!line) continue;
      try {
        this.dispatch(JSON.parse(line) as JsonRpcResponse);
      } catch {
        // 非 JSON 行：部分 server 会打 banner；忽略，不让一行噪声炸掉整条连接。
      }
    }
  }

  private dispatch(msg: JsonRpcResponse): void {
    const id = typeof msg.id === "number" ? msg.id : null;
    if (id === null) return; // server → client 的通知/请求，暂不处理
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    // 刻意 resolve **整条消息**而非 msg.result：与 HttpTransport 保持同形，
    // 解包（含 error → McpClientError）统一交给 unwrap，避免两处各剥一层。
    waiter.resolve(msg);
  }

  private failAll(err: Error): void {
    if (this.failure) return;
    this.failure = err;
    for (const [, waiter] of this.pending) waiter.reject(err);
    this.pending.clear();
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.ensure();
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpClientError("timeout", `${method} 超时 ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", (err) => {
        if (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(new McpClientError("transport", String(err)));
        }
      });
    });
  }

  notify(method: string, params: unknown): void {
    try {
      this.ensure().stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch {
      /* 通知失败不致命 */
    }
  }

  close(): void {
    this.failAll(new McpClientError("transport", "client closed"));
    const child = this.child;
    this.child = null;
    if (child) {
      child.stdin.end();
      child.kill("SIGKILL");
    }
  }
}

/** streamable-HTTP（v2）传输：POST JSON-RPC，响应可能是 JSON 也可能是 SSE 帧。 */
class HttpTransport implements McpTransport {
  readonly describe: string;
  private sessionId: string | null = null;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly server: McpServer, opts: McpClientOptions) {
    this.describe = `http:${server.url ?? ""}`;
    this.fetchImpl = resolveFetch({ useProxy: opts.useProxy, fetchImpl: opts.fetchImpl });
  }

  private endpoint(): string {
    const raw = this.server.url;
    if (!raw) throw new McpClientError("transport", "缺少 url");
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new McpClientError("transport", "URL 非法");
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new McpClientError("transport", "仅允许 http/https");
    }
    return raw;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = {
      "content-type": "application/json",
      // 规范要求客户端同时接受两种响应类型。
      accept: "application/json, text/event-stream",
      ...(this.server.headers ?? {}),
      ...extra,
    };
    if (this.sessionId) h["mcp-session-id"] = this.sessionId;
    return h;
  }

  async post(body: unknown, timeoutMs: number): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(this.endpoint(), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === "AbortError") {
        throw new McpClientError("timeout", `MCP 请求超时 ${timeoutMs}ms`);
      }
      throw new McpClientError("transport", String(err).slice(0, 300));
    }
    try {
      const sid = res.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 200);
        throw new McpClientError("remote-error", `HTTP ${res.status}: ${detail}`);
      }
      return await readJsonRpcBody(res);
    } finally {
      clearTimeout(timer);
    }
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    return this.post({ jsonrpc: "2.0", id: 1, method, params }, timeoutMs);
  }

  async notify(method: string, params: unknown): Promise<void> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      await this.fetchImpl(this.endpoint(), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ jsonrpc: "2.0", method, params }),
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch {
      /* 通知失败不致命 */
    }
  }

  close(): void {
    this.sessionId = null;
  }
}

/** 响应体解析：优先 JSON；content-type 为 event-stream 时解 SSE 帧取第一条 data。 */
async function readJsonRpcBody(res: Response): Promise<unknown> {
  const ctype = res.headers.get("content-type") ?? "";
  if (ctype.includes("text/event-stream")) {
    const text = await readCapped(res, "SSE 响应");
    for (const frame of text.split(/\r?\n\r?\n/)) {
      const data = frame
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .join("\n")
        .trim();
      if (data) return JSON.parse(data);
    }
    throw new McpClientError("protocol", "SSE 响应内无 data 帧");
  }
  const text = await readCapped(res, "JSON 响应");
  try {
    return JSON.parse(text);
  } catch {
    throw new McpClientError("protocol", "响应不是合法 JSON");
  }
}

async function readCapped(res: Response, what: string): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return res.text();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MCP_MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new McpClientError("too-large", `${what}超出 ${MCP_MAX_RESPONSE_BYTES} 字节上限`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * 从 JSON-RPC **整条响应消息**里取 `result`；带 `error` 则抛 `remote-error`。
 * 两种传输都必须把整条消息交给本函数 —— 详见 `StdioTransport.dispatch` 的注释。
 */
function unwrap(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) {
    throw new McpClientError("protocol", "响应不是 JSON-RPC 消息");
  }
  const msg = raw as JsonRpcResponse;
  if (msg.error) {
    throw new McpClientError("remote-error", msg.error.message ?? `MCP error ${msg.error.code ?? "?"}`);
  }
  if (!("result" in msg)) {
    throw new McpClientError("protocol", "响应既无 result 也无 error");
  }
  return msg.result;
}

/** 发起 initialize + notifications/initialized，并返回协商到的协议版本。 */
async function initialize(
  transport: McpTransport,
  clientInfo: { name: string; version: string },
  timeoutMs: number,
): Promise<string> {
  const raw = await transport.request(
    "initialize",
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo,
    },
    timeoutMs,
  );
  const result = unwrap(raw) as { protocolVersion?: unknown } | undefined;
  transport.notify("notifications/initialized", {});
  return typeof result?.protocolVersion === "string" ? result.protocolVersion : MCP_PROTOCOL_VERSION;
}

/**
 * 一个 MCP 客户端实例。**单次使用**：stdio 会 spawn 常驻子进程，
 * 调用完请 `close()`。不要把它做成全局单例缓存（远程 server 的可用性会漂移）。
 */
export class McpClient {
  private transport: McpTransport | null = null;
  private initPromise: Promise<string> | null = null;
  private negotiated: string | undefined;
  private closed = false;

  constructor(
    readonly server: McpServer,
    private readonly opts: McpClientOptions = {},
  ) {}

  /** 协商到的协议版本（触发 connect）。 */
  protocolVersion(): Promise<string> {
    return this.ensureInit();
  }

  /** 已协商的协议版本；尚未 connect 则 undefined。 */
  negotiatedProtocolVersion(): string | undefined {
    return this.negotiated;
  }

  /** 列出工具，自动翻完所有分页。 */
  async listTools(): Promise<McpToolDef[]> {
    await this.ensureInit();
    const out: McpToolDef[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 64; page += 1) {
      const result = unwrap(
        await this.request("tools/list", { cursor }, this.timeout()),
      ) as { tools?: unknown; nextCursor?: unknown } | undefined;
      const tools = Array.isArray(result?.tools) ? result.tools : [];
      for (const raw of tools) {
        const tool = sanitizeToolDef(raw);
        if (!tool || seen.has(tool.name)) continue;
        seen.add(tool.name);
        out.push(tool);
      }
      cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) return out;
    }
    // 页数上限保护：翻不完就返回已取到的部分，不无限循环。
    return out;
  }

  /** 调用一个工具。工具返回 `isError` 不算传输失败，原样带回。 */
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolResult> {
    if (!name.trim()) throw new McpClientError("protocol", "工具名为空");
    await this.ensureInit();
    const raw = unwrap(
      await this.request("tools/call", { name, arguments: args }, this.timeout()),
    );
    return normalizeToolResult(raw);
  }

  close(): void {
    this.closed = true;
    this.transport?.close();
    this.transport = null;
    this.initPromise = null;
  }

  private timeout(): number {
    return resolveTimeout(this.server, this.opts);
  }

  private ensureInit(): Promise<string> {
    if (this.closed) return Promise.reject(new McpClientError("transport", "client 已关闭"));
    if (this.initPromise) return this.initPromise;
    const transport =
      this.server.type === "stdio"
        ? new StdioTransport(this.server)
        : new HttpTransport(this.server, this.opts);
    this.transport = transport;
    this.initPromise = initialize(
      transport,
      { name: "visual-agent-shell", version: "0.1.0" },
      this.timeout(),
    ).catch((err) => {
      // initialize 失败即释放传输：留着半开的子进程只会漏 fd。
      transport.close();
      this.transport = null;
      this.initPromise = null;
      throw err;
    });
    return this.initPromise.then((v) => {
      this.negotiated = v;
      return v;
    });
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    return this.transport!.request(method, params, timeoutMs);
  }
}

function sanitizeToolDef(raw: unknown): McpToolDef | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.name !== "string" || !o.name.trim() || o.name.length > 200) return null;
  const def: McpToolDef = { name: o.name.trim() };
  if (typeof o.title === "string" && o.title) def.title = o.title.slice(0, 200);
  if (typeof o.description === "string" && o.description) def.description = o.description.slice(0, 2_000);
  if (o.inputSchema && typeof o.inputSchema === "object") def.inputSchema = o.inputSchema;
  return def;
}

/** 归一 `tools/call` 结果；体积超限截断文本但保留 `truncated` 标记，不静默假装完整。 */
function normalizeToolResult(raw: unknown): McpToolResult {
  if (typeof raw !== "object" || raw === null) {
    return { isError: false, content: [], text: "", truncated: false };
  }
  const o = raw as Record<string, unknown>;
  const content = Array.isArray(o.content)
    ? (o.content.filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null) as McpContentBlock[])
    : [];
  const joined = content
    .map((c) => (typeof c.text === "string" ? c.text : JSON.stringify(c)))
    .filter(Boolean)
    .join("\n");
  const truncated = joined.length > TOOL_OUTPUT_MAX_CHARS;
  return {
    isError: o.isError === true,
    content,
    text: truncated ? joined.slice(0, TOOL_OUTPUT_MAX_CHARS) : joined,
    truncated,
  };
}