import { PiRpcClient, type PiModel } from "./client";
import { generateId } from "../acp/acp-mapping";
import { noteVerifiedToolWrite } from "../../checkpoints";
import type {
  AgentEvent,
  AgentEventListener,
  ContentBlock,
  KernelAdapter,
  KernelId,
  SessionStartOptions,
  ToolCallState,
} from "../../../shared/protocol";

/** 工具名 → 统一 ToolKind 的启发式映射。 */
function guessToolKind(toolName: string): ToolCallState["kind"] {
  const n = toolName.toLowerCase();
  if (["bash", "execute", "run", "shell"].some((k) => n.includes(k))) return "execute";
  if (["read", "cat", "view", "list"].some((k) => n.includes(k))) return "read";
  if (["edit", "write", "patch", "apply"].some((k) => n.includes(k))) return "edit";
  if (["delete", "remove", "rm"].some((k) => n.includes(k))) return "delete";
  if (["move", "rename", "mv"].some((k) => n.includes(k))) return "move";
  if (["search", "find", "grep", "glob"].some((k) => n.includes(k))) return "search";
  if (["fetch", "web", "http", "curl"].some((k) => n.includes(k))) return "fetch";
  if (["think", "plan", "todo"].some((k) => n.includes(k))) return "think";
  return "other";
}

/**
 * pi 适配器：pi RPC → 统一事件流。
 * 关键映射：
 * - message_update(text_delta/thinking_delta) → assistant.chunk / thought.chunk
 * - tool_execution_start/update/end → tool.started / tool.updated
 * - agent_start / agent_settled → busy 与 turn 边界
 * - extension_ui_request(select/confirm) → permission.requested
 */

/** 回合看门狗：与 ACP client 的 PROMPT_TIMEOUT_MS 对齐，防内核 wedged 导致 UI 永久 busy。 */
const PROMPT_TIMEOUT_MS = 24 * 60 * 60 * 1000;
/** 回合静默看门狗：流式回合若此时间内无任何内核事件则强制结束（防 provider 失效 wedged） */
const TURN_SILENCE_MS = 120_000;
export class PiKernelAdapter implements KernelAdapter {
  readonly kernel: KernelId = "pi";
  readonly sessionId: string;

  private client!: PiRpcClient;
  private opts!: SessionStartOptions;
  private listeners = new Set<AgentEventListener>();
  private log: string[] = [];
  private models: PiModel[] = [];
  private busy = false;
  private currentStopReason: "end_turn" | "cancelled" | "error" = "end_turn";
  /** 流式中的工具调用（toolcall_start → tool_execution_start 之前） */
  private disposed = false;
  /** 内核侧会话 id（get_state 返回），恢复用（pi --session） */
  private piSessionId?: string;

  constructor() {
    this.sessionId = generateId();
  }

  kernelSessionId(): string | undefined {
    return this.piSessionId;
  }

  processPid(): number | undefined {
    return this.client?.pid();
  }

