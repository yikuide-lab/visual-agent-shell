/**
 * VAS 作为 AWF 私有团队的离线 Agent 执行器：
 * - 通过一次性配对码（或 `awf://pair?code=...`）领取 30 天 Agent 会话 Token；
 * - Token 经 Electron safeStorage（secret-box）加密落盘 userData/awf-vas-agent.json（0600），不进 settings；
 * - 后台心跳保持在线，轮询认领 `/api/agent/tasks/claim` 并用本机模型路由执行后回传结果。
 */
import fs from "node:fs";
import path from "node:path";
import { awfRequest } from "./awf";
import { completeWorkflowLlm, pickWorkflowLlmRoute, type WorkflowLlmRoute } from "./workflow-llm";
import type { AwfVasAgentStatus } from "../shared/ipc";
import type { AwfSettings } from "../shared/settings";
import {
  createElectronSafeStorageCrypto,
  getOrCreateDeviceId,
  sealSecret,
  unwrapStoredSecret,
  type SecretBoxCrypto,
} from "./secret-box";

const FILE = "awf-vas-agent.json";
const RESULT_MAX = 32_000;
const ERROR_MAX = 4_000;
const DEFAULT_POLL_MS = 2_000;
const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_TASK_HEARTBEAT_MS = 60_000;

let vasAgentCrypto: SecretBoxCrypto | null = null;
export function setAwfVasAgentSecretCryptoForTests(crypto: SecretBoxCrypto | null): void {
  vasAgentCrypto = crypto;
}
function agentCrypto(): SecretBoxCrypto {
  return vasAgentCrypto ?? createElectronSafeStorageCrypto();
}

export interface AwfVasAgentRecord {
  enabled: boolean;
  token?: string;
  agentId?: number;
  agentName?: string;
  agentRole?: string;
  model?: string;
  expiresAt?: string;
  lastHeartbeatAt?: string;
  lastTaskAt?: string;
  lastError?: string;
}

export interface VasAgentTaskMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface VasClaimedTask {
  task_id: string;
  agent_id: number;
  team_id: number;
  discussion_id: number;
  kind: string;
  status: string;
  prompt: VasAgentTaskMessage[];
  attempts?: number;
}

export function parseVasPairingCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (/^awf:\/\/pair\b/i.test(trimmed)) {
    try {
      const normalized = trimmed.replace(/^awf:\/\//i, "https://");
      const url = new URL(normalized);
      const code = url.searchParams.get("code");
      if (!code) return null;
      candidate = code.trim();
    } catch {
      return null;
    }
  }
  const upper = candidate.toUpperCase();
  if (!/^[A-Z0-9-]{4,64}$/.test(upper)) return null;
  return upper;
}

function recordPath(userData: string): string {
  return path.join(userData, FILE);
}

function fingerprint(token?: string): string | undefined {
  if (!token || token.length < 12) return undefined;
  return `${token.slice(0, 8)}…${token.slice(-4)}`;
}

