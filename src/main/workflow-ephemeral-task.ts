/**
 * 工作流 task 步的 ephemeral 聊天内核执行：
 * 独立 adapter 生命周期（不进会话列表），单轮 prompt，自动放行权限，收集助手文本后 dispose。
 */
import type {
  AgentEvent,
  KernelId,
  PermissionRequest,
  ToolCallState,
} from "../shared/protocol";
import type { Settings } from "../shared/settings";
import { isBuiltinKernelId, isCustomKernelId } from "../shared/protocol";
import { isExternalCliKernel } from "../shared/default-kernel";
import { kernelRouteMissingHint } from "../shared/kernel-install-hint";
import { buildStartArgs, assembleStartOptions, createAdapter, probeKernels } from "./kernels/registry";
import path from "node:path";
import { clearPermissionMode, setPermissionMode } from "./permission-mode";

export type EphemeralPermissionPolicy = "auto" | "readonly";

export interface EphemeralTaskArgs {
  kernel: string;
  model?: string;
  prompt: string;
  cwd: string;
  /** 原始项目目录（cwd 可能是单步隔离工作树，项目级 skills 仍从原项目找） */
  projectCwd?: string;
  settings: Settings;
  appRoot: string;
  isPackaged: boolean;
  resourcesPath: string;
  /** 超时（默认 10 分钟） */
  timeoutMs?: number;
  /** 权限策略：缺省 auto（历史行为）；readonly 仅放行读类工具 */
  permissionPolicy?: EphemeralPermissionPolicy;
  /** 工具事件镜像（工作流时间线）；只转发 tool.*，不重复 assistant 文本 */
  onEvent?: (event: AgentEvent) => void;
  /** 工具事件 id 命名空间：runId/stepId 由 workflow-agent host 请求透传 */
  mirrorScope?: { runId?: string; stepId?: string; dispatchId?: string };
  signal?: AbortSignal;
  /** 步骤声明的技能目录（相对 projectCwd/cwd 解析；过滤后注入内核） */
  skills?: string[];
}

export interface EphemeralTaskResult {
  ok: boolean;
  text?: string;
  error?: string;
  kernel?: string;
  model?: string;
  permissionPolicy?: EphemeralPermissionPolicy;
  /** readonly 下被拒绝/无 deny 选项而未应答的权限请求标题（截断） */
  permissionDenials?: string[];
}

export function normalizeEphemeralPermissionPolicy(raw: unknown): EphemeralPermissionPolicy {
  return raw === "readonly" ? "readonly" : "auto";
}

/**
 * 步骤技能路径归一：相对路径按项目目录解析；`SKILL.md` 收敛到目录。
 * 最终仍由 `buildStartArgs` 的 discoverSkills 过滤 —— 未发现的路径不会注入。
 */
export function normalizeSkillAllow(
  skills: readonly string[] | undefined,
  base: string,
): string[] | undefined {
  if (!skills?.length) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of skills) {
    let p = raw.trim();
    if (!p) continue;
    if (!path.isAbsolute(p)) p = path.resolve(base, p);
    if (p.endsWith(`${path.sep}SKILL.md`) || p.endsWith("/SKILL.md")) p = path.dirname(p);
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out.length > 0 ? out : undefined;
}

function isKernelId(k: string, settings: Settings): k is KernelId {
  return isBuiltinKernelId(k) || isCustomKernelId(k) || !!(settings.customKernels ?? []).some((c) => c.id === k);
}

const READ_HINT_RE =
  /(?:^|[^a-z])(read|view|list|search|grep|glob|find|stat|inspect|cat|head|tail|ls|open|fetch|web_search|web_fetch|notebook_read)(?:[^a-z]|$)|读取|查看|列出|搜索|检索|浏览|打开|检查|只读/i;
const WRITE_HINT_RE =
  /(?:^|[^a-z])(write|edit|create|delete|remove|move|rename|mkdir|rmdir|patch|apply|exec|execute|run|shell|bash|command|terminal|install|kill|sudo|chmod|chown|notebook_edit)(?:[^a-z]|$)|写入|编辑|创建|删除|移除|移动|重命名|执行|运行|命令|终端|安装|提权/i;

