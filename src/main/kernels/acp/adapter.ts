import {
  AcpClient,
  type AcpConfigOption,
  type AcpContentBlock,
  type AcpServerRequest,
} from "./client";
import { readWithinCwd, writeWithinCwd } from "./fs-guard";
import { noteWrite } from "../../checkpoints";
import { getPermissionMode, setPermissionMode } from "../../permission-mode";
import {
  injectAgyReadonlyLaunchArgs,
  mapAcpModeForPermission,
} from "../../../shared/kernel-permission-map";
import {
  generateId,
  kindFromAcp,
  mapPermissionKind,
  statusFromAcp,
  toStopReason,
} from "./acp-mapping";
import type {
  AgentEvent,
  AgentEventListener,
  ContentBlock,
  EffortLevel,
  KernelAdapter,
  KernelId,
  SessionStartOptions,
  ToolCallState,
} from "../../../shared/protocol";
import { acpThoughtLevelWire, nearestSupportedEffort } from "../../../shared/effort-map";
import type { EphemeralTaskResult } from "../../workflow-ephemeral-task";

/**
 * ACP 通用适配器：把 ACP v1 的会话语义映射到统一事件流。
 * 驱动 kimi acp / opencode acp / dsh --profile acp / 内置 mock。
 */

/** Host 侧 ephemeral task 执行器（由主进程 index 注入；测试可 mock）。 */
export type WorkflowEphemeralTaskHost = (args: {
  kernel: string;
  model?: string;
  prompt: string;
  cwd: string;
  timeoutMs?: number;
  permissionPolicy?: "auto" | "readonly";
  runId?: string;
  stepId?: string;
  dispatchId?: string;
  /** 期 4：`workspace: isolated` 时壳为该步分配独立工作树 */
  workspace?: "isolated";
  /** 步骤级技能目录（宿主过滤后注入内核） */
  skills?: string[];
  /** 工具事件镜像到当前工作流会话时间线 */
  onEvent?: (event: AgentEvent) => void;
}) => Promise<EphemeralTaskResult>;

/**
 * 资源调用宿主（工作流 `use` 步骤）。
 * 授权判定**只发生在**主进程实现内部（`src/main/resource-invoke.ts`）——
 * 适配器不做任何授权判断，只是把反向 RPC 转出去。
 */
export type WorkflowResourceHost = (args: {
  op: "discover" | "invoke";
  resource?: string;
  operation?: string;
  args?: Record<string, unknown>;
  prompt?: string;
  selector?: unknown;
  timeoutMs?: number;
  cwd: string;
}) => Promise<Record<string, unknown>>;

/**
 * 知识库只读检索宿主（工作流 `knowledge` 步骤）。
 * 只调用 store.retrieve；实现方不得写 KB（见 src/main/workflow-knowledge.ts）。
 */
export type WorkflowKnowledgeHost = (args: {
  query: string;
  /** 步骤显式 scope；缺省由 collabScope / Host 设置决定 */
  scope?: string | string[];
  /** 内核解析出的 CollabScope（params / shared / loop） */
  collabScope?: Record<string, unknown>;
  tags?: string[];
  limit?: number;
  cwd?: string;
  runId?: string;
  stepId?: string;
}) => Promise<Record<string, unknown>>;

/** 跨机器执行宿主（工作流 `dispatch: awf-executor`）。 */
export type WorkflowAwfTaskHost = (args: {
  runId?: string;
  stepId?: string;
  dispatchId?: string;
  externalRef?: string;
  prompt: string;
  kind?: string;
  capability?: string;
  labels?: Record<string, string>;
  deadline_sec?: number;
  permission_policy?: string;
}) => Promise<Record<string, unknown>>;

/** 本地中止：按 externalRef 取消正在等待的远端任务（DELETE queued）。 */
export type WorkflowAwfCancelHost = (externalRef: string) => void;

let workflowEphemeralTaskHost: WorkflowEphemeralTaskHost | null = null;
let workflowResourceHost: WorkflowResourceHost | null = null;
let workflowKnowledgeHost: WorkflowKnowledgeHost | null = null;
let workflowAwfTaskHost: WorkflowAwfTaskHost | null = null;
let workflowAwfCancelHost: WorkflowAwfCancelHost | null = null;

/** 主进程启动时注册：workflow-agent 经 host/run_ephemeral_task 回调到此。 */
export function setWorkflowEphemeralTaskHost(host: WorkflowEphemeralTaskHost | null): void {
  workflowEphemeralTaskHost = host;
}

/** 主进程启动时注册：workflow-agent 的 use 步骤经 host/resource/* 回调到此。 */
export function setWorkflowResourceHost(host: WorkflowResourceHost | null): void {
  workflowResourceHost = host;
}

/** 主进程启动时注册：workflow-agent 的 knowledge 步骤经 host/knowledge/retrieve 回调到此。 */
export function setWorkflowKnowledgeHost(host: WorkflowKnowledgeHost | null): void {
  workflowKnowledgeHost = host;
}

/** 主进程启动时注册：workflow-agent 的 awf-executor 步骤经 host/awf/task 回调到此。 */
export function setWorkflowAwfTaskHost(host: WorkflowAwfTaskHost | null): void {
  workflowAwfTaskHost = host;
}

/** 主进程启动时注册：本地中止经 host/awf/cancel 回调到此。 */
export function setWorkflowAwfCancelHost(host: WorkflowAwfCancelHost | null): void {
  workflowAwfCancelHost = host;
}

/** dsh 的模型 value 是 JSON 编码二元组（如 '["zai-coding-cn","glm-5.3"]'）：
 *  归一为 provider/model 供 UI 分组展示；setModel 时经 wire 表还原线上原值。纯函数。 */
export function decodeModelValue(v: string): string {
  if (v.startsWith("[") && v.endsWith("]")) {
    try {
      const arr: unknown = JSON.parse(v);
      if (Array.isArray(arr) && arr.length === 2 && arr.every((x) => typeof x === "string")) {
        return `${arr[0]}/${arr[1]}`;
      }
    } catch {
      // 非 JSON 数组串：按原值处理
    }
  }
  return v;
}

/**
 * Antigravity 旧 models 表会把 thought_level 缀到 model id（如 gemini-4-argon-high）。
 * NeoRead stripAgyLevel 同款：拆成基础 id + 档位，供 configOptions 路径归一。
 */
export function stripAgyModelSuffix(id: string): { base: string; level?: string } {
  for (const suffix of ["-xhigh", "-medium", "-high", "-low", "-max"] as const) {
    if (id.endsWith(suffix)) {
      return { base: id.slice(0, -suffix.length), level: suffix.slice(1) };
    }
  }
  return { base: id };
}