export function readVasAgentRecord(userData: string): AwfVasAgentRecord {
  try {
    const parsed = JSON.parse(fs.readFileSync(recordPath(userData), "utf8")) as Record<string, unknown>;
    const deviceId = getOrCreateDeviceId(userData);
    let enabled = parsed.enabled === true;
    let token: string | undefined;
    let lastError = typeof parsed.lastError === "string" ? parsed.lastError : undefined;

    if (typeof parsed.token === "string" && parsed.token) {
      const unwrapped = unwrapStoredSecret(parsed.token, deviceId, agentCrypto());
      if (unwrapped.invalidReason) {
        enabled = false;
        token = undefined;
        lastError = `AWF 离线节点会话与本机绑定失效（${unwrapped.invalidReason}），请重新配对`;
        try {
          const cleared: Record<string, unknown> = { ...parsed, enabled: false, lastError };
          delete cleared.token;
          fs.writeFileSync(recordPath(userData), `${JSON.stringify(cleared, null, 2)}\n`, {
            encoding: "utf8",
            mode: 0o600,
          });
        } catch (err) {
          console.error("[awf-vas-agent] 清空失效 token 失败:", err);
        }
      } else if (unwrapped.plain) {
        token = unwrapped.plain;
        if (unwrapped.needsMigrate) {
          const sealed = sealSecret(token, deviceId, agentCrypto());
          if (sealed) {
            try {
              fs.writeFileSync(
                recordPath(userData),
                `${JSON.stringify({ ...parsed, token: sealed }, null, 2)}\n`,
                { encoding: "utf8", mode: 0o600 },
              );
            } catch (err) {
              console.error("[awf-vas-agent] token 迁移加密失败:", err);
            }
          }
        }
      }
    }

    return {
      enabled: enabled && Boolean(token),
      ...(token ? { token } : {}),
      ...(typeof parsed.agentId === "number" ? { agentId: parsed.agentId } : {}),
      ...(typeof parsed.agentName === "string" ? { agentName: parsed.agentName } : {}),
      ...(typeof parsed.agentRole === "string" ? { agentRole: parsed.agentRole } : {}),
      ...(typeof parsed.model === "string" ? { model: parsed.model } : {}),
      ...(typeof parsed.expiresAt === "string" ? { expiresAt: parsed.expiresAt } : {}),
      ...(typeof parsed.lastHeartbeatAt === "string" ? { lastHeartbeatAt: parsed.lastHeartbeatAt } : {}),
      ...(typeof parsed.lastTaskAt === "string" ? { lastTaskAt: parsed.lastTaskAt } : {}),
      ...(lastError ? { lastError } : {}),
    };
  } catch {
    return { enabled: false };
  }
}

