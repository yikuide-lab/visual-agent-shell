/**
 * VAS 作为 AWF 桌面执行节点：注册 executor、心跳、认领 task 步、用本机 capability 路由回传。
 * Token 仅注册时返回一次，落盘 userData/awf-node.json（0600），不进 settings。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { awfRequest } from "./awf";
import { completeWorkflowLlm, pickWorkflowLlmRoute, type WorkflowLlmRoute } from "./workflow-llm";
import type { AwfSettings } from "../shared/settings";
import {
  sanitizeNodeSchedulingPolicy,
  schedulingToLabels,
  type NodeSchedulingPolicy,
} from "../shared/scheduling-policy";
import { discoveryAdvertiseLabels } from "../shared/discovery-awf-labels";
import type { DiscoveryPolicy } from "../shared/discovery-policy";
import { NODE_CAPABILITY_KEYS, type NodeCapabilityKey } from "../shared/workflow-settings";
import {
  createElectronSafeStorageCrypto,
  getOrCreateDeviceId,
  sealSecret,
  unwrapStoredSecret,
  type SecretBoxCrypto,
} from "./secret-box";

/** 测试注入；生产默认 Electron safeStorage。 */
let awfNodeCrypto: SecretBoxCrypto | null = null;
export function setAwfNodeSecretCryptoForTests(crypto: SecretBoxCrypto | null): void {
  awfNodeCrypto = crypto;
}
function nodeCrypto(): SecretBoxCrypto {
  return awfNodeCrypto ?? createElectronSafeStorageCrypto();
}

export { NODE_CAPABILITY_KEYS };
export type { NodeCapabilityKey };

const FILE = "awf-node.json";
const RESULT_MAX = 180_000;
const VAS_TYPE_KEY = "vas-desktop";

export interface AwfNodeConfig {
  name: string;
  capabilities: NodeCapabilityKey[];
  concurrency: number;
  advertisePalette: boolean;
  /** 跨仓调度预留：仅透传，平台当前不消费 */
  scheduling?: NodeSchedulingPolicy;
}

export interface AwfNodeRecord extends AwfNodeConfig {
  enabled: boolean;
  executorId?: number;
  token?: string;
  lastHeartbeatAt?: string;
  lastError?: string;
  lastTaskAt?: string;
}

export interface AwfNodeStatus {
  enabled: boolean;
  online: boolean;
  name: string;
  capabilities: NodeCapabilityKey[];
  concurrency: number;
  advertisePalette: boolean;
  /** 跨仓调度预留：仅透传，平台当前不消费 */
  scheduling?: NodeSchedulingPolicy;
  executorId?: number;
  tokenFingerprint?: string;
  lastHeartbeatAt?: string;
  lastError?: string;
  lastTaskAt?: string;
  /** 用户 Bearer 缺失/失效，UI 应引导重新登录 */
  needsRelogin?: boolean;
}

/** 平台用户鉴权失败（注册 executor 用的 Bearer，非 executor token）。 */
export function isAwfUserAuthError(status?: number, error?: string): boolean {
  if (status === 401 || status === 403) return true;
  if (!error) return false;
  return /无效令牌|invalid\s*token|unauthorized|not\s*authenticated|token.*(expired|invalid)|鉴权失败|未授权|请先登录/i.test(
    error,
  );
}

export function defaultNodeConfig(): AwfNodeConfig {
  return {
    // 名称为空由渲染端按界面语言填默认（t("VAS 本机")），主进程不固化中文
    name: "",
    capabilities: ["task", "coding"],
    concurrency: 1,
    advertisePalette: true,
  };
}

