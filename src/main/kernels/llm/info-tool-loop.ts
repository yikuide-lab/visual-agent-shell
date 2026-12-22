/**
 * 直连模型的最小工具循环：只暴露已授权的 web.search / web.fetch。
 * 实际请求仍走 createInfoInprocTools，因此提供方选择与工作流 use 步骤相同，且一次只打一家。
 */
import type { WorkflowLlmRoute } from "../../workflow-llm";
import {
  anthropicMessagesUrl,
  coerceWorkflowLlmRoute,
  openaiChatCompletionsUrl,
  workflowLlmRequestHeaders,
} from "../../workflow-llm";

const MAX_ROUNDS = 3;
const TOOL_TEXT_MAX = 12_000;

export type LlmInfoToolName = "web.search" | "web.fetch";

export interface LlmInfoToolFlags {
  search: boolean;
  fetch: boolean;
}

type ChatMessage = { role: "user" | "assistant" | "system"; content: string };

export async function completeLlmWithInfoTools(opts: {
  route: WorkflowLlmRoute;
  messages: ChatMessage[];
  sessionId?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  tools: LlmInfoToolFlags;
  callTool: (name: LlmInfoToolName, args: Record<string, unknown>) => Promise<unknown>;
  onTool?: (event: {
    phase: "start" | "done" | "error";
    id: string;
    name: LlmInfoToolName;
    args?: Record<string, unknown>;
    output?: string;
  }) => void;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (!opts.tools.search && !opts.tools.fetch) return { ok: false, error: "information tools are not granted" };
  const route = coerceWorkflowLlmRoute(opts.route);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const headers = workflowLlmRequestHeaders(route, { sessionId: opts.sessionId });
  const messages: unknown[] = [
    {
      role: "system",
      content:
        "You may call web.search and web.fetch when the user needs live web information. Each call uses one configured provider. Do not invent tool results.",
    },
    ...opts.messages,
  ];

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    if (opts.signal?.aborted) return { ok: false, error: "aborted" };
    const posted = await postChat({
      route,
      headers,
      messages,
      tools: opts.tools,
      fetchImpl,
      signal: opts.signal,
    });
    if (!posted.ok) return posted;
    if (posted.toolCalls.length === 0) {
      if (!posted.text) return { ok: false, error: "model response has no text" };
      return { ok: true, text: posted.text };
    }
    messages.push(posted.assistant);
    const toolResults: Array<{ id: string; output: string }> = [];
    for (const call of posted.toolCalls) {
      const name = call.name === "web.search" || call.name === "web.fetch" ? call.name : null;
      const allowed = name === "web.search" ? opts.tools.search : name === "web.fetch" ? opts.tools.fetch : false;
      let output: string;
      if (!name || !allowed) {
        output = "tool is not granted";
        opts.onTool?.({ phase: "error", id: call.id, name: "web.search", output });
      } else {
        opts.onTool?.({ phase: "start", id: call.id, name, args: call.args });
        try {
          const raw = await opts.callTool(name, call.args);
          output = JSON.stringify(raw).slice(0, TOOL_TEXT_MAX);
          opts.onTool?.({ phase: "done", id: call.id, name, output });
        } catch (err) {
          output = String((err as Error)?.message ?? err).slice(0, 500);
          opts.onTool?.({ phase: "error", id: call.id, name, output });
        }
      }
      toolResults.push({ id: call.id, output: redact(output, route.apiKey) });
    }
    if (route.kind === "anthropic") {
      messages.push({
        role: "user",
        content: toolResults.map((row) => ({ type: "tool_result", tool_use_id: row.id, content: row.output })),
      });
    } else {
      for (const row of toolResults) {
        messages.push({ role: "tool", tool_call_id: row.id, content: row.output });
      }
    }
  }
  return { ok: false, error: "too many information tool calls" };
}

function redact(text: string, key: string): string {
  if (!key) return text;
  return text.split(key).join("[redacted]");
}

type ToolCall = { id: string; name: LlmInfoToolName | string; args: Record<string, unknown> };

