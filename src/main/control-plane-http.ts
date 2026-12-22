/**
 * VAS ControlPlane HTTP — loopback API 形态（默认 127.0.0.1）。
 * 与 workflow OpenAI HTTP 并列；供 MCP / Agent / 外部客户端同源调用。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ControlPlane } from "./control-plane";
import { httpErrorStatus, readHttpBody, safeTokenEqual } from "./http-security";
import { peerIdFromHeaders } from "../shared/discovery-policy";
import {
  gateDiscoveryRequest,
  isResourceDiscoveryPath,
  RESOURCE_DISCOVERY_PATHS,
  serveDiscover,
  serveInvoke,
  serveManifest,
  type ResourceDiscoveryServerDeps,
} from "./resource-discovery-server";
import {
  isPermissionModePolicy,
  isVasModule,
  type VasModule,
  type VasSurfaceKind,
} from "../shared/shell-morph";

const BIND_HOST = "127.0.0.1";

function json(res: ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(raw),
  });
  res.end(raw);
}

function unauthorized(res: ServerResponse): void {
  json(res, 401, { error: "unauthorized" });
}

export class ControlPlaneHttpServer {
  private server: Server | null = null;
  private actualPort: number | null = null;
  private lastError: string | null = null;
  /** 用户主动 stop/halt 时为 true，抑制自动重启 */
  private intentionalStop = false;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private failStreak = 0;

  /**
   * @param resourceDiscovery 资源发现端点的依赖。缺省 = 不提供该端点（返回 404）。
   *   挂在这里而不是另起监听器，是为了复用 ControlPlane 已有的 Bearer 鉴权、
   *   看门狗与 loopback 绑定 —— 见 resource-discovery-server.ts 头注释。
   */
  constructor(
    private readonly plane: ControlPlane,
    private readonly resourceDiscovery?: ResourceDiscoveryServerDeps,
  ) {
    this.ensureWatchdog();
  }

  status(): {
    listening: boolean;
    bindHost: string;
    port: number;
    actualPort: number | null;
    baseUrl: string | null;
    lastError: string | null;
    autoRestart: boolean;
    failStreak: number;
  } {
    const snap = this.plane.snapshot();
    const listening = Boolean(this.server?.listening);
    const port = this.actualPort ?? snap.config.api.port;
    return {
      listening,
      bindHost: BIND_HOST,
      port: snap.config.api.port,
      actualPort: listening ? port : null,
      baseUrl: listening ? `http://${BIND_HOST}:${port}` : null,
      lastError: this.lastError,
      autoRestart: snap.config.autoRestart.enabled,
      failStreak: this.failStreak,
    };
  }

  async syncFromConfig(): Promise<void> {
    this.ensureWatchdog();
    const enabled = this.plane.snapshot().config.api.enabled;
    if (enabled) await this.start();
    else await this.stop();
  }

  async start(): Promise<ReturnType<ControlPlaneHttpServer["status"]>> {
    this.intentionalStop = false;
    const cfg = this.plane.snapshot().config.api;
    if (this.server?.listening) {
      if (this.actualPort === cfg.port) return this.status();
      await this.stop();
      this.intentionalStop = false;
    } else if (this.server) {
      try {
        this.server.close();
      } catch {
        /* ignore */
      }
      this.server = null;
    }
    if (!cfg.enabled) {
      this.plane.setApiRuntime(false, null);
      return this.status();
    }
    this.plane.ensureApiToken();
    this.lastError = null;
    const server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => {
      server.once("error", (err) => {
        this.lastError = String(err);
        this.server = null;
        this.actualPort = null;
        this.plane.setApiRuntime(false, null);
        this.failStreak += 1;
        this.scheduleAutoRestart("listen-error");
        resolve();
      });
      server.listen(cfg.port, BIND_HOST, () => {
        const addr = server.address() as AddressInfo | null;
        this.actualPort = addr?.port ?? cfg.port;
        this.server = server;
        this.failStreak = 0;
        this.plane.setApiRuntime(true, `http://${BIND_HOST}:${this.actualPort}`);
        // 意外 close（非 intentionalStop）时触发自动重启
        server.once("close", () => {
          if (this.server === server) {
            this.server = null;
            this.actualPort = null;
            this.plane.setApiRuntime(false, null);
          }
          if (!this.intentionalStop && this.plane.snapshot().config.api.enabled) {
            this.failStreak += 1;
            this.lastError = this.lastError ?? "API server closed unexpectedly";
            this.scheduleAutoRestart("unexpected-close");
          }
        });
        resolve();
      });
    });
    return this.status();
  }

  async stop(): Promise<ReturnType<ControlPlaneHttpServer["status"]>> {
    this.intentionalStop = true;
    this.clearRestartTimer();
    const srv = this.server;
    this.server = null;
    this.actualPort = null;
    if (srv) await new Promise<void>((resolve) => srv.close(() => resolve()));
    this.plane.setApiRuntime(false, null);
    return this.status();
  }

  halt(): void {
    this.intentionalStop = true;
    this.clearRestartTimer();
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    this.server?.close();
    this.server = null;
    this.actualPort = null;
    this.plane.setApiRuntime(false, null);
  }

  /** 供单测：立即尝试一次守护拉起 */
  async tickWatchdog(): Promise<void> {
    await this.maybeRestart("watchdog-tick");
  }

  private ensureWatchdog(): void {
    if (this.watchdog) return;
    const interval = Math.max(1000, this.plane.snapshot().config.autoRestart.intervalMs);
    this.watchdog = setInterval(() => {
      void this.maybeRestart("watchdog");
    }, interval);
    // 不阻止进程退出
    if (typeof this.watchdog === "object" && "unref" in this.watchdog) {
      this.watchdog.unref();
    }
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private scheduleAutoRestart(_reason: string): void {
    if (this.intentionalStop) return;
    const cfg = this.plane.snapshot().config;
    if (!cfg.api.enabled || !cfg.autoRestart.enabled) return;
    if (this.restartTimer) return;
    const base = Math.max(1000, cfg.autoRestart.intervalMs);
    const delay = Math.min(60_000, base * Math.max(1, this.failStreak));
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.maybeRestart("scheduled");
    }, delay);
    if (typeof this.restartTimer === "object" && "unref" in this.restartTimer) {
      this.restartTimer.unref();
    }
  }

  private async maybeRestart(_reason: string): Promise<void> {
    if (this.intentionalStop) return;
    const cfg = this.plane.snapshot().config;
    if (!cfg.api.enabled || !cfg.autoRestart.enabled) return;
    if (this.server?.listening) return;
    await this.start();
  }

  private auth(req: IncomingMessage): boolean {
    const token = this.plane.snapshot().config.api.token;
    if (!token) return false;
    return safeTokenEqual(req.headers.authorization ?? "", `Bearer ${token}`);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${BIND_HOST}`);
    const method = (req.method ?? "GET").toUpperCase();

    if (url.pathname === "/health") {
      json(res, 200, { ok: true, service: "vas-control-plane" });
      return;
    }

    if (!this.auth(req)) {
      unauthorized(res);
      return;
    }

    // 资源发现（.well-known 在鉴权之后 —— 它同样泄露本机能力，不该裸奔）
    if (this.resourceDiscovery && isResourceDiscoveryPath(url.pathname)) {
      await this.handleResourceDiscovery(method, url.pathname, req, res);
      return;
    }

    try {
      if (method === "GET" && url.pathname === "/v1/status") {
        json(res, 200, this.plane.status());
        return;
      }
      if (method === "GET" && url.pathname === "/v1/sessions") {
        json(res, 200, { sessions: this.plane.listSessions() });
        return;
      }
      if (method === "GET" && url.pathname === "/v1/surfaces") {
        json(res, 200, { surfaces: this.plane.surfaceStatuses() });
        return;
      }
      if (method === "POST" && url.pathname.startsWith("/v1/surfaces/") && url.pathname.endsWith("/start")) {
        const kind = url.pathname.split("/")[3] as VasSurfaceKind;
        json(res, 200, this.plane.startSurface(kind));
        await this.syncFromConfig();
        return;
      }
      if (method === "POST" && url.pathname.startsWith("/v1/surfaces/") && url.pathname.endsWith("/stop")) {
        const kind = url.pathname.split("/")[3] as VasSurfaceKind;
        json(res, 200, this.plane.stopSurface(kind));
        await this.syncFromConfig();
        return;
      }
      if (method === "POST" && url.pathname === "/v1/morph/arm") {
        const body = JSON.parse((await readHttpBody(req)) || "{}") as {
          sessionId?: string;
          module?: string;
          templateId?: string;
        };
        if (!body.sessionId || !isVasModule(body.module)) {
          json(res, 400, { error: "sessionId and valid module required" });
          return;
        }
        const cmd = this.plane.arm(body.sessionId, body.module as VasModule, {
          templateId: body.templateId,
        });
        json(res, 200, { ok: true, command: cmd });
        return;
      }
      if (method === "POST" && url.pathname === "/v1/morph/reduce") {
        const body = JSON.parse((await readHttpBody(req)) || "{}") as {
          sessionId?: string;
          to?: string;
        };
        if (!body.sessionId) {
          json(res, 400, { error: "sessionId required" });
          return;
        }
        const to = body.to && isVasModule(body.to) ? body.to : "chat";
        const cmd = this.plane.reduce(body.sessionId, to === "chat" ? "chat" : to);
        json(res, 200, { ok: true, command: cmd });
        return;
      }
      if (method === "POST" && url.pathname === "/v1/morph/template") {
        const body = JSON.parse((await readHttpBody(req)) || "{}") as {
          sessionId?: string;
          templateId?: string;
        };
        if (!body.sessionId || !body.templateId) {
          json(res, 400, { error: "sessionId and templateId required" });
          return;
        }
        const cmd = this.plane.applyTemplate(body.sessionId, body.templateId);
        json(res, 200, { ok: true, command: cmd });
        return;
      }
      if (method === "POST" && url.pathname === "/v1/morph/focus") {
        const body = JSON.parse((await readHttpBody(req)) || "{}") as {
          sessionId?: string;
          focus?: string;
        };
        if (!body.sessionId || !isVasModule(body.focus)) {
          json(res, 400, { error: "sessionId and valid focus required" });
          return;
        }
        const cmd = this.plane.setFocus(body.sessionId, body.focus);
        json(res, 200, { ok: true, command: cmd });
        return;
      }
      if (method === "POST" && url.pathname === "/v1/morph/patch") {
        // 入队提出 morph patch；渲染端确认后才 apply / ack（非静默生效）
        const body = JSON.parse((await readHttpBody(req)) || "{}") as {
          sessionId?: string;
          modules?: string[];
          focus?: string;
          templateId?: string;
        };
        if (!body.sessionId || !isVasModule(body.focus) || !Array.isArray(body.modules)) {
          json(res, 400, { error: "sessionId, modules[], and valid focus required" });
          return;
        }
        const modules = body.modules.filter(isVasModule);
        if (modules.length === 0) {
          json(res, 400, { error: "modules must include at least one valid VasModule" });
          return;
        }
        const cmd = this.plane.applyPatch(body.sessionId, {
          modules,
          focus: body.focus,
          templateId: body.templateId,
        });
        json(res, 200, {
          ok: true,
          command: cmd,
          pendingConfirm: true,
          note: "applyPatch enqueued; desktop user must confirm before apply/ack",
        });
        return;
      }
      if (method === "POST" && url.pathname === "/v1/policy") {
        // 入队提出策略 patch；渲染端 PolicyPatchModal 确认后才 apply / ack
        const body = JSON.parse((await readHttpBody(req)) || "{}") as {
          sessionId?: string;
          permissionMode?: string;
          reason?: string;
        };
        if (!body.sessionId || !isPermissionModePolicy(body.permissionMode)) {
          json(res, 400, {
            error: "sessionId and valid permissionMode (default|auto-accept|readonly) required",
          });
          return;
        }
        const cmd = this.plane.setPolicy(
          body.sessionId,
          { permissionMode: body.permissionMode },
          typeof body.reason === "string" ? body.reason : undefined,
        );
        json(res, 200, {
          ok: true,
          command: cmd,
          pendingConfirm: true,
          note: "setPolicy enqueued; desktop user must confirm before apply/ack",
        });
        return;
      }
      if (method === "POST" && url.pathname === "/v1/prompt") {
        const body = JSON.parse((await readHttpBody(req)) || "{}") as {
          sessionId?: string;
          text?: string;
        };
        if (!body.sessionId || typeof body.text !== "string") {
          json(res, 400, { error: "sessionId and text required" });
          return;
        }
        const r = await this.plane.prompt(body.sessionId, body.text);
        json(res, r.ok ? 200 : 500, r);
        return;
      }
      json(res, 404, { error: "not found" });
    } catch (err) {
      json(res, httpErrorStatus(err), { error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** `/.well-known/vas-resource/v1/{manifest,discover,invoke}`。 */
  private async handleResourceDiscovery(
    method: string,
    pathname: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const deps = this.resourceDiscovery;
    if (!deps) {
      json(res, 404, { code: "not-found", message: "resource discovery 未启用" });
      return;
    }

    const KNOWN = new Set<string>([
      RESOURCE_DISCOVERY_PATHS.manifest,
      RESOURCE_DISCOVERY_PATHS.discover,
      RESOURCE_DISCOVERY_PATHS.invoke,
    ]);
    // **路径判定必须在方法判定之前**：否则 `GET /.well-known/.../nope` 会回 405，
    // 等于把这个前缀的存在性泄露出去（而未知路径本就该是 404）。
    if (!KNOWN.has(pathname)) {
      json(res, 404, { code: "not-found", message: "unknown resource discovery path" });
      return;
    }

    const gate = gateDiscoveryRequest(deps, peerIdFromHeaders(req.headers));
    if (!gate.ok) {
      json(res, gate.httpStatus, { code: gate.code, message: gate.message });
      return;
    }

    if (method === "GET" && pathname === RESOURCE_DISCOVERY_PATHS.manifest) {
      try {
        json(res, 200, await serveManifest(deps));
      } catch (err) {
        json(res, 500, { code: "internal", message: String(err).slice(0, 300) });
      }
      return;
    }

    if (method !== "POST") {
      json(res, 405, { code: "protocol", message: "method not allowed" });
      return;
    }

    let body: unknown;
    try {
      const raw = await readHttpBody(req);
      body = raw ? JSON.parse(raw) : {};
    } catch (err) {
      const status = httpErrorStatus(err, 400);
      json(res, status, {
        code: "protocol",
        message: status === 413 ? "request body too large" : "请求体不是合法 JSON",
      });
      return;
    }

    if (pathname === RESOURCE_DISCOVERY_PATHS.discover) {
      const out = serveDiscover(body, deps);
      if (!out.ok) {
        json(res, 400, { code: out.error, message: out.message });
        return;
      }
      json(res, 200, out.value);
      return;
    }

    if (pathname === RESOURCE_DISCOVERY_PATHS.invoke) {
      const out = await serveInvoke(body, deps);
      if (!out.ok) {
        json(res, out.error === "not-found" ? 404 : 400, { code: out.error, message: out.message });
        return;
      }
      json(res, 200, out.value);
      return;
    }
  }
}
