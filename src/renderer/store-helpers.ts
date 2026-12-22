import type { StoreApi } from "zustand";
import * as YAML from "yaml";
import type {
  AgentEvent,
  KernelAvailability,
  KernelId,
  WorkflowGateRequest,
  WorkflowRunStatus,
} from "../shared/protocol";
import { isBuiltinKernelId, isCustomKernelId } from "../shared/protocol";
import type { ArchivedSession } from "../shared/ipc";
import type { DesktopBridge } from "../shared/bridge";
import { morphFocusOpensStudio, type SurfaceStatus } from "../shared/shell-morph";
import { pickBestModelRoute } from "../shared/time-master-route";
import {
  desktopReleasePath,
  evaluateUpdate,
  parseDesktopRelease,
  VAS_UPDATE_PRODUCT,
} from "../shared/update-check";
import { translate } from "./i18n";
import { finalizeStaleWorkflowRun } from "./store-session";
import {
  NOTICE_TTL_MS,
  emptyWorkflow,
  type AppNotice,
  type AppStore,
  type SessionState,
  type WorkflowRunView,
  type WorkflowState,
} from "./store-types";

export const LIVE_RUN_STATUSES = new Set<WorkflowRunStatus>([
  "running",
  "pending",
  "awaiting_gate",
  "awaiting_input",
]);

export function isKnownKernelEventId(id: unknown): id is KernelId {
  return isBuiltinKernelId(id) || isCustomKernelId(id);
}

/** 用户可读错误文本：剥掉 Error.message 叠加的 "Error: " 前缀（文案清理）。 */
export function errText(err: unknown): string {
  const s = err instanceof Error ? err.message : String(err);
  return s.replace(/^(Error:\s*)+/, "");
}

export function loginHintFor(kernels: KernelAvailability[], kernel: KernelId): string | undefined {
  return kernels.find((k) => k.kernel === kernel)?.loginHint;
}

export function workflowMetaName(yaml: string): string | undefined {
  try {
    const doc = YAML.parse(yaml) as { metadata?: { name?: unknown } };
    return typeof doc?.metadata?.name === "string" ? doc.metadata.name : undefined;
  } catch {
    return undefined;
  }
}

export async function catchUpTimeline(
  bridge: DesktopBridge,
  sessionId: string,
  afterSeq: number,
  epoch: number | undefined,
  apply: (sessionId: string, event: AgentEvent) => void,
): Promise<void> {
  if (!bridge.sessionTimelineFetch) return;
  let cursor = afterSeq;
  let ep = epoch;
  for (let i = 0; i < 24; i++) {
    const page = await bridge.sessionTimelineFetch({ sessionId, afterSeq: cursor, epoch: ep, limit: 200 });
    for (const row of page.events) apply(sessionId, row.event);
    cursor = page.toSeq;
    ep = page.epoch;
    if (!page.hasNewer) break;
  }
}