function permissionText(request: PermissionRequest): string {
  let raw: string;
  try {
    raw = JSON.stringify(request.raw ?? "").slice(0, 2_000);
  } catch {
    raw = "";
  }
  return [
    request.title,
    request.detail ?? "",
    request.toolCallId ?? "",
    raw,
    ...request.options.map((o) => `${o.optionId} ${o.name} ${o.kind}`),
  ]
    .filter(Boolean)
    .join(" ");
}

/** 只读判定：出现写/执行线索即视为非只读；仅读线索且无写线索才算读。 */
export function isReadOnlyPermissionRequest(request: PermissionRequest): boolean {
  const textValue = permissionText(request);
  if (WRITE_HINT_RE.test(textValue)) return false;
  return READ_HINT_RE.test(textValue);
}

export type PermissionDecision = {
  optionId: string | null;
  decision: "allow" | "deny" | "unanswered";
};

function isAllowOption(o: PermissionRequest["options"][number]): boolean {
  if (o.kind === "allow_once" || o.kind === "allow_always") return true;
  return /allow|accept|approve|yes|ok|permit|允许|批准|接受/i.test(
    `${o.optionId} ${o.name ?? ""} ${o.kind ?? ""}`,
  );
}

function isDenyOption(o: PermissionRequest["options"][number]): boolean {
  if (o.kind === "reject_once" || o.kind === "reject_always") return true;
  return /deny|reject|cancel|no|拒绝|取消|否/i.test(
    `${o.optionId} ${o.name ?? ""} ${o.kind ?? ""}`,
  );
}

/**
 * 权限选项选择：
 * - auto：历史行为，优先 allow，其次第一项；
 * - readonly：读类 → allow；写/执行/未知 → deny；无 deny 选项 → 不应答（fail-closed）。
 */
export function pickPermissionOption(
  policy: EphemeralPermissionPolicy,
  request: PermissionRequest,
): PermissionDecision {
  const options = request.options ?? [];
  const allow = options.find(isAllowOption);
  const deny = options.find(isDenyOption);
  if (policy === "readonly") {
    if (isReadOnlyPermissionRequest(request)) {
      return allow
        ? { optionId: allow.optionId, decision: "allow" }
        : { optionId: null, decision: "unanswered" };
    }
    return deny
      ? { optionId: deny.optionId, decision: "deny" }
      : { optionId: null, decision: "unanswered" };
  }
  const chosen = allow ?? options[0];
  return chosen
    ? { optionId: chosen.optionId, decision: "allow" }
    : { optionId: null, decision: "unanswered" };
}

const SECRET_RE_LIST: Array<[RegExp, string]> = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[redacted]"],
  [/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})/g, "[redacted]"],
  [
    /((?:api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]{4,})/gi,
    "$1[redacted]",
  ],
];

export function redactEphemeralText(input: string): string {
  let out = input;
  for (const [re, replacement] of SECRET_RE_LIST) out = out.replace(re, replacement);
  return out;
}

function summarizeValue(value: unknown, max = 2_000): string | undefined {
  if (value === undefined || value === null) return undefined;
  let textValue: string;
  if (typeof value === "string") textValue = value;
  else {
    try {
      textValue = JSON.stringify(value);
    } catch {
      textValue = String(value);
    }
  }
  if (!textValue) return undefined;
  const redacted = redactEphemeralText(textValue);
  return redacted.length > max ? `${redacted.slice(0, max)}…` : redacted;
}

function sanitizeLocations(
  locations: ToolCallState["locations"],
): ToolCallState["locations"] {
  if (!locations?.length) return undefined;
  return locations.slice(0, 8).map((l) => ({
    path: (l.path ?? "").slice(0, 300),
    ...(l.line !== undefined ? { line: l.line } : {}),
  }));
}

function mirrorToolId(scope: string, id: string): string {
  const safe = (s: string): string => s.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 80);
  return `${scope}-${safe(id)}`.slice(0, 160);
}

