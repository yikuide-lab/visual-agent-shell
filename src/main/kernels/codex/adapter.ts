import type {
  AgentEvent,
  AgentEventListener,
  ContentBlock,
  KernelAdapter,
  KernelId,
  SessionStartOptions,
  StopReason,
  ToolCallState,
} from "../../../shared/protocol";
import { generateId } from "../acp/acp-mapping";
import { OnceProcess } from "../once-process";

/**
 * Codex CLI 内核适配器（`codex exec --json`，一次性进程）：
 * 每个 prompt 独立 exec；thread.started 记录会话 id，后续 prompt 经
 * `codex exec resume <id>` 续上下文。无权限请求（exec 默认非交互）。
 */
export class CodexKernelAdapter implements KernelAdapter {
  readonly kernel: KernelId;
  readonly sessionId: string;

  private opts!: SessionStartOptions;
  private listeners = new Set<AgentEventListener>();
  private log: string[] = [];
  private threadId = "";
  private once: OnceProcess | null = null;
  private disposed = false;
  /** 已 emit 起始卡的 item id（completed 无 started 时容错补发用） */
  private liveTools = new Set<string>();

  constructor(kernel: KernelId = "codex") {
    this.kernel = kernel;
    this.sessionId = generateId();
  }

  onEvent(listener: AgentEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  rawLog(): string[] {
    return [...this.log];
  }

  kernelSessionId(): string | undefined {
    return this.threadId || undefined;
  }

  processPid(): number | undefined {
    return this.once?.pid;
  }

  async start(opts: SessionStartOptions): Promise<void> {
    this.opts = opts;
    // resume：上次会话的 thread id
    this.threadId = opts.resumeKernelSession ?? "";
    this.emit({
      type: "session.started",
      sessionId: this.sessionId,
      kernel: this.kernel,
      cwd: opts.cwd,
    });
    this.emitCatalog(opts);
  }

  async setModel(modelId: string): Promise<void> {
    this.opts = { ...this.opts, model: modelId };
    this.emitCatalog(this.opts);
    this.emit({
      type: "notify",
      level: "info",
      message: "下一条消息将使用新模型（--model）；无需重启会话",
    });
  }

  async setEffort(level: string): Promise<void> {
    this.emit({
      type: "effort.downgraded",
      from: level,
      to: "unsupported",
      reason: "codex 内核不支持 effort 档位",
    });
  }

  private emitCatalog(opts: SessionStartOptions): void {
    const models = opts.catalogModels?.length
      ? opts.catalogModels
      : opts.model
        ? [{ id: opts.model }]
        : [];
    if (models.length === 0 && !opts.model) return;
    this.emit({ type: "session.config", currentModel: opts.model, models });
  }

  /** 套餐目录变更后更新列表并重发 session.config（不热换进程 env/Key）。 */
  refreshProviderCatalog(args: { catalogModels: NonNullable<SessionStartOptions["catalogModels"]> }): void {
    if (this.disposed) return;
    this.opts = { ...this.opts, catalogModels: args.catalogModels };
    const models =
      args.catalogModels.length > 0
        ? args.catalogModels
        : this.opts.model
          ? [{ id: this.opts.model }]
          : [];
    // 始终重发，避免空目录时沿用旧 session.models
    this.emit({ type: "session.config", currentModel: this.opts.model, models });
  }

  async prompt(blocks: ContentBlock[]): Promise<void> {
    if (this.disposed) throw new Error("会话已关闭");
    if (this.once?.running) throw new Error("当前回合尚未结束");
    const text = blocks.map((b) => (b.type === "text" ? b.text : "[非文本块]")).join("\n");
    this.emit({ type: "user.message", text });
    this.emit({ type: "turn.started" });

    const args = [...(this.opts.args ?? []), "exec", "--json", "--skip-git-repo-check"];
    if (this.opts.model) args.push("--model", this.opts.model);
    if (this.threadId) args.push("resume", this.threadId);

    try {
      this.once = new OnceProcess();
      const result = await this.once.run({
        kernel: this.kernel,
        program: this.opts.program ?? "codex",
        args,
        cwd: this.opts.cwd,
        env: this.opts.env,
        stdin: text,
        timeoutMs: 600_000,
      });
      this.once = null;

      let stopReason: StopReason = "end_turn";
      for (const line of result.stdout.split("\n")) {
        if (!line.trim()) continue;
        this.pushLog(line);
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue; // 非 JSON 行（banner 等）
        }
        const mapped = this.mapEvent(msg);
        if (mapped === "failed") stopReason = "error";
      }
      if (result.code !== null && result.code !== 0 && stopReason === "end_turn" && !result.stdout.trim()) {
        throw new Error(`codex exec 失败 (code=${result.code})：${result.stderr.slice(-300)}`);
      }
      this.emit({ type: "turn.completed", stopReason });
    } catch (err) {
      // 回合必须收尾（否则渲染端 busy 永久卡死）；失败原因带 stderr 尾部上屏
      this.once = null;
      this.emit({ type: "notify", level: "error", message: `codex 回合失败: ${String(err)}` });
      this.emit({ type: "turn.completed", stopReason: "error" });
    }
  }

