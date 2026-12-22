/**
 * VAS ControlPlane — 多形态自管理控制面（主进程）。
 * 桌面 / MCP / API / Agent 形态共享此模块；形态命令经 IPC 推到渲染端执行。
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrowserWindow } from "electron";
import type {
  MorphCommand,
  PermissionModePolicy,
  PolicyPatch,
  ShellMorphState,
  SurfaceStatus,
  VasModule,
  VasSurfaceKind,
} from "../shared/shell-morph";
import { isPermissionModePolicy, isVasModule, parseShellMorph } from "../shared/shell-morph";
import { IPC } from "../shared/ipc";

export type { MorphCommand } from "../shared/shell-morph";

export interface ControlPlaneConfig {
  api: { enabled: boolean; port: number; token: string };
  mcp: { enabled: boolean };
  agent: { enabled: boolean };
  /** enabled 表面异常退出后自动拉起（默认开；仅影响本机 loopback API 等） */
  autoRestart: { enabled: boolean; intervalMs: number };
}

export interface ControlPlaneSnapshot {
  config: ControlPlaneConfig;
  surfaces: SurfaceStatus[];
  morphBySession: Record<string, ShellMorphState>;
  pendingCommands: MorphCommand[];
}

const DEFAULT_CONFIG: ControlPlaneConfig = {
  api: { enabled: false, port: 3920, token: "" },
  mcp: { enabled: false },
  agent: { enabled: false },
  autoRestart: { enabled: true, intervalMs: 5000 },
};

function configPath(userData: string): string {
  return path.join(userData, "control-plane.json");
}

function morphPath(userData: string): string {
  return path.join(userData, "shell-morph.json");
}

export function loadControlPlaneConfig(userData: string): ControlPlaneConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(userData), "utf8")) as Partial<ControlPlaneConfig>;
    const intervalRaw = raw.autoRestart?.intervalMs;
    return {
      api: {
        enabled: raw.api?.enabled === true,
        port: typeof raw.api?.port === "number" && raw.api.port > 0 ? Math.floor(raw.api.port) : 3920,
        token: typeof raw.api?.token === "string" ? raw.api.token : "",
      },
      mcp: { enabled: raw.mcp?.enabled === true },
      agent: { enabled: raw.agent?.enabled === true },
      autoRestart: {
        enabled: raw.autoRestart?.enabled !== false,
        intervalMs:
          typeof intervalRaw === "number" && intervalRaw >= 1000
            ? Math.floor(intervalRaw)
            : DEFAULT_CONFIG.autoRestart.intervalMs,
      },
    };
  } catch {
    return {
      ...DEFAULT_CONFIG,
      api: { ...DEFAULT_CONFIG.api },
      mcp: { ...DEFAULT_CONFIG.mcp },
      agent: { ...DEFAULT_CONFIG.agent },
      autoRestart: { ...DEFAULT_CONFIG.autoRestart },
    };
  }
}

export function saveControlPlaneConfig(userData: string, cfg: ControlPlaneConfig): ControlPlaneConfig {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(configPath(userData), JSON.stringify(cfg, null, 2), "utf8");
  return cfg;
}