export function writeVasAgentRecord(userData: string, rec: AwfVasAgentRecord): void {
  fs.mkdirSync(userData, { recursive: true });
  const file = recordPath(userData);
  const deviceId = getOrCreateDeviceId(userData);
  const disk: Record<string, unknown> = { ...rec };
  if (rec.token) {
    const sealed = sealSecret(rec.token, deviceId, agentCrypto());
    if (sealed) {
      disk.token = sealed;
    } else {
      console.error("[awf-vas-agent] agent token 无法加密，拒绝明文落盘");
      delete disk.token;
      disk.enabled = false;
    }
  } else {
    delete disk.token;
  }
  fs.writeFileSync(file, `${JSON.stringify(disk, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function vasAgentStatusFromRecord(rec: AwfVasAgentRecord, online: boolean): AwfVasAgentStatus {
  const needsRepairing =
    !rec.token &&
    Boolean(rec.lastError && /失效|撤销|过期|重新配对|unauthorized/i.test(rec.lastError));
  return {
    enabled: rec.enabled,
    online,
    paired: Boolean(rec.token),
    ...(rec.agentId !== undefined ? { agentId: rec.agentId } : {}),
    ...(rec.agentName ? { agentName: rec.agentName } : {}),
    ...(rec.agentRole ? { agentRole: rec.agentRole } : {}),
    ...(rec.model ? { model: rec.model } : {}),
    ...(fingerprint(rec.token) ? { tokenFingerprint: fingerprint(rec.token) } : {}),
    ...(rec.expiresAt ? { expiresAt: rec.expiresAt } : {}),
    ...(rec.lastHeartbeatAt ? { lastHeartbeatAt: rec.lastHeartbeatAt } : {}),
    ...(rec.lastTaskAt ? { lastTaskAt: rec.lastTaskAt } : {}),
    ...(rec.lastError ? { lastError: rec.lastError } : {}),
    ...(needsRepairing ? { needsRepairing: true } : {}),
  };
}

function capabilityForAgentRole(role?: string): string {
  switch ((role ?? "").trim().toLowerCase()) {
    case "researcher":
      return "analysis";
    case "reviewer":
    case "contrarian":
      return "review";
    case "executor":
      return "coding";
    default:
      return "general";
  }
}

function normalizePromptMessages(raw: unknown): VasAgentTaskMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: VasAgentTaskMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const content = typeof o.content === "string" ? o.content.trim() : "";
    if (!content) continue;
    const roleRaw = typeof o.role === "string" ? o.role.trim().toLowerCase() : "user";
    const role: VasAgentTaskMessage["role"] =
      roleRaw === "system" || roleRaw === "assistant" ? roleRaw : "user";
    out.push({ role, content });
  }
  return out;
}

export function parseClaimedVasTask(raw: unknown): VasClaimedTask | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const taskId = typeof o.task_id === "string" ? o.task_id.trim() : "";
  if (!taskId) return null;
  return {
    task_id: taskId,
    agent_id: typeof o.agent_id === "number" ? o.agent_id : 0,
    team_id: typeof o.team_id === "number" ? o.team_id : 0,
    discussion_id: typeof o.discussion_id === "number" ? o.discussion_id : 0,
    kind: typeof o.kind === "string" ? o.kind : "discussion.chat",
    status: typeof o.status === "string" ? o.status : "claimed",
    prompt: normalizePromptMessages(o.prompt),
    ...(typeof o.attempts === "number" ? { attempts: o.attempts } : {}),
  };
}

export async function runVasDiscussionTask(args: {
  task: VasClaimedTask;
  agentRole?: string;
  agentModel?: string;
  routes: Record<string, WorkflowLlmRoute>;
  complete?: typeof completeWorkflowLlm;
  signal?: AbortSignal;
}): Promise<{ ok: true; output: string } | { ok: false; error: string }> {
  const cap = capabilityForAgentRole(args.agentRole);
  const route =
    pickWorkflowLlmRoute(args.routes, {
      model: args.agentModel,
      capability: cap,
      role: cap,
    }) ?? Object.values(args.routes)[0];
  if (!route) {
    return { ok: false, error: "本机没有可用的模型路由，无法执行 VAS 团队任务" };
  }
  const messages =
    args.task.prompt.length > 0
      ? args.task.prompt
      : [{ role: "user" as const, content: "请回复当前讨论任务。" }];
  const fallbackPrompt = messages.map((m) => m.content).join("\n\n");
  const complete = args.complete ?? completeWorkflowLlm;
  const res = await complete(route, fallbackPrompt, {
    messages,
    signal: args.signal,
  });
  if (!res.ok) {
    return { ok: false, error: res.error.slice(0, ERROR_MAX) || "模型执行失败" };
  }
  const output = res.text.trim().slice(0, RESULT_MAX);
  if (!output) {
    return { ok: false, error: "本机模型返回空内容" };
  }
  return { ok: true, output };
}

type RequestFn = typeof awfRequest;

export interface AwfVasAgentTiming {
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  taskHeartbeatIntervalMs?: number;
}

export class AwfVasAgentService {
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private online = false;

  constructor(
    private readonly userData: string,
    private readonly getAwf: () => AwfSettings,
    private readonly getRoutes: () => Record<string, WorkflowLlmRoute>,
    private readonly request: RequestFn = awfRequest,
    private readonly complete: typeof completeWorkflowLlm = completeWorkflowLlm,
    private readonly timing: AwfVasAgentTiming = {},
  ) {}

  status(): AwfVasAgentStatus {
    return vasAgentStatusFromRecord(readVasAgentRecord(this.userData), this.online);
  }

  halt(): void {
    this.abort?.abort();
    this.abort = null;
    this.online = false;
  }

  stop(): AwfVasAgentStatus {
    this.halt();
    const rec = readVasAgentRecord(this.userData);
    rec.enabled = false;
    writeVasAgentRecord(this.userData, rec);
    return this.status();
  }

  async pair(codeOrQr: string): Promise<AwfVasAgentStatus> {
    const code = parseVasPairingCode(codeOrQr);
    if (!code) {
      const rec = readVasAgentRecord(this.userData);
      rec.lastError = "配对码格式无效，请输入配对码或 awf://pair?code=... 载荷";
      writeVasAgentRecord(this.userData, rec);
      return this.status();
    }
    const awf = this.getAwf();
    if (!awf.baseUrl?.trim()) {
      const rec = readVasAgentRecord(this.userData);
      rec.lastError = "未配置 AWF 平台地址";
      writeVasAgentRecord(this.userData, rec);
      return this.status();
    }
    const res = await this.request(awf, "/api/agent-pairings/claim", {
      method: "POST",
      bearer: "",
      body: { code },
    });
    if (!res.ok) {
      const rec = readVasAgentRecord(this.userData);
      rec.lastError = res.error ?? `配对失败 HTTP ${res.status ?? 0}`;
      writeVasAgentRecord(this.userData, rec);
      return this.status();
    }
    const json = res.json && typeof res.json === "object" ? (res.json as Record<string, unknown>) : {};
    const accessToken = typeof json.access_token === "string" ? json.access_token.trim() : "";
    if (!accessToken) {
      const rec = readVasAgentRecord(this.userData);
      rec.lastError = "平台未返回 Agent 会话 Token";
      writeVasAgentRecord(this.userData, rec);
      return this.status();
    }
    const agent = json.agent && typeof json.agent === "object" ? (json.agent as Record<string, unknown>) : {};
    const nextRec: AwfVasAgentRecord = {
      enabled: true,
      token: accessToken,
      ...(typeof agent.id === "number" ? { agentId: agent.id } : {}),
      ...(typeof agent.name === "string" ? { agentName: agent.name } : {}),
      ...(typeof agent.role === "string" ? { agentRole: agent.role } : {}),
      ...(typeof agent.model === "string" && agent.model ? { model: agent.model } : {}),
      ...(typeof json.expires_at === "string" ? { expiresAt: json.expires_at } : {}),
    };
    writeVasAgentRecord(this.userData, nextRec);
    const verified = readVasAgentRecord(this.userData);
    if (!verified.token) {
      writeVasAgentRecord(this.userData, {
        enabled: false,
        lastError: "Agent 会话 Token 无法加密落盘（safeStorage 不可用），配对未完成",
      });
      return this.status();
    }
    this.startLoop();
    return this.status();
  }

  async start(): Promise<AwfVasAgentStatus> {
    const rec = readVasAgentRecord(this.userData);
    if (!rec.token) {
      rec.enabled = false;
      rec.lastError = "尚未配对 AWF 离线节点，请先输入配对码";
      writeVasAgentRecord(this.userData, rec);
      return this.status();
    }
    const awf = this.getAwf();
    if (!awf.baseUrl?.trim()) {
      rec.enabled = false;
      rec.lastError = "未配置 AWF 平台地址";
      writeVasAgentRecord(this.userData, rec);
      return this.status();
    }
    const session = await this.request(awf, "/api/agent/session", { bearer: rec.token });
    if (!session.ok) {
      if (session.status === 401) {
        this.halt();
        writeVasAgentRecord(this.userData, {
          enabled: false,
          lastError: "Agent 会话已失效或被撤销，请重新配对",
        });
        return this.status();
      }
      rec.enabled = false;
      rec.lastError = session.error ?? `会话校验失败 HTTP ${session.status ?? 0}`;
      writeVasAgentRecord(this.userData, rec);
      return this.status();
    }
    const json = session.json && typeof session.json === "object" ? (session.json as Record<string, unknown>) : {};
    const agent = json.agent && typeof json.agent === "object" ? (json.agent as Record<string, unknown>) : {};
    writeVasAgentRecord(this.userData, {
      ...rec,
      enabled: true,
      ...(typeof agent.id === "number" ? { agentId: agent.id } : {}),
      ...(typeof agent.name === "string" ? { agentName: agent.name } : {}),
      ...(typeof agent.role === "string" ? { agentRole: agent.role } : {}),
      ...(typeof agent.model === "string" && agent.model ? { model: agent.model } : {}),
      ...(typeof json.expires_at === "string" ? { expiresAt: json.expires_at } : {}),
      lastError: undefined,
    });
    this.startLoop();
    return this.status();
  }

  async logout(): Promise<AwfVasAgentStatus> {
    const rec = readVasAgentRecord(this.userData);
    this.halt();
    if (rec.token && this.getAwf().baseUrl?.trim()) {
      await this.request(this.getAwf(), "/api/agent/session/logout", {
        method: "POST",
        bearer: rec.token,
      }).catch(() => undefined);
    }
    writeVasAgentRecord(this.userData, { enabled: false });
    return this.status();
  }

  private startLoop(): void {
    this.abort?.abort();
    this.abort = new AbortController();
    this.online = true;
    this.loop = this.runLoop(this.abort.signal);
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    const pollMs = Math.max(10, this.timing.pollIntervalMs ?? DEFAULT_POLL_MS);
    const heartbeatMs = Math.max(50, this.timing.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS);
    const taskHeartbeatMs = Math.max(50, this.timing.taskHeartbeatIntervalMs ?? DEFAULT_TASK_HEARTBEAT_MS);

    const handleUnauthorized = () => {
      this.online = false;
      writeVasAgentRecord(this.userData, {
        enabled: false,
        lastError: "Agent 会话已失效或被撤销，请重新配对",
      });
      this.abort?.abort();
    };

    const beat = async () => {
      const rec = readVasAgentRecord(this.userData);
      if (!rec.enabled || !rec.token) return;
      const r = await this.request(this.getAwf(), "/api/agent/session/heartbeat", {
        method: "POST",
        bearer: rec.token,
      });
      if (r.ok) {
        const cur = readVasAgentRecord(this.userData);
        if (!cur.token) return;
        cur.lastHeartbeatAt = new Date().toISOString();
        cur.lastError = undefined;
        writeVasAgentRecord(this.userData, cur);
      } else if (r.status === 401) {
        handleUnauthorized();
      } else {
        const cur = readVasAgentRecord(this.userData);
        if (!cur.token) return;
        cur.lastError = r.error ?? `心跳失败 ${r.status ?? 0}`;
        writeVasAgentRecord(this.userData, cur);
      }
    };

    void beat();
    const hbTimer = setInterval(() => {
      if (!signal.aborted) void beat();
    }, heartbeatMs);
    hbTimer.unref?.();

    try {
      while (!signal.aborted) {
        const rec = readVasAgentRecord(this.userData);
        if (!rec.enabled || !rec.token) break;
        const claimed = await this.request(this.getAwf(), "/api/agent/tasks/claim", {
          method: "POST",
          bearer: rec.token,
          timeoutMs: 20_000,
        });
        if (signal.aborted) break;
        if (!claimed.ok) {
          if (claimed.status === 401) {
            handleUnauthorized();
            break;
          }
          rec.lastError = claimed.error ?? `认领任务失败 ${claimed.status ?? 0}`;
          writeVasAgentRecord(this.userData, rec);
          await sleep(pollMs, signal);
          continue;
        }
        if (claimed.status === 204 || !claimed.json) {
          await sleep(pollMs, signal);
          continue;
        }
        const task = parseClaimedVasTask(claimed.json);
        if (!task) {
          await sleep(pollMs, signal);
          continue;
        }

        const taskTimer = setInterval(() => {
          if (signal.aborted) return;
          void this.request(this.getAwf(), `/api/agent/tasks/${encodeURIComponent(task.task_id)}/heartbeat`, {
            method: "POST",
            bearer: rec.token,
          });
        }, taskHeartbeatMs);
        taskTimer.unref?.();

        let result: { ok: true; output: string } | { ok: false; error: string };
        try {
          result = await runVasDiscussionTask({
            task,
            agentRole: rec.agentRole,
            agentModel: rec.model,
            routes: this.getRoutes(),
            complete: this.complete,
            signal,
          });
        } finally {
          clearInterval(taskTimer);
        }
        if (signal.aborted) break;

        const submitted = await this.request(
          this.getAwf(),
          `/api/agent/tasks/${encodeURIComponent(task.task_id)}/result`,
          {
            method: "POST",
            bearer: rec.token,
            body: result.ok ? { result_text: result.output } : { error: result.error },
          },
        );
        const latest = readVasAgentRecord(this.userData);
        if (!latest.token) break;
        if (submitted.status === 401) {
          handleUnauthorized();
          break;
        }
        latest.lastTaskAt = new Date().toISOString();
        latest.lastError = submitted.ok ? undefined : submitted.error ?? `回传结果失败 ${submitted.status ?? 0}`;
        writeVasAgentRecord(this.userData, latest);
      }
    } finally {
      clearInterval(hbTimer);
      this.online = false;
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}
