import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import path from "node:path";
import {
  applyLlmGatewayMiddleware,
  sanitizeLlmGatewayMiddlewares,
  type LlmGatewayMiddleware,
  type LlmGatewayProtocol,
} from "../shared/llm-gateway-middleware";
import {
  mergeOpenAiCallLog,
  normalizeOpenAiCallRecord,
  type WorkflowOpenAiCallRecord,
} from "../shared/workflow-openai-calls";
import {
  completeWorkflowLlm,
  pickWorkflowLlmRoute,
  type WorkflowLlmRoute,
} from "./workflow-llm";
import { readHttpBody, safeTokenEqual } from "./http-security";

export interface WorkflowOpenAiHttpSettings {
  enabled: boolean;
  port: number;
  token: string;
  /** Magpie 风格中间件：model-map / param-override / word-guard */
  middleware?: LlmGatewayMiddleware[];
}

export interface WorkflowOpenAiHttpStatus {
  enabled: boolean;
  listening: boolean;
  bindHost: string;
  port: number;
  actualPort: number | null;
  baseUrl: string | null;
  tokenSet: boolean;
  token?: string;
  lastError: string | null;
  /** 当前中间件链（缺省空） */
  middleware?: LlmGatewayMiddleware[];
}

const BIND_HOST = "127.0.0.1";
const BODY_MAX = 1024 * 1024;

export function defaultOpenAiHttpSettings(): WorkflowOpenAiHttpSettings {
  return { enabled: false, port: 8787, token: "" };
}

export function normalizeOpenAiHttpSettings(raw: unknown): WorkflowOpenAiHttpSettings {
  const fallback = defaultOpenAiHttpSettings();
  if (typeof raw !== "object" || raw === null) return fallback;
  const r = raw as Record<string, unknown>;
  const port =
    typeof r.port === "number" && Number.isInteger(r.port) && r.port >= 0 && r.port <= 65535
      ? r.port
      : fallback.port;
  const token = typeof r.token === "string" ? r.token.trim().slice(0, 200) : "";
  const middleware = sanitizeLlmGatewayMiddlewares(r.middleware);
  return {
    enabled: r.enabled === true,
    port,
    token,
    ...(middleware.length > 0 ? { middleware } : {}),
  };
}

export function openaiHttpSettingsPath(userData: string): string {
  return path.join(userData, "workflow", "openai-http.json");
}

export function openaiHttpCallsPath(userData: string): string {
  return path.join(userData, "workflow", "openai-api-calls.json");
}

export function loadOpenAiCallLog(userData: string): WorkflowOpenAiCallRecord[] {
  try {
    const file = openaiHttpCallsPath(userData);
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { calls?: unknown }).calls)
        ? (parsed as { calls: unknown[] }).calls
        : [];
    return list.map(normalizeOpenAiCallRecord).filter((x): x is WorkflowOpenAiCallRecord => Boolean(x));
  } catch {
    return [];
  }
}

function saveOpenAiCallLog(userData: string, calls: WorkflowOpenAiCallRecord[]): void {
  const file = openaiHttpCallsPath(userData);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, calls }, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function bodyWantsStream(body: unknown): boolean {
  return typeof body === "object" && body !== null && (body as { stream?: unknown }).stream === true;
}

