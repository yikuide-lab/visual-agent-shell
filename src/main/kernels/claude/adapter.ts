import type {
  AgentEvent,
  AgentEventListener,
  ContentBlock,
  KernelAdapter,
  KernelId,
  ModelInfo,
  PermissionRequest,
  SessionStartOptions,
  StopReason,
  ToolCallState,
} from "../../../shared/protocol";
import type { EffortLevel } from "../../../shared/protocol";
import { claudeEffortWire } from "../../../shared/effort-map";
import { generateId } from "../acp/acp-mapping";
import { noteVerifiedToolWrite } from "../../checkpoints";
import { ClaudeStreamClient } from "./client";

/**
 * Claude Code 内核适配器（stream-json 双向）：全功能——多轮同进程、
 * 工具卡（tool_use/tool_result）、权限（control_request permission_request）、
 * 会话 id（system/init session_id，--resume 恢复）。
 */
export class ClaudeKernelAdapter implements KernelAdapter {
  readonly kernel: KernelId;
  readonly sessionId: string;

  private client!: ClaudeStreamClient;
  private opts!: SessionStartOptions;
  private listeners = new Set<AgentEventListener>();
  private log: string[] = [];
  private claudeSessionId = "";
  private model?: string;
  private effort?: EffortLevel;
  private catalogModels: ModelInfo[] = [];
  /** 进行中回合的完成回调（result 帧到达时 resolve） */
  private turnWaiter: { resolve: (reason: StopReason) => void; reject: (e: Error) => void } | null = null;
  /** tool_use id → 已 emit 的工具卡（tool_result 到达时更新） */
  private liveTools = new Map<string, ToolCallState>();
  private disposed = false;

  constructor(kernel: KernelId = "claude") {
    this.kernel = kernel;
    this.sessionId = generateId();
  }

