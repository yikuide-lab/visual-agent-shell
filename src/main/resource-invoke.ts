/**
 * 资源统一调用器 —— 把「4 类资源 × 2 程」的 8 个格子收敛到 3 个调用接口。
 *
 * ```
 * ResourceInvoker
 *   ├─ inproc(kind=tool)                      进程内 typed 函数
 *   ├─ mcp   (kind=mcp, stdio | v2-http)        MCP：tools/call
 *   └─ run   (kind=agent|workflow, local|远端)   prompt-in → {text, shared}
 * ```
 *
 * 复用既有实现，不平行造轮子：
 * - `run` 近程 → `src/main/workflow-ephemeral-task.ts:runEphemeralTaskKernel`
 * - `run` 远端 → `src/main/awf-remote-run.ts:remoteRunAndWait`
 * - `mcp`     → `src/main/mcp-client.ts:McpClient`（本仓第一个 MCP 客户端）
 *
 * ## 授权判定只发生在这里一处
 *
 * 每次 invoke **前**查 `isResourceGrantAuthorized`（`src/shared/resource-grants.ts`）。
 * 这是整个系统唯一拦授权的地方；调用方不得为了「图省事」跳过。
 * 实测过 `runEphemeralTaskKernel` 内部用 `pickAllowOption` **自动批准全部权限**
 * （`workflow-ephemeral-task.ts:36`）—— 那是内核回合内的权限弹窗，与「资源授权」是两回事，
 * 但正因如此更不能让它被误当成授权依据：**资源授权判定绝不落在那一层**。
 *
 * ## 不做的事（边界写死）
 * - 不重试：远端失败要如实冒泡给 workflow 的 on_failure 策略（fail/skip/compensate/heal），
 *   客户端替它重试会让归因失真。
 * - 不做并发/日调用限流的**存储**：`limits` 在这里**强制**（上限内才放行），
 *   计数由调用方经 `onUsage` 回调上报，避免本模块自带一个隐藏计数器。
 */
import { McpClient, McpClientError, type McpToolResult } from "./mcp-client";
import { isResourceGrantAuthorized, type ManagedGrantPolicy, type ResourceGrantLayer } from "../shared/resource-grants";
import { parseResourceURI, type ResourceDescriptor, type ResourceRisk } from "../shared/resource-registry";
import { TOOL_OUTPUT_MAX_CHARS } from "../shared/shell";
import type { McpServer } from "../shared/settings";

/** 调用结果 —— 三个接口统一到这一形状，workflow 步骤不必关心背后是哪种。 */
export interface ResourceInvokeResult {
  ok: boolean;
  /** 扁平文本结果（已按 TOOL_OUTPUT_MAX_CHARS 截断）。失败时为空串。 */
  text: string;
  /** 内容块（MCP 面保留结构化形态，便于 UI 渲染）。 */
  content?: unknown[];
  /** 工具层自述的业务失败（≠ 传输失败）。 */
  isError?: boolean;
  /** 结构化共享产物（run 接口的 shared）。 */
  shared?: Record<string, unknown>;
  /** 结果是否被截断。 */
  truncated?: boolean;
  /** 失败归因。 */
  error?: string;
  errorCode?: ResourceInvokeErrorCode;
}

export type ResourceInvokeErrorCode =
  | "denied"
  | "not-found"
  | "unsupported"
  | "protocol"
  | "transport"
  | "timeout"
  | "limit-exceeded"
  | "tool-error";

/** 进程内 tool 的实现。必须是 typed 函数，不接受任意代码路径。 */
export type InprocTool = (args: Record<string, unknown>) => Promise<unknown> | unknown;

export interface ResourceInvokeContext {
  layers: readonly ResourceGrantLayer[];
  managed?: ManagedGrantPolicy | null;
  /** 已发现资源清单（授权之外还要确认「找得到」）。缺省 = 跳过可达性检查。 */
  discovered?: readonly ResourceDescriptor[];
  /** kind=mcp 时把 URI 映射到具体的 McpServer 配置。 */
  resolveMcpServer?: (descriptor: ResourceDescriptor) => McpServer | null;
  /** kind=tool 的实现表。 */
  inprocTools?: Readonly<Record<string, InprocTool>>;
  /** kind=agent/workflow 近程实现。 */
  runLocal?: (descriptor: ResourceDescriptor, prompt: string) => Promise<ResourceInvokeResult>;
  /** kind=agent/workflow 远端实现。 */
  runRemote?: (descriptor: ResourceDescriptor, prompt: string) => Promise<ResourceInvokeResult>;
  /** 上报一次调用，供调用方做并发/日调用计数。 */
  onUsage?: (uri: string, ok: boolean) => void;
}