export function pushAppNotice(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
  level: AppNotice["level"],
  message: string,
): void {
  const notice: AppNotice = {
    id: `app-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    level,
    message,
    ts: Date.now(),
  };
  set({
    appNotices: [...get().appNotices.slice(-4), notice],
    // 通知中心日志（TopBar 铃铛）：未读标记，开面板即读；保留最近 20 条
    noticeLog: [...get().noticeLog, { ...notice, read: false }].slice(-20),
  });
  // 自动淡出：到时移除活动通知条（日志保留；提前手动关闭则空操作）
  const ttl = NOTICE_TTL_MS[level];
  setTimeout(() => {
    if (get().appNotices.some((n) => n.id === notice.id)) {
      set({ appNotices: get().appNotices.filter((n) => n.id !== notice.id) });
    }
  }, ttl);
}

/**
 * 套餐 auto-run 失败兜底：用当前最优可用套餐新建会话并重发规则提示词。
 * 无 prompt / 无可用套餐时只通知，不二次触发 automation（避免死循环）。
 */
export async function fallbackAutomationWithAltPackage(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
  ruleId: string,
): Promise<void> {
  const rule = get().automations?.rules.find((r) => r.id === ruleId);
  const settings = get().settings;
  if (!rule?.cwd || !settings) return;
  if (!rule.prompt?.trim()) {
    pushAppNotice(
      set,
      get,
      "warning",
      `套餐路由：自动任务「${rule.name}」失败，且无提示词可换套餐重试`,
    );
    return;
  }
  await get().refreshUsageLedger();
  const bestRoute = pickBestModelRoute(
    settings.providers ?? {},
    get().usageLedger ?? [],
    new Date(),
  );
  if (!bestRoute) {
    pushAppNotice(
      set,
      get,
      "warning",
      `套餐路由：自动任务「${rule.name}」失败，且无可用套餐兜底`,
    );
    return;
  }
  const slash = bestRoute.indexOf("/");
  const providerId = slash > 0 ? bestRoute.slice(0, slash) : bestRoute;
  const modelId = slash > 0 ? bestRoute.slice(slash + 1) : undefined;
  const pname = settings.providers?.[providerId]?.name ?? providerId;
  const hit = Object.keys(settings.kernels).find(
    (k) => settings.kernels[k]?.provider === providerId && isKnownKernelEventId(k),
  );
  const kernel = (hit ?? settings.defaultKernel ?? "llm") as KernelId;
  const model = kernel === "llm" ? bestRoute : modelId;
  pushAppNotice(
    set,
    get,
    "info",
    `套餐路由：自动任务「${rule.name}」失败，已改用套餐「${pname}」重试`,
  );
  await get().createSession({ kernel, cwd: rule.cwd, model });
  const sid = get().activeSessionId;
  if (!sid) return;
  get().renameSession(sid, `[套餐兜底] ${rule.name}`);
  await get().sendText(rule.prompt, { skipReviewConfirm: true });
}

const UPDATE_NOTICE_KEY = "vas-update-noticed";
const UPDATE_SEEN_KEY = "vas-update-seen";

export function readSeenUpdateVersion(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(UPDATE_SEEN_KEY) : null;
  } catch {
    return null;
  }
}

export function writeSeenUpdateVersion(version: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(UPDATE_SEEN_KEY, version);
  } catch {
    /* ignore */
  }
}

let inFlightUpdateCheck: Promise<AppStore["updateCheck"]> | null = null;
let inFlightUpdateManual = false;

/**
 * 统一的 AWF 桌面版本检查逻辑：
 * - 并发去重：静默与手动检查并发时复用同一请求，避免重复发包或状态互相覆盖；
 * - silent=false（手动检查）：写入 checking → 最终状态（含 error/unavailable/up-to-date/available/forced）；
 * - silent=true（启动静默检查）：网络/404 失败静默忽略；成功解析后写入 store（供红点/状态栏/关于页共享），
 *   若有新版本则同版本仅弹一次通知条（强制更新每次提示）。
 */
export async function performUpdateCheck(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
  opts?: { silent?: boolean },
): Promise<AppStore["updateCheck"]> {
  const silent = opts?.silent === true;
  const { bridge, settings, appVersion } = get();
  const currentVersion = appVersion || "0.1.0";
  if (!bridge?.awfProxy || !settings?.awf?.baseUrl) return null;
  if (silent && !appVersion) return null;

  if (!silent) {
    inFlightUpdateManual = true;
    set({ updateCheck: { status: "checking", currentVersion } });
  }
  if (inFlightUpdateCheck) {
    return inFlightUpdateCheck;
  }

  const run = (async (): Promise<AppStore["updateCheck"]> => {
    try {
      const res = await bridge.awfProxy({
        path: desktopReleasePath(VAS_UPDATE_PRODUCT),
        method: "GET",
      });
      if (!res.ok) {
        if (!inFlightUpdateManual) return null;
        const failed: NonNullable<AppStore["updateCheck"]> =
          res.status === 404
            ? { status: "unavailable", currentVersion }
            : {
                status: "error",
                currentVersion,
                error: res.error || `HTTP ${res.status ?? "?"}`,
              };
        set({ updateCheck: failed, updateLastCheckedAt: Date.now() });
        return failed;
      }
      const latest = parseDesktopRelease(res.json);
      if (!latest) {
        if (!inFlightUpdateManual) return null;
        const invalid: NonNullable<AppStore["updateCheck"]> = {
          status: "error",
          currentVersion,
          error: "清单格式无效",
        };
        set({ updateCheck: invalid, updateLastCheckedAt: Date.now() });
        return invalid;
      }
      const status = evaluateUpdate(currentVersion, latest);
      const result: NonNullable<AppStore["updateCheck"]> = {
        status,
        currentVersion,
        latest,
      };
      set({ updateCheck: result, updateLastCheckedAt: Date.now() });

      if (silent && !inFlightUpdateManual && (status === "available" || status === "forced")) {
        let shouldNotify = true;
        try {
          if (typeof localStorage !== "undefined") {
            const prev = localStorage.getItem(UPDATE_NOTICE_KEY);
            if (prev === latest.version && status !== "forced") shouldNotify = false;
            else localStorage.setItem(UPDATE_NOTICE_KEY, latest.version);
          }
        } catch {
          /* ignore */
        }
        if (shouldNotify) {
          const lang = (settings.ui?.language ?? "zh-CN") as Parameters<typeof translate>[0];
          const tpl =
            status === "forced"
              ? translate(lang, "需要更新到 {0}（强制），请打开设置 → 关于。")
              : translate(lang, "发现新版本 {0}，可在设置 → 关于 中查看与下载。");
          pushAppNotice(set, get, status === "forced" ? "warning" : "info", tpl.replace("{0}", latest.version));
        }
      }
      return result;
    } catch (err) {
      if (!inFlightUpdateManual) return null;
      const failed: NonNullable<AppStore["updateCheck"]> = {
        status: "error",
        currentVersion,
        error: err instanceof Error ? err.message : String(err),
      };
      set({ updateCheck: failed, updateLastCheckedAt: Date.now() });
      return failed;
    } finally {
      inFlightUpdateCheck = null;
      inFlightUpdateManual = false;
    }
  })();

  inFlightUpdateCheck = run;
  return run;
}

/** 启动后静默拉 AWF 最新版本；有更新则提示条并写入共享状态，失败吞掉。 */
export async function quietCheckForUpdates(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
): Promise<void> {
  await performUpdateCheck(set, get, { silent: true });
}

/** 会话状态 → 归档载荷（关闭/退出刷盘共用）。 */
export function toArchivedSession(
  s: SessionState,
  reason: "auto" | "manual" = "auto",
  permissionMode?: "default" | "auto-accept" | "readonly",
): ArchivedSession {
  const hasWorkflow =
    s.workflow.runOrder.length > 0 ||
    s.workflow.gates.length > 0 ||
    s.meta.kernel === "workflow";
  return {
    version: 1,
    meta: {
      ...s.meta,
      archived: undefined,
      running: false,
      lastActiveAt: Date.now(),
    },
    items: s.items.map((it) => ({ ...it, streaming: false })),
    tools: s.tools,
    toolOrder: s.toolOrder,
    plan: s.plan,
    models: s.models,
    currentModel: s.currentModel,
    modes: s.modes,
    currentMode: s.currentMode,
    archivedAt: Date.now(),
    archiveReason: reason,
    permissionMode: permissionMode && permissionMode !== "default" ? permissionMode : undefined,
    ...(hasWorkflow
      ? {
          workflow: {
            runs: s.workflow.runs as unknown as Record<string, unknown>,
            runOrder: s.workflow.runOrder,
            gates: s.workflow.gates,
            capabilities: s.workflow.capabilities,
            launchParams: s.workflow.launchParams,
          },
        }
      : {}),
  };
}

/** 从归档载荷恢复工作流态（老文件无 workflow 字段 → 空态）。 */
export function restoreArchivedWorkflow(raw: ArchivedSession["workflow"]): WorkflowState {
  if (!raw || typeof raw !== "object") return emptyWorkflow();
  const runOrder = Array.isArray(raw.runOrder) ? raw.runOrder.filter((id) => typeof id === "string") : [];
  const runs: WorkflowState["runs"] = {};
  if (raw.runs && typeof raw.runs === "object" && !Array.isArray(raw.runs)) {
    for (const [id, value] of Object.entries(raw.runs)) {
      const run = coerceArchivedRun(id, value);
      if (run) runs[id] = run;
    }
  }
  // runOrder 与 runs 对齐：补上仅存在于 runs 的 id，丢掉悬空引用
  const order = [
    ...runOrder.filter((id) => runs[id]),
    ...Object.keys(runs).filter((id) => !runOrder.includes(id)),
  ];
  const gates = Array.isArray(raw.gates) ? (raw.gates as WorkflowGateRequest[]) : [];
  return {
    runs,
    runOrder: order,
    gates,
    capabilities: raw.capabilities,
    launchParams: raw.launchParams,
  };
}

function coerceArchivedRun(id: string, value: unknown): WorkflowRunView | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const steps =
    raw.steps && typeof raw.steps === "object" && !Array.isArray(raw.steps)
      ? (raw.steps as WorkflowRunView["steps"])
      : {};
  const order = Array.isArray(raw.order)
    ? raw.order.filter((x): x is string => typeof x === "string")
    : Object.keys(steps);
  const status = typeof raw.status === "string" ? (raw.status as WorkflowRunView["status"]) : "completed";
  const run: WorkflowRunView = {
    runId: typeof raw.runId === "string" && raw.runId ? raw.runId : id,
    ...(typeof raw.workflowName === "string" ? { workflowName: raw.workflowName } : {}),
    status,
    ...(typeof raw.maxConcurrency === "number" ? { maxConcurrency: raw.maxConcurrency } : {}),
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    steps,
    order,
    shared:
      raw.shared && typeof raw.shared === "object" && !Array.isArray(raw.shared)
        ? (raw.shared as Record<string, unknown>)
        : {},
    sharedUpdates: typeof raw.sharedUpdates === "number" ? raw.sharedUpdates : 0,
    startedAt: typeof raw.startedAt === "number" ? raw.startedAt : 0,
    ...(raw.params && typeof raw.params === "object" && !Array.isArray(raw.params)
      ? { params: raw.params as Record<string, unknown> }
      : {}),
    ...(Array.isArray(raw.patchLog) ? { patchLog: raw.patchLog as WorkflowRunView["patchLog"] } : {}),
    ...(typeof raw.reportPath === "string" && raw.reportPath ? { reportPath: raw.reportPath } : {}),
    ...(raw.dynamicMode === "conventional" || raw.dynamicMode === "seedless"
      ? { dynamicMode: raw.dynamicMode }
      : {}),
  };
  // 归档中途快照常残留 running/pending：只读载入时收尾为终态，避免「执行中」+ 假中止
  return finalizeStaleWorkflowRun(run);
}

export const RIGHT_DOCKS_CLOSED = {
  vasAgentOpen: false,
  filePanelOpen: false,
  notesOpen: false,
  knowledgeOpen: false,
  sessionPanelOpen: false,
  resultPanelOpen: false,
  workflowTopologyOpen: false,
} as const;

export const SHELL_SURFACES_CLOSED = {
  settingsOpen: false,
  dashboardOpen: false,
  kernelHubOpen: false,
  workflowOpen: false,
  marketOpen: false,
} as const;

/** 打开右侧互斥停靠面板之一时，让出其余右侧栏与壳级面板，避免四列同屏挤压。 */
export function openRightDockPatch(
  get: () => AppStore,
  patch: Partial<AppStore>,
): Partial<AppStore> {
  const st = get();
  const sid = st.activeSessionId;
  if (sid) {
    const morph = st.sessionMorph?.[sid];
    if (morph && morphFocusOpensStudio(morph.focus) && typeof st.setSessionMorphFocus === "function") {
      st.setSessionMorphFocus(sid, "chat");
    }
  }
  return {
    ...SHELL_SURFACES_CLOSED,
    ...RIGHT_DOCKS_CLOSED,
    ...patch,
  };
}

export function sessionNeedsAttention(s: SessionState): boolean {
  return (
    s.permissions.length > 0 ||
    s.workflow.gates.length > 0 ||
    s.toolOrder.some((tid) => s.tools[tid]?.status === "failed") ||
    s.notices.some((n) => n.level === "error")
  );
}

export async function fetchControlPlaneSurfaces(
  bridge: DesktopBridge,
): Promise<SurfaceStatus[] | null> {
  if (!bridge.controlPlane) return null;
  try {
    const r = (await bridge.controlPlane({ action: "status" })) as {
      surfaces?: SurfaceStatus[];
    };
    return Array.isArray(r.surfaces) ? r.surfaces : null;
  } catch {
    return null;
  }
}