/** 模型表选取：configOptions 有模型项时优先；否则回落旧 models（mock）。 */
export function pickAcpModelTable(res: {
  models?: { currentModelId?: string; availableModels?: { modelId?: string; id?: string; name?: string }[] };
  configOptions?: AcpConfigOption[];
}): { models: { id: string; name?: string }[]; currentModel?: string; fromConfig: boolean } {
  const table = modelTableFromConfigOptions(res.configOptions);
  if (table.models.length > 0) {
    return { models: table.models, currentModel: table.currentModel, fromConfig: true };
  }
  const models = (res.models?.availableModels ?? []).map((m) => {
    const o = m as { modelId?: string; id?: string; name?: string };
    return { id: o.modelId ?? o.id ?? "", name: o.name };
  });
  return {
    models,
    currentModel: res.models?.currentModelId ?? table.currentModel,
    fromConfig: false,
  };
}

/** configOptions → 统一模型表（模型审计：opencode/kimi/dsh 的模型列表来源）。纯函数。 */
export function modelTableFromConfigOptions(
  options: AcpConfigOption[] | undefined,
): { models: { id: string; name?: string }[]; currentModel?: string; configId?: string; wire: Map<string, string> } {
  const out: { id: string; name?: string }[] = [];
  const wire = new Map<string, string>();
  if (!Array.isArray(options)) return { models: out, wire };
  // 模型配置项：优先 category=model，缺省回落 id=model
  const entry = options.find((o) => o?.category === "model") ?? options.find((o) => o?.id === "model");
  if (!entry || entry.type === "boolean") return { models: out, wire };
  const push = (value: unknown, name: unknown): void => {
    if (typeof value !== "string" || !value) return;
    const id = decodeModelValue(value);
    out.push({ id, name: typeof name === "string" && name ? name : id });
    if (id !== value) wire.set(id, value);
  };
  for (const opt of entry.options ?? []) {
    if (!opt || typeof opt !== "object") continue;
    // 分组形态（dsh）：{group, name, options: [...]}；平铺形态：{value, name}
    if (typeof opt.group === "string" && Array.isArray(opt.options)) {
      for (const sub of opt.options) push(sub?.value, sub?.name);
    } else {
      push((opt as { value?: unknown }).value, (opt as { name?: unknown }).name);
    }
  }
  return {
    models: out,
    currentModel: typeof entry.currentValue === "string" && entry.currentValue
      ? decodeModelValue(entry.currentValue)
      : undefined,
    configId: entry.id,
    wire,
  };
}

/**
 * Cursor 的 Auto：ACP 线上值为 `default[]`（显示名 Auto，即内核当前默认）。
 * `cursor-agent --list-models` 写作 `auto`，但 ACP set_config_option / set_model
 * 会以 `Invalid model value: auto` 拒绝，因此必须映射到模型表内的真实 id。纯函数。
 */
export function resolveCursorAutoModelId(
  models: readonly { id: string; name?: string }[],
): string | undefined {
  const byName = models.find((m) => (m.name ?? "").trim().toLowerCase() === "auto");
  if (byName) return byName.id;
  return models.find((m) => m.id === "default[]")?.id;
}

/** 请求的模型是否为 Cursor Auto 的别名 `auto`（大小写不敏感）。 */
export function isCursorAutoAlias(model: string): boolean {
  return model.trim().toLowerCase() === "auto";
}

/**
 * 内核级模型别名解析：仅 cursor 把 `auto` 映射为模型表内的 Auto；
 * 表未就绪或非 cursor 时原样返回。纯函数。
 */
export function resolveModelAlias(
  kernel: string,
  model: string,
  models: readonly { id: string; name?: string }[],
): string {
  if (kernel !== "cursor" || !isCursorAutoAlias(model)) return model;
  return resolveCursorAutoModelId(models) ?? model;
}

/** configOptions → thought_level 配置项（模型审计同源）。纯函数。 */
export function effortTableFromConfigOptions(
  options: AcpConfigOption[] | undefined,
): { configId?: string; available: string[]; current?: string } {
  if (!Array.isArray(options)) return { available: [] };
  const entry =
    options.find((o) => o?.category === "thought_level") ??
    options.find((o) => o?.id === "reasoning_effort" || o?.id === "thought_level");
  if (!entry || entry.type === "boolean") return { available: [] };
  const available: string[] = [];
  for (const opt of entry.options ?? []) {
    if (!opt || typeof opt !== "object") continue;
    if (typeof opt.group === "string" && Array.isArray(opt.options)) {
      for (const sub of opt.options) {
        if (typeof sub?.value === "string" && sub.value) available.push(sub.value);
      }
    } else {
      const v = (opt as { value?: unknown }).value;
      if (typeof v === "string" && v) available.push(v);
    }
  }
  return {
    available,
    current: typeof entry.currentValue === "string" && entry.currentValue ? entry.currentValue : undefined,
    configId: entry.id,
  };
}

export class AcpKernelAdapter implements KernelAdapter {
  readonly kernel: KernelId;
  readonly sessionId: string;

  private client!: AcpClient;
  private acpSessionId = "";
  private opts!: SessionStartOptions;
  private listeners = new Set<AgentEventListener>();
  private log: string[] = [];
  private initAuthMethods: { id: string; name: string; description?: string }[] = [];
  /** 进行中的 session/prompt（一个会话同时只有一个） */
  private inFlightPrompt: { promise: Promise<void>; cancel: () => void } | null = null;
  private disposed = false;
  /** 回合静默看门狗重置器：回合中每个对外事件都会调用（与 pi 同款防 wedged） */
  private nudge: (() => void) | null = null;
  /** 模型配置项（set_config_option 用；来自 session/new 的 configOptions） */
  private modelConfigId?: string;
  /** 归一模型 id → 线上原值（dsh 二元组串）；setModel 时还原 */
  private modelWire = new Map<string, string>();
  /** 当前可用模型表（归一 id），供 setModel 判断目标是否受支持、解析 Auto 别名 */
  private modelList: { id: string; name?: string }[] = [];
  /** thought_level 配置项 id（set_config_option） */
  private effortConfigId?: string;
  private effortAvailable: string[] = [];
  /** permission.requested 的壳层 id → 原始 JSON-RPC id（保真回传类型） */
  private permissionRpcIds = new Map<string, number | string>();
  /**
   * 进行中的工具调用。ACP 的 fs/write 请求不带 toolCallId；只有当该会话
   * **恰好一个**工具在跑时才把它归因到该工具步，并发工具时诚实退回回合级。
   */
  private activeTools = new Map<string, { name: string; kind?: string }>();

