/**
 * VasDaemonCore — Headless JSON-RPC 2.0 后端核心。
 *
 * 直接装配真实的 `SettingsStore`、`WorkspaceManager`、`SessionManager`、
 * `probeKernels` / `buildStartArgs` 与 `session-archive`，让 GPUI 前端无需
 * Electron 即可驱动全部 12+ 内核及内置 Mock 演示内核。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentEvent,
  ContentBlock,
  EffortLevel,
  KernelAvailability,
  KernelId,
} from "../shared/protocol";
import { isBuiltinKernelId, isCustomKernelId } from "../shared/protocol";
import type { Settings } from "../shared/settings";
import { isValidWorkflowName, PROJECT_WORKFLOW_DIR } from "../shared/workflow-scope";
import { createNodeHostPlatform, type HostPlatform } from "./host-platform";
import { SettingsStore } from "./settings";
import { WorkspaceManager } from "./workspace-backend";
import { SessionManager } from "./session-manager";
import { buildStartArgs, mockAgentFile, probeKernels } from "./kernels/registry";
import { catalogModelsForKernel } from "./kernels/model-catalog";
import { AcpKernelAdapter } from "./kernels/acp/adapter";
import { assertInsideCwd } from "./kernels/acp/fs-guard";
import { deleteArchive, listArchives, loadArchive } from "./session-archive";
import { readGitInfo } from "./project-info";
import { readGitDiff, readGitStatus } from "./git-porcelain";
import { clearPermissionMode, getPermissionMode, setPermissionMode, type SessionPermissionMode } from "./permission-mode";
import { deleteNote, listNotes, readNote, writeNote } from "./notes";
import { deleteGlobalWorkflow, listGlobalWorkflows, readGlobalWorkflow, writeGlobalWorkflow } from "./workflow-global-store";
import { applyWorkflowTemplate, listWorkflowTemplates } from "./workflow-templates";
import { createUsageLedger } from "./usage-ledger";
import { createConsoleManager, openExternalTerminal, type ConsoleManager } from "./shell-entry";
import { KnowledgeStore } from "./knowledge-store";
import type { KnowledgeChunk, KnowledgeDocument, KnowledgeScope } from "../shared/knowledge";
import { StudyStateStore } from "./study-state-store";
import { discoverSkills } from "./skills";
import { probeMcpServer } from "./mcp";
import { listCheckpoints, rewind as rewindCheckpoints } from "./checkpoints";
import { initAuditLog, readRecentAudit } from "./audit-log";
import { listTrash, purgeTrash, restoreFromTrash } from "./trash";
import { clearAllArchives, clearAllCheckpoints, clearAuditLog, getWorkspaceStats } from "./workspace-stats";
import { createAutomationScheduler, describeSchedule, sanitizeRule, type AutomationScheduler } from "./automations";
import { configureVasAgentHistoryStore, getVasAgentHistory, parseVasAgentMode, resetVasAgentHistory, runVasAgentChat } from "./vas-agent";
import { resolveActivePersonality, resolveVasAgentPersonalities } from "../shared/vas-agent-personality";
import { loadWorkflowSettings } from "./workflow-settings";
import { discoverPlugins, uninstallPlugin } from "./plugins";
import { queryProjectIssues } from "./task-query";
import { buildWorkflowLlmRoutes, completeWorkflowLlm } from "./workflow-llm";

const execFileAsync = promisify(execFile);

export const DAEMON_PROTOCOL_VERSION = 1;

export interface RpcRequestFrame {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface RpcResponseFrame {
  jsonrpc: "2.0";
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface RpcNotificationFrame {
  jsonrpc: "2.0";
  method: string;
  params: unknown;
}

export type DaemonEventSink = (notification: RpcNotificationFrame) => void;

function isValidKernelId(v: unknown): v is KernelId {
  return isBuiltinKernelId(v) || isCustomKernelId(v);
}

/**
 * 内置 Mock 演示会话包装（通过真实 AcpKernelAdapter 运行 resources/mock-agent.mjs，
 * 与真实 SessionManager 共用同一条 `agent/event` 序列化推送管道）。
 */
interface MockSessionEntry {
  sessionId: string;
  cwd: string;
  title: string;
  createdAt: number;
  adapter: AcpKernelAdapter;
  unsubscribe: () => void;
}

export class VasDaemonCore {
  readonly host: HostPlatform;
  readonly settingsStore: SettingsStore;
  readonly workspaceManager: WorkspaceManager;
  readonly sessionManager: SessionManager;

  private readonly eventSink: DaemonEventSink;
  private readonly seqBySession = new Map<string, number>();
  private readonly mockSessions = new Map<string, MockSessionEntry>();
  private readonly consoleManager: ConsoleManager;
  private readonly automationScheduler: AutomationScheduler;

  constructor(host: HostPlatform, eventSink: DaemonEventSink) {
    this.host = host;
    this.eventSink = eventSink;
    initAuditLog(host.userDataDir);
    configureVasAgentHistoryStore(host.userDataDir);
    this.settingsStore = new SettingsStore(
      path.join(host.userDataDir, "settings.json"),
      host.locale,
      host.crypto,
    );
    this.workspaceManager = new WorkspaceManager({
      getSettings: () => this.settingsStore.get(),
      userDataDir: host.userDataDir,
    });
    this.sessionManager = new SessionManager(
      (sessionId, event) => this.emitAgentEvent(sessionId, event),
      undefined,
      undefined,
      undefined,
      this.workspaceManager,
    );
    this.consoleManager = createConsoleManager((ev) => {
      this.eventSink({
        jsonrpc: "2.0",
        method: "shell/event",
        params: ev,
      });
    });
    this.automationScheduler = createAutomationScheduler(host.userDataDir, {
      run: async (rule) => {
        const kernel = rule.workflowName ? "workflow" : "mock";
        const created = await this.handleRequest({
          jsonrpc: "2.0",
          id: `auto-${Date.now()}`,
          method: "session/create",
          params: { kernel, cwd: rule.cwd, title: `[自动] ${rule.name}` },
        });
        if (created.error) throw new Error(created.error.message);
        const sessionId = (created.result as { sessionId: string }).sessionId;
        const promptText = rule.prompt || `请运行工作流 ${rule.workflowName}`;
        void this.handleRequest({
          jsonrpc: "2.0",
          id: `auto-prompt-${Date.now()}`,
          method: "session/prompt",
          params: { sessionId, text: promptText },
        });
        return { sessionId };
      },
      notify: (_level, _message) => {},
    });
  }

  private knowledgeStoreFor(cwd?: string): KnowledgeStore {
    return new KnowledgeStore({
      globalRoot: path.join(this.host.userDataDir, "kb"),
      projectRoot: cwd ? path.join(path.resolve(cwd), ".vca", "kb") : undefined,
      teamRoot: path.join(this.host.userDataDir, "kb-team", "default"),
    });
  }

