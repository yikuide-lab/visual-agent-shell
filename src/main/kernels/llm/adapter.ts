/**
 * Host LLM 内核：不 spawn CLI，直接按「模型与套餐」provider/model 对话。
 * 无工具 / 权限 / MCP；适合纯问答与未装 agent 内核时的轻量路径。
 */
import type {
  AgentEvent,
  AgentEventListener,
  ContentBlock,
  KernelAdapter,
  KernelId,
  ModelInfo,
  SessionStartOptions,
} from "../../../shared/protocol";
import type { KernelCaps } from "../../../shared/shell";
import { generateId } from "../acp/acp-mapping";
import {
  completeWorkflowLlm,
  parseWorkflowLlmRoutes,
  pickWorkflowLlmRoute,
  type WorkflowLlmRoute,
} from "../../workflow-llm";
import { completeLlmWithInfoTools, type LlmInfoToolFlags, type LlmInfoToolName } from "./info-tool-loop";

type ChatMessage = { role: "user" | "assistant" | "system"; content: string };

export interface LlmInfoToolBinding extends LlmInfoToolFlags {
  call: (name: LlmInfoToolName, args: Record<string, unknown>) => Promise<unknown>;
}

let infoToolBinding: (() => LlmInfoToolBinding) | null = null;

/** 主进程启动时注册。未注册时直连模型保持纯对话。 */
export function setLlmInfoToolBinding(next: (() => LlmInfoToolBinding) | null): void {
  infoToolBinding = next;
}

function currentInfoTools(): LlmInfoToolBinding | null {
  if (!infoToolBinding) return null;
  try {
    const bound = infoToolBinding();
    if (!bound.search && !bound.fetch) return null;
    return bound;
  } catch {
    return null;
  }
}

export class LlmKernelAdapter implements KernelAdapter {
  readonly kernel: KernelId = "llm";
  readonly sessionId: string;

  private listeners = new Set<AgentEventListener>();
  private log: string[] = [];
  private disposed = false;
  private opts!: SessionStartOptions;
  private routes: Record<string, WorkflowLlmRoute> = {};
  private route: WorkflowLlmRoute | undefined;
  private modelId = "";
  private history: ChatMessage[] = [];
  private abort: AbortController | null = null;
  private busy = false;

  constructor() {
    this.sessionId = generateId();
  }

  capabilities(): KernelCaps {
    const tools = currentInfoTools();
    return {
      steer: false,
      rewind: true,
      nativeTools: Boolean(tools?.search || tools?.fetch),
      timelineFetch: true,
      phaseAware: false,
    };
  }

