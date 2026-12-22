import type {
  AgentEvent,
  AgentEventListener,
  ContentBlock,
  KernelAdapter,
  KernelId,
  SessionStartOptions,
} from "../../../shared/protocol";
import { generateId } from "../acp/acp-mapping";
import { OnceProcess } from "../once-process";

/**
 * Gemini CLI / Qwen Code 共用适配器（`gemini -p` / `qwen -p`，一次性进程）。
 * 这两个 CLI 当前没有多轮机器协议：每个 prompt 独立执行、输出一次性返回
 * （无工具卡/权限流；上下文由模型侧 none —— 多轮语义见 docs 已知限制）。
 * 输出解析：优先 JSON（--output-format json 的 {"response": ...}），失败回退纯文本。
 */
export class GeminiCliKernelAdapter implements KernelAdapter {
  readonly kernel: KernelId;
  readonly sessionId: string;

  private opts!: SessionStartOptions;
  private listeners = new Set<AgentEventListener>();
  private log: string[] = [];
  private once: OnceProcess | null = null;
  private disposed = false;

  constructor(kernel: KernelId) {
    if (kernel !== "gemini" && kernel !== "qwen") throw new Error(`非 Gemini CLI 内核: ${kernel}`);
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

  processPid(): number | undefined {
    return this.once?.pid;
  }

  async start(opts: SessionStartOptions): Promise<void> {
    this.opts = opts;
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
      reason: `${this.kernel} 内核不支持 effort 档位`,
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

    const args = [...(this.opts.args ?? []), "--output-format", "json"];
    if (this.opts.model) args.push("--model", this.opts.model);
    args.push("--prompt", text);

    try {
      this.once = new OnceProcess();
      const result = await this.once.run({
        kernel: this.kernel,
        program: this.opts.program ?? (this.kernel === "gemini" ? "gemini" : "qwen"),
        args,
        cwd: this.opts.cwd,
        env: this.opts.env,
        timeoutMs: 600_000,
      });
      this.once = null;

      if (result.code !== null && result.code !== 0) {
        this.emit({
          type: "notify",
          level: "error",
          message: `${this.kernel} 退出 (code=${result.code})：${stripAnsi(result.stderr).slice(-300)}`,
        });
        this.emit({ type: "turn.completed", stopReason: "error" });
        return;
      }

      const reply = parseGeminiOutput(result.stdout);
      this.pushLog(result.stdout.slice(-2000));
      if (reply) {
        this.emit({ type: "assistant.chunk", text: reply });
        this.emit({ type: "assistant.done", text: reply });
      }
      this.emit({ type: "turn.completed", stopReason: "end_turn" });
    } catch (err) {
      // 回合必须收尾（spawn 失败等），否则渲染端 busy 永久卡死
      this.once = null;
      this.emit({ type: "notify", level: "error", message: `${this.kernel} 回合失败: ${String(err)}` });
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

/** --output-format json 输出 {"response": "..."}；非 JSON 时剥 ANSI 回退纯文本。 */
export function parseGeminiOutput(stdout: string): string {
  const trimmed = stdout.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed) as { response?: unknown };
    if (typeof parsed.response === "string") return parsed.response;
  } catch {
    // 混合输出（提示语 + JSON）：取最后一个 JSON 对象尝试
    const last = trimmed.lastIndexOf("{");
    if (last >= 0) {
      try {
        const parsed = JSON.parse(trimmed.slice(last)) as { response?: unknown };
        if (typeof parsed.response === "string") return parsed.response;
      } catch {
        // 回退纯文本
      }
    }
  }
  return stripAnsi(trimmed);
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex -- ANSI 转义序列本身即控制字符
  return s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
}