  constructor(kernel: KernelId) {
    this.kernel = kernel;
    this.sessionId = generateId();
  }

  onEvent(listener: AgentEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  rawLog(): string[] {
    return [...this.log, ...this.clientStderr()];
  }

  kernelSessionId(): string | undefined {
    return this.acpSessionId || undefined;
  }

  processPid(): number | undefined {
    return this.client?.pid();
  }

  /** 工作流内核可选方法（spec §4.4）：透传 ACP `workflow/start`。 */
  async startWorkflow(args: {
    yaml?: string;
    workflowName?: string;
    params?: Record<string, unknown>;
    resume?: import("../../../shared/workflow-breakpoint-resume").WorkflowResumeSeed;
  }): Promise<{ runId: string }> {
    return this.client.workflowStart(args);
  }

  /** 工作流内核可选方法：透传 ACP `workflow/resolve_gate`。 */
  async resolveGate(args: {
    runId: string;
    gateId: string;
    decision: string;
    token?: string;
  }): Promise<void> {
    await this.client.workflowResolveGate(args);
  }

  /** 工作流内核可选方法：透传 ACP `workflow/abort`。 */
  async abortRun(runId: string): Promise<void> {
    await this.client.workflowAbort(runId);
  }

  /** 工作流能力协商（ACP `workflow/capabilities`）。 */
  async workflowCapabilities(): Promise<{ stepTypes: string[]; features?: string[] }> {
    return this.client.workflowCapabilities();
  }

  async start(opts: SessionStartOptions): Promise<void> {
    let launchArgs = opts.args ?? [];
    const perm =
      opts.permissionMode && opts.permissionMode !== "default"
        ? opts.permissionMode
        : getPermissionMode(this.sessionId);
    if (this.kernel === "agy" && perm === "readonly") {
      const injected = injectAgyReadonlyLaunchArgs(launchArgs);
      launchArgs = injected.args;
      if (injected.strippedSkipPermissions) {
        // 延迟到 listeners 可能尚未挂上：先记 log，握手后再 notify
        this.pushLog(
          "[permission] 只读模式已去掉 --dangerously-skip-permissions，并注入 --settings deny write/command",
        );
      }
    }
    this.opts = { ...opts, args: launchArgs, permissionMode: perm };
    // 与壳层权限表对齐，使 fs.write 闸门从首回合起生效
    if (perm && perm !== "default") setPermissionMode(this.sessionId, perm);
    // 启动参数唯一来源是 registry.buildStartArgs（默认参数 + 用户附加参数）；只读时可再改写
    this.client = this.createClient(launchArgs);

    let init;
    try {
      init = await this.client.start();
    } catch (err) {
      // 降级重试：内核因「不认识的注入参数」退出（版本差异，如 kimi 不支持
      // --skills-dir）时，剥掉壳注入的 skills 参数再试一次，而不是让会话起不来
      const stripped = stripInjectedSkillArgs(this.kernel, launchArgs);
      const msg = err instanceof Error ? err.message : String(err);
      if (
        stripped.length !== launchArgs.length &&
        /输出流已关闭/.test(msg) &&
        /unknown option|unrecognized|invalid option|--skills-dir/i.test(msg)
      ) {
        this.emit({
          type: "notify",
          level: "warning",
          message: `${this.kernel} 不支持注入的 skills 参数（版本差异），已自动跳过 skills 注入重试`,
        });
        try {
          this.client.dispose?.();
        } catch {
          // 旧客户端清理失败忽略
        }
        this.client = this.createClient(stripped);
        init = await this.client.start();
      } else {
        throw err;
      }
    }
    this.initAuthMethods = init.authMethods ?? [];
    const capabilities = init.agentCapabilities ?? {};
    // resume 能力两级（探测实证）：
    // loadSession（opencode/kimi/mock）→ session/load，回放历史并返回配置；
    // sessionCapabilities.resume（dsh）→ session/resume，恢复但不回放历史（转写在壳层归档里，正好）
    const canLoad = !!capabilities.loadSession;
    const canResumeOnly =
      !canLoad &&
      !!(capabilities as { sessionCapabilities?: { resume?: unknown } }).sessionCapabilities?.resume;

    if (opts.resumeKernelSession && (canLoad || canResumeOnly)) {
      try {
        const res = canLoad
          ? await this.client.loadSession(opts.resumeKernelSession)
          : await this.client.resumeSession(opts.resumeKernelSession);
        this.acpSessionId = opts.resumeKernelSession;
        // 恢复路径同样上报配置（否则模型/模式表为空、opts.model/mode 不生效——半残会话）
        this.emitSessionConfig(res, opts);
      } catch (err) {
        this.emit({ type: "notify", level: "warning", message: `恢复会话失败，改用新会话: ${String(err)}` });
        await this.freshSession();
      }
    } else {
      if (opts.resumeKernelSession && !canLoad && !canResumeOnly) {
        this.emit({
          type: "notify",
          level: "warning",
          message: `${this.kernel} 不支持加载历史会话，已创建新会话`,
        });
      }
      await this.freshSession();
    }

    // 启动/握手期死亡检测（同 pi）：不能装作会话已建立（认证失败、参数不兼容等慢速退出）
    for (let i = 0; i < 6 && !this.clientDead(); i += 1) await delay(50);
    if (this.clientDead()) {
      throw new Error(`${this.kernel} 进程启动后退出${this.stderrTailForError()}`);
    }
    this.emit({ type: "session.started", sessionId: this.sessionId, kernel: this.kernel, cwd: opts.cwd });
  }

  /** 子进程是否已死（启动检测共用；ACP 客户端基于 StdioJsonLineClient.exited()） */
  private clientDead(): boolean {
    try {
      const c = this.client as unknown as { exited?: () => boolean } | undefined;
      return !c || c.exited?.() === true;
    } catch {
      return true;
    }
  }

  private stderrTailForError(): string {
    const tail = this.clientStderr().join("").slice(-300).trim();
    return tail ? `：${tail}` : "";
  }

  private createClient(args: string[]): AcpClient {
    return new AcpClient(
      this.kernel,
      args,
      this.opts.cwd,
      this.opts.env,
      {
        onSessionUpdate: (sid, update) => {
          // 静默看门狗：sessionUpdate 到达 = 内核存活（即使载荷为空不产生对外事件）
          this.nudge?.();
          if (sid === this.acpSessionId) this.onUpdate(update);
        },
        onServerRequest: (req) => this.onServerRequest(req),
        onProcessExit: (info) => this.onExit(info),
        onRawLine: (line) => this.pushLog(line),
        onAgentEvent: (event) => this.emit(event),
      },
      undefined,
      this.opts.program,
    );
  }

  private async freshSession(): Promise<void> {
    let res;
    try {
      res = await this.client.newSession();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const code = (err as Error & { code?: number }).code;
      const looksAuth =
        code === -32000 ||
        /sign[\s-]?in|logged[\s-]?in|not authenticated|unauthori[sz]ed|credential|api[\s_-]?key|\b401\b|未登录|login|auth_required/i.test(
          raw,
        );
      // agy 即使已登录也会在 initialize 列出 authMethods；仅当错误像认证问题时才引导登录。
      if (looksAuth && this.initAuthMethods.length > 0) {
        const m = this.initAuthMethods[0];
        const how =
          this.kernel === "agy"
            ? "请先在终端运行 `agy acp --login`"
            : this.kernel === "cursor"
              ? "请先在终端运行 `cursor-agent login`（或 `agent login`）"
              : `请先在终端完成 ${this.kernel} 的登录`;
        throw new Error(
          `${this.kernel} 需要登录认证（${m.name}${m.description ? ": " + m.description : ""}）。${how}。`,
          { cause: err },
        );
      }
      throw new Error(`${this.kernel} 创建会话失败: ${raw}`, { cause: err });
    }
    this.acpSessionId = res.sessionId;
    this.emitSessionConfig(res, this.opts);
  }

  /**
   * 从 session/new / session/load / session/resume 响应解析并上报配置
   * （模型/模式表 + 当前值），再应用启动时显式指定的 model/mode。
   * resume 路径此前不发 session.config——恢复出来的会话模型表为空、
   * opts.model/mode 不生效（半残会话）；现与 newSession 同源处理。
   */
  private emitSessionConfig(
    res: {
      modes?: { currentModeId?: string; availableModes?: { id: string; name?: string }[] };
      models?: { currentModelId?: string; availableModels?: { modelId?: string; id?: string; name?: string }[] };
      configOptions?: AcpConfigOption[];
    },
    opts?: { model?: string; mode?: string },
  ): void {
    const modes = res.modes?.availableModes?.map((m) => ({ id: m.id, name: m.name })) ?? [];
    // 模型表双来源（审计）：旧 models 字段（mock）优先，真内核走 configOptions
    const table = modelTableFromConfigOptions(res.configOptions);
    this.modelConfigId = table.configId;
    this.modelWire = table.wire;
    const effortTable = effortTableFromConfigOptions(res.configOptions);
    this.effortConfigId = effortTable.configId;
    this.effortAvailable = effortTable.available;
    // 有 configOptions 模型项时优先用它（agy/opencode/kimi/dsh）；旧 models 仅作 mock/回落。
    const preferConfig = table.models.length > 0;
    const models = preferConfig
      ? table.models
      : (res.models?.availableModels ?? []).map((m) => {
          const o = m as { modelId?: string; id?: string; name?: string };
          return { id: o.modelId ?? o.id ?? "", name: o.name };
        });
    const currentModel = preferConfig
      ? table.currentModel
      : (res.models?.currentModelId ?? table.currentModel);
    this.emit({
      type: "session.config",
      modes,
      currentMode: res.modes?.currentModeId,
      models,
      currentModel,
    });

    this.modelList = models;
    let pendingEffort = (opts as { effort?: EffortLevel })?.effort;
    if (opts?.model && models.length > 0) {
      // cursor 的 `auto` → 表内 Auto（default[]）；其它内核原样
      const requested = resolveModelAlias(this.kernel, opts.model, models);
      const stripped =
        this.kernel === "agy" ? stripAgyModelSuffix(requested) : { base: requested };
      const desiredModel =
        models.some((m) => m.id === requested) || this.modelWire.has(requested)
          ? requested
          : this.kernel === "agy" &&
              (models.some((m) => m.id === stripped.base) || this.modelWire.has(stripped.base))
            ? stripped.base
            : requested;
      if (
        this.kernel === "agy" &&
        stripped.level &&
        !pendingEffort &&
        desiredModel === stripped.base
      ) {
        // 历史带档位后缀的 model id → 基础 id + thought_level
        const mapped =
          stripped.level === "xhigh" || stripped.level === "max"
            ? ("max" as EffortLevel)
            : (stripped.level as EffortLevel);
        pendingEffort = mapped;
      }
      const isCurrent =
        desiredModel === currentModel ||
        (currentModel &&
          this.modelWire.get(desiredModel) === (this.modelWire.get(currentModel) ?? currentModel));
      if (!isCurrent) {
        const isSupported =
          models.some((m) => m.id === desiredModel) ||
          this.modelWire.has(desiredModel) ||
          Array.from(this.modelWire.values()).includes(desiredModel);
        // cursor 不在表内的模型交给 setModel 回退 Auto（并发 warning），不静默保留当前模型
        if (isSupported || this.kernel === "cursor") {
          // 先捕获再清空：then 回调异步执行，若直接读 pendingEffort 会拿到已被清空的 undefined
          const effortAfterModel = pendingEffort;
          pendingEffort = undefined;
          void this.setModel(desiredModel)
            .then(() => {
              if (effortAfterModel && this.effortConfigId) {
                const effort = effortAfterModel;
                return this.setEffort(effort).catch((err) => {
                  this.emit({
                    type: "notify",
                    level: "warning",
                    message: `设置 effort 失败: ${String(err)}`,
                  });
                });
              }
            })
            .catch((err) =>
              this.emit({ type: "notify", level: "warning", message: `设置模型失败: ${String(err)}` }),
            );
        } else {
          console.warn(
            `[acp] 内核 ${this.kernel} 不支持指定模型 "${opts.model}"，保留当前模型 "${currentModel ?? ""}"`,
          );
        }
      }
    }
    if (opts?.mode && modes.length > 0) {
      void this.setMode(opts.mode).catch((err) =>
        this.emit({ type: "notify", level: "warning", message: `设置模式失败: ${String(err)}` }),
      );
    } else if (modes.length > 0) {
      const perm =
        (opts as SessionStartOptions | undefined)?.permissionMode ??
        getPermissionMode(this.sessionId);
      const mapped = mapAcpModeForPermission(
        this.kernel,
        perm === "auto-accept" || perm === "readonly" ? perm : "default",
        modes.map((m) => m.id),
      );
      if (mapped && mapped !== res.modes?.currentModeId) {
        void this.setMode(mapped).catch((err) =>
          this.emit({ type: "notify", level: "warning", message: `设置模式失败: ${String(err)}` }),
        );
      }
    }
    if (pendingEffort && this.effortConfigId) {
      void this.setEffort(pendingEffort).catch((err) =>
        this.emit({ type: "notify", level: "warning", message: `设置 effort 失败: ${String(err)}` }),
      );
    }
  }

  async prompt(blocks: ContentBlock[]): Promise<void> {
    if (!this.acpSessionId) throw new Error("会话未启动");
    if (this.inFlightPrompt) throw new Error("当前回合尚未结束");

    const acpBlocks: AcpContentBlock[] = blocks.map((b) =>
      b.type === "text"
        ? { type: "text", text: b.text }
        : { type: "image", data: b.data, mimeType: b.mimeType },
    );
    this.emit({
      type: "user.message",
      text: blocks
        .map((b) => (b.type === "text" ? b.text : "[图片]"))
        .join("\n")
        .trim(),
    });
    this.emit({ type: "status", busy: true });
    this.emit({ type: "turn.started" });

    let cancelled = false;
    let silenced = false;
    let silenceTimer: ReturnType<typeof setTimeout> | null = null;
    const armSilence = (): void => {
      if (silenced) return;
      if (silenceTimer) clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        // 静默看门狗：回合中长时间无任何内核事件（provider 失效 wedged 等）——
        // 强制收尾，否则 UI busy 永久挂起（总看门狗 24h 形同虚设）
        silenced = true;
        this.nudge = null;
        this.emit({
          type: "notify",
          level: "error",
          message: `回合 ${Math.round(ACP_TURN_SILENCE_MS / 1000)} 秒内无内核事件（模型/认证可能失效），已强制结束；可切换模型后重试`,
        });
        this.emit({ type: "turn.completed", stopReason: "error" });
        this.emit({ type: "status", busy: false });
        this.inFlightPrompt = null;
        try {
          this.client.cancel(this.acpSessionId);
        } catch {
          // 尽力取消；底层 pending 请求由客户端超时/关闭清理
        }
      }, ACP_TURN_SILENCE_MS);
    };
    this.nudge = armSilence;
    armSilence();
    const settle = this.client
      .prompt(this.acpSessionId, acpBlocks)
      .then(({ stopReason }) => {
        if (silenced) return;
        this.emit({ type: "turn.completed", stopReason: cancelled ? "cancelled" : toStopReason(stopReason) });
      })
      .catch((err) => {
        if (!cancelled && !silenced) {
          this.emit({ type: "notify", level: "error", message: `回合失败: ${String(err)}` });
          this.emit({ type: "turn.completed", stopReason: "error" });
        }
      })
      .finally(() => {
        if (silenceTimer) clearTimeout(silenceTimer);
        this.nudge = null;
        this.inFlightPrompt = null;
        this.emit({ type: "status", busy: false });
      });