  onEvent(listener: AgentEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  rawLog(): string[] {
    return [...this.log, ...this.clientStderr()];
  }

  async start(opts: SessionStartOptions): Promise<void> {
    this.opts = opts;
    // 启动参数唯一来源是 registry.buildStartArgs（默认参数 + --model + 用户附加参数）
    this.client = new PiRpcClient(this.kernel, opts.args ?? [], opts.cwd, opts.env, {
      onEvent: (e) => this.onPiEvent(e),
      onProcessExit: (info) => this.onExit(info),
    });
    await this.client.start();
    // 启动即退出（如 --model 传了歧义裸 id，pi 打印错误后自行退出）：
    // 抛错让 SessionManager 上屏真实的 stderr 原因，而不是装作会话已建立
    if (this.clientDead()) {
      throw new Error(`pi 进程启动后立即退出${this.stderrTailForError()}`);
    }

    // 首个 JSONL 输出前给一点握手时间；期间轮询退出标志（固定睡眠会漏掉慢启动的死亡进程）
    for (let i = 0; i < 6 && !this.clientDead(); i += 1) await delay(50);
    if (this.clientDead()) {
      throw new Error(`pi 进程启动后立即退出${this.stderrTailForError()}`);
    }
    let currentModel: string | undefined;
    try {
      const state = await this.client.command({ type: "get_state" }, 15_000);
      const data = state.data as { model?: PiModel; sessionId?: string } | undefined;
      if (data?.model) currentModel = `${data.model.provider}/${data.model.id}`;
      if (data?.sessionId) this.piSessionId = data.sessionId;
    } catch (err) {
      this.pushLog(`get_state 失败: ${String(err)}`);
      if (this.clientDead()) {
        throw new Error(`pi 握手失败（进程已退出）${this.stderrTailForError()}`, { cause: err });
      }
    }
    try {
      const modelsRes = await this.client.command({ type: "get_available_models" }, 15_000);
      const data = modelsRes.data as { models?: PiModel[] } | undefined;
      this.models = data?.models ?? [];
    } catch (err) {
      this.pushLog(`get_available_models 失败: ${String(err)}`);
      this.models = [];
      if (this.clientDead()) {
        throw new Error(`pi 握手失败（进程已退出）${this.stderrTailForError()}`, { cause: err });
      }
    }
    this.emit({
      type: "session.config",
      models: this.models.map((m) => ({
        id: `${m.provider}/${m.id}`,
        name: m.name ?? m.id,
        contextWindow: m.contextWindow,
      })),
      currentModel,
    });
    this.emit({ type: "session.started", sessionId: this.sessionId, kernel: "pi", cwd: opts.cwd });
  }

  /** 子进程是否已死（退出回调可能晚于当前检查点，直接问客户端） */
  private clientDead(): boolean {
    try {
      return !this.client || this.client.exited();
    } catch {
      return true;
    }
  }

  /** stderr 尾部（错误上屏用；空则空串） */
  private stderrTailForError(): string {
    try {
      const tail = this.clientStderr().join("").slice(-300).trim();
      return tail ? `：${tail}` : "";
    } catch {
      return "";
    }
  }

  async prompt(blocks: ContentBlock[]): Promise<void> {
    if (this.busy) throw new Error("当前回合尚未结束");
    // 死进程守卫：进程已退出时不再假装进入回合（否则 UI 永远等不到回应）
    if (this.clientDead()) {
      const text = blocks
        .map((b) => (b.type === "text" ? b.text : "[图片]"))
        .join("\n")
        .trim();
      this.emit({ type: "user.message", text });
      this.emit({
        type: "notify",
        level: "error",
        message: `pi 进程已退出，无法发送${this.stderrTailForError()}（请重开会话或切换内核）`,
      });
      return;
    }
    const text = blocks
      .map((b) => (b.type === "text" ? b.text : "[图片]"))
      .join("\n")
      .trim();
    const images = blocks
      .filter((b): b is Extract<ContentBlock, { type: "image" }> => b.type === "image")
      .map((b) => ({ type: "image", data: b.data, mimeType: b.mimeType }));

    this.emit({ type: "status", busy: true });
    this.emit({ type: "turn.started" });
    this.emit({ type: "user.message", text });
    this.currentStopReason = "end_turn";
    this.turnSawText = false;
    this.turnErrorDetail = null;
    this.busy = true;
    // 在发送命令前先注册 settled 等待，避免 ack 与 agent_settled
    // 在同一数据块中到达导致的竞态（评审发现）
    const settledPromise = this.waitSettled();

    const cmd: Record<string, unknown> = { type: "prompt", message: text };
    if (images.length > 0) cmd.images = images;

    try {
      await this.client.command(cmd, 15_000); // 接受/拒绝 prompt 的响应
    } catch (err) {
      this.busy = false;
      this.settled?.();
      this.settled = null;
      this.emit({ type: "status", busy: false });
      this.emit({ type: "notify", level: "error", message: `pi 拒绝了 prompt：${friendlyPiError(err)}` });
      this.emit({ type: "turn.completed", stopReason: "error" });
      return;
    }
    // 后续事件流经 onPiEvent；agent_settled 时结束 turn
    await settledPromise;
    this.busy = false;
    this.emit({ type: "status", busy: false });
    // 回合以 error 收尾且全程无助手输出：必须给出可见报错（实测 pi 在 provider
    // 认证失效时会 turn_end(error) 静默结束——无 chunk、无错误事件，UI 表现为无响应）
    const reason = this.stopReasonNow();
    if (reason === "error" && !this.turnSawText) {
      this.emit({
        type: "notify",
        level: "error",
        message: this.turnErrorDetail
          ? `回合以错误结束（无助手输出）：${this.turnErrorDetail}`
          : "回合以错误结束（无助手输出）——模型/认证可能失效，可在输入框切换模型后重试",
      });
    }
    this.emit({ type: "turn.completed", stopReason: reason });
  }

  /** 经方法读取打断 TS 对回调赋值的控制流收窄（stopReason 由 onPiEvent 回调改写） */
  private stopReasonNow(): "end_turn" | "cancelled" | "error" {
    return this.currentStopReason;
  }

  private settled: (() => void) | null = null;
  /** 本回合是否出现过助手文本（用于「error 收尾且零输出」的静默检测） */
  private turnSawText = false;
  /** turn_end(error) 携带的错误细节（上屏用） */
  private turnErrorDetail: string | null = null;
  /** 静默看门狗重置器：回合中每个内核事件都会调用（实测 pi 在失效 provider 上
   *  会 accept 回合后永久静默——无助手事件、无错误、无 settled，24h 总看门狗
   *  形同虚设，UI 表现为「发送后无响应」） */
  private nudge: (() => void) | null = null;

  private waitSettled(timeoutMs: number = PROMPT_TIMEOUT_MS): Promise<void> {
    return new Promise((resolve) => {
      const arm = (): void => {
        clearTimeout(silence);
        silence = setTimeout(() => {
          this.pushLog(`回合静默超时 (${TURN_SILENCE_MS}ms 无内核事件)，强制结束`);
          this.currentStopReason = "error";
          this.emit({
            type: "notify",
            level: "error",
            message: `回合 ${Math.round(TURN_SILENCE_MS / 1000)} 秒内无内核事件（模型/认证可能失效），已强制结束；可在输入框切换模型后重试`,
          });
          finish();
        }, TURN_SILENCE_MS);
      };
      const timer = setTimeout(() => {
        // 总看门狗：内核长时间无 agent_settled，强制结束回合避免 UI 永久挂起
        this.pushLog(`回合超时 (${timeoutMs}ms)，强制结束`);
        this.currentStopReason = "error";
        this.emit({
          type: "notify",
          level: "error",
          message: "回合超时（内核长时间无响应），已强制结束",
        });
        finish();
      }, timeoutMs);
      let silence = setTimeout(() => {}, 0);
      const finish = (): void => {
        clearTimeout(timer);
        clearTimeout(silence);
        this.settled = null;
        this.nudge = null;
        resolve();
      };
      this.settled = finish;
      this.nudge = arm;
      arm();
    });
  }

  async cancel(): Promise<void> {
    this.currentStopReason = "cancelled";
    this.client.writeRaw({ type: "abort" });
  }

  async setModel(modelId: string): Promise<void> {
    // 统一 id 形如 "provider/model"；兼容裸 model id（在已知模型中查 provider）
    const slash = modelId.indexOf("/");
    const provider = slash > 0 ? modelId.slice(0, slash) : this.models.find((m) => m.id === modelId)?.provider;
    const rawId = slash > 0 ? modelId.slice(slash + 1) : modelId;
    if (!provider) throw new Error(`无法解析模型: ${modelId}`);
    try {
      await this.client.command({ type: "set_model", provider, modelId: rawId }, 15_000);
    } catch (err) {
      // 真实形态：set_model 对未配置 provider 返回 "Model not found: zai/glm-5.3-flash"
      throw new Error(`切换到 ${modelId} 失败：${friendlyPiError(err)}`, { cause: err });
    }
    this.emit({ type: "session.config", currentModel: modelId });
  }

  async setEffort(level: string): Promise<void> {
    this.emit({
      type: "effort.downgraded",
      from: level,
      to: "unsupported",
      reason: "pi 内核不支持 effort 档位",
    });
  }

  async respondPermission(requestId: string, optionId: string | null): Promise<void> {
    // requestId 约定："pi:<extension_ui_request.id>"
    const raw = requestId.startsWith("pi:") ? requestId.slice(3) : requestId;
    const cancelled = optionId === null;
    // select/input/editor 用 value；confirm 用 confirmed；无法细分时两种都带
    const response: Record<string, unknown> = { type: "extension_ui_response", id: raw };
    if (cancelled) response.cancelled = true;
    else {
      response.value = optionId;
      response.confirmed = optionId === "allow" || optionId === "yes";
    }
    this.client.writeRaw(response);
    this.emit({ type: "permission.resolved", id: requestId, optionId });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.settled?.();
    this.settled = null;
    await this.client?.dispose();
    this.emit({ type: "session.closed" });
    this.listeners.clear();
  }

  // ---------- pi 事件 → 统一事件 ----------

  private onPiEvent(e: Record<string, unknown>): void {
    // 静默看门狗：任何内核事件都证明回合仍在推进
    this.nudge?.();
    const type = e.type as string;
    switch (type) {
      case "agent_start":
        if (!this.busy) {
          this.busy = true;
          this.emit({ type: "status", busy: true });
        }
        return;
      case "agent_settled":
        this.settled?.();
        this.settled = null;
        return;
      case "message_update": {
        const delta = e.assistantMessageEvent as
          | { type?: string; delta?: string; content?: string }
          | undefined;
        if (!delta) return;
        if (delta.type === "text_delta" && delta.delta) {
          this.turnSawText = true;
          this.emit({ type: "assistant.chunk", text: delta.delta });
        } else if (delta.type === "thinking_delta" && delta.delta) {
          this.emit({ type: "thought.chunk", text: delta.delta });
        }
        return;
      }
      case "message_end": {
        const message = e.message as { role?: string; content?: unknown } | undefined;
        if (message?.role === "assistant") {
          const text = extractAssistantText(message.content);
          if (text) this.emit({ type: "assistant.done", text });
        }
        return;
      }
      case "tool_execution_start": {
        const now = Date.now();
        const toolName = String(e.toolName ?? "tool");
        const kind = guessToolKind(toolName);
        const argPath = (e.args as { path?: unknown } | undefined)?.path;
        const hasPath = typeof argPath === "string" && argPath.length > 0;
        const toolId = String(e.toolCallId ?? generateId());
        // pi 不经壳写通道，壳只能从工具事件得知「某文件将被
        // 改写」。登记为 touched（回滚时诚实报「无法恢复」）而不是冒险快照 ——
        // 事件与落盘之间没有跨进程屏障，晚一步拷到的就是**改写后**的新内容，
        // 那样回滚会「看起来成功」却没真退回，比明说恢复不了危险得多。
        if (hasPath && (kind === "edit" || kind === "delete" || kind === "move")) {
          noteVerifiedToolWrite(this.sessionId, this.opts.cwd, argPath, {
            id: toolId,
            name: toolName,
            kind,
          });
        }
        const tool: ToolCallState = {
          id: toolId,
          title: toolName,
          kind,
          status: "in_progress",
          rawInput: e.args,
          // 顺带把路径结构化，供 UI 显示「正在改哪个文件」
          ...(hasPath ? { locations: [{ path: argPath }] } : {}),
          startedAt: now,
          updatedAt: now,
        };
        this.emit({ type: "tool.started", tool });
        return;
      }
      case "tool_execution_update": {
        const id = String(e.toolCallId ?? "");
        const partial = e.partialResult as { content?: unknown } | undefined;
        const text = textContentOf(partial?.content);
        const patch: Partial<ToolCallState> = { updatedAt: Date.now() };
        if (text) patch.rawOutput = text;
        this.emit({ type: "tool.updated", toolCallId: id, patch });
        return;
      }
      case "tool_execution_end": {
        const id = String(e.toolCallId ?? "");
        const result = e.result as { content?: unknown } | undefined;
        const patch: Partial<ToolCallState> = {
          status: e.isError === true ? "failed" : "completed",
          updatedAt: Date.now(),
        };
        const text = textContentOf(result?.content);
        if (text) patch.rawOutput = text;
        this.emit({ type: "tool.updated", toolCallId: id, patch });
        return;
      }
      case "turn_end": {
        const message = e.message as {
          stopReason?: string;
          error?: unknown;
          text?: unknown;
          provider?: string;
          model?: string;
          content?: unknown[];
          usage?: { totalTokens?: number };
        } | undefined;
        const sr = message?.stopReason;
        if (sr === "aborted") this.currentStopReason = "cancelled";
        else if (sr === "error") {
          this.currentStopReason = "error";
          this.turnErrorDetail = describeTurnError(message);
        } else if (sr === "stop" || sr === "toolUse") this.currentStopReason = "end_turn";
        return;
      }
      case "extension_ui_request": {
        const method = String(e.method ?? "");
        const reqId = `pi:${String(e.id ?? generateId())}`;
        if (method === "select" || method === "confirm") {
          const options =
            method === "select"
              ? ((e.options as string[]) ?? []).map((o, i) => ({
                  optionId: o,
                  name: o,
                  kind: (i === 0 ? "allow_once" : "reject_once") as "allow_once" | "reject_once",
                }))
              : [
                  { optionId: "allow", name: "允许", kind: "allow_once" as const },
                  { optionId: "reject", name: "拒绝", kind: "reject_once" as const },
                ];
          this.emit({
            type: "permission.requested",
            request: {
              id: reqId,
              sessionId: this.sessionId,
              title: String(e.title ?? "pi 请求确认"),
              options,
              raw: e,
            },
          });
        } else if (method === "notify") {
          this.emit({
            type: "notify",
            level: (e.notifyType as "info" | "warning" | "error") ?? "info",
            message: String(e.message ?? ""),
          });
        } else {
          // input/editor 等暂不支持，取消以免内核挂起
          this.client.writeRaw({ type: "extension_ui_response", id: String(e.id ?? ""), cancelled: true });
        }
        return;
      }
      case "compaction_start":
        this.emit({ type: "notify", level: "info", message: "上下文压缩中…" });
        return;
      case "auto_retry_start":
        this.emit({
          type: "notify",
          level: "warning",
          message: `瞬时错误自动重试 (${String(e.attempt ?? "?")}/${String(e.maxAttempts ?? "?")})`,
        });
        return;
      default:
        return;
    }
  }

  private onExit(info: { code: number | null; signal: string | null }): void {
    if (this.disposed) return;
    this.settled?.();
    this.settled = null;
    this.busy = false;
    // 退出带上 stderr 真因（如模型 id 歧义/未认证），而不是只有一个退出码
    this.emit({ type: "status", busy: false });
    this.emit({
      type: "notify",
      level: "error",
      message: `pi 进程退出 (code=${info.code ?? "?"})${this.stderrTailForError()}`,
    });
    this.emit({ type: "session.closed", reason: `process exit ${info.code ?? info.signal ?? ""}` });
  }

  private clientStderr(): string[] {
    try {
      return this.client?.stderr() ?? [];
    } catch {
      return [];
    }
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
        // 忽略监听者异常
      }
    }
  }
}