  onEvent(listener: AgentEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  rawLog(): string[] {
    return [...this.log];
  }

  async start(opts: SessionStartOptions): Promise<void> {
    if (this.disposed) throw new Error("llm 适配器已释放");
    this.opts = opts;
    this.routes = parseWorkflowLlmRoutes(opts.env?.VAS_LLM_ROUTES ?? opts.env?.WORKFLOW_LLM_ROUTES);
    this.modelId = opts.model ?? "";
    this.route = pickWorkflowLlmRoute(this.routes, { model: this.modelId }) ?? this.routes.__default__;
    if (this.route && !this.modelId) this.modelId = this.route.route;

    this.emit({
      type: "session.started",
      sessionId: this.sessionId,
      kernel: this.kernel,
      cwd: opts.cwd,
    });

    const models = this.catalogModels();
    this.emit({
      type: "session.config",
      currentModel: this.modelId || undefined,
      models: models.length > 0 ? models : undefined,
      kernelCaps: this.capabilities(),
    });

    if (!this.route) {
      this.emit({
        type: "notify",
        level: "warning",
        code: "no_route",
        message:
          "直连模型：未找到可用套餐路由。请在设置「模型与套餐」启用 provider 并填写 API Key / Base URL。",
      });
    } else {
      this.pushLog(`route=${this.route.route} kind=${this.route.kind}`);
    }
  }

  async prompt(blocks: ContentBlock[]): Promise<void> {
    if (this.disposed) return;
    const text = blocks
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (!text) return;

    if (!this.route) {
      this.emit({ type: "user.message", text });
      this.emit({ type: "turn.started" });
      this.emit({
        type: "notify",
        level: "error",
        code: "no_route",
        message: "无可用 LLM 路由：请配置「模型与套餐」后重试，或切换到其它内核。",
      });
      this.emit({ type: "turn.completed", stopReason: "error" });
      return;
    }

    if (this.busy) {
      this.emit({ type: "notify", level: "warning", message: "直连模型回合进行中，请稍候或取消" });
      return;
    }

    this.busy = true;
    this.abort = new AbortController();
    this.history.push({ role: "user", content: text });
    this.emit({ type: "user.message", text });
    this.emit({ type: "turn.started" });
    this.emit({ type: "status", busy: true });

    try {
      const tools = currentInfoTools();
      let streamed = false;
      const result = tools
        ? await completeLlmWithInfoTools({
            route: this.route,
            messages: this.history,
            signal: this.abort.signal,
            sessionId: this.sessionId,
            tools,
            callTool: (name, args) => tools.call(name, args),
            onTool: (event) => {
              const now = Date.now();
              if (event.phase === "start") {
                this.emit({
                  type: "tool.started",
                  tool: {
                    id: event.id,
                    title: event.name,
                    kind: event.name === "web.fetch" ? "fetch" : "search",
                    status: "in_progress",
                    rawInput: event.args,
                    startedAt: now,
                    updatedAt: now,
                  },
                });
                return;
              }
              this.emit({
                type: "tool.updated",
                toolCallId: event.id,
                patch: {
                  status: event.phase === "done" ? "completed" : "failed",
                  rawOutput: event.output,
                  updatedAt: now,
                },
              });
            },
          })
        : await completeWorkflowLlm(this.route, text, {
            messages: this.history,
            signal: this.abort.signal,
            sessionId: this.sessionId,
            activeIntentId: this.opts.env?.VAS_ACTIVE_INTENT_ID,
            // 本机慢速模型：默认 4k + SSE，避免干等整包；chunk 为增量（渲染端追加）
            maxTokens: 4096,
            onChunk: (delta) => {
              streamed = true;
              this.emit({ type: "assistant.chunk", text: delta });
            },
          });
      if (!result.ok) {
        // 回滚本轮 user，避免失败轮污染上下文
        this.history.pop();
        this.emit({ type: "notify", level: "error", message: `LLM 调用失败: ${result.error}` });
        this.emit({ type: "turn.completed", stopReason: "error" });
        return;
      }
      this.history.push({ role: "assistant", content: result.text });
      // 流式已逐段发过 chunk；非流式（工具环）补一次整包 chunk
      if (!streamed) this.emit({ type: "assistant.chunk", text: result.text });
      this.emit({ type: "assistant.done", text: result.text });
      this.emit({ type: "turn.completed", stopReason: "end_turn" });
    } catch (err) {
      this.history.pop();
      const msg = String((err as Error)?.message ?? err);
      const cancelled = /abort/i.test(msg);
      this.emit({
        type: "notify",
        level: cancelled ? "info" : "error",
        message: cancelled ? "已取消" : `LLM 异常: ${msg}`,
      });
      this.emit({ type: "turn.completed", stopReason: cancelled ? "cancelled" : "error" });
    } finally {
      this.busy = false;
      this.abort = null;
      this.emit({ type: "status", busy: false });
    }
  }

  async cancel(): Promise<void> {
    this.abort?.abort();
  }

  async setModel(modelId: string): Promise<void> {
    // 显式 `provider/model` 必须直指命中；不存在时报错而非静默回落到 __default__（可能误连其它 provider）。
    const direct = modelId.includes("/")
      ? this.routes[modelId.toLowerCase()] ?? this.routes[modelId]
      : undefined;
    const next = direct ?? (modelId.includes("/") ? undefined : pickWorkflowLlmRoute(this.routes, { model: modelId }));
    if (!next) {
      this.emit({
        type: "notify",
        level: "warning",
        message: `未知模型路由: ${modelId}（格式应为 providerId/modelId）`,
      });
      return;
    }
    this.modelId = next.route;
    this.route = next;
    this.emit({
      type: "session.config",
      currentModel: this.modelId,
      models: this.catalogModels(),
      kernelCaps: this.capabilities(),
    });
    this.pushLog(`setModel → ${this.modelId}`);
  }

  /** 套餐变更后重建路由表与目录；不热换进程（llm 无子进程）。 */
  refreshProviderCatalog(args: { catalogModels: ModelInfo[]; routesJson?: string }): void {
    if (this.disposed) return;
    const routesJson = args.routesJson?.trim();
    if (routesJson) {
      this.routes = parseWorkflowLlmRoutes(routesJson);
      this.opts = {
        ...this.opts,
        catalogModels: args.catalogModels,
        env: { ...(this.opts.env ?? {}), VAS_LLM_ROUTES: routesJson },
      };
    } else {
      this.opts = { ...this.opts, catalogModels: args.catalogModels };
    }
    this.route =
      pickWorkflowLlmRoute(this.routes, { model: this.modelId }) ?? this.routes.__default__;
    this.emit({
      type: "session.config",
      currentModel: this.modelId || undefined,
      models: this.catalogModels(),
      kernelCaps: this.capabilities(),
    });
    this.pushLog(`refreshProviderCatalog models=${args.catalogModels.length}`);
  }

  async setEffort(level: string): Promise<void> {
    this.emit({
      type: "effort.downgraded",
      from: level,
      to: "unsupported",
      reason: "llm 内核不支持 effort 档位",
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.abort?.abort();
    this.emit({ type: "session.closed" });
    this.listeners.clear();
  }

  private catalogModels(): ModelInfo[] {
    const fromOpts = this.opts?.catalogModels ?? [];
    if (fromOpts.length > 0) return fromOpts;
    const seen = new Set<string>();
    const out: ModelInfo[] = [];
    for (const r of Object.values(this.routes)) {
      if (!r.route || seen.has(r.route)) continue;
      if (r.key === "__default__") continue;
      // 只收直指键（含 /）
      if (!r.route.includes("/")) continue;
      seen.add(r.route);
      out.push({ id: r.route, name: r.route });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  private emit(event: AgentEvent): void {
    for (const l of this.listeners) {
      try {
        l(event);
      } catch {
        /* ignore listener errors */
      }
    }
  }

  private pushLog(line: string): void {
    this.log.push(line);
    if (this.log.length > 200) this.log.shift();
  }
}