  private emitAgentEvent(sessionId: string, event: AgentEvent): void {
    const nextSeq = (this.seqBySession.get(sessionId) ?? 0) + 1;
    this.seqBySession.set(sessionId, nextSeq);
    this.eventSink({
      jsonrpc: "2.0",
      method: "agent/event",
      params: {
        protocolVersion: DAEMON_PROTOCOL_VERSION,
        sessionId,
        epoch: 1,
        seq: nextSeq,
        event,
      },
    });
  }

  listKernels(): KernelAvailability[] {
    const real = probeKernels(this.settingsStore.get());
    const mockItem: KernelAvailability = {
      kernel: "mock" as KernelId,
      label: "Mock ACP (内置演示)",
      protocol: "acp",
      available: true,
      defaultCommand: "node resources/mock-agent.mjs",
    };
    return [...real, mockItem];
  }

  async handleRequest(req: RpcRequestFrame): Promise<RpcResponseFrame> {
    const { id, method } = req;
    const params = req.params ?? {};

    try {
      switch (method) {
        case "daemon/ping":
          return {
            jsonrpc: "2.0",
            id,
            result: {
              ok: true,
              protocolVersion: DAEMON_PROTOCOL_VERSION,
              pid: process.pid,
              mode: "vas-daemon-core",
              userDataDir: this.host.userDataDir,
            },
          };

        case "kernel/list":
          return { jsonrpc: "2.0", id, result: this.listKernels() };

        case "settings/get":
          return { jsonrpc: "2.0", id, result: this.settingsStore.getForRenderer() };

        case "settings/set": {
          const patch = (params.patch ?? params) as Partial<Settings>;
          this.settingsStore.update(patch);
          return { jsonrpc: "2.0", id, result: this.settingsStore.getForRenderer() };
        }

        case "session/list": {
          const realList = this.sessionManager.list().map((s) => ({
            sessionId: s.sessionId,
            kernel: s.kernel,
            cwd: s.cwd,
            title: s.title,
            createdAt: s.createdAt,
          }));
          const mockList = [...this.mockSessions.values()].map((m) => ({
            sessionId: m.sessionId,
            kernel: "mock",
            cwd: m.cwd,
            title: m.title,
            createdAt: m.createdAt,
          }));
          return { jsonrpc: "2.0", id, result: [...mockList, ...realList] };
        }

        case "session/create": {
          const rawKernel = String(params.kernel ?? "mock");
          const cwd = String(params.cwd ?? this.host.appRoot);
          const title = typeof params.title === "string" ? params.title : undefined;
          const model = typeof params.model === "string" ? params.model : undefined;
          const mode = typeof params.mode === "string" ? params.mode : undefined;
          const resumeKernelSession =
            typeof params.resumeKernelSession === "string" ? params.resumeKernelSession : undefined;

          if (rawKernel === "mock") {
            const meta = await this.createMockSession(cwd, title);
            return { jsonrpc: "2.0", id, result: meta };
          }

          if (!isValidKernelId(rawKernel)) {
            return { jsonrpc: "2.0", id, error: { code: -32602, message: `invalid kernel: ${rawKernel}` } };
          }

          const settings = this.settingsStore.get();
          const buildOpts = (targetCwd: string) => {
            const built = buildStartArgs(
              rawKernel,
              {
                cwd: targetCwd,
                projectCwd: cwd,
                model,
                resumeKernelSession,
                workflowSettingsFile: path.join(this.host.userDataDir, "workflow", "settings.json"),
              },
              settings,
              this.host.appRoot,
              this.host.isPackaged,
              this.host.resourcesPath,
            );
            return {
              cwd: targetCwd,
              kernel: rawKernel,
              args: built.args,
              env: built.env,
              program: built.program,
              model,
              mode,
              resumeKernelSession,
              catalogModels: catalogModelsForKernel(rawKernel, settings),
            };
          };

          const created = await this.sessionManager.create({
            kernel: rawKernel,
            cwd,
            title,
            model,
            mode,
            resumeKernelSession,
            startOptions: buildOpts(cwd),
            startOptionsForCwd: buildOpts,
          });

          const listItem = this.sessionManager.list().find((s) => s.sessionId === created.sessionId);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              sessionId: created.sessionId,
              kernel: rawKernel,
              cwd: created.cwd,
              title: listItem?.title ?? `${rawKernel} (${path.basename(created.cwd) || created.cwd})`,
              createdAt: listItem?.createdAt ?? Date.now(),
            },
          };
        }

        case "session/prompt": {
          const sessionId = String(params.sessionId ?? "");
          const blocks = Array.isArray(params.blocks) ? (params.blocks as ContentBlock[]) : [];
          const mock = this.mockSessions.get(sessionId);
          if (mock) {
            void this.runMockPrompt(mock, blocks);
            return { jsonrpc: "2.0", id, result: { accepted: true } };
          }
          // 异步触发，避免阻塞 JSON-RPC 请求管线（回合中需并发响应 permission_respond / cancel）
          void this.sessionManager.dispatchPrompt(sessionId, blocks).catch((err: unknown) => {
            this.emitAgentEvent(sessionId, {
              type: "session.closed",
              reason: err instanceof Error ? err.message : String(err),
            });
          });
          return { jsonrpc: "2.0", id, result: { accepted: true } };
        }

        case "session/cancel": {
          const sessionId = String(params.sessionId ?? "");
          const mock = this.mockSessions.get(sessionId);
          if (mock) {
            await mock.adapter.cancel();
            return { jsonrpc: "2.0", id, result: { ok: true } };
          }
          const adapter = this.sessionManager.get(sessionId);
          if (!adapter) return { jsonrpc: "2.0", id, error: { code: -32001, message: "session not found" } };
          await adapter.cancel();
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "session/permission_respond": {
          const sessionId = String(params.sessionId ?? "");
          const requestId = String(params.requestId ?? "");
          const optionId =
            typeof params.optionId === "string" ? params.optionId : null;
          const mock = this.mockSessions.get(sessionId);
          if (mock) {
            await mock.adapter.respondPermission(requestId, optionId);
            return { jsonrpc: "2.0", id, result: { ok: true } };
          }
          const adapter = this.sessionManager.get(sessionId);
          if (!adapter) return { jsonrpc: "2.0", id, error: { code: -32001, message: "session not found" } };
          await adapter.respondPermission?.(requestId, optionId);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "session/set_model": {
          const sessionId = String(params.sessionId ?? "");
          const modelId = String(params.modelId ?? "");
          const mock = this.mockSessions.get(sessionId);
          if (mock) {
            await mock.adapter.setModel?.(modelId);
            return { jsonrpc: "2.0", id, result: { ok: true } };
          }
          const adapter = this.sessionManager.get(sessionId);
          if (!adapter) return { jsonrpc: "2.0", id, error: { code: -32001, message: "session not found" } };
          await adapter.setModel?.(modelId);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "session/set_mode": {
          const sessionId = String(params.sessionId ?? "");
          const modeId = String(params.modeId ?? "");
          const mock = this.mockSessions.get(sessionId);
          if (mock) {
            await mock.adapter.setMode?.(modeId);
            return { jsonrpc: "2.0", id, result: { ok: true } };
          }
          const adapter = this.sessionManager.get(sessionId);
          if (!adapter) return { jsonrpc: "2.0", id, error: { code: -32001, message: "session not found" } };
          await adapter.setMode?.(modeId);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "session/set_effort": {
          const sessionId = String(params.sessionId ?? "");
          const effort = String(params.effort ?? "medium") as EffortLevel;
          if (this.mockSessions.has(sessionId)) {
            return { jsonrpc: "2.0", id, result: { ok: true, effort } };
          }
          await this.sessionManager.applyEffort(sessionId, effort);
          return { jsonrpc: "2.0", id, result: { ok: true, effort } };
        }

        case "session/set_permission_mode": {
          const sessionId = String(params.sessionId ?? "");
          const rawMode = String(params.mode ?? "default");
          const mode: SessionPermissionMode =
            rawMode === "auto-accept" || rawMode === "readonly" ? rawMode : "default";
          setPermissionMode(sessionId, mode);
          return { jsonrpc: "2.0", id, result: { ok: true, mode: getPermissionMode(sessionId) } };
        }

        case "session/rename": {
          const sessionId = String(params.sessionId ?? "");
          const title = String(params.title ?? "");
          const mock = this.mockSessions.get(sessionId);
          if (mock) {
            mock.title = title.trim() || mock.title;
            return { jsonrpc: "2.0", id, result: { ok: true } };
          }
          this.sessionManager.rename(sessionId, title);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "session/close": {
          const sessionId = String(params.sessionId ?? "");
          clearPermissionMode(sessionId);
          const mock = this.mockSessions.get(sessionId);
          if (mock) {
            this.mockSessions.delete(sessionId);
            await mock.adapter.dispose();
            mock.unsubscribe();
            return { jsonrpc: "2.0", id, result: { ok: true } };
          }
          await this.sessionManager.close(sessionId);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "session/archives": {
          const archives = listArchives(this.host.userDataDir);
          return { jsonrpc: "2.0", id, result: archives };
        }

        case "session/archive_load": {
          const sessionId = String(params.sessionId ?? "");
          const data = await loadArchive(this.host.userDataDir, sessionId);
          return { jsonrpc: "2.0", id, result: data };
        }

        case "session/delete_archive": {
          const sessionId = String(params.sessionId ?? "").trim();
          if (!sessionId) throw new Error("session/delete_archive 缺少 sessionId");
          const res = deleteArchive(this.host.userDataDir, sessionId);
          if (!res.ok) throw new Error(res.error);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "git/info": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          return { jsonrpc: "2.0", id, result: readGitInfo(cwd) };
        }

        case "git/status": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          return { jsonrpc: "2.0", id, result: await readGitStatus(cwd) };
        }

        case "fs/list_dir": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const relPath = typeof params.relPath === "string" ? params.relPath.trim() : "";
          const targetDir = relPath ? assertInsideCwd(cwd, relPath) : path.resolve(cwd);
          const SKIP = new Set([".git", "node_modules", "target", "dist-renderer", "dist-electron"]);
          const dirents = fs.readdirSync(targetDir, { withFileTypes: true });
          const items = dirents
            .filter((d) => !SKIP.has(d.name))
            .map((d) => {
              const full = path.join(targetDir, d.name);
              let size = 0;
              if (d.isFile()) {
                try {
                  size = fs.statSync(full).size;
                } catch {
                  size = 0;
                }
              }
              return {
                name: d.name,
                relPath: path.relative(path.resolve(cwd), full).split(path.sep).join("/"),
                isDir: d.isDirectory(),
                size,
              };
            })
            .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
            .slice(0, 300);
          return { jsonrpc: "2.0", id, result: items };
        }

        case "fs/read_file": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const relPath = String(params.relPath ?? "");
          const target = assertInsideCwd(cwd, relPath);
          const st = fs.statSync(target);
          if (!st.isFile()) throw new Error("目标不是文件");
          const maxBytes = 256 * 1024;
          const truncated = st.size > maxBytes;
          const fd = fs.openSync(target, "r");
          try {
            const buf = Buffer.alloc(Math.min(st.size, maxBytes));
            fs.readSync(fd, buf, 0, buf.length, 0);
            return {
              jsonrpc: "2.0",
              id,
              result: {
                relPath,
                size: st.size,
                truncated,
                content: buf.toString("utf8"),
              },
            };
          } finally {
            fs.closeSync(fd);
          }
        }

        case "notes/list": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          return { jsonrpc: "2.0", id, result: listNotes(cwd) };
        }

        case "notes/read": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const name = String(params.name ?? "");
          return { jsonrpc: "2.0", id, result: { name, content: readNote(cwd, name) } };
        }

        case "notes/write": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const name = String(params.name ?? "");
          const content = String(params.content ?? "");
          writeNote(cwd, name, content);
          return { jsonrpc: "2.0", id, result: { ok: true, name } };
        }

        case "notes/delete": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const name = String(params.name ?? "");
          deleteNote(cwd, name);
          return { jsonrpc: "2.0", id, result: { ok: true, name } };
        }