function extractAssistantText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      const o = c as { type?: string; text?: string };
      return o?.type === "text" ? (o.text ?? "") : "";
    })
    .join("");
}

function textContentOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      const o = c as { type?: string; text?: string };
      return o?.type === "text" ? (o.text ?? "") : "";
    })
    .join("");
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** turn_end(error) 载荷 → 可读错误细节（纯函数，可直测）。
 * 真实样例：provider zai + model glm-5.3-flash + content:[] + totalTokens:0 ——即认证/额度失败。 */
export function describeTurnError(message: unknown): string {
  if (typeof message !== "object" || message === null) return "";
  const m = message as {
    error?: unknown;
    text?: unknown;
    provider?: string;
    model?: string;
    content?: unknown[];
    usage?: { totalTokens?: number };
  };
  if (typeof m.error === "string" && m.error.trim()) return friendlyPiError(m.error);
  if (typeof m.text === "string" && m.text.trim()) return m.text.trim();
  if (m.provider && m.model) {
    const zero = (Array.isArray(m.content) ? m.content.length === 0 : true) && (m.usage?.totalTokens ?? 0) === 0;
    if (zero) {
      return `${m.provider}/${m.model} 调用失败：零输出零 token（多为认证或额度问题，可换模型或重新登录该 provider）`;
    }
    return `${m.provider}/${m.model} 回合错误（tokens=${m.usage?.totalTokens ?? "?"}）`;
  }
  return friendlyPiError(message);
}