async function postChat(opts: {
  route: WorkflowLlmRoute;
  headers: Record<string, string>;
  messages: unknown[];
  tools: LlmInfoToolFlags;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ ok: true; text: string; toolCalls: ToolCall[]; assistant: unknown } | { ok: false; error: string }> {
  const anthropic = opts.route.kind === "anthropic";
  const url = anthropic ? anthropicMessagesUrl(opts.route.baseURL) : openaiChatCompletionsUrl(opts.route.baseURL);
  const tools = anthropic ? anthropicTools(opts.tools) : openAiTools(opts.tools);
  let body: Record<string, unknown>;
  if (anthropic) {
    let system = "";
    const anth: unknown[] = [];
    for (const message of opts.messages) {
      const row = message as { role?: string; content?: unknown };
      if (row.role === "system") {
        system = system ? `${system}\n${String(row.content ?? "")}` : String(row.content ?? "");
        continue;
      }
      if (row.role === "tool") continue;
      anth.push(message);
    }
    body = {
      model: opts.route.model,
      max_tokens: 4096,
      ...(system ? { system } : {}),
      messages: anth,
      tools,
    };
  } else {
    body = {
      model: opts.route.model,
      max_tokens: 4096,
      messages: opts.messages,
      tools,
    };
  }
  try {
    const res = await opts.fetchImpl(url, {
      method: "POST",
      headers: opts.headers,
      body: JSON.stringify(body),
      signal: opts.signal,
    });
    const textBody = await res.text();
    if (!res.ok) {
      return { ok: false, error: redact(`${url} ${res.status}: ${textBody.slice(0, 200)}`, opts.route.apiKey) };
    }
    const json = JSON.parse(textBody) as Record<string, unknown>;
    if (anthropic) return readAnthropic(json);
    return readOpenAi(json);
  } catch (err) {
    return { ok: false, error: redact(String((err as Error)?.message ?? err).slice(0, 300), opts.route.apiKey) };
  }
}

function openAiTools(flags: LlmInfoToolFlags): unknown[] {
  const out: unknown[] = [];
  if (flags.search) {
    out.push({
      type: "function",
      function: {
        name: "web.search",
        description: "Search the web with the single configured information provider.",
        parameters: {
          type: "object",
          properties: { query: { type: "string" }, count: { type: "integer" } },
          required: ["query"],
        },
      },
    });
  }
  if (flags.fetch) {
    out.push({
      type: "function",
      function: {
        name: "web.fetch",
        description: "Fetch one http(s) page with the single configured information provider.",
        parameters: {
          type: "object",
          properties: { url: { type: "string" } },
          required: ["url"],
        },
      },
    });
  }
  return out;
}

function anthropicTools(flags: LlmInfoToolFlags): unknown[] {
  return openAiTools(flags).map((tool) => {
    const fn = (tool as { function: { name: string; description: string; parameters: unknown } }).function;
    return { name: fn.name, description: fn.description, input_schema: fn.parameters };
  });
}

function readOpenAi(
  json: Record<string, unknown>,
): { ok: true; text: string; toolCalls: ToolCall[]; assistant: unknown } | { ok: false; error: string } {
  const choices = json.choices;
  const choice = Array.isArray(choices) ? (choices[0] as { message?: Record<string, unknown> } | undefined) : undefined;
  const message = choice?.message;
  if (!message) return { ok: false, error: "OpenAI response has no content" };
  const text = typeof message.content === "string" ? message.content : "";
  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const toolCalls: ToolCall[] = [];
  for (const raw of rawCalls) {
    const row = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = typeof row.function?.name === "string" ? row.function.name : "";
    const id = typeof row.id === "string" ? row.id : `call-${toolCalls.length}`;
    toolCalls.push({ id, name, args: parseArgs(row.function?.arguments) });
  }
  return { ok: true, text, toolCalls, assistant: message };
}

function readAnthropic(
  json: Record<string, unknown>,
): { ok: true; text: string; toolCalls: ToolCall[]; assistant: unknown } | { ok: false; error: string } {
  const content = Array.isArray(json.content) ? json.content : [];
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const block of content) {
    const row = block as { type?: string; text?: string; id?: string; name?: string; input?: unknown };
    if (row.type === "text" && typeof row.text === "string") texts.push(row.text);
    if (row.type === "tool_use" && typeof row.name === "string") {
      toolCalls.push({
        id: typeof row.id === "string" ? row.id : `tool-${toolCalls.length}`,
        name: row.name,
        args: row.input && typeof row.input === "object" && !Array.isArray(row.input) ? (row.input as Record<string, unknown>) : {},
      });
    }
  }
  return {
    ok: true,
    text: texts.join(""),
    toolCalls,
    assistant: { role: "assistant", content },
  };
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
  return {};
}