export function sanitizeNodeConfig(raw: unknown): AwfNodeConfig {
  const base = defaultNodeConfig();
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  // 旧版本把中文默认值 "VAS 本机" 固化进配置：视为未设置，回到空名让渲染端按语言本地化
  const rawName = typeof o.name === "string" ? o.name.trim().slice(0, 100) : "";
  const name = rawName && rawName !== "VAS 本机" ? rawName : base.name;
  const caps = Array.isArray(o.capabilities)
    ? o.capabilities.filter((c): c is NodeCapabilityKey =>
        typeof c === "string" && (NODE_CAPABILITY_KEYS as readonly string[]).includes(c),
      )
    : base.capabilities;
  let concurrency = typeof o.concurrency === "number" ? Math.floor(o.concurrency) : base.concurrency;
  if (concurrency < 1) concurrency = 1;
  if (concurrency > 32) concurrency = 32;
  // scheduling 预留字段：非法项丢弃而非整体拒绝（平台容错优先）
  const scheduling = sanitizeNodeSchedulingPolicy(o.scheduling);
  return {
    name,
    capabilities: caps.length ? [...new Set(caps)] : [...base.capabilities],
    concurrency,
    advertisePalette: o.advertisePalette !== false,
    ...(scheduling ? { scheduling } : {}),
  };
}

export function capabilitiesPayload(caps: readonly string[]): Record<string, boolean> {
  const out: Record<string, boolean> = { desktop: true, vas: true };
  for (const c of caps) out[c] = true;
  return out;
}

export function promptFromExecutorPayload(payload: unknown): { prompt: string; capability?: string } {
  const o = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  const parts: string[] = [];
  if (typeof o.prompt === "string" && o.prompt.trim()) parts.push(o.prompt.trim());
  if (o.inputs && typeof o.inputs === "object") {
    parts.push("## Inputs\n" + JSON.stringify(o.inputs, null, 2));
  }
  if (Array.isArray(o.outputs) && o.outputs.length) {
    parts.push("## Expected outputs\n" + o.outputs.map(String).join("\n"));
  }
  if (Array.isArray(o.acceptance) && o.acceptance.length) {
    parts.push("## Acceptance\n" + o.acceptance.map(String).join("\n"));
  }
  if (o.params && typeof o.params === "object") {
    parts.push("## Params\n" + JSON.stringify(o.params, null, 2));
  }
  const role = typeof o.role === "string" ? o.role.trim().toLowerCase() : "";
  const capHint =
    typeof o.capability === "string"
      ? o.capability.trim().toLowerCase()
      : role && (NODE_CAPABILITY_KEYS as readonly string[]).includes(role)
        ? role
        : undefined;
  return {
    prompt: parts.join("\n\n") || "Complete the assigned desktop executor task.",
    capability: capHint,
  };
}

export function paletteNodeBody(cfg: AwfNodeConfig): Record<string, unknown> {
  const prefer = cfg.capabilities.find((c) => c !== "task" && c !== "llm") ?? "coding";
  return {
    type_key: VAS_TYPE_KEY,
    title: cfg.name || "VAS",
    description: `Visual Agent Shell 桌面节点（能力：${cfg.capabilities.join(", ")}）。步骤会派发到已注册的本机 executor。`,
    category: "core",
    color: "#3d9cf0",
    handler: "builtin",
    builtin_type: "task",
    defaults: { executor: "desktop", capability: prefer },
    required_fields: [],
    sort_order: 35,
    enabled: true,
  };
}

function recordPath(userData: string): string {
  return path.join(userData, FILE);
}