    this.inFlightPrompt = {
      promise: settle,
      cancel: () => {
        cancelled = true;
        this.client.cancel(this.acpSessionId);
      },
    };
    await settle;
  }

  async cancel(): Promise<void> {
    if (!this.acpSessionId) return;
    // 标记用户取消并发出 cancel 通知；回合结束由 prompt 的 settle 上报
    this.inFlightPrompt?.cancel();
  }

  async setModel(modelId: string): Promise<void> {
    if (!this.acpSessionId) return;
    const target = resolveModelAlias(this.kernel, modelId, this.modelList);
    const autoId = this.kernel === "cursor" ? resolveCursorAutoModelId(this.modelList) : undefined;
    // cursor：目标不在表内，或设置被内核拒绝 → 回退 Auto（额度/不可用兜底）。
    // 表未就绪、目标即 Auto 时不做回退，错误照常上抛。
    if (autoId && this.modelList.length > 0 && target !== autoId) {
      if (!this.isKnownModel(target)) {
        await this.fallbackToCursorAuto(modelId, undefined, autoId);
        return;
      }
      try {
        await this.applySetModel(target);
      } catch (err) {
        await this.fallbackToCursorAuto(modelId, String((err as Error).message ?? err), autoId);
      }
      return;
    }
    await this.applySetModel(target);
  }

  private isKnownModel(model: string): boolean {
    return (
      this.modelList.some((m) => m.id === model) ||
      this.modelWire.has(model) ||
      Array.from(this.modelWire.values()).includes(model)
    );
  }

  /**
   * reason 为 undefined 表示目标不在模型表内；否则为内核拒绝原因。
   * 两种文案分开登记（{1} 为原样插入，不能带中文原因进英文界面）。
   */
  private async fallbackToCursorAuto(
    requested: string,
    reason: string | undefined,
    autoId: string,
  ): Promise<void> {
    await this.applySetModel(autoId).catch((err: unknown) => {
      throw new Error(
        `cursor 模型「${requested}」不可用（${reason ?? "不在可用列表中"}），且回退 Auto 失败: ${String((err as Error).message ?? err)}`,
        { cause: err },
      );
    });
    this.emit({
      type: "notify",
      level: "warning",
      message:
        reason === undefined
          ? `Cursor 模型「${requested}」不在可用列表中，已回退到 Auto`
          : `Cursor 无法使用模型「${requested}」（${reason}），已回退到 Auto`,
    });
  }

  private async applySetModel(modelId: string): Promise<void> {
    // 归一 id（UI 展示形态）→ 线上原值（dsh 为 JSON 编码二元组串）
    const wire = this.modelWire.get(modelId) ?? modelId;
    // 首选 set_config_option（opencode/kimi/dsh 实测均支持；dsh 唯一支持），
    // 响应带全量 configOptions——以内核回读为准刷新模型表与当前模型
    if (this.modelConfigId) {
      try {
        const res = await this.client.setConfigOption(this.acpSessionId, this.modelConfigId, wire);
        if (res?.configOptions) {
          this.applyConfigOptions(res.configOptions);
          return;
        }
        this.emit({ type: "session.config", currentModel: modelId });
        return;
      } catch (err) {
        const code = (err as Error & { code?: number }).code;
        const notFound = code === -32601 || /method not found/i.test(String((err as Error).message));
        if (!notFound) {
          throw new Error(`${this.kernel} 切换模型失败: ${String((err as Error).message ?? err)}`, {
            cause: err,
          });
        }
        // 方法不存在（旧版内核）→ 回落 set_model
      }
    }
    await this.client.setModel(this.acpSessionId, wire).catch((err: unknown) => {
      throw new Error(`${this.kernel} 不支持切换模型: ${String(err)}`, { cause: err });
    });
    this.emit({ type: "session.config", currentModel: modelId });
  }

  /** configOptions 变化（set 响应 / session/update 广播）→ 重发 session.config。 */
  private applyConfigOptions(options: AcpConfigOption[]): void {
    const table = modelTableFromConfigOptions(options);
    if (table.configId) this.modelConfigId = table.configId;
    if (table.wire.size > 0) this.modelWire = table.wire;
    if (table.models.length > 0) this.modelList = table.models;
    const effortTable = effortTableFromConfigOptions(options);
    if (effortTable.configId) this.effortConfigId = effortTable.configId;
    if (effortTable.available.length > 0) this.effortAvailable = effortTable.available;
    this.emit({ type: "session.config", models: table.models, currentModel: table.currentModel });
  }

  async setEffort(level: string): Promise<void> {
    if (!this.acpSessionId) return;
    const desired = level as EffortLevel;
    const picked = nearestSupportedEffort(desired, this.effortAvailable);
    const wire = this.effortAvailable.length > 0 ? picked.wire : acpThoughtLevelWire(desired);
    if (picked.downgraded) {
      this.emit({
        type: "effort.downgraded",
        from: desired,
        to: picked.level,
        reason: `${this.kernel} 不支持 ${desired}，已协商为 ${picked.level}`,
      });
    }
    if (!this.effortConfigId) {
      this.emit({
        type: "notify",
        level: "warning",
        message: `${this.kernel} 未暴露 thought_level 配置项，effort 无法下发`,
      });
      return;
    }
    const res = await this.client.setConfigOption(this.acpSessionId, this.effortConfigId, wire).catch((err: unknown) => {
      throw new Error(`${this.kernel} 设置 effort 失败: ${String((err as Error).message ?? err)}`, { cause: err });
    });
    if (res?.configOptions) this.applyConfigOptions(res.configOptions);
  }

  async setMode(modeId: string): Promise<void> {
    if (!this.acpSessionId) return;
    await this.client.setMode(this.acpSessionId, modeId);
    this.emit({ type: "session.config", currentMode: modeId });
  }

  /**
   * 壳层权限模式变更（运行时）。Cursor 映射 ask/agent；agy 只读需重启才能注入 --settings。
   */
  async applyShellPermissionMode(mode: "default" | "auto-accept" | "readonly"): Promise<void> {
    if (this.opts) this.opts = { ...this.opts, permissionMode: mode };
    if (this.kernel === "agy" && mode === "readonly") {
      const args = this.opts?.args ?? [];
      const hasSkip = args.includes("--dangerously-skip-permissions");
      const hasDeny = args.some(
        (a, i) =>
          (a === "--settings" && String(args[i + 1] ?? "").includes('"deny"')) ||
          (a.startsWith("--settings=") && a.includes('"deny"')),
      );
      if (hasSkip || !hasDeny) {
        this.emit({
          type: "notify",
          level: "warning",
          message: hasSkip
            ? "Antigravity 附加了 --dangerously-skip-permissions，只读无法生效；请去掉该参数并重启会话"
            : "Antigravity 完整只读写禁需重启会话（启动时会注入 --settings deny write/command）；当前仍会自动拒绝权限弹窗",
        });
      }
      return;
    }
    const mapped = mapAcpModeForPermission(this.kernel, mode);
    if (mapped) await this.setMode(mapped);
  }

  async respondPermission(requestId: string, optionId: string | null): Promise<void> {
    // requestId 约定："acp:<jsonrpcId>"；优先用登记过的原始 id，避免把字符串 "1" 改成数字 1。
    const stored = this.permissionRpcIds.get(requestId);
    this.permissionRpcIds.delete(requestId);
    const raw = stored ?? (requestId.startsWith("acp:") ? requestId.slice(4) : requestId);
    const outcome = optionId === null ? { outcome: "cancelled" } : { outcome: "selected", optionId };
    this.client.respondPermission(raw, outcome);
    this.emit({ type: "permission.resolved", id: requestId, optionId });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.client?.dispose();
    this.activeTools.clear();
    this.permissionRpcIds.clear();
    this.emit({ type: "session.closed" });
    this.listeners.clear();
  }

  // ---------- ACP → 统一事件 ----------

  private onUpdate(update: Record<string, unknown>): void {
    // configOptions 广播（新版 ACP）：无 sessionUpdate 判别键，按形态识别后刷新模型表
    if (Array.isArray(update.configOptions)) {
      this.applyConfigOptions(update.configOptions as AcpConfigOption[]);
      return;
    }
    const kind = update.sessionUpdate as string;
    switch (kind) {
      case "agent_message_chunk": {
        const text = textOf(update.content);
        if (text) this.emit({ type: "assistant.chunk", text });
        return;
      }
      case "agent_thought_chunk": {
        const text = textOf(update.content);
        if (text) this.emit({ type: "thought.chunk", text });
        return;
      }
      case "user_message_chunk":
        return; // 回显，忽略
      case "tool_call": {
        const now = Date.now();
        const tool: ToolCallState = {
          id: String(update.toolCallId ?? generateId()),
          title: String(update.title ?? "tool"),
          kind: kindFromAcp(update.kind as string | undefined),
          status: statusFromAcp(update.status as string | undefined),
          locations: locationsOf(update.locations),
          content: toolContentOf(update.content),
          rawInput: update.rawInput,
          startedAt: now,
          updatedAt: now,
        };
        if (tool.status === "completed" || tool.status === "failed") {
          this.activeTools.delete(tool.id);
        } else {
          this.activeTools.set(tool.id, { name: tool.title, kind: tool.kind });
        }
        this.emit({ type: "tool.started", tool });
        return;
      }
      case "tool_call_update": {
        const id = String(update.toolCallId ?? "");
        const patch: Partial<ToolCallState> = { updatedAt: Date.now() };
        if (update.title !== undefined) patch.title = String(update.title);
        if (update.kind !== undefined) patch.kind = kindFromAcp(update.kind as string);
        if (update.status !== undefined) patch.status = statusFromAcp(update.status as string);
        if (update.locations !== undefined) patch.locations = locationsOf(update.locations);
        if (update.content !== undefined) patch.content = toolContentOf(update.content);
        if (update.rawOutput !== undefined) {
          patch.rawOutput =
            typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput);
        }
        if (patch.status === "completed" || patch.status === "failed") {
          this.activeTools.delete(id);
        } else if (id && !this.activeTools.has(id)) {
          this.activeTools.set(id, {
            name: typeof patch.title === "string" ? patch.title : "tool",
            ...(typeof patch.kind === "string" ? { kind: patch.kind } : {}),
          });
        }
        this.emit({ type: "tool.updated", toolCallId: id, patch });
        return;
      }
      case "plan": {
        const entries = (update.entries as Record<string, unknown>[] | undefined) ?? [];
        this.emit({
          type: "plan.updated",
          entries: entries.map((e) => ({
            content: String(e.content ?? ""),
            priority: (e.priority as "high" | "medium" | "low") ?? "medium",
            status: (e.status as "pending" | "in_progress" | "completed") ?? "pending",
          })),
        });
        return;
      }
      case "current_mode_update":
        this.emit({ type: "session.config", currentMode: String(update.currentModeId ?? "") });
        return;
      case "available_commands_update":
        return; // 暂不展示斜杠命令目录
      case "usage_update": {
        // 上下文用量（kimi/opencode/codex 均发出；字段名 used/size）
        const used = Number(update.used ?? update.tokens ?? 0);
        const window = Number(update.size ?? update.contextWindow ?? 0);
        if (Number.isFinite(used) && used > 0) {
          this.emit({
            type: "context.usage",
            usedTokens: used,
            contextWindow: Number.isFinite(window) && window > 0 ? window : undefined,
          });
        }
        return;
      }
      default:
        return;
    }
  }

  private onServerRequest(req: AcpServerRequest): void {
    // 应答写失败（内核恰好退出）不得抛穿主进程事件循环
    const guard = (fn: () => void): void => {
      try {
        fn();
      } catch (err) {
        this.pushLog(`应答内核请求失败: ${String(err)}`);
      }
    };
    switch (req.kind) {
      case "permission": {
        const p = req.params;
        const shellId = `acp:${req.requestId}`;
        this.permissionRpcIds.set(shellId, req.requestId);
        const toolCall = p.toolCall as
          | { id?: string; toolCallId?: string; title?: string; kind?: string }
          | undefined;
        this.emit({
          type: "permission.requested",
          request: {
            id: shellId,
            sessionId: this.sessionId,
            toolCallId: toolCall?.toolCallId ?? toolCall?.id,
            title: toolCall?.title ?? "请求授权",
            options: p.options.map((o) => ({
              optionId: o.optionId,
              name: o.name,
              kind: mapPermissionKind(o.kind),
            })),
            raw: p.raw,
          },
        });
        return;
      }
      case "fs.read_text_file": {
        const p = req.params;
        try {
          const content = readWithinCwd(p.path, this.opts.cwd, p.line, p.limit);
          guard(() => this.client.respondFsRead(req.requestId, content));
        } catch (err) {
          guard(() => this.client.respondFsRead(req.requestId, "", { code: -32000, message: String(err) }));
        }
        return;
      }
      case "fs.write_text_file": {
        const p = req.params;
        // 只读模式写闸门：壳层拒绝写入，内核按错误优雅回退
        if (getPermissionMode(this.sessionId) === "readonly") {
          guard(() =>
            this.client.respondFsWrite(req.requestId, {
              code: -32000,
              message: `只读模式：拒绝写入 ${String(p.path ?? "")}（会话权限模式已设为只读）`,
            }),
          );
          this.pushLog(`[permission] 只读模式拒绝写入: ${String(p.path ?? "")}`);
          return;
        }
        try {
          // 写前快照（copy-on-write）：回合内首次触碰的文件记录写前状态；fail-open。
          // noteWrite 内部已做过 assertInsideCwd，回传 resolved 复用（去冗余 syscall）。
          // ACP fs/write 请求不带 toolCallId（协议字段仅有 sessionId/path/content）。
          // 仅当恰有一个工具在跑时归因给它；并发时退回回合级，避免张冠李戴。
          const active = this.activeTools.size === 1 ? [...this.activeTools.entries()][0] : undefined;
          const resolved = noteWrite(
            this.sessionId,
            this.opts.cwd,
            p.path,
            active ? { id: active[0], name: active[1].name, kind: active[1].kind } : undefined,
          );
          writeWithinCwd(p.path, this.opts.cwd, p.content, resolved ?? undefined);
          guard(() => this.client.respondFsWrite(req.requestId));
        } catch (err) {
          guard(() => this.client.respondFsWrite(req.requestId, { code: -32000, message: String(err) }));
        }
        return;
      }
      case "host.run_ephemeral_task": {
        const p = req.params;
        void (async () => {
          if (!workflowEphemeralTaskHost) {
            guard(() =>
              this.client.respondEphemeralTask(req.requestId, {
                ok: false,
                error: "host ephemeral task runner not configured",
              }),
            );
            return;
          }
          const kernel = typeof p.kernel === "string" ? p.kernel.trim() : "";
          const prompt = typeof p.prompt === "string" ? p.prompt : "";
          if (!kernel || !prompt.trim()) {
            guard(() =>
              this.client.respondEphemeralTask(req.requestId, {
                ok: false,
                error: "host/run_ephemeral_task requires kernel and prompt",
              }),
            );
            return;
          }
          try {
            const result = await workflowEphemeralTaskHost({
              kernel,
              model: typeof p.model === "string" ? p.model : undefined,
              prompt,
              cwd: typeof p.cwd === "string" && p.cwd.trim() ? p.cwd : this.opts.cwd,
              timeoutMs: typeof p.timeoutMs === "number" ? p.timeoutMs : undefined,
              permissionPolicy:
                p.permissionPolicy === "readonly" ? "readonly" : "auto",
              ...(typeof p.runId === "string" && p.runId ? { runId: p.runId } : {}),
              ...(typeof p.stepId === "string" && p.stepId ? { stepId: p.stepId } : {}),
              ...(typeof p.dispatchId === "string" && p.dispatchId
                ? { dispatchId: p.dispatchId }
                : {}),
              ...(p.workspace === "isolated" ? { workspace: "isolated" as const } : {}),
              ...(Array.isArray(p.skills)
                ? { skills: p.skills.filter((s): s is string => typeof s === "string") }
                : {}),
              // 把 ephemeral 内核的 tool.* 事件镜像到当前工作流会话时间线；
              // assistant 文本不转发（最终输出已由 step result 承载）。
              onEvent: (event) => this.emit(event),
            });
            guard(() => this.client.respondEphemeralTask(req.requestId, result));
          } catch (err) {
            guard(() =>
              this.client.respondEphemeralTask(req.requestId, {
                ok: false,
                error: String((err as Error)?.message ?? err),
              }),
            );
          }
        })();
        return;
      }
      case "host.resource": {
        const p = req.params;
        void (async () => {
          if (!workflowResourceHost) {
            guard(() =>
              this.client.respondUnknown(req.requestId, `host/resource/${p.op ?? "invoke"}`),
            );
            return;
          }
          try {
            const result = await workflowResourceHost({
              op: p.op === "discover" ? "discover" : "invoke",
              resource: p.resource,
              operation: p.operation,
              args: p.args,
              prompt: p.prompt,
              selector: p.selector,
              timeoutMs: p.timeoutMs,
              cwd: this.opts.cwd,
            });
            guard(() => this.client.respondResource(req.requestId, result));
          } catch (err) {
            guard(() =>
              this.client.respondResource(req.requestId, {
                ok: false,
                text: "",
                error: String((err as Error)?.message ?? err),
              }),
            );
          }
        })();
        return;
      }
      case "host.knowledge": {
        const p = req.params;
        void (async () => {
          if (!workflowKnowledgeHost) {
            guard(() =>
              this.client.respondUnknown(req.requestId, "host/knowledge/retrieve"),
            );
            return;
          }
          try {
            const result = await workflowKnowledgeHost({
              query: typeof p.query === "string" ? p.query : "",
              scope: p.scope,
              collabScope: p.collabScope,
              tags: Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === "string") : undefined,
              limit: typeof p.limit === "number" ? p.limit : undefined,
              cwd: typeof p.cwd === "string" && p.cwd.trim() ? p.cwd : this.opts.cwd,
              runId: p.runId,
              stepId: p.stepId,
            });
            guard(() => this.client.respondResource(req.requestId, result));
          } catch (err) {
            guard(() =>
              this.client.respondResource(req.requestId, {
                ok: false,
                text: "",
                error: String((err as Error)?.message ?? err),
              }),
            );
          }
        })();
        return;
      }
      case "host.awf.task": {
        const p = req.params;
        void (async () => {
          if (!workflowAwfTaskHost) {
            guard(() => this.client.respondUnknown(req.requestId, "host/awf/task"));
            return;
          }
          try {
            const result = await workflowAwfTaskHost({
              ...(p.runId ? { runId: p.runId } : {}),
              ...(p.stepId ? { stepId: p.stepId } : {}),
              ...(p.dispatchId ? { dispatchId: p.dispatchId } : {}),
              ...(p.externalRef ? { externalRef: p.externalRef } : {}),
              prompt: typeof p.prompt === "string" ? p.prompt : "",
              ...(p.kind ? { kind: p.kind } : {}),
              ...(p.capability ? { capability: p.capability } : {}),
              ...(p.labels ? { labels: p.labels } : {}),
              ...(typeof p.deadline_sec === "number" ? { deadline_sec: p.deadline_sec } : {}),
              ...(p.permission_policy ? { permission_policy: p.permission_policy } : {}),
            });
            guard(() => this.client.respondResource(req.requestId, result));
          } catch (err) {
            guard(() =>
              this.client.respondResource(req.requestId, {
                ok: false,
                status: "error",
                error: String((err as Error)?.message ?? err),
              }),
            );
          }
        })();
        return;
      }
      case "host.awf.cancel": {
        const p = req.params;
        if (workflowAwfCancelHost && typeof p.externalRef === "string" && p.externalRef) {
          try {
            workflowAwfCancelHost(p.externalRef);
          } catch {
            /* best-effort */
          }
        }
        guard(() => this.client.respondResource(req.requestId, { ok: true }));
        return;
      }
      case "unknown":
        guard(() => this.client.respondUnknown(req.requestId, req.method));
        return;
    }
  }

  private onExit(info: { code: number | null; signal: string | null }): void {
    this.permissionRpcIds.clear();
    if (this.disposed) return;
    this.emit({
      type: "notify",
      level: "error",
      message: `${this.kernel} 进程退出 (code=${info.code ?? "?"})${this.stderrTailForError()}`,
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
    // 静默看门狗：对外事件 = 内核仍在推进
    if (event.type !== "notify") this.nudge?.();
    for (const l of [...this.listeners]) {
      try {
        l(event);
      } catch {
        // 单个监听者异常不影响其他
      }
    }
  }
}

// ---------- 映射工具 ----------

/**
 * 剥掉壳注入的 skills 启动参数（降级重试用）：
 * kimi `--skills-dir <dir>`；pi `--skill <id>`×N；claude `--plugin-dir <pack>`。
 * 用户自定义参数（settings.kernels[].args）不动。
 */
export function stripInjectedSkillArgs(kernel: string, args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (kernel === "kimi" && args[i] === "--skills-dir") {
      i += 1; // 跳过值
      continue;
    }
    if (kernel === "pi" && args[i] === "--skill") {
      i += 1;
      continue;
    }
    if (kernel === "claude" && args[i] === "--plugin-dir") {
      i += 1;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && (content as { type?: string }).type === "text") {
    return String((content as { text?: unknown }).text ?? "");
  }
  if (Array.isArray(content)) return content.map((c) => textOf(c)).join("");
  return "";
}

function locationsOf(locations: unknown): ToolCallState["locations"] {
  if (!Array.isArray(locations)) return undefined;
  const out: { path: string; line?: number }[] = [];
  for (const l of locations) {
    const o = l as { path?: unknown; line?: unknown };
    if (typeof o?.path !== "string") continue;
    out.push({ path: o.path, line: typeof o.line === "number" ? o.line : undefined });
  }
  return out;
}

function toolContentOf(content: unknown): ToolCallState["content"] {
  if (!Array.isArray(content)) return undefined;
  const out: NonNullable<ToolCallState["content"]> = [];
  for (const item of content) {
    const o = item as {
      type?: string;
      content?: unknown;
      path?: unknown;
      oldText?: unknown;
      newText?: unknown;
    };
    if (o?.type === "content") {
      const text = textOf(o.content);
      if (text) out.push({ type: "text", text });
    } else if (o?.type === "diff" && typeof o.path === "string") {
      out.push({
        type: "diff",
        path: o.path,
        oldText: typeof o.oldText === "string" ? o.oldText : undefined,
        newText: typeof o.newText === "string" ? o.newText : undefined,
      });
    }
    // terminal 输出由 tool_call_update.rawOutput 补充
  }
  return out.length > 0 ? out : undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 回合静默看门狗：流式回合若此时间内无任何内核事件则强制结束（防 provider 失效 wedged） */
const ACP_TURN_SILENCE_MS = 120_000;