function sanitizeToolState(tool: ToolCallState, id: string): ToolCallState {
  const rawInput = summarizeValue(tool.rawInput);
  const rawOutput = summarizeValue(tool.rawOutput);
  return {
    id,
    title: redactEphemeralText(tool.title || tool.kind || "tool").slice(0, 200),
    kind: tool.kind,
    status: tool.status,
    ...(sanitizeLocations(tool.locations)
      ? { locations: sanitizeLocations(tool.locations)! }
      : {}),
    ...(rawInput !== undefined ? { rawInput } : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
    startedAt: tool.startedAt || Date.now(),
    updatedAt: tool.updatedAt || Date.now(),
  };
}

function sanitizeToolPatch(patch: Partial<ToolCallState>): Partial<ToolCallState> {
  const out: Partial<ToolCallState> = {};
  if (patch.status !== undefined) out.status = patch.status;
  if (typeof patch.title === "string") {
    out.title = redactEphemeralText(patch.title).slice(0, 200);
  }
  let rawOutput = summarizeValue(patch.rawOutput);
  if (patch.content?.length) {
    const textParts = patch.content
      .filter((c): c is { type: "text"; text: string } => c.type === "text")
      .map((c) => c.text);
    if (textParts.length > 0 && !rawOutput) rawOutput = summarizeValue(textParts.join("\n"));
  }
  if (rawOutput !== undefined) out.rawOutput = rawOutput;
  out.updatedAt = patch.updatedAt ?? Date.now();
  return out;
}

/**
 * 工具事件镜像：命名空间化 id，截断/脱敏 title、参数与结果；丢弃 diff/content。
 * 返回 null 表示该事件不属于时间线镜像（assistant 文本等一律不转发）。
 */
export function mirrorEphemeralToolEvent(
  event: AgentEvent,
  scope: string,
  idMap: Map<string, string>,
): AgentEvent | null {
  if (event.type === "tool.started") {
    const id = mirrorToolId(scope, event.tool.id);
    idMap.set(event.tool.id, id);
    return { type: "tool.started", tool: sanitizeToolState(event.tool, id) };
  }
  if (event.type === "tool.updated") {
    const id = idMap.get(event.toolCallId) ?? mirrorToolId(scope, event.toolCallId);
    idMap.set(event.toolCallId, id);
    return { type: "tool.updated", toolCallId: id, patch: sanitizeToolPatch(event.patch) };
  }
  return null;
}

function mirrorScopeKey(scope?: EphemeralTaskArgs["mirrorScope"]): string {
  const safe = (s: string | undefined): string =>
    (s ?? "").replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 40) || "x";
  return `eph-${safe(scope?.runId)}-${safe(scope?.stepId)}`;
}

/**
 * 启动一次性聊天内核回合，返回助手全文（含工具调用后的最终回复）。
 */