export function readNodeRecord(userData: string): AwfNodeRecord {
  const cfg = defaultNodeConfig();
  try {
    const parsed = JSON.parse(fs.readFileSync(recordPath(userData), "utf8")) as Record<string, unknown>;
    const next = sanitizeNodeConfig(parsed);
    const deviceId = getOrCreateDeviceId(userData);
    let token: string | undefined;
    let lastError = typeof parsed.lastError === "string" ? parsed.lastError : undefined;
    let enabled = parsed.enabled === true;
    if (typeof parsed.token === "string" && parsed.token) {
      const raw = parsed.token;
      const looksExePlain = raw.startsWith("awf_exe_");
      const unwrapped = unwrapStoredSecret(raw, deviceId, nodeCrypto());
      if (unwrapped.invalidReason) {
        enabled = false;
        token = undefined;
        lastError = `executor token 与本机绑定失效（${unwrapped.invalidReason}），请重新注册节点`;
        try {
          const cleared = { ...parsed, enabled: false, token: undefined, lastError };
          delete cleared.token;
          fs.writeFileSync(recordPath(userData), `${JSON.stringify(cleared, null, 2)}\n`, {
            encoding: "utf8",
            mode: 0o600,
          });
        } catch (err) {
          console.error("[awf-node] 清空失效 token 失败:", err);
        }
      } else if (unwrapped.plain && (unwrapped.plain.startsWith("awf_exe_") || looksExePlain)) {
        token = unwrapped.plain.startsWith("awf_exe_") ? unwrapped.plain : undefined;
        if (unwrapped.needsMigrate && token) {
          // 明文迁移：读后立刻加密回写
          const sealed = sealSecret(token, deviceId, nodeCrypto());
          if (sealed) {
            try {
              const migrated = { ...parsed, token: sealed };
              fs.writeFileSync(recordPath(userData), `${JSON.stringify(migrated, null, 2)}\n`, {
                encoding: "utf8",
                mode: 0o600,
              });
            } catch (err) {
              console.error("[awf-node] token 迁移加密失败:", err);
            }
          }
        }
      }
    }
    return {
      ...next,
      enabled,
      ...(typeof parsed.executorId === "number" ? { executorId: parsed.executorId } : {}),
      ...(token ? { token } : {}),
      ...(typeof parsed.lastHeartbeatAt === "string" ? { lastHeartbeatAt: parsed.lastHeartbeatAt } : {}),
      ...(lastError ? { lastError } : {}),
      ...(typeof parsed.lastTaskAt === "string" ? { lastTaskAt: parsed.lastTaskAt } : {}),
    };
  } catch {
    return { ...cfg, enabled: false };
  }
}