/** Error 载荷 → 文案（string / Error / {message} 形态归一）。 */
function errorText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw instanceof Error) return raw.message;
  if (typeof raw === "object" && raw !== null && typeof (raw as { message?: unknown }).message === "string") {
    return String((raw as { message: string }).message);
  }
  return "";
}

/** pi `--session <id>` 找不到会话时的典型 stderr / Error 文案。 */
export function isMissingPiSessionError(raw: unknown): boolean {
  return /No session found matching/i.test(errorText(raw));
}

/**
 * pi 启动阶段即退出（start() 抛的两种形态）。
 * 恢复场景（带 --session）下可降级为新建重试：第二次不带 --session 的启动若仍失败，
 * 真实原因（坏 model、无可用模型等）会原样上抛——重试只隔离恢复相关的启动失败，
 * 例如会话属于其他项目时 pi 走交互式确认（RPC 下读到 JSON 行答非所问 → 直接退出）。
 */
export function isPiStartupExitError(raw: unknown): boolean {
  return /^pi (进程启动后立即退出|握手失败（进程已退出）)/.test(errorText(raw).trim());
}

/** 内核错误原文 → 友好提示（纯函数，可直测）：识别常见失败形态补指引，
 * 对象载荷取 message 字段，绝不整段裸抛 JSON。 */
export function friendlyPiError(raw: unknown): string {
  let text = "";
  if (typeof raw === "string") text = raw.trim();
  else if (raw instanceof Error) text = raw.message.trim();
  else if (typeof raw === "object" && raw !== null) {
    const o = raw as { message?: unknown; error?: unknown };
    const inner = typeof o.message === "string" ? o.message : typeof o.error === "string" ? o.error : "";
    if (inner) return friendlyPiError(inner);
    return `内核返回未知错误（无细节）${JSON.stringify(raw).slice(0, 120)}`;
  }
  if (!text) return "内核返回未知错误";
  if (isMissingPiSessionError(text)) {
    return `${text}——内核侧会话已不存在或属于其他项目；将放弃恢复并新建（本地对话记录仍可保留）`;
  }
  if (/Model not found/i.test(text)) {
    return `${text}——该 provider 未配置或未认证；请在模型菜单选择「当前」分组内的模型`;
  }
  if (/No API key|not authenticated|unauthorized/i.test(text)) {
    return `${text}——请重新登录该 provider（终端运行 pi 后 /login）或改用已认证分组的模型`;
  }
  if (/quota|额度|429/i.test(text)) {
    return `${text}——疑似额度/限流，稍后重试或换模型`;
  }
  return text;
}