export async function runEphemeralTaskKernel(args: EphemeralTaskArgs): Promise<EphemeralTaskResult> {
  const kernelRaw = String(args.kernel ?? "").trim();
  if (!kernelRaw) return { ok: false, error: "ephemeral task missing kernel" };
  if (!isKernelId(kernelRaw, args.settings)) {
    return { ok: false, error: `unknown kernel: ${kernelRaw}` };
  }
  if (kernelRaw === "workflow") {
    return { ok: false, error: "cannot nest workflow kernel as task hook" };
  }
  if (isExternalCliKernel(kernelRaw)) {
    const hit = probeKernels(args.settings, undefined, { includeInternal: false }).find(
      (k) => k.kernel === kernelRaw,
    );
    if (!hit?.available && hit?.hint !== "已在设置中禁用") {
      return { ok: false, error: kernelRouteMissingHint(kernelRaw, hit?.hint), kernel: kernelRaw };
    }
  }

  const kernel = kernelRaw as KernelId;
  const prompt = String(args.prompt ?? "").trim();
  if (!prompt) return { ok: false, error: "ephemeral task missing prompt" };

  const timeoutMs = Math.max(5_000, args.timeoutMs ?? 10 * 60_000);
  const skillAllow = normalizeSkillAllow(args.skills, args.projectCwd ?? args.cwd);
  const startArgs = buildStartArgs(
    kernel,
    {
      cwd: args.cwd,
      ...(args.projectCwd ? { projectCwd: args.projectCwd } : {}),
      model: args.model,
      ...(skillAllow ? { skillAllow } : {}),
    },
    args.settings,
    args.appRoot,
    args.isPackaged,
    args.resourcesPath,
  );
  const startOptions = assembleStartOptions(
    kernel,
    { cwd: args.cwd, model: args.model },
    startArgs,
    args.settings,
  );

  const adapter = createAdapter(kernel);
  const permissionPolicy = normalizeEphemeralPermissionPolicy(args.permissionPolicy);
  // readonly 同时收口 ACP 的 fs/write_text_file 旁路（它不经过 permission.requested）。
  if (permissionPolicy === "readonly") setPermissionMode(adapter.sessionId, "readonly");
  const permissionDenials: string[] = [];
  const mirroredIds = new Map<string, string>();
  const mirrorScope = mirrorScopeKey(args.mirrorScope);
  let assistant = "";
  let lastError: string | undefined;
  const unsub = adapter.onEvent((ev: AgentEvent) => {
    if (ev.type === "assistant.chunk" && typeof ev.text === "string") {
      assistant += ev.text;
    } else if (ev.type === "permission.requested") {
      const picked = pickPermissionOption(permissionPolicy, ev.request);
      if (picked.optionId) {
        void adapter.respondPermission?.(ev.request.id, picked.optionId);
      }
      if (picked.decision !== "allow") {
        permissionDenials.push(redactEphemeralText(ev.request.title || ev.request.id).slice(0, 120));
      }
    } else if (ev.type === "notify" && ev.level === "error") {
      lastError = String(ev.message ?? lastError ?? "kernel error");
    }
    if (args.onEvent) {
      const mirrored = mirrorEphemeralToolEvent(ev, mirrorScope, mirroredIds);
      if (mirrored) args.onEvent(mirrored);
    }
  });

  const onAbort = (): void => {
    void adapter.cancel?.();
  };
  args.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    await adapter.start(startOptions);
    if (args.model && adapter.setModel) {
      try {
        await adapter.setModel(args.model);
      } catch {
        /* 模型切换失败不阻断：沿用启动默认 */
      }
    }
    const turn = adapter.prompt([{ type: "text", text: prompt }]);
    const raced = await Promise.race([
      turn.then(() => "ok" as const),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), timeoutMs)),
      new Promise<"aborted">((resolve) => {
        if (args.signal?.aborted) {
          resolve("aborted");
          return;
        }
        args.signal?.addEventListener("abort", () => resolve("aborted"), { once: true });
      }),
    ]);
    if (raced === "timeout") {
      await adapter.cancel?.();
      return {
        ok: false,
        error: `ephemeral task timed out after ${timeoutMs}ms`,
        kernel,
        model: args.model,
        permissionPolicy,
        ...(permissionDenials.length ? { permissionDenials } : {}),
      };
    }
    if (raced === "aborted") {
      await adapter.cancel?.();
      return {
        ok: false,
        error: "aborted",
        kernel,
        model: args.model,
        permissionPolicy,
        ...(permissionDenials.length ? { permissionDenials } : {}),
      };
    }
    const text = assistant.trim();
    if (!text && lastError) {
      return {
        ok: false,
        error: lastError,
        kernel,
        model: args.model,
        permissionPolicy,
        ...(permissionDenials.length ? { permissionDenials } : {}),
      };
    }
    return {
      ok: true,
      text: text || "[ephemeral task completed with empty assistant text]",
      kernel,
      model: args.model,
      permissionPolicy,
      ...(permissionDenials.length ? { permissionDenials } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: String((err as Error)?.message ?? err),
      kernel,
      model: args.model,
      permissionPolicy,
      ...(permissionDenials.length ? { permissionDenials } : {}),
    };
  } finally {
    args.signal?.removeEventListener("abort", onAbort);
    if (permissionPolicy === "readonly") clearPermissionMode(adapter.sessionId);
    unsub();
    try {
      await adapter.dispose();
    } catch {
      /* ignore */
    }
  }
}