  onEvent(listener: AgentEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  rawLog(): string[] {
    return [...this.log, ...(this.client?.stderr() ?? [])];
  }

  kernelSessionId(): string | undefined {
    return this.claudeSessionId || undefined;
  }

  processPid(): number | undefined {
    return this.client?.pid();
  }

  async start(opts: SessionStartOptions): Promise<void> {
    this.opts = opts;
    this.model = opts.model;
    this.catalogModels = opts.catalogModels ?? [];
    this.client = new ClaudeStreamClient(
      this.kernel,
      opts.args ?? [],
      opts.cwd,
      opts.env,
      {
        onEvent: (msg) => this.handleStreamEvent(msg),
        onControlRequest: (req) => this.onControlRequest(req),
        onProcessExit: (info) => this.onExit(info),
        onRawLine: (line) => this.pushLog(line),
      },
      opts.program ?? "claude",
    );
    await this.client.start();
    // 启动即退出检测（同 pi）：慢速死亡（如 --model 非法/认证失败）不能装作会话已建立
    for (let i = 0; i < 6 && !this.clientDead(); i += 1) await delay(50);
    if (this.clientDead()) {
      throw new Error(`claude 进程启动后立即退出${this.stderrTailForError()}`);
    }
    this.emit({
      type: "session.started",
      sessionId: this.sessionId,
      kernel: this.kernel,
      cwd: opts.cwd,
    });
    // 模型列表在 system/init 帧到达后补发 session.config
    if (this.model || (opts.catalogModels && opts.catalogModels.length > 0)) {
      const models = opts.catalogModels?.length
        ? opts.catalogModels
        : this.model
          ? [{ id: this.model }]
          : [];
      this.emit({ type: "session.config", currentModel: this.model, models });
    }
  }

  /** 子进程是否已死（死进程发送守卫与启动检测共用） */
  private clientDead(): boolean {
    try {
      return !this.client || this.client.exited();
    } catch {
      return true;
    }
  }

  private stderrTailForError(): string {
    try {
      const tail = (this.client?.stderr() ?? []).join("").slice(-300).trim();
      return tail ? `：${tail}` : "";
    } catch {
      return "";
    }
  }

  async prompt(blocks: ContentBlock[]): Promise<void> {
    if (!this.client) throw new Error("会话未启动");
    if (this.turnWaiter) throw new Error("当前回合尚未结束");
    const text = blocks
      .map((b) => (b.type === "text" ? b.text : "[非文本块]"))
      .join("\n");
    // 死进程守卫：不进入回合（否则 UI 永远等不到收尾）
    if (this.clientDead()) {
      this.emit({ type: "user.message", text });
      this.emit({
        type: "notify",
        level: "error",
        message: `claude 进程已退出，无法发送${this.stderrTailForError()}（请重开会话或切换内核）`,
      });
      return;
    }
    this.liveTools.clear();
    this.emit({ type: "user.message", text });
    this.emit({ type: "turn.started" });
    this.client.sendUserMessage(text);
    try {
      const reason = await new Promise<StopReason>((resolve, reject) => {
        this.turnWaiter = { resolve, reject };
      });
      this.emit({ type: "turn.completed", stopReason: reason });
    } catch (err) {
      // 回合失败（含进程中途退出 reject）：必须收尾回合，否则渲染端 busy 永久卡死
      this.turnWaiter = null;
      this.emit({ type: "notify", level: "error", message: `claude 回合失败: ${String(err)}` });
      this.emit({ type: "turn.completed", stopReason: "error" });
    }
  }

  async setModel(modelId: string): Promise<void> {
    this.model = modelId;
    this.emitConfig();
    this.emit({
      type: "notify",
      level: "warning",
      message: "Claude 进程已带旧 --model 启动；切换将在下次重启会话后完全生效",
    });
  }

  async setEffort(level: string): Promise<void> {
    const wire = claudeEffortWire(level as EffortLevel);
    this.effort = level as EffortLevel;
    this.emit({
      type: "notify",
      level: "warning",
      message: `Claude effort 已记录为 ${level}（CLI --effort=${wire}）；完全生效需重启会话`,
    });
  }

  private emitConfig(): void {
    const extra = this.model ? [{ id: this.model }] : [];
    const seen = new Set<string>();
    const models: ModelInfo[] = [];
    for (const m of [...this.catalogModels, ...extra]) {
      if (!m.id || seen.has(m.id)) continue;
      seen.add(m.id);
      models.push(m);
    }
    this.emit({ type: "session.config", currentModel: this.model, models });
  }

  /** 套餐目录变更后更新列表并重发 session.config（不热换进程 env/Key）。 */
  refreshProviderCatalog(args: { catalogModels: ModelInfo[] }): void {
    if (this.disposed) return;
    this.catalogModels = args.catalogModels;
    this.opts = { ...this.opts, catalogModels: args.catalogModels };
    this.emitConfig();
  }

  async cancel(): Promise<void> {
    // stream-json 无标准取消；尽力发 interrupt 控制帧，回合由 result 帧收尾
    this.client?.tryInterrupt();
    this.emit({ type: "notify", level: "info", message: "已向 Claude Code 发送中断请求" });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.turnWaiter?.reject(new Error("会话已关闭"));
    this.turnWaiter = null;
    await this.client?.dispose();
    this.emit({ type: "session.closed" });
  }

  respondPermission(requestId: string, optionId: string | null): Promise<void> {
    // optionId null = 取消 → deny
    const allow = optionId !== null && !/^reject|^deny/i.test(optionId);
    this.client?.respondControl(requestId.replace(/^claude:/, ""), {
      behavior: allow ? "allow" : "deny",
    });
    this.emit({ type: "permission.resolved", id: requestId, optionId });
    return Promise.resolve();
  }

  // ---------- 事件映射 ----------

  private handleStreamEvent(msg: Record<string, unknown>): void {
    const type = msg.type;
    if (type === "system" && msg.subtype === "init") {
      const model = typeof msg.model === "string" ? msg.model : undefined;
      this.claudeSessionId = typeof msg.session_id === "string" ? msg.session_id : this.claudeSessionId;
      if (model && !this.model) this.model = model;
      this.emitConfig();
      return;
    }

    if (type === "assistant") {
      const content = (msg.message as { content?: unknown[] } | undefined)?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          const b = block as { type?: string; text?: string; id?: string; name?: string; input?: unknown };
          if (b?.type === "text" && typeof b.text === "string" && b.text) {
            this.emit({ type: "assistant.chunk", text: b.text });
            this.emit({ type: "assistant.done", text: b.text });
          } else if (b?.type === "tool_use" && typeof b.id === "string") {
            const toolName = typeof b.name === "string" ? b.name : "tool";
            const kind = kindFromName(toolName);
            const input = (b.input ?? {}) as { file_path?: unknown; notebook_path?: unknown };
            const target =
              typeof input.file_path === "string"
                ? input.file_path
                : typeof input.notebook_path === "string"
                  ? input.notebook_path
                  : undefined;
            // 同款登记：claude 不经壳写通道，壳只能从
            // tool_use.input 得知「某文件将被改写」。登记 touched（回滚诚实报
            // 无法恢复）而非冒险快照 —— 事件与落盘无跨进程屏障，晚一步拷到的
            // 是改写后的新内容，回滚会「看起来成功」却没真退回。
            // Bash 的 `command` 不含路径参数，无法登记（已知残留，见文档）。
            if (target && (kind === "edit" || kind === "delete" || kind === "move")) {
              noteVerifiedToolWrite(this.sessionId, this.opts.cwd, target, {
                id: b.id,
                name: toolName,
                kind,
              });
            }
            const tool: ToolCallState = {
              id: b.id,
              title: toolName,
              kind,
              status: "in_progress",
              rawInput: b.input,
              ...(target ? { locations: [{ path: target }] } : {}),
              startedAt: Date.now(),
              updatedAt: Date.now(),
            };
            this.liveTools.set(b.id, tool);
            this.emit({ type: "tool.started", tool });
          }
        }
      }
      return;
    }

