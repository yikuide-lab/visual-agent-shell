import { StdioJsonLineClient } from "../json-rpc-client";
import type { AgentEvent, AllowedProgram, KernelId } from "../../../shared/protocol";

/**
 * ACP v1 (Agent Client Protocol) 客户端：JSON-RPC 2.0 over stdio，ndjson 分帧。
 * 同一个实现驱动 kimi acp / opencode acp / dsh --profile acp / workflow。
 * 进程生命周期与 pending 表见 StdioJsonLineClient。
 */

export interface AcpContentBlock {
  type: "text" | "image" | "audio" | "resource_link" | "resource";
  [k: string]: unknown;
}

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface AcpInitializeResult {
  protocolVersion: number | string;
  agentCapabilities?: AcpAgentCapabilities;
  authMethods?: { id: string; name: string; description?: string }[];
  [k: string]: unknown;
}

export interface AcpSessionNewResult {
  sessionId: string;
  modes?: { currentModeId: string; availableModes: { id: string; name?: string }[] };
  models?: { currentModelId: string; availableModels: { modelId: string; name?: string }[] };
  /**
   * 新版会话配置项（ACP set_config_option 机制）。opencode/kimi/dsh 的模型表
   * 都走这里（session/new 的 models 字段已不再返回）；见全内核模型审计。
   */
  configOptions?: AcpConfigOption[];
  [k: string]: unknown;
}

/** session/load / session/resume 响应（恢复会话；配置随响应返回）。 */
export interface AcpSessionResumeResult {
  sessionId?: string;
  modes?: { currentModeId?: string; availableModes?: { id: string; name?: string }[] };
  models?: { currentModelId?: string; availableModels?: { modelId?: string; name?: string }[] };
  configOptions?: AcpConfigOption[];
  [k: string]: unknown;
}

/** select 选项值（平铺形态）。 */
export interface AcpConfigSelectOption {
  value: string;
  name?: string;
  description?: string;
}

/** select 选项分组（dsh 形态：options 嵌套在组内）。 */
export interface AcpConfigSelectGroup {
  group: string;
  name?: string;
  options?: AcpConfigSelectOption[];
}

/** 单个会话配置项（type=select 时带 currentValue + options）。 */
export interface AcpConfigOption {
  id: string;
  name?: string;
  /** 语义类别：model / mode / thought_level / model_config / 自定义 */
  category?: string;
  type?: string;
  currentValue?: string;
  /** 平铺或分组二选一（运行时按 group 键判别） */
  options?: (AcpConfigSelectOption & Partial<AcpConfigSelectGroup>)[];
}

/** 内核 → 客户端 的服务端请求（需要客户端应答）。 */
export type AcpServerRequest =
  | {
      kind: "permission";
      requestId: number | string;
      params: {
        sessionId: string;
        toolCall?: { id?: string; toolCallId?: string; title?: string; kind?: string };
        options: { optionId: string; name: string; kind?: string }[];
        raw: unknown;
      };
    }
  | {
      kind: "fs.read_text_file";
      requestId: number | string;
      params: { sessionId: string; path: string; line?: number; limit?: number };
    }
  | {
      kind: "fs.write_text_file";
      requestId: number | string;
      params: { sessionId: string; path: string; content: string };
    }
  | {
      kind: "host.run_ephemeral_task";
      requestId: number | string;
      params: {
        kernel?: string;
        model?: string;
        prompt?: string;
        cwd?: string;
        timeoutMs?: number;
        permissionPolicy?: string;
        runId?: string;
        stepId?: string;
        dispatchId?: string;
        /** 期 4：任务步声明 isolated 时由壳分配单步工作树 */
        workspace?: string;
        /** 步骤声明注入的技能目录（宿主按已发现技能过滤） */
        skills?: string[];
      };
    }
  | {
      /** 工作流 use 步骤 → 宿主资源调用（授权判定在主进程，见 resource-invoke.ts）。 */
      kind: "host.resource";
      requestId: number | string;
      params: {
        op?: "discover" | "invoke";
        resource?: string;
        operation?: string;
        args?: Record<string, unknown>;
        prompt?: string;
        timeoutMs?: number;
        selector?: unknown;
      };
    }
  | {
      /** 工作流 knowledge 步骤 → 宿主只读知识检索（不写 KB）。 */
      kind: "host.knowledge";
      requestId: number | string;
      params: {
        query?: string;
        scope?: string | string[];
        collabScope?: Record<string, unknown>;
        tags?: string[];
        limit?: number;
        cwd?: string;
        runId?: string;
        stepId?: string;
      };
    }
  | {
      /** 工作流 awf-executor 步骤 → 宿主跨机器任务提交/等待。 */
      kind: "host.awf.task";
      requestId: number | string;
      params: {
        runId?: string;
        stepId?: string;
        dispatchId?: string;
        externalRef?: string;
        prompt?: string;
        kind?: string;
        capability?: string;
        labels?: Record<string, string>;
        deadline_sec?: number;
        permission_policy?: string;
      };
    }
  | {
      /** 本地中止 → 宿主取消远端 queued 任务。 */
      kind: "host.awf.cancel";
      requestId: number | string;
      params: { externalRef?: string };
    }
  | { kind: "unknown"; requestId: number | string; method: string; params: unknown };