        case "workflow/list": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const projectDir = path.join(path.resolve(cwd), PROJECT_WORKFLOW_DIR);
          const projectNames: string[] = [];
          try {
            if (fs.statSync(projectDir).isDirectory()) {
              for (const n of fs.readdirSync(projectDir)) {
                if (!n.endsWith(".yaml")) continue;
                const stem = n.slice(0, -5);
                if (isValidWorkflowName(stem)) projectNames.push(stem);
              }
            }
          } catch {
            // 项目尚无 .vca/workflows 目录
          }
          projectNames.sort();
          const globalNames = listGlobalWorkflows(this.host.userDataDir);
          const items = [
            ...projectNames.map((name) => ({ name, scope: "project" as const, cwd })),
            ...globalNames.map((name) => ({ name, scope: "global" as const })),
          ];
          return { jsonrpc: "2.0", id, result: items };
        }

        case "workflow/read": {
          const scope = String(params.scope ?? "project");
          const name = String(params.name ?? "");
          if (scope === "global") {
            return {
              jsonrpc: "2.0",
              id,
              result: { name, scope: "global", content: readGlobalWorkflow(this.host.userDataDir, name) },
            };
          }
          const cwd = String(params.cwd ?? this.host.appRoot);
          if (!isValidWorkflowName(name)) throw new Error("非法工作流名称");
          const target = assertInsideCwd(cwd, path.join(PROJECT_WORKFLOW_DIR, `${name}.yaml`));
          return {
            jsonrpc: "2.0",
            id,
            result: { name, scope: "project", content: fs.readFileSync(target, "utf8") },
          };
        }

        case "workflow/write": {
          const scope = String(params.scope ?? "project");
          const name = String(params.name ?? "").trim();
          const content = String(params.content ?? "");
          if (!isValidWorkflowName(name)) throw new Error("非法工作流名称");
          if (scope === "global") {
            writeGlobalWorkflow(this.host.userDataDir, name, content);
            return { jsonrpc: "2.0", id, result: { ok: true, name, scope: "global" } };
          }
          const cwd = String(params.cwd ?? this.host.appRoot);
          const target = assertInsideCwd(cwd, path.join(PROJECT_WORKFLOW_DIR, `${name}.yaml`));
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const tmp = `${target}.tmp-${process.pid}`;
          fs.writeFileSync(tmp, content, "utf8");
          fs.renameSync(tmp, target);
          return { jsonrpc: "2.0", id, result: { ok: true, name, scope: "project" } };
        }

        case "workflow/templates": {
          const templates = listWorkflowTemplates(
            this.host.appRoot,
            this.host.isPackaged,
            this.host.resourcesPath,
            this.host.userDataDir,
          ).map((t) => ({
            id: t.id,
            name: t.name ?? t.id,
            builtin: t.builtin,
            description: t.description ?? "",
          }));
          return { jsonrpc: "2.0", id, result: templates };
        }

        case "workflow/apply_template": {
          const templateId = String(params.id ?? "");
          const cwd = String(params.cwd ?? this.host.appRoot);
          const res = applyWorkflowTemplate(
            templateId,
            cwd,
            this.host.appRoot,
            this.host.isPackaged,
            this.host.resourcesPath,
            this.host.userDataDir,
          );
          if (!res.ok) throw new Error(res.error ?? "应用模板失败");
          return { jsonrpc: "2.0", id, result: res };
        }

        case "shell/exec": {
          const consoleId = String(params.consoleId ?? "default");
          const cwd = String(params.cwd ?? this.host.appRoot);
          const command = String(params.command ?? "");
          const res = this.consoleManager.exec(consoleId, cwd, command);
          if (!res.ok) throw new Error(res.error);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "shell/kill": {
          const consoleId = String(params.consoleId ?? "default");
          return { jsonrpc: "2.0", id, result: { killed: this.consoleManager.kill(consoleId) } };
        }

        case "shell/open_external": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          return { jsonrpc: "2.0", id, result: openExternalTerminal(cwd) };
        }

        case "knowledge/list": {
          const cwd = typeof params.cwd === "string" ? params.cwd : this.host.appRoot;
          const rawScope = String(params.scope ?? "all");
          const scope: KnowledgeScope | "all" =
            rawScope === "project" || rawScope === "global" || rawScope === "team" ? rawScope : "all";
          const docs = this.knowledgeStoreFor(cwd).listDocuments(scope);
          return { jsonrpc: "2.0", id, result: docs };
        }

        case "knowledge/search": {
          const cwd = typeof params.cwd === "string" ? params.cwd : this.host.appRoot;
          const query = String(params.query ?? "").trim();
          const rawScope = String(params.scope ?? "all");
          const scope: KnowledgeScope | "all" =
            rawScope === "project" || rawScope === "global" || rawScope === "team" ? rawScope : "all";
          const limit = typeof params.limit === "number" ? params.limit : 12;
          const res = this.knowledgeStoreFor(cwd).retrieve({
            query,
            scope,
            projectPath: path.resolve(cwd),
            limit,
          });
          return { jsonrpc: "2.0", id, result: res };
        }

        case "knowledge/upsert": {
          const cwd = typeof params.cwd === "string" ? params.cwd : this.host.appRoot;
          const scope: KnowledgeScope = params.scope === "global" ? "global" : "project";
          const title = String(params.title ?? "").trim();
          const content = String(params.content ?? "").trim();
          if (!title || !content) throw new Error("标题与正文不能为空");
          const idSlug =
            typeof params.id === "string" && params.id.trim()
              ? params.id.trim()
              : `kb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          const tags = Array.isArray(params.tags)
            ? params.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
            : [];
          const projectPath = scope === "project" ? path.resolve(cwd) : undefined;
          const doc: KnowledgeDocument = {
            id: idSlug,
            scope,
            projectPath,
            title,
            sourcePath: `inline:${idSlug}`,
            tags,
            mtime: Date.now(),
            summary: content.slice(0, 160),
            enabled: true,
          };
          const paragraphs = content
            .split(/\n{2,}/)
            .map((p) => p.trim())
            .filter(Boolean);
          const chunks: KnowledgeChunk[] = (paragraphs.length > 0 ? paragraphs : [content]).map(
            (text, idx) => ({
              id: `${idSlug}#${idx}`,
              docId: idSlug,
              scope,
              projectPath,
              tags,
              text,
            }),
          );
          this.knowledgeStoreFor(cwd).upsertDocument(doc, chunks);
          return { jsonrpc: "2.0", id, result: doc };
        }

        case "knowledge/delete": {
          const cwd = typeof params.cwd === "string" ? params.cwd : this.host.appRoot;
          const scope: KnowledgeScope = params.scope === "global" ? "global" : "project";
          const docId = String(params.id ?? "");
          const deleted = this.knowledgeStoreFor(cwd).deleteDocument(scope, docId);
          return { jsonrpc: "2.0", id, result: { deleted } };
        }

        case "study/list_files": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const root = path.resolve(cwd);
          const SKIP = new Set([".git", "node_modules", "target", "dist-renderer", "dist-electron", ".vca"]);
          const EXTS = new Set([".pdf", ".md", ".txt"]);
          const files: Array<{ name: string; relPath: string; ext: string; size: number }> = [];
          const walk = (dir: string, depth: number) => {
            if (depth > 3 || files.length >= 120) return;
            let entries: fs.Dirent[];
            try {
              entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
              return;
            }
            for (const d of entries) {
              if (files.length >= 120) break;
              if (SKIP.has(d.name)) continue;
              const full = path.join(dir, d.name);
              if (d.isDirectory()) {
                walk(full, depth + 1);
              } else if (d.isFile()) {
                const ext = path.extname(d.name).toLowerCase();
                if (!EXTS.has(ext)) continue;
                let size = 0;
                try {
                  size = fs.statSync(full).size;
                } catch {
                  size = 0;
                }
                files.push({
                  name: d.name,
                  relPath: path.relative(root, full).split(path.sep).join("/"),
                  ext,
                  size,
                });
              }
            }
          };
          walk(root, 0);
          files.sort((a, b) => Number(b.ext === ".pdf") - Number(a.ext === ".pdf") || a.relPath.localeCompare(b.relPath));
          const studyStore = new StudyStateStore(path.join(this.host.userDataDir, "study-state.json"));
          const savedKeys = Object.keys(studyStore.getAll()).length;
          return { jsonrpc: "2.0", id, result: { files, savedKeys } };
        }

        case "study/get_note": {
          const relPath = String(params.relPath ?? "").trim();
          const key = `vas.study-note:${relPath}`.slice(0, 250);
          const studyStore = new StudyStateStore(path.join(this.host.userDataDir, "study-state.json"));
          const entry = studyStore.getAll()[key];
          return { jsonrpc: "2.0", id, result: { note: entry?.value ?? "" } };
        }

        case "study/save_note": {
          const relPath = String(params.relPath ?? "").trim();
          const note = typeof params.note === "string" ? params.note : "";
          if (!relPath) throw new Error("study/save_note 缺少 relPath");
          const key = `vas.study-note:${relPath}`.slice(0, 250);
          const studyStore = new StudyStateStore(path.join(this.host.userDataDir, "study-state.json"));
          const res = studyStore.set(key, note, 0);
          if (!res.ok) throw new Error("error" in res ? res.error : "保存研读笔记冲突");
          const savedKeys = Object.keys(studyStore.getAll()).length;
          return { jsonrpc: "2.0", id, result: { ok: true, rev: res.rev, savedKeys } };
        }

        case "cockpit/summary": {
          const kernels = this.listKernels();
          const ledger = createUsageLedger(this.host.userDataDir).list();
          const mem = process.memoryUsage();
          return {
            jsonrpc: "2.0",
            id,
            result: {
              platform: process.platform,
              arch: process.arch,
              cpuCount: os.cpus().length,
              totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
              freeMemMb: Math.round(os.freemem() / (1024 * 1024)),
              daemonRssMb: Math.round(mem.rss / (1024 * 1024)),
              daemonUptimeSec: Math.round(process.uptime()),
              activeSessionCount: this.sessionManager.list().length + this.mockSessions.size,
              availableKernelCount: kernels.filter((k) => k.available).length,
              totalKernelCount: kernels.length,
              usageLedgerCount: ledger.length,
              usageEntries: ledger.slice(-20),
            },
          };
        }

        case "skills/list": {
          const cwd = typeof params.cwd === "string" ? params.cwd : this.host.appRoot;
          const settings = this.settingsStore.get();
          const list = discoverSkills({
            home: os.homedir(),
            projectCwd: cwd,
            extraRoots: settings.skills?.extraRoots,
            disabled: settings.skills?.disabled,
          });
          return { jsonrpc: "2.0", id, result: list };
        }

        case "skills/toggle": {
          const skillId = String(params.id ?? "").trim();
          const enabled = Boolean(params.enabled);
          const cwd = typeof params.cwd === "string" ? params.cwd : this.host.appRoot;
          if (!skillId) throw new Error("Skill id 不能为空");
          const settings = this.settingsStore.get();
          const disabled = new Set(settings.skills?.disabled ?? []);
          if (enabled) disabled.delete(skillId);
          else disabled.add(skillId);
          this.settingsStore.update({
            skills: {
              ...(settings.skills ?? {}),
              disabled: [...disabled],
            },
          });
          const updated = this.settingsStore.get();
          const list = discoverSkills({
            home: os.homedir(),
            projectCwd: cwd,
            extraRoots: updated.skills?.extraRoots,
            disabled: updated.skills?.disabled,
          });
          return { jsonrpc: "2.0", id, result: list };
        }

        case "mcp/probe": {
          const name = String(params.name ?? "").trim();
          const settings = this.settingsStore.get();
          const server = settings.mcpServers?.[name];
          if (!server) throw new Error(`未找到 MCP 服务器: ${name}`);
          const probe = await probeMcpServer(server);
          return { jsonrpc: "2.0", id, result: probe };
        }

        case "session/rename": {
          const sessionId = String(params.sessionId ?? "");
          const title = String(params.title ?? "").trim();
          if (!sessionId || !title) throw new Error("sessionId 与 title 不能为空");
          const mock = this.mockSessions.get(sessionId);
          if (mock) {
            mock.title = title;
            return { jsonrpc: "2.0", id, result: { ok: true, sessionId, title } };
          }
          const ok = this.sessionManager.rename(sessionId, title);
          return { jsonrpc: "2.0", id, result: { ok, sessionId, title } };
        }

        case "checkpoints/list": {
          const sessionId = String(params.sessionId ?? "").trim();
          const cwd = String(params.cwd ?? this.host.appRoot);
          if (!sessionId) return { jsonrpc: "2.0", id, result: [] };
          return { jsonrpc: "2.0", id, result: listCheckpoints(sessionId, cwd) };
        }

        case "checkpoints/rewind": {
          const sessionId = String(params.sessionId ?? "").trim();
          const cwd = String(params.cwd ?? this.host.appRoot);
          const turnNo = Number(params.turnNo ?? 0);
          if (!sessionId || !Number.isFinite(turnNo) || turnNo <= 0) {
            throw new Error("sessionId 与有效 turnNo 不能为空");
          }
          return { jsonrpc: "2.0", id, result: rewindCheckpoints(sessionId, cwd, turnNo) };
        }

        case "git/diff": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const relPath = typeof params.path === "string" && params.path.trim() ? params.path.trim() : undefined;
          return { jsonrpc: "2.0", id, result: await readGitDiff(cwd, relPath) };
        }

        case "session/raw_log": {
          const sessionId = String(params.sessionId ?? "").trim();
          if (!sessionId) return { jsonrpc: "2.0", id, result: { lines: [] } };
          if (this.mockSessions.has(sessionId)) {
            return {
              jsonrpc: "2.0",
              id,
              result: { lines: ["[mock-kernel] 内置演示内核运行中（无外部进程 stderr）"] },
            };
          }
          const lines = this.sessionManager.get(sessionId)?.rawLog() ?? [];
          return { jsonrpc: "2.0", id, result: { lines } };
        }

        case "dialog/pick_folder": {
          const picked = await this.pickFolderNative();
          return { jsonrpc: "2.0", id, result: { path: picked } };
        }

        case "workspace/stats": {
          const settings = this.settingsStore.get();
          const recentProjects = settings.recentProjects ?? [];
          return {
            jsonrpc: "2.0",
            id,
            result: getWorkspaceStats(this.host.userDataDir, recentProjects, settings),
          };
        }

        case "workspace/clear": {
          const category = String(params.category ?? "");
          if (category === "archives") {
            const count = clearAllArchives(this.host.userDataDir);
            return { jsonrpc: "2.0", id, result: { ok: true, count } };
          }
          if (category === "checkpoints") {
            const recentProjects = this.settingsStore.get().recentProjects ?? [];
            const count = clearAllCheckpoints(this.host.userDataDir, recentProjects);
            return { jsonrpc: "2.0", id, result: { ok: true, count } };
          }
          if (category === "auditLog") {
            clearAuditLog(this.host.userDataDir);
            return { jsonrpc: "2.0", id, result: { ok: true, count: 1 } };
          }
          throw new Error(`未知清理类别: ${category}`);
        }

        case "trash/list": {
          return { jsonrpc: "2.0", id, result: listTrash(this.host.userDataDir) };
        }

        case "trash/restore": {
          const sessionId = String(params.sessionId ?? "").trim();
          if (!sessionId) throw new Error("trash/restore 缺少 sessionId");
          return { jsonrpc: "2.0", id, result: { ok: restoreFromTrash(this.host.userDataDir, sessionId) } };
        }

        case "trash/purge": {
          const sessionId = typeof params.sessionId === "string" && params.sessionId.trim()
            ? params.sessionId.trim()
            : undefined;
          const count = purgeTrash(this.host.userDataDir, sessionId);
          return { jsonrpc: "2.0", id, result: { ok: true, count } };
        }

        case "audit/recent": {
          const limit = typeof params.limit === "number" && params.limit > 0 && params.limit <= 500
            ? Math.floor(params.limit)
            : 80;
          return { jsonrpc: "2.0", id, result: readRecentAudit(limit) };
        }

        case "workflow/delete": {
          const scope = String(params.scope ?? "project");
          const name = String(params.name ?? "").trim();
          if (!isValidWorkflowName(name)) throw new Error("非法工作流名称");
          if (scope === "global") {
            deleteGlobalWorkflow(this.host.userDataDir, name);
            return { jsonrpc: "2.0", id, result: { ok: true } };
          }
          const cwd = String(params.cwd ?? this.host.appRoot);
          const target = assertInsideCwd(cwd, path.join(PROJECT_WORKFLOW_DIR, `${name}.yaml`));
          if (fs.existsSync(target)) fs.unlinkSync(target);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "workflow/copy_to_project": {
          const name = String(params.name ?? "").trim();
          const cwd = String(params.cwd ?? this.host.appRoot);
          if (!isValidWorkflowName(name)) throw new Error("非法工作流名称");
          const content = readGlobalWorkflow(this.host.userDataDir, name);
          const target = assertInsideCwd(cwd, path.join(PROJECT_WORKFLOW_DIR, `${name}.yaml`));
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, content, "utf8");
          return { jsonrpc: "2.0", id, result: { ok: true, name, scope: "project" } };
        }

        case "automation/list": {
          const { rules, history } = this.automationScheduler.list();
          return {
            jsonrpc: "2.0",
            id,
            result: {
              rules: rules.map((r) => ({ ...r, scheduleText: describeSchedule(r.schedule) })),
              history,
            },
          };
        }

        case "automation/save": {
          const raw = (params.rule ?? params) as Record<string, unknown>;
          const sanitized = sanitizeRule({
            ...raw,
            cwd: typeof raw.cwd === "string" && raw.cwd.trim() ? raw.cwd : this.host.appRoot,
          });
          if (!sanitized) throw new Error("自动化规则字段不合法（需提供名称、目标路径与工作流或提示词）");
          this.automationScheduler.save(sanitized);
          const { rules, history } = this.automationScheduler.list();
          return {
            jsonrpc: "2.0",
            id,
            result: {
              rules: rules.map((r) => ({ ...r, scheduleText: describeSchedule(r.schedule) })),
              history,
            },
          };
        }

        case "automation/delete": {
          const ruleId = String(params.id ?? "").trim();
          if (!ruleId) throw new Error("automation/delete 缺少 id");
          this.automationScheduler.remove(ruleId);
          const { rules, history } = this.automationScheduler.list();
          return {
            jsonrpc: "2.0",
            id,
            result: {
              rules: rules.map((r) => ({ ...r, scheduleText: describeSchedule(r.schedule) })),
              history,
            },
          };
        }

        case "automation/run_now": {
          const ruleId = String(params.id ?? "").trim();
          if (!ruleId) throw new Error("automation/run_now 缺少 id");
          const res = await this.automationScheduler.runNow(ruleId);
          return { jsonrpc: "2.0", id, result: res };
        }

        case "vas_agent/list_personas": {
          const settings = this.settingsStore.get();
          const personas = resolveVasAgentPersonalities(settings.vasAgent?.personalities);
          const active = resolveActivePersonality(
            settings.vasAgent?.personalities,
            settings.vasAgent?.activePersonalityId,
          );
          return {
            jsonrpc: "2.0",
            id,
            result: {
              activeId: active.id,
              personas: personas.map((p) => ({
                id: p.id,
                name: p.name,
                description: p.description ?? "",
                icon: p.icon ?? "🤖",
                source: p.source,
              })),
            },
          };
        }

        case "vas_agent/set_persona": {
          const personaId = String(params.personaId ?? "").trim();
          if (!personaId) throw new Error("vas_agent/set_persona 缺少 personaId");
          const cur = this.settingsStore.get();
          const nextVas = { ...(cur.vasAgent ?? {}), activePersonalityId: personaId };
          this.settingsStore.update({ vasAgent: nextVas } as Partial<Settings>);
          return { jsonrpc: "2.0", id, result: { ok: true, activeId: personaId } };
        }

        case "vas_agent/history": {
          const mode = parseVasAgentMode(params.mode);
          return { jsonrpc: "2.0", id, result: { mode, messages: getVasAgentHistory(mode) } };
        }

        case "vas_agent/clear": {
          const mode = params.mode ? parseVasAgentMode(params.mode) : undefined;
          resetVasAgentHistory(mode);
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "vas_agent/send": {
          const mode = parseVasAgentMode(params.mode);
          const text = String(params.text ?? "").trim();
          if (!text) throw new Error("vas_agent/send 消息不能为空");
          const settings = this.settingsStore.get();
          const wfSettings = loadWorkflowSettings(this.host.userDataDir);
          const res = await runVasAgentChat({
            settings,
            wfSettings,
            mode,
            text,
            model: typeof params.model === "string" ? params.model : undefined,
            reset: params.reset === true,
          });
          return { jsonrpc: "2.0", id, result: res };
        }

        case "worktree/list": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          return { jsonrpc: "2.0", id, result: await this.listGitWorktrees(cwd) };
        }

        case "worktree/create": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const branch = String(params.branch ?? "").trim();
          if (!branch || !/^[A-Za-z0-9._/-]{1,80}$/.test(branch)) {
            throw new Error("非法分支名称");
          }
          const safeDir = branch.replace(/[^A-Za-z0-9._-]/g, "-");
          const targetPath = typeof params.path === "string" && params.path.trim()
            ? path.resolve(cwd, params.path.trim())
            : path.resolve(cwd, "..", `${path.basename(cwd)}-wt-${safeDir}`);
          await execFileAsync("git", ["worktree", "add", "-b", branch, targetPath], { cwd });
          return { jsonrpc: "2.0", id, result: { ok: true, branch, path: targetPath } };
        }

        case "worktree/remove": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const wtPath = String(params.path ?? "").trim();
          if (!wtPath) throw new Error("worktree/remove 缺少 path");
          const args = ["worktree", "remove"];
          if (params.force === true) args.push("--force");
          args.push(wtPath);
          await execFileAsync("git", args, { cwd });
          return { jsonrpc: "2.0", id, result: { ok: true } };
        }

        case "plugins/list": {
          const settings = this.settingsStore.get();
          const plugins = discoverPlugins(this.host.userDataDir, settings.plugins?.enabled ?? {});
          return {
            jsonrpc: "2.0",
            id,
            result: plugins.map((p) => ({
              name: p.name,
              version: p.version ?? null,
              description: p.description ?? null,
              enabled: p.enabled,
              skillCount: p.skills.length,
              mcpCount: Object.keys(p.mcpServers).length,
              commandCount: p.commands.length,
              hookCount: p.hooks.length,
            })),
          };
        }

        case "plugins/toggle": {
          const name = String(params.name ?? "").trim();
          const enabled = Boolean(params.enabled);
          if (!name) throw new Error("plugins/toggle 缺少 name");
          const cur = this.settingsStore.get();
          const nextEnabled = { ...(cur.plugins?.enabled ?? {}), [name]: enabled };
          this.settingsStore.update({
            plugins: { ...(cur.plugins ?? {}), enabled: nextEnabled },
          } as Partial<Settings>);
          const plugins = discoverPlugins(this.host.userDataDir, nextEnabled);
          return {
            jsonrpc: "2.0",
            id,
            result: plugins.map((p) => ({
              name: p.name,
              version: p.version ?? null,
              description: p.description ?? null,
              enabled: p.enabled,
              skillCount: p.skills.length,
              mcpCount: Object.keys(p.mcpServers).length,
              commandCount: p.commands.length,
              hookCount: p.hooks.length,
            })),
          };
        }

        case "plugins/uninstall": {
          const name = String(params.name ?? "").trim();
          if (!name) throw new Error("plugins/uninstall 缺少 name");
          const res = uninstallPlugin(name, this.host.userDataDir);
          if (res.ok) {
            const cur = this.settingsStore.get();
            const nextEnabled = { ...(cur.plugins?.enabled ?? {}) };
            delete nextEnabled[name];
            this.settingsStore.update({
              plugins: { ...(cur.plugins ?? {}), enabled: nextEnabled },
            } as Partial<Settings>);
          }
          return { jsonrpc: "2.0", id, result: res };
        }

        case "skills/create": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const name = String(params.name ?? "").trim();
          const description = String(params.description ?? "").trim() || `自定义技能 ${name}`;
          const content = String(params.content ?? "").trim() || `# ${name}\n\n请在此补充技能执行指令。`;
          if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) {
            throw new Error("Skill 名称仅支持字母、数字、._-（1~64 字符）");
          }
          const dir = path.join(cwd, ".agents", "skills", name);
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, "SKILL.md");
          const md = `---\nname: ${name}\ndescription: ${description}\n---\n\n${content}\n`;
          fs.writeFileSync(file, md, "utf8");
          return { jsonrpc: "2.0", id, result: { ok: true, path: file } };
        }

        case "study/translate": {
          const text = String(params.text ?? "").trim();
          const targetLang = String(params.targetLang ?? "简体中文").trim() || "简体中文";
          if (!text) throw new Error("study/translate 待翻译文本不能为空");
          const settings = this.settingsStore.get();
          const wfSettings = loadWorkflowSettings(this.host.userDataDir);
          const routes = buildWorkflowLlmRoutes(settings.providers ?? {}, wfSettings, {
            routeGroups: settings.routeGroups,
            costBias: settings.ui?.modelCostBias,
          });
          const route = routes.__default__ ?? Object.values(routes)[0];
          if (!route) {
            return {
              jsonrpc: "2.0",
              id,
              result: {
                ok: false,
                error: "尚未配置可用模型供应商（请在「设置 → 模型供应商」启用兼容端点后重试）",
              },
            };
          }
          const res = await completeWorkflowLlm(route, text, {
            messages: [
              {
                role: "system",
                content: `你是专业技术文档翻译助手。请将用户输入准确翻译为${targetLang}，保留专业术语与代码块，直接输出译文。`,
              },
              { role: "user", content: text },
            ],
            maxTokens: 2048,
            sessionId: "study-translate",
          });
          if (!res.ok) {
            return { jsonrpc: "2.0", id, result: { ok: false, error: res.error } };
          }
          return {
            jsonrpc: "2.0",
            id,
            result: { ok: true, translation: res.text, model: route.route },
          };
        }

        case "study/get_bookmarks": {
          const relPath = String(params.relPath ?? "").trim();
          const key = `vas.study-bookmarks:${relPath}`.slice(0, 250);
          const studyStore = new StudyStateStore(path.join(this.host.userDataDir, "study-state.json"));
          const entry = studyStore.getAll()[key];
          let bookmarks: Array<{ id: string; label: string; location: string }> = [];
          if (entry?.value) {
            try {
              const parsed = JSON.parse(entry.value);
              if (Array.isArray(parsed)) bookmarks = parsed;
            } catch {
              /* ignore */
            }
          }
          return { jsonrpc: "2.0", id, result: { bookmarks } };
        }

        case "study/save_bookmarks": {
          const relPath = String(params.relPath ?? "").trim();
          if (!relPath) throw new Error("study/save_bookmarks 缺少 relPath");
          const rawList = Array.isArray(params.bookmarks) ? params.bookmarks : [];
          const bookmarks = rawList
            .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
            .map((b, i) => ({
              id: String(b.id ?? `bm-${Date.now()}-${i}`),
              label: String(b.label ?? "").trim().slice(0, 120),
              location: String(b.location ?? "").trim().slice(0, 40),
            }))
            .filter((b) => b.label.length > 0);
          const key = `vas.study-bookmarks:${relPath}`.slice(0, 250);
          const studyStore = new StudyStateStore(path.join(this.host.userDataDir, "study-state.json"));
          const res = studyStore.set(key, JSON.stringify(bookmarks), 0);
          if (!res.ok) throw new Error("error" in res ? res.error : "保存书签失败");
          return { jsonrpc: "2.0", id, result: { ok: true, bookmarks } };
        }

        case "cockpit/issues": {
          const cwd = String(params.cwd ?? this.host.appRoot);
          const res = await queryProjectIssues(cwd);
          return { jsonrpc: "2.0", id, result: res };
        }

        case "knowledge/stats": {
          const cwd = typeof params.cwd === "string" ? params.cwd : this.host.appRoot;
          const docs = this.knowledgeStoreFor(cwd).listDocuments("all");
          let projectDocs = 0;
          let globalDocs = 0;
          const tagCounts = new Map<string, number>();
          for (const d of docs) {
            if (d.scope === "global") globalDocs++;
            else projectDocs++;
            for (const t of d.tags ?? []) {
              const clean = String(t).trim();
              if (clean) tagCounts.set(clean, (tagCounts.get(clean) ?? 0) + 1);
            }
          }
          const tags = [...tagCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 20)
            .map(([tag, count]) => ({ tag, count }));
          return {
            jsonrpc: "2.0",
            id,
            result: { totalDocs: docs.length, projectDocs, globalDocs, tags },
          };
        }

        default:
          return { jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method: ${method}` } };
      }
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  private async pickFolderNative(): Promise<string | null> {
    try {
      if (process.platform === "darwin") {
        const { stdout } = await execFileAsync("osascript", [
          "-e",
          'POSIX path of (choose folder with prompt "选择 VAS 项目目录")',
        ]);
        const p = stdout.trim();
        return p || null;
      }
      if (process.platform === "win32") {
        const ps =
          'Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; if ($f.ShowDialog() -eq "OK") { Write-Output $f.SelectedPath }';
        const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", ps]);
        const p = stdout.trim();
        return p || null;
      }
      for (const [cmd, args] of [
        ["zenity", ["--file-selection", "--directory", "--title=选择 VAS 项目目录"]],
        ["kdialog", ["--getexistingdirectory", process.cwd()]],
      ] as const) {
        try {
          const { stdout } = await execFileAsync(cmd, [...args]);
          const p = stdout.trim();
          if (p) return p;
        } catch {
          // 尝试下一个或用户取消
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  private resolveMockAgentPath(): string {
    const candidates = [
      mockAgentFile(this.host.appRoot, this.host.isPackaged, this.host.resourcesPath),
      path.resolve(__dirname, "..", "..", "resources", "mock-agent.mjs"),
    ];
    for (const file of candidates) {
      if (fs.existsSync(file)) return file;
    }
    throw new Error(`mock-agent.mjs 未找到（已检查: ${candidates.join(", ")}）`);
  }

  private async createMockSession(cwd: string, title?: string) {
    const mockPath = this.resolveMockAgentPath();
    const adapter = new AcpKernelAdapter("dsh");
    const sessionId = adapter.sessionId;
    const unsubscribe = adapter.onEvent((event) => {
      this.emitAgentEvent(sessionId, event);
    });
    const entry: MockSessionEntry = {
      sessionId,
      cwd,
      title: title || `Mock (${path.basename(cwd) || cwd})`,
      createdAt: Date.now(),
      adapter,
      unsubscribe,
    };
    this.mockSessions.set(sessionId, entry);
    try {
      await adapter.start({
        cwd,
        kernel: "dsh",
        program: "node",
        args: [mockPath],
      });
    } catch (err) {
      this.mockSessions.delete(sessionId);
      unsubscribe();
      await adapter.dispose().catch(() => {});
      throw err;
    }
    return {
      sessionId,
      kernel: "mock",
      cwd,
      title: entry.title,
      createdAt: entry.createdAt,
    };
  }

  private async runMockPrompt(mock: MockSessionEntry, blocks: ContentBlock[]): Promise<void> {
    this.emitAgentEvent(mock.sessionId, { type: "status", busy: true });
    this.emitAgentEvent(mock.sessionId, { type: "turn.started" });
    try {
      await mock.adapter.prompt(blocks);
    } catch {
      this.emitAgentEvent(mock.sessionId, { type: "turn.completed", stopReason: "error" });
    } finally {
      this.emitAgentEvent(mock.sessionId, { type: "status", busy: false });
    }
  }

  private async listGitWorktrees(cwd: string): Promise<Array<{ path: string; head: string; branch: string; isMain: boolean }>> {
    try {
      const { stdout } = await execFileAsync("git", ["worktree", "list", "--porcelain"], { cwd });
      const out: Array<{ path: string; head: string; branch: string; isMain: boolean }> = [];
      let cur: { path: string; head: string; branch: string } | null = null;
      for (const raw of stdout.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) {
          if (cur) {
            out.push({ ...cur, isMain: out.length === 0 });
            cur = null;
          }
          continue;
        }
        if (line.startsWith("worktree ")) {
          if (cur) out.push({ ...cur, isMain: out.length === 0 });
          cur = { path: line.slice(9).trim(), head: "", branch: "(detached)" };
        } else if (cur && line.startsWith("HEAD ")) {
          cur.head = line.slice(5).trim().slice(0, 8);
        } else if (cur && line.startsWith("branch ")) {
          cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
        }
      }
      if (cur) out.push({ ...cur, isMain: out.length === 0 });
      return out;
    } catch {
      return [];
    }
  }

  async dispose(): Promise<void> {
    this.automationScheduler.stop();
    this.consoleManager.killAll();
    for (const [, m] of this.mockSessions) {
      await m.adapter.dispose().catch(() => {});
      m.unsubscribe();
    }
    this.mockSessions.clear();
    await this.sessionManager.closeAll().catch(() => {});
  }
}

export function startStdioDaemon(opts?: { userDataDir?: string; appRoot?: string }): VasDaemonCore {
  const host = createNodeHostPlatform(opts);
  const writeFrame = (frame: unknown) => {
    process.stdout.write(JSON.stringify(frame) + "\n");
  };
  const core = new VasDaemonCore(host, writeFrame);

  let buf = Buffer.alloc(0);
  process.stdin.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    let idx: number;
    while ((idx = buf.indexOf(0x0a)) !== -1) {
      let lineBuf = buf.subarray(0, idx);
      if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
        lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      }
      buf = buf.subarray(idx + 1);
      const line = lineBuf.toString("utf8");
      if (!line) continue;
      let parsed: RpcRequestFrame;
      try {
        parsed = JSON.parse(line) as RpcRequestFrame;
      } catch {
        continue;
      }
      if (parsed && parsed.jsonrpc === "2.0" && typeof parsed.method === "string") {
        void core.handleRequest(parsed).then(writeFrame);
      }
    }
  });

  process.stdin.on("end", () => {
    void core.dispose().finally(() => process.exit(0));
  });

  return core;
}