export function writeNodeRecord(userData: string, rec: AwfNodeRecord): void {
  const file = recordPath(userData);
  const deviceId = getOrCreateDeviceId(userData);
  const disk: Record<string, unknown> = { ...rec };
  if (rec.token) {
    const sealed = sealSecret(rec.token, deviceId, nodeCrypto());
    if (sealed) disk.token = sealed;
    else {
      console.error("[awf-node] executor token 无法加密，拒绝明文落盘");
      delete disk.token;
    }
  }
  fs.writeFileSync(file, `${JSON.stringify(disk, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

function fingerprint(token?: string): string | undefined {
  if (!token || token.length < 12) return undefined;
  return `${token.slice(0, 8)}…${token.slice(-4)}`;
}

export function statusFromRecord(rec: AwfNodeRecord, online: boolean): AwfNodeStatus {
  const needsRelogin = isAwfUserAuthError(undefined, rec.lastError);
  return {
    enabled: rec.enabled,
    online,
    name: rec.name,
    capabilities: rec.capabilities,
    concurrency: rec.concurrency,
    advertisePalette: rec.advertisePalette,
    ...(rec.scheduling ? { scheduling: rec.scheduling } : {}),
    executorId: rec.executorId,
    tokenFingerprint: fingerprint(rec.token),
    lastHeartbeatAt: rec.lastHeartbeatAt,
    lastError: rec.lastError,
    lastTaskAt: rec.lastTaskAt,
    ...(needsRelogin ? { needsRelogin: true } : {}),
  };
}

export async function runExecutorTask(args: {
  payload: unknown;
  preferredCaps: readonly string[];
  routes: Record<string, WorkflowLlmRoute>;
  complete?: typeof completeWorkflowLlm;
}): Promise<{ ok: boolean; output?: string; error?: string }> {
  const extracted = promptFromExecutorPayload(args.payload);
  const cap =
    extracted.capability && args.preferredCaps.includes(extracted.capability)
      ? extracted.capability
      : args.preferredCaps.find((c) => c !== "task" && c !== "llm") ?? args.preferredCaps[0];
  const route = pickWorkflowLlmRoute(args.routes, { capability: cap });
  if (!route) {
    return { ok: false, error: "本机没有可用的 capability → 模型绑定，无法执行平台任务" };
  }
  const complete = args.complete ?? completeWorkflowLlm;
  const r = await complete(route, extracted.prompt);
  if (!r.ok) return { ok: false, error: r.error.slice(0, 2000) };
  return { ok: true, output: r.text.slice(0, RESULT_MAX) };
}

type RequestFn = typeof awfRequest;

export class AwfNodeService {
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private online = false;

  constructor(
    private readonly userData: string,
    private readonly getAwf: () => AwfSettings,
    private readonly getRoutes: () => Record<string, WorkflowLlmRoute>,
    private readonly request: RequestFn = awfRequest,
    private readonly hostname = os.hostname(),
    /** 用户 Bearer 被平台判定失效时清空本地会话（保留 auth meta 便于预填邮箱） */
    private readonly clearUserAuth?: () => void,
    /** 发现策略（scope=awf 时随 register labels 广播 peer id） */
    private readonly getDiscoveryPolicy?: () => DiscoveryPolicy,
  ) {}

  status(): AwfNodeStatus {
    return statusFromRecord(readNodeRecord(this.userData), this.online);
  }

  halt(): void {
    this.abort?.abort();
    this.abort = null;
    this.online = false;
  }

  stop(): AwfNodeStatus {
    this.halt();
    const rec = readNodeRecord(this.userData);
    rec.enabled = false;
    writeNodeRecord(this.userData, rec);
    return this.status();
  }

  async start(cfgInput?: unknown, opts?: { reuseToken?: boolean }): Promise<AwfNodeStatus> {
    const awf = this.getAwf();
    if (!awf.token) {
      const err = "请先登录 AWF 平台账号";
      writeNodeRecord(this.userData, {
        ...readNodeRecord(this.userData),
        enabled: false,
        lastError: err,
      });
      return { ...this.status(), lastError: err, needsRelogin: true };
    }
    const prior = readNodeRecord(this.userData);
    const patch =
      cfgInput && typeof cfgInput === "object" && !Array.isArray(cfgInput)
        ? Object.fromEntries(Object.entries(cfgInput as Record<string, unknown>).filter(([, v]) => v !== undefined))
        : {};
    const cfg = sanitizeNodeConfig({ ...prior, ...patch });
    const registered = await this.register(awf, cfg, Boolean(opts?.reuseToken));
    if (!registered.ok) {
      writeNodeRecord(this.userData, {
        ...readNodeRecord(this.userData),
        ...cfg,
        enabled: false,
        lastError: registered.error,
      });
      return {
        ...this.status(),
        ...(registered.needsRelogin || isAwfUserAuthError(undefined, registered.error)
          ? { needsRelogin: true }
          : {}),
      };
    }
    let paletteError: string | undefined;
    if (cfg.advertisePalette) {
      const pal = await this.request(awf, "/api/nodes/custom", { method: "PUT", body: paletteNodeBody(cfg) });
      if (!pal.ok) {
        if (isAwfUserAuthError(pal.status, pal.error)) {
          this.clearUserAuth?.();
          const err = "无效令牌，请重新登录 AWF 平台账号";
          writeNodeRecord(this.userData, {
            ...readNodeRecord(this.userData),
            ...cfg,
            enabled: false,
            lastError: err,
          });
          return { ...this.status(), lastError: err, needsRelogin: true };
        }
        paletteError = `节点已注册，调色板同步失败：${pal.error ?? pal.status}`;
      }
    }
    this.abort?.abort();
    this.abort = new AbortController();
    const saved = readNodeRecord(this.userData);
    saved.enabled = true;
    saved.lastError = paletteError;
    writeNodeRecord(this.userData, saved);
    this.loop = this.runLoop(this.abort.signal);
    return this.status();
  }

  private async register(
    awf: AwfSettings,
    cfg: AwfNodeConfig,
    reuseToken: boolean,
  ): Promise<{ ok: true } | { ok: false; error: string; needsRelogin?: boolean }> {
    const existing = readNodeRecord(this.userData);
    if (reuseToken && existing.token) {
      const me = await this.request(awf, "/api/executors/me", { bearer: existing.token });
      if (me.ok) {
        writeNodeRecord(this.userData, { ...existing, ...cfg, enabled: existing.enabled, lastError: undefined });
        return { ok: true };
      }
    }
    const peerId = getOrCreateDeviceId(this.userData);
    const discoveryLabels = this.getDiscoveryPolicy
      ? discoveryAdvertiseLabels(this.getDiscoveryPolicy(), peerId)
      : {};
    const r = await this.request(awf, "/api/executors/register", {
      method: "POST",
      body: {
        name: cfg.name,
        capabilities: capabilitiesPayload(cfg.capabilities),
        concurrency: cfg.concurrency,
        // 调度预留字段随 labels 透传（平台未消费；未知 label 应被忽略）
        // scope=awf 时附带 vas-discovery / vas-peer-id
        labels: {
          client: "vas",
          host: this.hostname.slice(0, 64),
          ...schedulingToLabels(cfg.scheduling),
          ...discoveryLabels,
        },
      },
    });
    if (!r.ok) {
      if (isAwfUserAuthError(r.status, r.error)) {
        this.clearUserAuth?.();
        return { ok: false, error: "无效令牌，请重新登录 AWF 平台账号", needsRelogin: true };
      }
      return { ok: false, error: r.error ?? `注册失败 HTTP ${r.status}` };
    }
    const json = r.json && typeof r.json === "object" ? (r.json as Record<string, unknown>) : {};
    const token = typeof json.token === "string" ? json.token : "";
    const executorId = typeof json.executor_id === "number" ? json.executor_id : undefined;
    if (!token.startsWith("awf_exe_")) return { ok: false, error: "平台未返回执行器 token" };
    writeNodeRecord(this.userData, {
      ...cfg,
      enabled: true,
      token,
      executorId,
      lastError: undefined,
    });
    const verified = readNodeRecord(this.userData);
    if (!verified.token) {
      return {
        ok: false,
        error: "executor token 无法安全落盘（本机加密不可用），注册未完成",
      };
    }
    return { ok: true };
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    this.online = true;
    const beat = async () => {
      const rec = readNodeRecord(this.userData);
      if (!rec.token) return;
      const r = await this.request(this.getAwf(), "/api/executors/heartbeat", { method: "POST", bearer: rec.token });
      if (r.ok) {
        rec.lastHeartbeatAt = new Date().toISOString();
        rec.lastError = undefined;
        writeNodeRecord(this.userData, rec);
      } else {
        rec.lastError = r.error ?? `心跳失败 ${r.status}`;
        writeNodeRecord(this.userData, rec);
        if (r.status === 401) this.online = false;
      }
    };
    void beat();
    const timer = setInterval(() => {
      if (signal.aborted) return;
      void beat();
    }, 30_000);
    timer.unref?.();
    try {
      while (!signal.aborted) {
        const rec = readNodeRecord(this.userData);
        if (!rec.enabled || !rec.token) break;
        const claimed = await this.request(this.getAwf(), "/api/executors/claim?wait_sec=8", {
          method: "POST",
          bearer: rec.token,
          timeoutMs: 20_000,
        });
        if (signal.aborted) break;
        if (!claimed.ok) {
          rec.lastError = claimed.error ?? `认领失败 ${claimed.status}`;
          writeNodeRecord(this.userData, rec);
          if (claimed.status === 401) break;
          await sleep(2000, signal);
          continue;
        }
        const task = taskFromClaim(claimed.json);
        if (!task) continue;
        const result = await runExecutorTask({
          payload: task.payload,
          preferredCaps: rec.capabilities,
          routes: this.getRoutes(),
        });
        if (signal.aborted) break;
        await this.request(this.getAwf(), `/api/executors/tasks/${task.id}/result`, {
          method: "POST",
          bearer: rec.token,
          body: result.ok ? { ok: true, output: result.output } : { ok: false, error: result.error },
        });
        const after = readNodeRecord(this.userData);
        after.lastTaskAt = new Date().toISOString();
        writeNodeRecord(this.userData, after);
      }
    } finally {
      clearInterval(timer);
      this.online = false;
    }
  }
}

function taskFromClaim(json: unknown): { id: number; payload: unknown } | null {
  if (!json || typeof json !== "object") return null;
  const task = (json as { task?: unknown }).task;
  if (!task || typeof task !== "object") return null;
  const t = task as { id?: unknown; payload?: unknown };
  const id = typeof t.id === "number" ? t.id : Number(t.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  return { id, payload: t.payload };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });
}