function writeSseCompletion(res: ServerResponse, model: string, text: string): void {
  const created = Math.floor(Date.now() / 1000);
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  const base = { id: "chatcmpl-wf", object: "chat.completion.chunk", created, model };
  res.write(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`,
  );
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

export function loadOpenAiHttpSettings(userData: string): WorkflowOpenAiHttpSettings {
  try {
    const file = openaiHttpSettingsPath(userData);
    if (!fs.existsSync(file)) return defaultOpenAiHttpSettings();
    return normalizeOpenAiHttpSettings(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return defaultOpenAiHttpSettings();
  }
}

export function saveOpenAiHttpSettings(userData: string, next: unknown): WorkflowOpenAiHttpSettings {
  const normalized = normalizeOpenAiHttpSettings(next);
  const file = openaiHttpSettingsPath(userData);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return normalized;
}

function parseBearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)$/iu.exec(header.trim());
  return m?.[1] ?? null;
}

/** OpenAI 用 Bearer；Anthropic 客户端常用 x-api-key。 */
function parseGatewayToken(req: IncomingMessage): string | null {
  const bearer = parseBearer(req.headers.authorization);
  if (bearer) return bearer;
  const xKey = req.headers["x-api-key"];
  if (typeof xKey === "string" && xKey.trim()) return xKey.trim();
  if (Array.isArray(xKey) && typeof xKey[0] === "string" && xKey[0].trim()) return xKey[0].trim();
  return null;
}

/** Anthropic Messages：拼 system + 最后一条 user 文本。 */
export function extractAnthropicPrompt(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const root = body as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof root.system === "string" && root.system.trim()) parts.push(root.system.trim());
  else if (Array.isArray(root.system)) {
    for (const block of root.system) {
      if (typeof block === "string" && block.trim()) parts.push(block.trim());
      else if (
        typeof block === "object" &&
        block &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string"
      ) {
        parts.push((block as { text: string }).text.trim());
      }
    }
  }
  const user = extractUserPrompt({ messages: root.messages });
  if (user) parts.push(user);
  return parts.filter(Boolean).join("\n\n");
}

function extractMaxTokens(body: unknown): number | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const raw = (body as { max_tokens?: unknown }).max_tokens;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const n = Math.floor(raw);
  return n >= 1 && n <= 128_000 ? n : undefined;
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(payload);
}

function openaiError(message: string, type = "invalid_request_error"): { error: { message: string; type: string } } {
  return { error: { message, type } };
}

export function extractUserPrompt(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) {
    const prompt = (body as { prompt?: unknown }).prompt;
    return typeof prompt === "string" ? prompt : "";
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (typeof m !== "object" || m === null) continue;
    if ((m as { role?: unknown }).role !== "user") continue;
    const content = (m as { content?: unknown }).content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((p) =>
          typeof p === "object" && p && typeof (p as { text?: unknown }).text === "string"
            ? (p as { text: string }).text
            : "",
        )
        .join("");
    }
  }
  return "";
}

function pathOnly(url: string | undefined): string {
  if (!url) return "/";
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
}

export class WorkflowOpenAiHttpServer {
  private server: Server | null = null;
  private settings: WorkflowOpenAiHttpSettings;
  private lastError: string | null = null;
  private actualPort: number | null = null;

  constructor(
    private readonly userData: string,
    private readonly getRoutes: () => Record<string, WorkflowLlmRoute>,
    private readonly complete: typeof completeWorkflowLlm = completeWorkflowLlm,
  ) {
    this.settings = loadOpenAiHttpSettings(userData);
  }

  status(): WorkflowOpenAiHttpStatus {
    const listening = Boolean(this.server?.listening);
    const port = this.actualPort ?? this.settings.port;
    const middleware = this.settings.middleware ?? [];
    return {
      enabled: this.settings.enabled,
      listening,
      bindHost: BIND_HOST,
      port: this.settings.port,
      actualPort: listening ? port : null,
      baseUrl: listening ? `http://${BIND_HOST}:${port}/v1` : null,
      tokenSet: Boolean(this.settings.token),
      ...(this.settings.token ? { token: this.settings.token } : {}),
      lastError: this.lastError,
      middleware,
    };
  }

  async apply(patch: {
    enabled?: unknown;
    port?: unknown;
    token?: unknown;
    middleware?: unknown;
  }): Promise<WorkflowOpenAiHttpStatus> {
    const next = normalizeOpenAiHttpSettings({
      enabled: patch.enabled !== undefined ? patch.enabled === true : this.settings.enabled,
      port: patch.port !== undefined ? patch.port : this.settings.port,
      token: typeof patch.token === "string" ? patch.token : this.settings.token,
      middleware:
        patch.middleware !== undefined ? patch.middleware : this.settings.middleware,
    });
    if (next.enabled && !next.token) next.token = randomBytes(24).toString("hex");
    this.settings = saveOpenAiHttpSettings(this.userData, next);
    if (this.settings.enabled) await this.start();
    else await this.stop();
    return this.status();
  }

  /** 当前中间件配置（供 UI 回显）。 */
  middleware(): LlmGatewayMiddleware[] {
    return this.settings.middleware ?? [];
  }

  async start(): Promise<WorkflowOpenAiHttpStatus> {
    if (this.server?.listening) await this.stop();
    if (!this.settings.token) {
      this.lastError = "未设置鉴权 token，拒绝监听";
      this.settings = saveOpenAiHttpSettings(this.userData, { ...this.settings, enabled: false });
      return this.status();
    }
    this.lastError = null;
    const server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", (err) => {
        this.lastError = String(err);
        reject(err);
      });
      server.listen(this.settings.port, BIND_HOST, () => {
        const addr = server.address() as AddressInfo | null;
        this.actualPort = addr?.port ?? this.settings.port;
        this.server = server;
        this.settings = saveOpenAiHttpSettings(this.userData, { ...this.settings, enabled: true });
        resolve();
      });
    }).catch(() => undefined);
    if (!this.server?.listening) {
      this.server = null;
      this.actualPort = null;
    }
    return this.status();
  }

  async stop(): Promise<WorkflowOpenAiHttpStatus> {
    const srv = this.server;
    this.server = null;
    this.actualPort = null;
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    this.settings = saveOpenAiHttpSettings(this.userData, { ...this.settings, enabled: false });
    return this.status();
  }

  halt(): void {
    this.server?.close();
    this.server = null;
  }

  listCalls(): WorkflowOpenAiCallRecord[] {
    return loadOpenAiCallLog(this.userData).slice().reverse();
  }

  private recordCall(rec: WorkflowOpenAiCallRecord): void {
    const next = mergeOpenAiCallLog(loadOpenAiCallLog(this.userData), rec);
    saveOpenAiCallLog(this.userData, next);
  }

  private async runCompletion(opts: {
    protocol: LlmGatewayProtocol;
    model: string | undefined;
    prompt: string;
    maxTokens: number | undefined;
    stream: boolean;
    started: number;
  }): Promise<
    | { ok: true; text: string; route: WorkflowLlmRoute }
    | { ok: false; status: number; error: string; route?: string }
  > {
    const stampedModel = opts.model;
    const stamp = (status: number, extra?: { route?: string; error?: string }) => {
      this.recordCall({
        ts: Date.now(),
        stream: opts.stream,
        ...(stampedModel ? { model: stampedModel } : {}),
        ...(extra?.route ? { route: extra.route } : {}),
        status,
        durationMs: Date.now() - opts.started,
        promptChars: opts.prompt.length,
        ...(extra?.error ? { error: extra.error } : {}),
      });
    };
    if (!opts.prompt.trim()) {
      const err = "messages 中缺少 user 文本";
      stamp(400, { error: err });
      return { ok: false, status: 400, error: err };
    }
    const mw = applyLlmGatewayMiddleware(this.settings.middleware, {
      model: opts.model,
      prompt: opts.prompt,
      maxTokens: opts.maxTokens,
      protocol: opts.protocol,
    });
    if (!mw.ok) {
      stamp(mw.status, { error: mw.error });
      return { ok: false, status: mw.status, error: mw.error };
    }
    const { model, prompt, maxTokens } = mw.request;
    const route = pickWorkflowLlmRoute(this.getRoutes(), {
      model,
      capability: model,
    });
    if (!route) {
      const err = "没有可用的工作流 LLM 路由（请先绑定能力→模型）";
      stamp(400, { error: err });
      return { ok: false, status: 400, error: err };
    }
    const result = await this.complete(route, prompt, {
      ...(typeof maxTokens === "number" ? { maxTokens } : {}),
    });
    if (!result.ok) {
      stamp(502, { route: route.route, error: result.error });
      return { ok: false, status: 502, error: result.error, route: route.route };
    }
    stamp(200, { route: route.route });
    return { ok: true, text: result.text, route };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const p = pathOnly(req.url);
      if (method === "GET" && (p === "/health" || p === "/v1/health")) {
        writeJson(res, 200, { ok: true });
        return;
      }
      const token = parseGatewayToken(req);
      if (!token || !safeTokenEqual(this.settings.token, token)) {
        writeJson(res, 401, openaiError("invalid api key", "invalid_request_error"));
        return;
      }
      if (method === "GET" && (p === "/v1/models" || p === "/models")) {
        const routes = this.getRoutes();
        const data = Object.keys(routes).map((id) => ({ id, object: "model" }));
        writeJson(res, 200, { object: "list", data });
        return;
      }
      if (method === "POST" && (p === "/v1/chat/completions" || p === "/chat/completions")) {
        const started = Date.now();
        const raw = await readHttpBody(req, BODY_MAX);
        let body: unknown;
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          this.recordCall({
            ts: Date.now(),
            stream: false,
            status: 400,
            durationMs: Date.now() - started,
            promptChars: 0,
            error: "invalid json",
          });
          writeJson(res, 400, openaiError("invalid json"));
          return;
        }
        const stream = bodyWantsStream(body);
        const model =
          typeof body === "object" && body && typeof (body as { model?: unknown }).model === "string"
            ? (body as { model: string }).model
            : undefined;
        const outcome = await this.runCompletion({
          protocol: "openai",
          model,
          prompt: extractUserPrompt(body),
          maxTokens: extractMaxTokens(body),
          stream,
          started,
        });
        if (!outcome.ok) {
          writeJson(res, outcome.status, openaiError(outcome.error, outcome.status >= 500 ? "api_error" : "invalid_request_error"));
          return;
        }
        if (stream) {
          writeSseCompletion(res, outcome.route.route, outcome.text);
          return;
        }
        writeJson(res, 200, {
          id: `chatcmpl-wf`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: outcome.route.route,
          choices: [{ index: 0, message: { role: "assistant", content: outcome.text }, finish_reason: "stop" }],
        });
        return;
      }
      if (method === "POST" && (p === "/v1/messages" || p === "/messages")) {
        const started = Date.now();
        const raw = await readHttpBody(req, BODY_MAX);
        let body: unknown;
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          this.recordCall({
            ts: Date.now(),
            stream: false,
            status: 400,
            durationMs: Date.now() - started,
            promptChars: 0,
            error: "invalid json",
          });
          writeJson(res, 400, openaiError("invalid json"));
          return;
        }
        if (bodyWantsStream(body)) {
          writeJson(res, 400, openaiError("Anthropic stream 尚未支持，请关闭 stream"));
          return;
        }
        const model =
          typeof body === "object" && body && typeof (body as { model?: unknown }).model === "string"
            ? (body as { model: string }).model
            : undefined;
        const outcome = await this.runCompletion({
          protocol: "anthropic",
          model,
          prompt: extractAnthropicPrompt(body),
          maxTokens: extractMaxTokens(body),
          stream: false,
          started,
        });
        if (!outcome.ok) {
          writeJson(res, outcome.status, openaiError(outcome.error, outcome.status >= 500 ? "api_error" : "invalid_request_error"));
          return;
        }
        writeJson(res, 200, {
          id: `msg_wf`,
          type: "message",
          role: "assistant",
          model: outcome.route.route,
          content: [{ type: "text", text: outcome.text }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        });
        return;
      }
      writeJson(res, 404, openaiError("not found"));
    } catch (err) {
      const status = typeof (err as { statusCode?: number }).statusCode === "number" ? (err as { statusCode: number }).statusCode : 500;
      writeJson(res, status, openaiError(String(err)));
    }
  }
}