export function loadMorphMirror(userData: string): Record<string, ShellMorphState> {
  try {
    const raw = JSON.parse(fs.readFileSync(morphPath(userData), "utf8")) as Record<string, unknown>;
    const out: Record<string, ShellMorphState> = {};
    for (const [id, v] of Object.entries(raw ?? {})) {
      const m = parseShellMorph(v, id);
      if (m) out[id] = m;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveMorphMirror(userData: string, map: Record<string, ShellMorphState>): void {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(morphPath(userData), JSON.stringify(map, null, 2), "utf8");
}

export type ControlPlanePromptFn = (sessionId: string, text: string) => Promise<{ ok: boolean; error?: string }>;
export type ControlPlaneListSessionsFn = () => Array<{ sessionId: string; title: string; cwd: string; kernel: string }>;

export class ControlPlane {
  private config: ControlPlaneConfig;
  private morphBySession: Record<string, ShellMorphState>;
  private pending: MorphCommand[] = [];
  private apiRunning = false;
  private apiEndpoint: string | null = null;
  private getWindow: () => BrowserWindow | null = () => null;
  private promptFn: ControlPlanePromptFn | null = null;
  private listSessionsFn: ControlPlaneListSessionsFn | null = () => [];

  constructor(private readonly userData: string) {
    this.config = loadControlPlaneConfig(userData);
    this.morphBySession = loadMorphMirror(userData);
  }

  bind(opts: {
    getWindow: () => BrowserWindow | null;
    prompt?: ControlPlanePromptFn;
    listSessions?: ControlPlaneListSessionsFn;
  }): void {
    this.getWindow = opts.getWindow;
    this.promptFn = opts.prompt ?? null;
    this.listSessionsFn = opts.listSessions ?? (() => []);
  }

  snapshot(): ControlPlaneSnapshot {
    return {
      config: this.config,
      surfaces: this.surfaceStatuses(),
      morphBySession: { ...this.morphBySession },
      pendingCommands: this.pending.slice(),
    };
  }

  surfaceStatuses(): SurfaceStatus[] {
    return [
      {
        kind: "desktop",
        enabled: true,
        running: Boolean(this.getWindow()?.isDestroyed() === false),
        detail: "Electron UI",
      },
      {
        kind: "api",
        enabled: this.config.api.enabled,
        running: this.apiRunning,
        endpoint: this.apiEndpoint ?? undefined,
        detail: this.apiRunning ? "loopback HTTP" : "stopped",
      },
      {
        kind: "mcp",
        enabled: this.config.mcp.enabled,
        // MCP 经 loopback API 调 ControlPlane；enabled 但 API 未起则不算 running
        running: this.config.mcp.enabled && this.apiRunning,
        // running = adapter ready（API 可达），非独立 MCP 进程存活
        detail: !this.config.mcp.enabled
          ? "disabled"
          : this.apiRunning
            ? "adapter ready（经 API，非托管进程；vas-shell → ControlPlane）"
            : "enabled · waiting API",
        endpoint: this.apiEndpoint ?? undefined,
      },
      {
        kind: "agent",
        enabled: this.config.agent.enabled,
        running: this.config.agent.enabled && this.apiRunning,
        // running = adapter ready（API 可达），非伪装独立 agent 进程
        detail: !this.config.agent.enabled
          ? "disabled"
          : this.apiRunning
            ? "adapter ready（经 API，非托管进程；stdio/HTTP agent → ControlPlane）"
            : "enabled · waiting API",
        endpoint: this.apiEndpoint ?? undefined,
      },
    ];
  }

  ensureApiToken(): string {
    if (!this.config.api.token) {
      this.config.api.token = randomBytes(24).toString("hex");
      saveControlPlaneConfig(this.userData, this.config);
    }
    return this.config.api.token;
  }

  applyConfig(patch: Partial<ControlPlaneConfig>): ControlPlaneConfig {
    this.config = saveControlPlaneConfig(this.userData, {
      api: {
        enabled: patch.api?.enabled ?? this.config.api.enabled,
        port: patch.api?.port ?? this.config.api.port,
        token: patch.api?.token ?? this.config.api.token,
      },
      mcp: { enabled: patch.mcp?.enabled ?? this.config.mcp.enabled },
      agent: { enabled: patch.agent?.enabled ?? this.config.agent.enabled },
      autoRestart: {
        enabled: patch.autoRestart?.enabled ?? this.config.autoRestart.enabled,
        intervalMs: patch.autoRestart?.intervalMs ?? this.config.autoRestart.intervalMs,
      },
    });
    if (this.config.api.enabled) this.ensureApiToken();
    return this.config;
  }

  setApiRuntime(running: boolean, endpoint: string | null): void {
    this.apiRunning = running;
    this.apiEndpoint = endpoint;
  }

  upsertMorph(state: ShellMorphState): void {
    this.morphBySession[state.sessionId] = state;
    saveMorphMirror(this.userData, this.morphBySession);
  }

  getMorph(sessionId: string): ShellMorphState | null {
    return this.morphBySession[sessionId] ?? null;
  }

  enqueueMorph(cmd: Omit<MorphCommand, "id" | "ts">): MorphCommand {
    const full: MorphCommand = {
      ...cmd,
      id: `mc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      ts: Date.now(),
    };
    this.pending.push(full);
    if (this.pending.length > 100) this.pending = this.pending.slice(-80);
    this.broadcast(full);
    return full;
  }

  arm(sessionId: string, module: VasModule, opts?: { templateId?: string }): MorphCommand {
    if (!isVasModule(module)) throw new Error(`unknown module: ${String(module)}`);
    return this.enqueueMorph({
      op: "arm",
      sessionId,
      module,
      templateId: opts?.templateId,
    });
  }

  reduce(sessionId: string, to: "chat" | VasModule = "chat"): MorphCommand {
    return this.enqueueMorph({ op: "reduce", sessionId, to });
  }

  applyTemplate(sessionId: string, templateId: string): MorphCommand {
    return this.enqueueMorph({ op: "applyTemplate", sessionId, templateId });
  }

  setFocus(sessionId: string, focus: VasModule): MorphCommand {
    if (!isVasModule(focus)) throw new Error(`unknown focus: ${String(focus)}`);
    return this.enqueueMorph({ op: "setFocus", sessionId, focus });
  }

  /**
   * applyPatch 入队到渲染端；需用户在 MorphPatchModal 确认后才真正 apply / ack。
   * HTTP/MCP 返回 command 仅表示「已提出」，不表示已生效。
   */
  applyPatch(
    sessionId: string,
    patch: Pick<ShellMorphState, "modules" | "focus" | "templateId">,
  ): MorphCommand {
    return this.enqueueMorph({ op: "applyPatch", sessionId, patch });
  }

  /**
   * setPolicy 入队到渲染端；需用户在 PolicyPatchModal 确认后才真正 apply / ack。
   * HTTP/MCP/Agent 返回 command 仅表示「已提出」，不表示已生效。
   */
  setPolicy(
    sessionId: string,
    policy: PolicyPatch["proposed"],
    reason?: string,
  ): MorphCommand {
    if (policy.permissionMode !== undefined && !isPermissionModePolicy(policy.permissionMode)) {
      throw new Error(`invalid permissionMode: ${String(policy.permissionMode)}`);
    }
    if (policy.permissionMode === undefined) {
      throw new Error("policy.permissionMode required");
    }
    return this.enqueueMorph({
      op: "setPolicy",
      sessionId,
      policy: { permissionMode: policy.permissionMode as PermissionModePolicy },
      reason,
    });
  }

  ackCommand(id: string): void {
    this.pending = this.pending.filter((c) => c.id !== id);
  }

  async prompt(sessionId: string, text: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.promptFn) return { ok: false, error: "prompt not bound" };
    return this.promptFn(sessionId, text);
  }

  listSessions(): Array<{ sessionId: string; title: string; cwd: string; kernel: string }> {
    return this.listSessionsFn?.() ?? [];
  }

  status(): { ok: true } & ControlPlaneSnapshot {
    return { ok: true, ...this.snapshot() };
  }

  startSurface(kind: VasSurfaceKind): ControlPlaneSnapshot {
    if (kind === "desktop") return this.snapshot();
    if (kind === "api") {
      this.applyConfig({ api: { ...this.config.api, enabled: true } });
    } else if (kind === "mcp") {
      this.applyConfig({ mcp: { enabled: true } });
      // MCP 依赖 API；自动启用
      if (!this.config.api.enabled) this.applyConfig({ api: { ...this.config.api, enabled: true } });
    } else if (kind === "agent") {
      this.applyConfig({ agent: { enabled: true } });
      if (!this.config.api.enabled) this.applyConfig({ api: { ...this.config.api, enabled: true } });
    }
    return this.snapshot();
  }

  stopSurface(kind: VasSurfaceKind): ControlPlaneSnapshot {
    if (kind === "desktop") return this.snapshot();
    if (kind === "api") this.applyConfig({ api: { ...this.config.api, enabled: false } });
    if (kind === "mcp") this.applyConfig({ mcp: { enabled: false } });
    if (kind === "agent") this.applyConfig({ agent: { enabled: false } });
    return this.snapshot();
  }

  private broadcast(cmd: MorphCommand): void {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send(IPC.controlPlaneEvent, { type: "morph.command", command: cmd });
  }
}