  async cancel(): Promise<void> {
    this.once?.kill();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.once?.kill();
    this.emit({ type: "session.closed" });
  }

  // ---------- 事件映射（codex exec --json JSONL） ----------

  private mapEvent(msg: Record<string, unknown>): "ok" | "failed" {
    const type = msg.type;
    if (type === "thread.started") {
      const id = (msg.thread_id ?? msg.session_id) as string | undefined;
      if (typeof id === "string" && id) this.threadId = id;
      return "ok";
    }
    if (type === "item.completed" || type === "item.started") {
      const item = msg.item as Record<string, unknown> | undefined;
      if (!item) return "ok";
      const itemType = String(item.type ?? "");
      const started = type === "item.started";
      if (itemType === "agent_message" && typeof item.text === "string" && !started) {
        this.emit({ type: "assistant.chunk", text: item.text });
        this.emit({ type: "assistant.done", text: item.text });
      } else if (itemType === "reasoning" && typeof item.text === "string") {
        this.emit({ type: "thought.chunk", text: item.text });
      } else if (itemType === "command_execution" || itemType === "file_change" || itemType === "mcp_tool_call") {
        const id = typeof item.id === "string" ? item.id : `${itemType}-${Date.now()}`;
        const title =
          itemType === "command_execution"
            ? String(item.command ?? "命令执行").slice(0, 120)
            : itemType === "file_change"
              ? `文件变更：${String(item.changes ?? "").slice(0, 80)}`
              : String(item.title ?? "MCP 工具调用");
        if (started) {
          const tool: ToolCallState = {
            id,
            title,
            kind: itemType === "file_change" ? "edit" : "execute",
            status: "in_progress",
            startedAt: Date.now(),
            updatedAt: Date.now(),
          };
          this.liveTools.add(id);
          this.emit({ type: "tool.started", tool });
        } else if (this.liveTools.has(id)) {
          this.emit({
            type: "tool.updated",
            toolCallId: id,
            patch: {
              status: String(item.status ?? "completed") === "failed" ? "failed" : "completed",
              rawOutput: typeof item.output === "string" ? item.output : typeof item.last_executed_command === "string" ? item.last_executed_command : undefined,
              updatedAt: Date.now(),
            },
          });
        } else {
          // 只有 completed 帧（部分实现不发 started）：补发起始卡再收尾
          this.liveTools.add(id);
          this.emit({
            type: "tool.started",
            tool: {
              id,
              title,
              kind: itemType === "file_change" ? "edit" : "execute",
              status: "completed",
              startedAt: Date.now(),
              updatedAt: Date.now(),
            },
          });
        }
      }
      return "ok";
    }
    if (type === "turn.completed") return "ok";
    if (type === "turn.failed" || type === "error") {
      const message = String((msg as { error?: { message?: string } }).error?.message ?? msg.message ?? "codex 回合失败");
      this.emit({ type: "notify", level: "error", message });
      return "failed";
    }
    return "ok";
  }

  private pushLog(line: string): void {
    this.log.push(line);
    if (this.log.length > 500) this.log.shift();
  }

  private emit(event: AgentEvent): void {
    for (const l of [...this.listeners]) {
      try {
        l(event);
      } catch {
        // 单个监听者异常不影响其他
      }
    }
  }
}