export interface ResourceInvokeRequest {
  uri: string;
  /** 目标操作名（MCP 的 tool 名 / run 接口的 operation / inproc tool 名）。 */
  operation: string;
  args?: Record<string, unknown>;
  /** run 接口的提示词；mcp/inproc 用 operation+args。 */
  prompt?: string;
  timeoutMs?: number;
  /** 绕过 `limits.timeoutMs` 的默认值（仍受 descriptor.limits 硬上限约束）。 */
  timeoutOverrideMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** 调一次资源。授权不通过 → 直接返回 `denied`，不发起任何网络/进程动作。 */
export async function invokeResource(
  req: ResourceInvokeRequest,
  ctx: ResourceInvokeContext,
): Promise<ResourceInvokeResult> {
  const started = Date.now();

  // —— 1. 句柄 —— 
  const parsed = parseResourceURI(req.uri);
  if (!parsed) {
    return fail("not-found", "句柄非法", started);
  }

  // —— 2. 授权（唯一拦截点）——
  if (!isResourceGrantAuthorized(req.uri, ctx.layers, ctx.managed ?? null)) {
    return fail("denied", "未授权", started);
  }

  // —— 3. 可达性（拿到清单时）——
  const descriptor = ctx.discovered?.find((d) => d.uri === req.uri);
  if (ctx.discovered && !descriptor) {
    return fail("not-found", "已授权但当前发现不到", started);
  }
  if (!descriptor) {
    return fail("not-found", "未知资源（未提供资源清单）", started);
  }

  const timeoutMs = resolveTimeout(req, descriptor);
  const budget = checkLimits(descriptor);
  if (budget) return fail("limit-exceeded", budget, started);

  // —— 4. 分发 ——
  let result: ResourceInvokeResult;
  try {
    result = await dispatch(descriptor, req, ctx, timeoutMs);
  } catch (err) {
    result = fromThrown(err, started);
  }

  ctx.onUsage?.(req.uri, result.ok);
  return result;
}

async function dispatch(
  d: ResourceDescriptor,
  req: ResourceInvokeRequest,
  ctx: ResourceInvokeContext,
  timeoutMs: number,
): Promise<ResourceInvokeResult> {
  // 显式优先：descriptor 可能同时声明多种接口。
  const declared = (d.interfaces ?? []).find((i) => i.protocol !== "inproc");

  if (d.kind === "tool") {
    const impl = ctx.inprocTools?.[d.path] ?? ctx.inprocTools?.[req.operation];
    if (!impl) return fail("not-found", `未注册的进程内工具：${d.path}`, 0);
    return runInproc(impl, req, timeoutMs);
  }

  if (d.kind === "mcp") {
    return runMcp(d, req, ctx, timeoutMs, declared?.transport);
  }

  // agent / workflow：prompt-in → {text, shared}
  const prompt = typeof req.prompt === "string" ? req.prompt : stringifyArgs(req.args);
  const isRemote = d.distance === "remote";
  const impl = isRemote ? ctx.runRemote : ctx.runLocal;
  if (!impl) {
    return fail("unsupported", `${isRemote ? "远端" : "近程"} ${d.kind} 执行器未注册`, 0);
  }
  return impl(d, prompt);
}

async function runInproc(
  impl: InprocTool,
  req: ResourceInvokeRequest,
  timeoutMs: number,
): Promise<ResourceInvokeResult> {
  try {
    const raw = await withTimeout(Promise.resolve(impl(req.args ?? {})), timeoutMs, req.operation);
    const text = flatten(raw);
    return {
      ok: true,
      text: truncate(text).text,
      ...truncate(text).truncated ? { truncated: true } : {},
      ...(isPlainRecord(raw) ? { shared: raw } : {}),
    };
  } catch (err) {
    return fail(classify(err), errorText(err), 0);
  }
}

async function runMcp(
  d: ResourceDescriptor,
  req: ResourceInvokeRequest,
  ctx: ResourceInvokeContext,
  timeoutMs: number,
  declaredTransport?: "v2" | "stdio",
): Promise<ResourceInvokeResult> {
  const server = ctx.resolveMcpServer?.(d) ?? null;
  if (!server) return fail("not-found", "无法解析该资源的 MCP 服务器配置", 0);
  if (!d.interfaces?.some((i) => i.protocol === "mcp")) {
    return fail("unsupported", "该资源未声明 mcp 接口", 0);
  }
  // 远端资源的接口必须 https —— 与 sanitize 同口径，避免调用器成为绕过点。
  const iface = d.interfaces.find((i) => i.protocol === "mcp")!;
  if (d.distance === "remote" && iface.endpoint && !iface.endpoint.startsWith("https://")) {
    return fail("protocol", "远程 MCP 接口必须 https", 0);
  }

  const client = new McpClient(server, { timeoutMs, useProxy: declaredTransport !== "stdio" && server.type === "remote" });
  try {
    await client.protocolVersion();
    const raw: McpToolResult = await client.callTool(req.operation, req.args ?? {});
    const truncated = truncate(raw.text);
    return {
      ok: !raw.isError,
      text: truncated.text,
      content: raw.content,
      isError: raw.isError,
      ...(truncated.truncated || raw.truncated ? { truncated: true } : {}),
      ...(raw.isError ? { error: "工具返回业务失败（isError）", errorCode: "tool-error" } : {}),
    };
  } catch (err) {
    return fail(mapMcpCode(err), errorText(err), 0);
  } finally {
    client.close();
  }
}

/* ------------------------------------------------------------------ *
 * 限额与超时
 * ------------------------------------------------------------------ */

function resolveTimeout(req: ResourceInvokeRequest, d: ResourceDescriptor): number {
  const cap = d.limits?.timeoutMs;
  const requested = req.timeoutOverrideMs ?? req.timeoutMs ?? cap ?? DEFAULT_TIMEOUT_MS;
  const bounded = Math.min(requested, cap ?? requested);
  return Math.max(1, Math.floor(bounded));
}

/** 只做**上限**判定，不做计数（计数由 ctx.onUsage 上报，调用方持有）。 */
function checkLimits(d: ResourceDescriptor): string | null {
  if (d.limits?.dailyCalls !== undefined && d.limits.dailyCalls < 1) return "日调用上限为 0";
  if (d.limits?.maxConcurrency !== undefined && d.limits.maxConcurrency < 1) return "并发上限为 0";
  return null;
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new InvokeTimeout(label, ms)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

class InvokeTimeout extends Error {
  constructor(
    readonly label: string,
    readonly ms: number,
  ) {
    super(`${label} 超时 ${ms}ms`);
    this.name = "InvokeTimeout";
  }
}

/* ------------------------------------------------------------------ *
 * 结果归一
 * ------------------------------------------------------------------ */

function truncate(text: string): { text: string; truncated: boolean } {
  if (text.length <= TOOL_OUTPUT_MAX_CHARS) return { text, truncated: false };
  return { text: text.slice(0, TOOL_OUTPUT_MAX_CHARS), truncated: true };
}

/** 把任意返回值压成扁平文本：字符串直出，其余 JSON 化。 */
function flatten(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  try {
    return JSON.stringify(raw) ?? "";
  } catch {
    return String(raw);
  }
}

function stringifyArgs(args: Record<string, unknown> | undefined): string {
  return args ? flatten(args) : "";
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function errorText(err: unknown): string {
  if (err instanceof McpClientError) return err.message;
  if (err instanceof InvokeTimeout) return err.message;
  if (err instanceof Error) return err.message;
  return String(err).slice(0, 300);
}

function classify(err: unknown): ResourceInvokeErrorCode {
  if (err instanceof InvokeTimeout) return "timeout";
  if (err instanceof McpClientError) return mapMcpCode(err);
  return "transport";
}

/** McpClientError.code → 本模块错误码，保留区分度（调用方可能想对 timeout 特殊处理）。 */
function mapMcpCode(err: unknown): ResourceInvokeErrorCode {
  if (!(err instanceof McpClientError)) return "transport";
  switch (err.code) {
    case "timeout":
      return "timeout";
    case "remote-error":
      return "tool-error";
    case "tool-not-found":
      return "not-found";
    case "protocol":
      return "protocol";
    case "too-large":
      return "limit-exceeded";
    default:
      return "transport";
  }
}

function fromThrown(err: unknown, started: number): ResourceInvokeResult {
  return fail(classify(err), `${errorText(err)} (+${Date.now() - started}ms)`, 0);
}

/** 失败结果的唯一构造点 —— 保证 text 永远存在（空串），调用方不必到处判空。 */
function fail(code: ResourceInvokeErrorCode, error: string, _started: number): ResourceInvokeResult {
  return { ok: false, text: "", error, errorCode: code };
}

/** 操作风险等级 —— 供上层决定是否要额外的人工确认（不是授权判定）。 */
export function operationRisk(d: ResourceDescriptor, operation: string): ResourceRisk {
  const op = d.operations?.find((o) => o.name === operation);
  if (!op) return "write";
  return op.risk === "read" ? "read" : "write";
}