export interface AcpHandlers {
  onSessionUpdate: (sessionId: string, update: Record<string, unknown>) => void;
  onServerRequest: (req: AcpServerRequest) => void;
  onProcessExit: (info: { code: number | null; signal: string | null }) => void;
  onRawLine?: (line: string) => void;
  /** 工作流等扩展：内核以 agent/event 通知推送统一 AgentEvent */
  onAgentEvent?: (event: AgentEvent) => void;
}

const PROTOCOL_VERSION = 1;

/** 默认请求超时；session/prompt 是分钟级长回合，不受此约束（见 prompt()）。 */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
/** 长回合保护上限：超过视为内核失联（正常回合远短于此）。 */
const PROMPT_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export class AcpClient extends StdioJsonLineClient {
  private readonly handlers: AcpHandlers;
  private readonly timeoutMs: number;

  constructor(
    kernel: KernelId,
    args: string[],
    cwd: string,
    env: Record<string, string> | undefined,
    handlers: AcpHandlers,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    program?: AllowedProgram,
  ) {
    super({
      kernel,
      args,
      cwd,
      env,
      program,
      defaultTimeoutMs: timeoutMs,
      onProcessExit: (info) => handlers.onProcessExit(info),
      onRawLine: (line) => handlers.onRawLine?.(line),
    });
    this.handlers = handlers;
    this.timeoutMs = timeoutMs;
  }

  /** 启动内核进程并完成 initialize 握手。 */
  async start(): Promise<AcpInitializeResult> {
    await this.spawnProcess("内核");
    return (await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: false,
      },
    })) as AcpInitializeResult;
  }

  async newSession(mcpServers: unknown[] = []): Promise<AcpSessionNewResult> {
    const res = (await this.request("session/new", {
      cwd: this.opts.cwd,
      mcpServers,
    })) as AcpSessionNewResult;
    if (!res || typeof res.sessionId !== "string") {
      throw new Error("session/new 未返回 sessionId");
    }
    return res;
  }

  /** session/load 响应（恢复路径同样带配置——探测：opencode/kimi 带 configOptions，kimi 另带 modes）。 */
  async loadSession(sessionId: string): Promise<AcpSessionResumeResult> {
    return (await this.request("session/load", {
      sessionId,
      cwd: this.opts.cwd,
      mcpServers: [],
    })) as AcpSessionResumeResult;
  }

  /**
   * session/resume：恢复既有会话但**不回放历史消息**（转写在壳层归档里）。
   * dsh 未实现 session/load，只支持此方法（探测实证：响应带 configOptions）。
   */
  async resumeSession(sessionId: string): Promise<AcpSessionResumeResult> {
    return (await this.request("session/resume", {
      sessionId,
      cwd: this.opts.cwd,
    })) as AcpSessionResumeResult;
  }

  /** 工作流扩展（docs/workflow-kernel-spec.md §4.2）：启动 Run。 */
  async workflowStart(args: {
    yaml?: string;
    workflowName?: string;
    params?: Record<string, unknown>;
    resume?: import("../../../shared/workflow-breakpoint-resume").WorkflowResumeSeed;
  }): Promise<{ runId: string }> {
    return (await this.request("workflow/start", args)) as { runId: string };
  }

  /** 工作流扩展：中止 Run（级联子 Run）。 */
  async workflowAbort(runId: string): Promise<void> {
    await this.request("workflow/abort", { runId });
  }

  /** 工作流扩展：解决 approval 门禁。 */
  async workflowResolveGate(args: {
    runId: string;
    gateId: string;
    decision: string;
    token?: string;
  }): Promise<void> {
    await this.request("workflow/resolve_gate", args);
  }

  /** 工作流扩展：能力协商（stepTypes / features）。 */
  async workflowCapabilities(): Promise<{ stepTypes: string[]; features?: string[] }> {
    return (await this.request("workflow/capabilities", {})) as { stepTypes: string[]; features?: string[] };
  }

  /**
   * 提交回合。真实智能体回合可达分钟级，因此该请求不使用常规超时，
   * 终止只依赖：内核响应 / 输出流关闭 / 显式 cancel；PROMPT_TIMEOUT_MS
   * 仅作为失联兜底。
   */
  async prompt(sessionId: string, blocks: AcpContentBlock[]): Promise<{ stopReason: string }> {
    const res = (await this.request("session/prompt", { sessionId, prompt: blocks }, PROMPT_TIMEOUT_MS)) as {
      stopReason?: string;
    };
    return { stopReason: res?.stopReason ?? "unknown" };
  }

  /** 通知：不等响应（session/cancel 是 notification）。 */
  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.request("session/set_mode", { sessionId, modeId });
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.request("session/set_model", { sessionId, modelId });
  }

  /** dsh 扩展：配置选项（model / reasoning_effort）。失败时抛错由适配器降级。 */
  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<{ configOptions?: AcpConfigOption[] }> {
    return (await this.request("session/set_config_option", {
      sessionId,
      configId,
      value,
    })) as { configOptions?: AcpConfigOption[] };
  }

  respondPermission(requestId: number | string, outcome: unknown): void {
    // ACP：RequestPermissionResponse = { outcome: RequestPermissionOutcome }，
    // 其中 outcome 本身是 {outcome:"selected"|"cancelled", optionId?} 标签联合——
    // 需再包一层 outcome；扁平发送会被严格内核反序列化失败并按「拒绝」处理。
    this.send({ jsonrpc: "2.0", id: requestId, result: { outcome } });
  }

  respondFsRead(requestId: number | string, content: string, error?: unknown): void {
    this.send({ jsonrpc: "2.0", id: requestId, ...(error ? { error } : { result: { content } }) });
  }

  respondFsWrite(requestId: number | string, error?: unknown): void {
    this.send({ jsonrpc: "2.0", id: requestId, ...(error ? { error } : { result: null }) });
  }

  respondUnknown(requestId: number | string, method: string): void {
    this.send({
      jsonrpc: "2.0",
      id: requestId,
      error: { code: -32601, message: `Method not supported by client: ${method}` },
    });
  }

  /** 应答工作流内核的 ephemeral task 请求。 */
  respondEphemeralTask(
    requestId: number | string,
    result: {
      ok: boolean;
      text?: string;
      error?: string;
      kernel?: string;
      model?: string;
      permissionPolicy?: string;
      permissionDenials?: string[];
    },
    error?: { code: number; message: string },
  ): void {
    this.send({
      jsonrpc: "2.0",
      id: requestId,
      ...(error ? { error } : { result }),
    });
  }

  /**
   * 应答工作流 use 步骤的资源请求。
   * 与 `respondEphemeralTask` 分开：资源结果带 shared/content/truncated 等额外字段，
   * 不去污染那个已被 `EphemeralTaskResult` 约束的窄签名。
   */
  respondResource(requestId: number | string, result: Record<string, unknown>): void {
    this.send({ jsonrpc: "2.0", id: requestId, result });
  }

  private request(method: string, params: unknown, timeoutMs = this.timeoutMs): Promise<unknown> {
    const id = this.allocRequestId();
    const key = String(id);
    const pending = this.trackPending(key, timeoutMs, `ACP 请求超时: ${method}`);
    try {
      this.send({ jsonrpc: "2.0", id, method, params });
    } catch (err) {
      this.cancelPending(key, err instanceof Error ? err : new Error(String(err)));
    }
    return pending;
  }

  private notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  protected handleMessage(msg: Record<string, unknown>): void {
    if (msg.id !== undefined && msg.method === undefined) {
      // 响应（id 统一按字符串匹配，兼容内核回显 string id）
      const key = String(msg.id);
      this.settlePending(key, (entry) => {
        if (msg.error) {
          const e = msg.error as { message?: string; code?: number };
          const err = new Error(e.message ?? JSON.stringify(msg.error));
          // 携带 JSON-RPC 错误码（调用方按 -32601 method-not-found 做方法级回落判断）
          (err as Error & { code?: number }).code = e.code;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
      });
      return;
    }

    if (msg.method !== undefined) {
      this.dispatch(msg.method as string, msg.params, msg.id);
    }
  }

  private dispatch(method: string, params: unknown, id: unknown): void {
    switch (method) {
      case "session/update": {
        const p = params as { sessionId?: string; update?: Record<string, unknown> };
        if (p?.sessionId && p?.update) this.handlers.onSessionUpdate(p.sessionId, p.update);
        return;
      }
      case "session/request_permission": {
        const p = params as Record<string, unknown>;
        this.handlers.onServerRequest({
          kind: "permission",
          requestId: id as number | string,
          params: {
            sessionId: (p.sessionId as string) ?? "",
            toolCall: p.toolCall as
              | { id?: string; toolCallId?: string; title?: string; kind?: string }
              | undefined,
            options: (p.options as { optionId: string; name: string; kind?: string }[]) ?? [],
            raw: params,
          },
        });
        return;
      }
      case "fs/read_text_file": {
        const p = params as { sessionId: string; path: string; line?: number; limit?: number };
        this.handlers.onServerRequest({ kind: "fs.read_text_file", requestId: id as number | string, params: p });
        return;
      }
      case "fs/write_text_file": {
        const p = params as { sessionId: string; path: string; content: string };
        this.handlers.onServerRequest({ kind: "fs.write_text_file", requestId: id as number | string, params: p });
        return;
      }
      case "host/run_ephemeral_task": {
        const p = (params ?? {}) as {
          kernel?: string;
          model?: string;
          prompt?: string;
          cwd?: string;
          timeoutMs?: number;
          permissionPolicy?: string;
          runId?: string;
          stepId?: string;
          dispatchId?: string;
          workspace?: string;
        };
        this.handlers.onServerRequest({
          kind: "host.run_ephemeral_task",
          requestId: id as number | string,
          params: p,
        });
        return;
      }
      case "host/resource/invoke":
      case "host/resource/discover": {
        // 工作流 use 步骤的反向 RPC。注意 method 前缀是 host/ 而非 resource/ ——
        // 内核 → 宿主的请求统一走 host/ 命名空间（与 host/run_ephemeral_task 同族）。
        const p = (params ?? {}) as {
          resource?: string;
          operation?: string;
          args?: Record<string, unknown>;
          prompt?: string;
          timeoutMs?: number;
          selector?: unknown;
        };
        this.handlers.onServerRequest({
          kind: "host.resource",
          requestId: id as number | string,
          params: {
            op: method === "host/resource/discover" ? "discover" : "invoke",
            ...p,
          },
        });
        return;
      }
      case "host/knowledge/retrieve": {
        const p = (params ?? {}) as {
          query?: string;
          scope?: string | string[];
          collabScope?: Record<string, unknown>;
          tags?: string[];
          limit?: number;
          cwd?: string;
          runId?: string;
          stepId?: string;
        };
        this.handlers.onServerRequest({
          kind: "host.knowledge",
          requestId: id as number | string,
          params: p,
        });
        return;
      }
      case "host/awf/task": {
        const p = (params ?? {}) as {
          runId?: string;
          stepId?: string;
          dispatchId?: string;
          externalRef?: string;
          prompt?: string;
          kind?: string;
          capability?: string;
          labels?: Record<string, string>;
          deadline_sec?: number;
          permission_policy?: string;
        };
        this.handlers.onServerRequest({
          kind: "host.awf.task",
          requestId: id as number | string,
          params: p,
        });
        return;
      }
      case "host/awf/cancel": {
        const p = (params ?? {}) as { externalRef?: string };
        this.handlers.onServerRequest({
          kind: "host.awf.cancel",
          requestId: id as number | string,
          params: p,
        });
        return;
      }
      case "agent/event": {
        // 工作流内核扩展：params 即 AgentEvent（须含 type 字段）
        if (params && typeof params === "object" && !Array.isArray(params)) {
          const ev = params as AgentEvent;
          if (typeof (ev as { type?: unknown }).type === "string") {
            this.handlers.onAgentEvent?.(ev);
          }
        }
        return;
      }
      default:
        if (id !== undefined && id !== null) {
          this.handlers.onServerRequest({ kind: "unknown", requestId: id as number | string, method, params });
        }
    }
  }
}