    if (type === "user") {
      // tool_result：更新对应工具卡
      const content = (msg.message as { content?: unknown[] } | undefined)?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          const b = block as { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean };
          if (b?.type === "tool_result" && typeof b.tool_use_id === "string") {
            const ok = b.is_error !== true;
            this.emit({
              type: "tool.updated",
              toolCallId: b.tool_use_id,
              patch: {
                status: ok ? "completed" : "failed",
                rawOutput: textOf(b.content),
                updatedAt: Date.now(),
              },
            });
          }
        }
      }
      return;
    }

    if (type === "result") {
      const subtype = typeof msg.subtype === "string" ? msg.subtype : "success";
      const reason: StopReason =
        subtype === "success"
          ? "end_turn"
          : subtype === "error_during_execution" || subtype === "error"
            ? "error"
            : subtype === "max_turns" || subtype === "error_max_turns"
              ? "max_turn_requests"
              : "unknown";
      const waiter = this.turnWaiter;
      this.turnWaiter = null;
      waiter?.resolve(reason);
      return;
    }
  }

  private onControlRequest(req: { requestId: string; request: Record<string, unknown> }): void {
    const r = req.request ?? {};
    if (r.type === "permission_request") {
      const title = typeof r.tool_name === "string" ? r.tool_name : "Claude Code 权限请求";
      const request: PermissionRequest = {
        id: `claude:${req.requestId}`,
        sessionId: this.sessionId,
        title,
        detail: typeof r.input_summary === "string" ? r.input_summary : undefined,
        options: [
          { optionId: "allow", name: "允许", kind: "allow_once" },
          { optionId: "deny", name: "拒绝", kind: "reject_once" },
        ],
        raw: r,
      };
      this.emit({ type: "permission.requested", request });
      return;
    }
    // 未识别的控制请求：如实提示（fail-visible，不静默）
    this.emit({
      type: "notify",
      level: "warning",
      message: `Claude Code 控制请求未支持：${String(r.type ?? "unknown")}（已忽略）`,
    });
    this.client?.respondControl(req.requestId, {});
  }

  private onExit(info: { code: number | null; signal: string | null }): void {
    if (this.disposed) return;
    this.emit({
      type: "notify",
      level: "error",
      message: `${this.kernel} 进程退出 (code=${info.code ?? "?"})${this.stderrTailForError()}`,
    });
    const waiter = this.turnWaiter;
    this.turnWaiter = null;
    waiter?.reject(new Error(`claude 进程退出 (code=${info.code ?? "?"})`));
    this.emit({ type: "session.closed", reason: `process exit ${info.code ?? info.signal ?? ""}` });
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

function kindFromName(name: string): ToolCallState["kind"] {
  const n = name.toLowerCase();
  if (n.includes("read") || n.includes("grep") || n.includes("glob")) return "read";
  if (n.includes("edit") || n.includes("write")) return "edit";
  if (n.includes("bash") || n.includes("execute")) return "execute";
  if (n.includes("search") || n.includes("web")) return "fetch";
  return "other";
}

function textOf(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (typeof c === "string" ? c : ((c as { text?: string })?.text ?? "")))
      .join("");
  }
  return undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
