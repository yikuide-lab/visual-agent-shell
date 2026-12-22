import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Settings } from "../shared/settings";
import {
  normalizeWorkspaceBackend,
  normalizeWorktreeCleanup,
  type WorkspaceBackendId,
  type WorkspaceBackendProbe,
  type WorkspaceIssue,
  type WorkspaceIssueCode,
  type WorkspaceMergeResult,
  type WorkspaceReleaseResult,
  type WorkspaceSessionInfo,
  type WorkspaceStatus,
} from "../shared/workspace";

/**
 * 会话级工作区后端实现。
 *
 * - passthrough：cwd 原样返回（默认；行为与历史版本一致）
 * - git-worktree：git worktree add 到 userData/worktrees/<repoHash>/<sessionId>，
 *   分支 vas/<sessionId>；关闭时仅清理无改动树
 * - layerfs：探测 + 官方 CLI 生命周期（db/context/layerstack/branch/workspace），
 *   任何一步失败都降级 passthrough（不阻断建会话）
 *
 * 诚实边界：worktree 的未提交改动与新提交永不静默丢弃；LayerFS Store 不是
 * crash/power-loss 耐久存储，也不是项目备份。
 */

interface CmdResult {
  code: number;
  stdout: string;
  stderr: string;
}

type Runner = (program: string, args: string[], opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv }) => Promise<CmdResult>;

export interface WorkspaceManagerDeps {
  getSettings: () => Pick<Settings, "workspace">;
  userDataDir: string;
  /** 测试注入；缺省 execFile("git", ...) */
  runGit?: Runner;
  /** 测试注入；缺省 execFile(program, ...) */
  run?: Runner;
  log?: (message: string, err?: unknown) => void;
  now?: () => number;
  platform?: NodeJS.Platform;
  /** 缺省 process.env.PATH */
  pathEnv?: string;
}

/** SessionManager 只依赖这个窄接口（避免反向依赖整块设置）。 */
export interface SessionWorkspacePort {
  prepare(
    sessionId: string,
    requestedCwd: string,
    opts?: { fallbackCwd?: string; reuse?: boolean },
  ): Promise<{ cwd: string; info: WorkspaceSessionInfo }>;
  release(sessionId: string): Promise<WorkspaceReleaseResult>;
}

const GIT_TIMEOUT = 30_000;
const CMD_TIMEOUT = 60_000;
const MAX_DETAIL = 2_000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
/**
 * layerfs CLI 的实体 id 形态（实测 v0.1.6）：
 * - Workspace / execution：32 hex（Workspace 带 `w:` 前缀，commit/end 必须保留）
 * - LayerStack / Branch：34 hex
 * - Layer / Commit：66 hex
 * 统一按 32–66 hex 匹配（实测长度并非固定 32/64）。
 * 这不是稳定机器 API，但比 UUID 假设可靠；解析失败时调用方降级。
 */
const ID_TOKEN_RE = /\b(?:[bwlx]:)?[0-9a-f]{32,66}\b/gi;

function runProcess(
  program: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv },
): Promise<CmdResult> {
  return new Promise((resolve) => {
    execFile(
      program,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? CMD_TIMEOUT,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: opts.env ?? process.env,
      },
      (err, stdout, stderr) => {
        let code = 0;
        if (err) {
          const raw = (err as NodeJS.ErrnoException).code;
          code = typeof raw === "number" ? raw : 1;
        }
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

function detailOf(r: CmdResult): string | undefined {
  const text = `${r.stderr}\n${r.stdout}`.trim();
  if (!text) return undefined;
  return text.slice(0, MAX_DETAIL);
}

function issue(code: WorkspaceIssueCode, detail?: string | CmdResult): WorkspaceIssue {
  if (!detail) return { code };
  if (typeof detail === "string") return { code, detail: detail.slice(0, MAX_DETAIL) };
  const d = detailOf(detail);
  return d ? { code, detail: d } : { code };
}

/** 文件名安全的会话 id（分支名 / 目录名共用）。 */
export function safeWorkspaceSessionId(sessionId: string): string {
  const cleaned = sessionId.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[.-]+/, "").slice(0, 80);
  return SAFE_ID.test(cleaned) ? cleaned : `s-${crypto.createHash("sha1").update(sessionId).digest("hex").slice(0, 12)}`;
}

function shorthash(text: string): string {
  return crypto.createHash("sha1").update(text).digest("hex").slice(0, 10);
}

/** porcelain 输出里不属于「用户改动」的路径（壳自己的簿记目录）。 */
function isInternalPath(rawPath: string): boolean {
  const p = rawPath.replace(/^"|"$/g, "");
  return /(^|\/)\.vca(\/|$)/.test(p);
}

/** 过滤 `git status --porcelain`：忽略 .vca（检查点/笔记等壳簿记）。 */
export function userDirtyEntries(porcelain: string): string[] {
  const out: string[] = [];
  for (const line of porcelain.split("\n")) {
    if (!line.trim()) continue;
    const raw = line.slice(3).trim();
    const target = raw.includes(" -> ") ? raw.split(" -> ").pop()! : raw;
    if (!isInternalPath(target)) out.push(line);
  }
  return out;
}

function parseIds(text: string): string[] {
  return [...new Set([...text.matchAll(new RegExp(ID_TOKEN_RE, "gi"))].map((m) => m[0].toLowerCase()))];
}

/** workspace id 必须保留 `w:` 前缀（commit/end/exec 只接受带前缀的形态）。 */
function parseWorkspaceId(text: string): string | undefined {
  return text.match(/\bw:[0-9a-f]{32,66}\b/i)?.[0].toLowerCase() ?? parseIds(text)[0];
}

/**
 * 在 CLI preview 文本里找「包含关键字的那一行」的 id；找不到再回落首个 id。
 * CLI 输出不是稳定机器 API，宁可优先取带语义标签的行，降低拿错实体 id 的概率。
 */
/**
 * LayerFS EntityName 约束（v0.1.6 实测）：小写字母/数字/`.`/`_`/`-`，首尾必须是
 * 小写字母或数字，≤63。项目目录名常带大写/随机后缀，直接传会 `Parse("name")`。
 */
function normalizeEntityName(value: string, fallback: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[^a-z0-9]+$/, "")
    .slice(0, 63);
  return normalized || fallback;
}

/** 从 `query layerstacks` 文本里取该 LayerStack 的 head layer id（branch fork 的基线）。 */
function parseHeadLayer(text: string, layerstack: string): string | undefined {
  const lines = text.split("\n");
  const tagged = lines.find(
    (l) => l.includes("head_layer_id") && l.includes(`EntityName("${layerstack}")`),
  );
  const line = tagged ?? lines.find((l) => l.includes("head_layer_id"));
  return line?.match(/head_layer_id:\s*LayerId\(([0-9a-f]{32,66})\)/i)?.[1]?.toLowerCase();
}

function parseIdNear(text: string, keyword: string): string | undefined {
  const lines = text.split("\n");
  for (const line of lines) {
    if (!line.toLowerCase().includes(keyword)) continue;
    const m = line.match(new RegExp(ID_TOKEN_RE, "i"));
    if (m) return m[0].toLowerCase();
  }
  return parseIds(text)[0];
}

function expandHome(p: string): string {
  if (p === "~") return process.env.HOME ?? p;
  if (p.startsWith("~/")) return path.join(process.env.HOME ?? "", p.slice(2));
  return p;
}

/** target 是否落在 root 内（含 root 本身）；路径先 resolve。 */
function isInsideRoot(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export class WorkspaceManager implements SessionWorkspacePort {
  private readonly deps: WorkspaceManagerDeps;
  private readonly run: Runner;
  private readonly git: Runner;
  private readonly now: () => number;
  private readonly platform: NodeJS.Platform;
  private index?: Map<string, WorkspaceSessionInfo>;
  /** 工作流单步隔离树（不写会话索引；进程内分配/释放）。 */
  private readonly ephemeral = new Map<string, WorkspaceSessionInfo>();
  /**
   * 同一仓库的 worktree 增删要串行：并行工作流步骤会同时 `git worktree add`，
   * git 对 index/worktrees 元数据有锁，并发会随机失败。
   */
  private readonly repoLocks = new Map<string, Promise<void>>();

  constructor(deps: WorkspaceManagerDeps) {
    this.deps = deps;
    this.run = deps.run ?? runProcess;
    this.git = deps.runGit ?? runProcess;
    this.now = deps.now ?? Date.now;
    this.platform = deps.platform ?? process.platform;
  }

  // ---------------------------------------------------------------- 索引

  private indexPath(): string {
    return path.join(this.deps.userDataDir, "workspace-sessions.json");
  }

  private entries(): Map<string, WorkspaceSessionInfo> {
    if (this.index) return this.index;
    const out = new Map<string, WorkspaceSessionInfo>();
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath(), "utf8")) as unknown;
      const list = Array.isArray(raw) ? raw : (raw as { sessions?: unknown })?.sessions;
      if (Array.isArray(list)) {
        for (const item of list) {
          if (!item || typeof item !== "object") continue;
          const info = item as WorkspaceSessionInfo;
          if (typeof info.sessionId === "string" && typeof info.cwd === "string") out.set(info.sessionId, info);
        }
      }
    } catch {
      // 无索引或损坏：从空开始（worktree 仍在磁盘上，重新打开会复用）
    }
    this.index = out;
    return out;
  }

  private persist(): void {
    const list = [...this.entries().values()];
    try {
      fs.mkdirSync(path.dirname(this.indexPath()), { recursive: true });
      const tmp = `${this.indexPath()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: list }, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.indexPath());
    } catch (err) {
      this.deps.log?.("[workspace] 写索引失败", err);
    }
  }

  private record(info: WorkspaceSessionInfo): void {
    this.entries().set(info.sessionId, info);
    this.persist();
  }

  private forget(sessionId: string): void {
    this.entries().delete(sessionId);
    this.persist();
  }

  infoOf(sessionId: string): WorkspaceSessionInfo | undefined {
    return this.entries().get(sessionId);
  }

  list(): WorkspaceSessionInfo[] {
    return [...this.entries().values()];
  }

  // ---------------------------------------------------------------- 设置

  private workspaceSettings() {
    return this.deps.getSettings().workspace;
  }

  selectedBackend(): WorkspaceBackendId {
    return normalizeWorkspaceBackend(this.workspaceSettings()?.backend);
  }

  private withRepoLock<T>(repoRoot: string, fn: () => Promise<T>): Promise<T> {
    const key = path.resolve(repoRoot);
    const prev = this.repoLocks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.repoLocks.set(
      key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  private worktreeRoot(): string {
    const configured = this.workspaceSettings()?.worktreeRoot;
    return configured && path.isAbsolute(configured)
      ? expandHome(configured)
      : path.join(this.deps.userDataDir, "worktrees");
  }

  private layerfsSettings() {
    return this.workspaceSettings()?.layerfs ?? {};
  }

  private layerfsBin(): string {
    return this.layerfsSettings().bin || process.env.LAYERFS_BIN || "layerfs";
  }

  private layerfsContextFile(): string {
    return (
      process.env.LAYERFS_CONTEXT ||
      path.join(this.deps.userDataDir, "layerfs", "context")
    );
  }

  private layerfsEnv(): NodeJS.ProcessEnv {
    // 前置 ~/.local/bin：Linux 容器投影依赖 docker wrap（ExtraHosts + AppArmor）
    // 与本机 layerfs CLI；Electron 启动 PATH 往往不含用户 bin。
    const homeBin = process.env.HOME ? path.join(process.env.HOME, ".local", "bin") : "";
    const basePath = this.deps.pathEnv ?? process.env.PATH ?? "";
    const pathValue = homeBin && !basePath.split(path.delimiter).includes(homeBin)
      ? `${homeBin}${path.delimiter}${basePath}`
      : basePath;
    return {
      ...process.env,
      PATH: pathValue,
      LAYERFS_CONTEXT: this.layerfsContextFile(),
    };
  }

  // ---------------------------------------------------------------- prepare

  async prepare(
    sessionId: string,
    requestedCwd: string,
    opts: { fallbackCwd?: string; reuse?: boolean } = {},
  ): Promise<{ cwd: string; info: WorkspaceSessionInfo }> {
    const requested = normalizeWorkspaceBackend(this.workspaceSettings()?.backend);
    // 隔离树被清理后再开会话：请求的 cwd 可能已不存在，回落原始项目目录。
    let effectiveCwd = requestedCwd;
    if (!fs.existsSync(effectiveCwd) && opts.fallbackCwd) effectiveCwd = opts.fallbackCwd;
    // 会话重启/归档恢复会把「上一会话的实际 cwd」再传进来：
    // - 隔离树仍存在 → 直接接管（保住未提交改动与内核 resume 的路径一致性）；
    // - 不存在/被清理 → 映射回原始项目目录，重建隔离树。
    const adopted =
      requested !== "passthrough" && opts.reuse === true
        ? this.adoptExisting(sessionId, effectiveCwd, requested)
        : undefined;
    if (adopted) return { cwd: adopted.cwd, info: adopted };
    const projectCwd = this.resolveProjectCwd(effectiveCwd);
    const base: WorkspaceSessionInfo = {
      sessionId,
      backend: "passthrough",
      cwd: projectCwd,
      requestedCwd: projectCwd,
      createdAt: this.now(),
      updatedAt: this.now(),
    };

    if (requested === "git-worktree") {
      const prepared = await this.prepareWorktree(sessionId, projectCwd, requested);
      this.record(prepared);
      return { cwd: prepared.cwd, info: prepared };
    }
    if (requested === "layerfs") {
      const prepared = await this.prepareLayerfs(sessionId, projectCwd, requested);
      this.record(prepared);
      return { cwd: prepared.cwd, info: prepared };
    }
    // 默认路径：不写索引（保持历史行为零副作用）
    return { cwd: projectCwd, info: base };
  }

  /**
   * 接管同一隔离树（会话重启 / 归档恢复）：
   * 把旧会话的所有权转给新 sessionId，旧会话 close 时 release 找不到条目 → 不会删树。
   */
  private adoptExisting(
    sessionId: string,
    requestedCwd: string,
    backend: WorkspaceBackendId,
  ): WorkspaceSessionInfo | undefined {
    const target = path.resolve(requestedCwd);
    for (const info of [...this.entries().values()]) {
      if (info.backend !== backend) continue;
      const root = backend === "git-worktree" ? info.worktreePath : info.layerfs?.mountPath;
      if (!root) continue;
      const abs = path.resolve(root);
      if (target !== abs && !target.startsWith(abs + path.sep)) continue;
      // 陈旧登记：树已不在磁盘上 → 清掉条目，让调用方按新会话重建。
      if (!fs.existsSync(abs) || !fs.existsSync(target)) {
        this.forget(info.sessionId);
        return undefined;
      }
      this.entries().delete(info.sessionId);
      const adopted: WorkspaceSessionInfo = {
        ...info,
        sessionId,
        cwd: target,
        updatedAt: this.now(),
      };
      this.record(adopted);
      return adopted;
    }
    return undefined;
  }

  /** 若 cwd 落在已登记的隔离树内，返回其原始项目目录。 */
  private resolveProjectCwd(cwd: string): string {
    const target = path.resolve(cwd);
    for (const info of this.entries().values()) {
      for (const root of [info.worktreePath, info.layerfs?.mountPath]) {
        if (!root) continue;
        const abs = path.resolve(root);
        if (target === abs || target.startsWith(abs + path.sep)) return info.requestedCwd;
      }
    }
    return cwd;
  }

  /**
   * 手工清理一条已登记但会话已关闭的隔离工作区。
   * - git-worktree：只清理**无改动**的树（有改动/新提交一律保留）；
   * - layerfs：走 `workspace end`（不 `--discard`）。
   * 活跃会话不应调用（IPC 层已过滤）。
   */
  async cleanup(sessionId: string): Promise<WorkspaceReleaseResult> {
    const info = this.entries().get(sessionId);
    if (!info) return { removed: false };
    if (info.backend === "git-worktree") {
      const r = await this.releaseWorktree(info, "clean");
      if (r.removed) this.forget(sessionId);
      return r;
    }
    if (info.backend === "layerfs") return this.release(sessionId);
    this.forget(sessionId);
    return { removed: false };
  }

  /**
   * 工作流 `workspace: isolated` 单步隔离（期 4）：
   * 强制 git-worktree（与全局 backend 无关），不写会话索引 —— 步骤结束即释放。
   * 非 git 项目降级 passthrough 并返回原因，调用方据此在 step 结果里标注。
   */
  async prepareEphemeral(id: string, cwd: string): Promise<WorkspaceSessionInfo> {
    const info = await this.prepareWorktree(id, this.resolveProjectCwd(cwd), "git-worktree");
    this.ephemeral.set(id, info);
    return info;
  }

  async releaseEphemeral(id: string): Promise<WorkspaceReleaseResult> {
    const info = this.ephemeral.get(id);
    if (!info) return { removed: false };
    this.ephemeral.delete(id);
    if (info.backend !== "git-worktree") return { removed: false };
    // 单步隔离树不遵循会话级 keep 策略：否则并行步骤会无限堆积 worktree。
    return this.releaseWorktree(info, "clean");
  }

  private async prepareWorktree(
    sessionId: string,
    requestedCwd: string,
    requested: WorkspaceBackendId,
  ): Promise<WorkspaceSessionInfo> {
    const fallback = (reason: WorkspaceIssue, partial?: Partial<WorkspaceSessionInfo>): WorkspaceSessionInfo => ({
      sessionId,
      backend: "passthrough",
      cwd: requestedCwd,
      requestedCwd,
      createdAt: this.now(),
      updatedAt: this.now(),
      degraded: { requested, reason },
      ...partial,
    });

    const gitVersion = await this.git("git", ["--version"], { timeoutMs: 10_000 });
    if (gitVersion.code !== 0) return fallback(issue("git_unavailable", gitVersion));

    const top = await this.git("git", ["rev-parse", "--show-toplevel"], { cwd: requestedCwd, timeoutMs: 15_000 });
    const repoRoot = top.stdout.trim();
    if (top.code !== 0 || !repoRoot) return fallback(issue("not_a_git_repo", top));

    const head = await this.git("git", ["rev-parse", "HEAD"], { cwd: repoRoot, timeoutMs: 15_000 });
    const baseCommit = head.stdout.trim();
    if (head.code !== 0 || !baseCommit) return fallback(issue("no_initial_commit", head));

    const prefixRes = await this.git("git", ["rev-parse", "--show-prefix"], { cwd: requestedCwd, timeoutMs: 15_000 });
    const prefix = prefixRes.code === 0 ? prefixRes.stdout.trim().replace(/\/+$/, "") : "";

    const safeId = safeWorkspaceSessionId(sessionId);
    const branch = `vas/${safeId}`;
    let worktreePath = path.join(this.worktreeRoot(), shorthash(repoRoot), safeId);
    const allocation = await this.withRepoLock(repoRoot, async () => {
      const list = await this.git("git", ["worktree", "list", "--porcelain"], { cwd: repoRoot, timeoutMs: 15_000 });
      const registered = new Set(
        list.stdout
          .split("\n")
          .filter((l) => l.startsWith("worktree "))
          .map((l) => path.resolve(l.slice("worktree ".length).trim())),
      );
      // 登记还在但目录被手动删掉：git 元数据是陈旧的，先 prune 再重建。
      let registeredHere = registered.has(path.resolve(worktreePath));
      if (registeredHere && !fs.existsSync(worktreePath)) {
        await this.git("git", ["worktree", "prune"], { cwd: repoRoot, timeoutMs: 15_000 });
        registeredHere = false;
      }

      if (!registeredHere) {
        // 目录存在但不是注册的 worktree：空目录先移除，否则换一个后缀，避免误删用户文件
        if (fs.existsSync(worktreePath)) {
          try {
            if (fs.readdirSync(worktreePath).length === 0) fs.rmdirSync(worktreePath);
            else worktreePath = `${worktreePath}-${this.now().toString(36)}`;
          } catch {
            worktreePath = `${worktreePath}-${this.now().toString(36)}`;
          }
        }
        fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
        const branchExists =
          (await this.git("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: repoRoot, timeoutMs: 15_000 })).code === 0;
        const add = branchExists
          ? await this.git("git", ["worktree", "add", worktreePath, branch], { cwd: repoRoot, timeoutMs: GIT_TIMEOUT })
          : await this.git("git", ["worktree", "add", "-b", branch, worktreePath, "HEAD"], {
              cwd: repoRoot,
              timeoutMs: GIT_TIMEOUT,
            });
        if (add.code !== 0) {
          await this.git("git", ["worktree", "prune"], { cwd: repoRoot, timeoutMs: 15_000 });
          return { ok: false as const, reason: issue("worktree_add_failed", add), path: worktreePath };
        }
      }
      return { ok: true as const, path: worktreePath };
    });
    if (!allocation.ok) {
      return fallback(allocation.reason, { repoRoot, branch, baseCommit, worktreePath: allocation.path });
    }
    worktreePath = allocation.path;

    const cwd = prefix ? path.join(worktreePath, prefix) : worktreePath;
    if (!fs.existsSync(cwd)) {
      // 子目录在新工作树里不存在（例如未跟踪目录）：回落到 worktree 根
      this.copyProjectState(requestedCwd, worktreePath);
      return {
        sessionId,
        backend: "git-worktree",
        cwd: worktreePath,
        requestedCwd,
        createdAt: this.now(),
        updatedAt: this.now(),
        repoRoot,
        branch,
        baseCommit,
        worktreePath,
      };
    }
    this.copyProjectState(requestedCwd, cwd);
    return {
      sessionId,
      backend: "git-worktree",
      cwd,
      requestedCwd,
      createdAt: this.now(),
      updatedAt: this.now(),
      repoRoot,
      branch,
      baseCommit,
      worktreePath,
    };
  }

  /**
   * 把项目级 `.vca/project` / `.vca/workflows` 复制到隔离树（best-effort）。
   * 这些目录通常被 .gitignore，worktree add 不会带过来；缺了它们，
   * 项目记忆注入与工作流列表在隔离会话里会凭空消失。
   * 注意：复制后各自独立演进（不会回写主工作区），这是隔离的代价，不静默合并。
   * 项目笔记不复制：IPC 对隔离会话仍解析到原始项目目录（共享）。
   */
  private copyProjectState(fromCwd: string, toCwd: string): void {
    for (const rel of [path.join(".vca", "project"), path.join(".vca", "workflows")]) {
      const src = path.join(fromCwd, rel);
      const dst = path.join(toCwd, rel);
      if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
      try {
        fs.cpSync(src, dst, { recursive: true });
      } catch (err) {
        this.deps.log?.(`[workspace] 复制 ${rel} 失败`, err);
      }
    }
  }

  private async prepareLayerfs(
    sessionId: string,
    requestedCwd: string,
    requested: WorkspaceBackendId,
  ): Promise<WorkspaceSessionInfo> {
    const fallback = (reason: WorkspaceIssue): WorkspaceSessionInfo => ({
      sessionId,
      backend: "passthrough",
      cwd: requestedCwd,
      requestedCwd,
      createdAt: this.now(),
      updatedAt: this.now(),
      degraded: { requested, reason },
    });

    if (this.platform !== "linux" && this.platform !== "darwin") {
      return fallback(issue("unsupported_platform", `platform=${this.platform}`));
    }
    const lf = this.layerfsSettings();
    const bin = this.layerfsBin();
    const ver = await this.run(bin, ["--version"], { timeoutMs: 10_000, env: this.layerfsEnv() });
    if (ver.code !== 0) return fallback(issue("layerfs_unavailable", ver));

    const storePath = lf.storePath || process.env.LAYERFS_STORE;
    if (!storePath || !path.isAbsolute(storePath)) {
      return fallback(issue("layerfs_not_configured", "workspace.layerfs.storePath"));
    }
    // 官方约束：Store 必须在被导入的项目目录之外（否则会把 Store 自己导入成内容）。
    if (isInsideRoot(requestedCwd, storePath)) {
      return fallback(issue("layerfs_store_failed", "Store path must be outside the project directory"));
    }
    const env = this.layerfsEnv();
    const runLf = (args: string[]) => this.run(bin, args, { timeoutMs: CMD_TIMEOUT, env });

    try {
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
    } catch (err) {
      return fallback(issue("layerfs_store_failed", String(err)));
    }
    if (!fs.existsSync(storePath)) {
      const created = await runLf(["db", "create", storePath]);
      if (created.code !== 0) return fallback(issue("layerfs_store_failed", created));
    }
    const ctx = await runLf(["context", "use", "--store", storePath]);
    if (ctx.code !== 0) return fallback(issue("layerfs_store_failed", ctx));

    const layerstack = normalizeEntityName(lf.layerstack || path.basename(requestedCwd), "vas-project");
    let stacks = await runLf(["query", "layerstacks"]);
    const known = stacks.code === 0 && stacks.stdout.includes(layerstack);
    if (!known) {
      const init = await runLf(["layerstack", "init", "--name", layerstack, requestedCwd]);
      if (init.code !== 0) return fallback(issue("layerfs_store_failed", init));
      // init 之前查的清单没有这条 stack 的 head；重新查一次，供 branch fork 取基线。
      stacks = await runLf(["query", "layerstacks"]);
    }

    const safeId = safeWorkspaceSessionId(sessionId);
    const branchName = normalizeEntityName(`vas-${safeId}`, "vas-branch");
    const forkArgs = ["branch", "fork", "--name", branchName];
    // v0.1.6 实测：不带 --layer 的 branch fork 直接 Parse("Fork source") 失败；
    // 缺省用当前 LayerStack 的 head layer 作为基线。
    const baseLayer = lf.baseLayer || parseHeadLayer(stacks.stdout, layerstack);
    if (baseLayer) forkArgs.push("--layer", baseLayer);
    const fork = await runLf(forkArgs);
    const branchId = parseIdNear(fork.stdout, "branch");
    if (fork.code !== 0 || !branchId) {
      return fallback(issue(fork.code !== 0 ? "layerfs_fork_failed" : "layerfs_id_unparsed", fork));
    }

    // v0.1.6 实测：Linux 默认 FUSE 投影能挂载，但宿主写入可能被 default_permissions
    // 拒绝（目录显示 root:root）。默认改用 materialize（宿主真实目录），FUSE 显式 opt-in。
    // 容器投影要求 FUSE（官方 CLI）；配置了 container 时强制 fuse。
    // daemon validate_root：路径须在 /workspace 下且不能等于 /workspace 本身。
    const container = lf.container?.trim();
    if (container) {
      const docker = await this.probeDocker();
      if (!docker.available) {
        return fallback(issue("layerfs_docker_unavailable", docker.detail ?? "docker unavailable"));
      }
    }

    let mountPath: string;
    if (container) {
      mountPath = `/workspace/${safeId}`;
    } else {
      const mountRoot = lf.mountRoot || path.join(this.deps.userDataDir, "layerfs-workspaces");
      if (isInsideRoot(requestedCwd, mountRoot)) {
        return fallback(issue("layerfs_workspace_failed", "mountRoot must be outside the project directory"));
      }
      mountPath = path.join(mountRoot, safeId);
      try {
        fs.mkdirSync(mountRoot, { recursive: true });
        if (fs.existsSync(mountPath) && fs.readdirSync(mountPath).length > 0) {
          mountPath = `${mountPath}-${this.now().toString(36)}`;
        }
      } catch (err) {
        return fallback(issue("layerfs_workspace_failed", String(err)));
      }
    }
    const projection = container ? "fuse" : lf.projection ?? "materialize";
    const wsArgs = ["workspace", "create", branchId, "--at", mountPath, "--projection", projection];
    if (container) wsArgs.push("--container", container);
    const ws = await runLf(wsArgs);
    const workspaceId = parseWorkspaceId(ws.stdout);
    if (ws.code !== 0) return fallback(issue("layerfs_workspace_failed", ws));
    if (!workspaceId) {
      // Workspace 已创建但拿不到 id：无法 commit/end，按降级处理并提示
      return fallback(issue("layerfs_id_unparsed", ws));
    }

    return {
      sessionId,
      backend: "layerfs",
      cwd: mountPath,
      requestedCwd,
      createdAt: this.now(),
      updatedAt: this.now(),
      layerfs: {
        workspaceId,
        branchId,
        mountPath,
        storePath,
        projection,
      },
    };
  }

  /** Docker 是否可用（容器投影前置）。测试可经 run() 注入 `docker` 程序。 */
  private async probeDocker(): Promise<{ available: boolean; detail?: string }> {
    const r = await this.run("docker", ["info"], { timeoutMs: 8_000, env: this.layerfsEnv() });
    if (r.code === 0) return { available: true };
    return { available: false, detail: detailOf(r) ?? "docker info failed" };
  }

  // ---------------------------------------------------------------- release

  async release(sessionId: string): Promise<WorkspaceReleaseResult> {
    const info = this.entries().get(sessionId);
    if (!info) return { removed: false };
    if (info.backend === "git-worktree") {
      const result = await this.releaseWorktree(info);
      if (result.removed) this.forget(sessionId);
      return result;
    }
    if (info.backend === "layerfs") {
      const result = await this.releaseLayerfs(info);
      if (result.removed) this.forget(sessionId);
      return result;
    }
    this.forget(sessionId);
    return { removed: false };
  }

  private async releaseWorktree(
    info: WorkspaceSessionInfo,
    cleanupOverride?: "clean" | "keep",
  ): Promise<WorkspaceReleaseResult> {
    const cleanup = cleanupOverride ?? normalizeWorktreeCleanup(this.workspaceSettings()?.worktreeCleanup);
    const repoRoot = info.repoRoot;
    const wt = info.worktreePath;
    if (!repoRoot || !wt) return { removed: false, kept: true, reason: issue("worktree_not_found") };
    if (cleanup === "keep") {
      return { removed: false, kept: true, path: wt };
    }
    const status = await this.git("git", ["status", "--porcelain"], { cwd: info.cwd, timeoutMs: 20_000 });
    if (status.code !== 0) {
      return { removed: false, kept: true, path: wt, reason: issue("worktree_not_found", status) };
    }
    const dirty = userDirtyEntries(status.stdout);
    if (dirty.length > 0) {
      return { removed: false, kept: true, path: wt, reason: issue("worktree_dirty", dirty.slice(0, 20).join("\n")) };
    }
    if (info.baseCommit) {
      const ahead = await this.git("git", ["rev-list", "--count", `${info.baseCommit}..HEAD`], {
        cwd: info.cwd,
        timeoutMs: 20_000,
      });
      const n = Number(ahead.stdout.trim());
      if (ahead.code === 0 && Number.isFinite(n) && n > 0) {
        return { removed: false, kept: true, path: wt, reason: issue("worktree_commits", `${n}`) };
      }
    }
    return this.withRepoLock(repoRoot, async () => {
      const rm = await this.git("git", ["worktree", "remove", "--force", wt], {
        cwd: repoRoot,
        timeoutMs: GIT_TIMEOUT,
      });
      if (rm.code !== 0) {
        return { removed: false, kept: true, path: wt, reason: issue("worktree_cleanup_failed", rm) };
      }
      if (info.branch) {
        await this.git("git", ["branch", "-D", info.branch], { cwd: repoRoot, timeoutMs: 20_000 });
      }
      await this.git("git", ["worktree", "prune"], { cwd: repoRoot, timeoutMs: 20_000 });
      return { removed: true, path: wt };
    });
  }

  private async releaseLayerfs(info: WorkspaceSessionInfo): Promise<WorkspaceReleaseResult> {
    const workspaceId = info.layerfs?.workspaceId;
    if (!workspaceId) return { removed: false, kept: true, reason: issue("layerfs_id_unparsed") };
    const bin = this.layerfsBin();
    const env = this.layerfsEnv();
    const end = await this.run(bin, ["workspace", "end", workspaceId], { timeoutMs: CMD_TIMEOUT, env });
    if (end.code === 0) return { removed: true, path: info.cwd };
    // 不自动追加 --discard：未提交状态是否丢弃必须由用户在菜单里显式提交/丢弃，
    // 关闭会话本身不等于「放弃这些改动」。
    this.deps.log?.(`[workspace] layerfs workspace end 失败: ${detailOf(end) ?? ""}`);
    return { removed: false, kept: true, path: info.cwd, reason: issue("layerfs_command_failed", end) };
  }

  /** layerfs：把 Workspace 状态提交到分支（显式动作）。 */
  async commit(sessionId: string): Promise<{ ok: boolean; error?: WorkspaceIssue }> {
    const info = this.entries().get(sessionId);
    if (info?.backend !== "layerfs" || !info.layerfs?.workspaceId) {
      return { ok: false, error: issue("unsupported_backend", "commit requires a layerfs session") };
    }
    const r = await this.run(this.layerfsBin(), ["workspace", "commit", info.layerfs.workspaceId], {
      timeoutMs: CMD_TIMEOUT,
      env: this.layerfsEnv(),
    });
    return r.code === 0 ? { ok: true } : { ok: false, error: issue("layerfs_command_failed", r) };
  }

  /**
   * layerfs：列出 Workspace 冲突（原样透传 CLI 文本；不做选边）。
   * 上游对纯 materialize 宿主会话可能返回 InvalidExecution——如实上报，不静默清空。
   */
  async listConflicts(sessionId: string): Promise<{ ok: boolean; text?: string; error?: WorkspaceIssue }> {
    const info = this.entries().get(sessionId);
    if (info?.backend !== "layerfs" || !info.layerfs?.workspaceId) {
      return { ok: false, error: issue("unsupported_backend", "conflicts require a layerfs session") };
    }
    const r = await this.run(this.layerfsBin(), ["workspace", "conflicts", info.layerfs.workspaceId], {
      timeoutMs: CMD_TIMEOUT,
      env: this.layerfsEnv(),
    });
    if (r.code !== 0) return { ok: false, error: issue("layerfs_command_failed", r) };
    return { ok: true, text: `${r.stdout}\n${r.stderr}`.trim().slice(0, 20_000) };
  }

  /** layerfs：显式决议冲突（ADR：绝不自动选边）。 */
  async resolveConflict(
    sessionId: string,
    conflictId: string,
    choice: "branch" | "layer" | "working-tree",
  ): Promise<{ ok: boolean; error?: WorkspaceIssue }> {
    const info = this.entries().get(sessionId);
    if (info?.backend !== "layerfs" || !info.layerfs?.workspaceId) {
      return { ok: false, error: issue("unsupported_backend", "resolve requires a layerfs session") };
    }
    const id = typeof conflictId === "string" ? conflictId.trim() : "";
    if (!id || id.length > 200) {
      return { ok: false, error: issue("layerfs_command_failed", "invalid conflict id") };
    }
    const flag =
      choice === "branch" ? "--branch" : choice === "layer" ? "--layer" : "--working-tree";
    const r = await this.run(
      this.layerfsBin(),
      ["workspace", "resolve", info.layerfs.workspaceId, id, flag],
      { timeoutMs: CMD_TIMEOUT, env: this.layerfsEnv() },
    );
    return r.code === 0 ? { ok: true } : { ok: false, error: issue("layerfs_command_failed", r) };
  }

  /**
   * layerfs：`layerstack add <branch>` 发布为不可变 Layer。
   * 并发两分支抢 head 时上游返回 HeadMoved——如实失败，不自动 rebase/选边。
   */
  async publish(sessionId: string): Promise<{ ok: boolean; text?: string; error?: WorkspaceIssue }> {
    const info = this.entries().get(sessionId);
    const branchId = info?.layerfs?.branchId;
    if (info?.backend !== "layerfs" || !branchId) {
      return { ok: false, error: issue("unsupported_backend", "publish requires a layerfs session") };
    }
    const r = await this.run(this.layerfsBin(), ["layerstack", "add", branchId], {
      timeoutMs: CMD_TIMEOUT,
      env: this.layerfsEnv(),
    });
    if (r.code !== 0) return { ok: false, error: issue("layerfs_command_failed", r) };
    return { ok: true, text: `${r.stdout}\n${r.stderr}`.trim().slice(0, 20_000) };
  }

  /**
   * 只读可视化：LayerFS 的 query 输出是 preview 文本（官方明确非稳定机器 API），
   * 原样返回给 UI，不尝试解析成结构体 —— 解析失败比展示原文更容易误导。
   */
  async layerfsQuery(kind: "status" | "branches" | "commits"): Promise<{ ok: boolean; text?: string; error?: WorkspaceIssue }> {
    if (this.platform !== "linux" && this.platform !== "darwin") {
      return { ok: false, error: issue("unsupported_platform") };
    }
    const lf = this.layerfsSettings();
    const storePath = lf.storePath || process.env.LAYERFS_STORE;
    if (!storePath) return { ok: false, error: issue("layerfs_not_configured", "STORE") };
    const bin = this.layerfsBin();
    const env = this.layerfsEnv();
    // 只读查询也需要 context 指向 Store；设置页可能在首个会话之前就点“刷新”。
    const ctx = await this.run(bin, ["context", "use", "--store", storePath], { timeoutMs: CMD_TIMEOUT, env });
    if (ctx.code !== 0) return { ok: false, error: issue("layerfs_store_failed", ctx) };
    const args = kind === "status" ? ["query", "layerstacks"] : kind === "branches" ? ["query", "branches"] : ["query", "commits"];
    const r = await this.run(bin, args, { timeoutMs: CMD_TIMEOUT, env });
    if (r.code !== 0) return { ok: false, error: issue("layerfs_command_failed", r) };
    return { ok: true, text: r.stdout.trim().slice(0, 20_000) };
  }

  /** git-worktree：显式合并会话分支回主工作区。 */
  async merge(sessionId: string): Promise<WorkspaceMergeResult> {
    const info = this.entries().get(sessionId);
    if (!info || info.backend !== "git-worktree" || !info.worktreePath || !info.repoRoot || !info.branch) {
      return { ok: false, errorCode: "unsupported_backend", error: "merge is only supported for git-worktree sessions" };
    }
    // 与 worktree 增删串行：同一仓库 index/工作树元数据不能并发写
    const repoRoot = info.repoRoot;
    const branch = info.branch;
    return this.withRepoLock(repoRoot, async () => {
      let committed = false;
      const status = await this.git("git", ["status", "--porcelain"], { cwd: info.cwd, timeoutMs: 20_000 });
      if (status.code !== 0) return { ok: false, errorCode: "worktree_not_found", error: detailOf(status) };
      if (userDirtyEntries(status.stdout).length > 0) {
        // 排除壳自己的 .vca 簿记（检查点/笔记），否则会把快照提交进用户分支
        const add = await this.git("git", ["add", "-A", "--", ".", ":(exclude).vca"], {
          cwd: info.cwd,
          timeoutMs: 20_000,
        });
        if (add.code !== 0) return { ok: false, errorCode: "merge_failed", error: detailOf(add) };
        const commit = await this.git(
          "git",
          ["commit", "-m", `vas: session ${safeWorkspaceSessionId(sessionId)} workspace`],
          { cwd: info.cwd, timeoutMs: 30_000 },
        );
        if (commit.code !== 0) return { ok: false, errorCode: "merge_failed", error: detailOf(commit) };
        committed = true;
      }
      // 主工作区 dirty 时拒绝合并，避免把用户未提交的改动卷进冲突
      const mainStatus = await this.git("git", ["status", "--porcelain"], { cwd: repoRoot, timeoutMs: 20_000 });
      if (mainStatus.code === 0 && userDirtyEntries(mainStatus.stdout).length > 0) {
        return { ok: false, errorCode: "merge_main_dirty", branch: branch, committed };
      }
      const merge = await this.git("git", ["merge", "--no-ff", "--no-edit", branch], {
        cwd: repoRoot,
        timeoutMs: GIT_TIMEOUT,
      });
      if (merge.code !== 0) {
        const conflicts = `${merge.stdout}\n${merge.stderr}`
          .split("\n")
          .filter((l) => /^CONFLICT|^Auto-merging/.test(l.trim()))
          .map((l) => l.trim());
        await this.git("git", ["merge", "--abort"], { cwd: repoRoot, timeoutMs: 20_000 });
        return {
          ok: false,
          errorCode: conflicts.length > 0 ? "merge_conflict" : "merge_failed",
          error: detailOf(merge),
          conflicts: conflicts.length > 0 ? conflicts : undefined,
          branch: branch,
          committed,
        };
      }
      return { ok: true, branch: branch, committed };
    });
  }

  // ---------------------------------------------------------------- probe

  async probe(projectCwd?: string): Promise<WorkspaceStatus> {
    const selected = this.selectedBackend();
    const backends: WorkspaceBackendProbe[] = [{ id: "passthrough", available: true }];

    const gitVer = await this.git("git", ["--version"], { timeoutMs: 10_000 });
    const gitAvailable = gitVer.code === 0;
    let gitRepo: WorkspaceStatus["gitRepo"];
    if (gitAvailable && projectCwd) {
      const top = await this.git("git", ["rev-parse", "--show-toplevel"], { cwd: projectCwd, timeoutMs: 15_000 });
      const root = top.stdout.trim();
      gitRepo = top.code === 0 && root ? { ok: true, root } : { ok: false, reason: "not_a_git_repo" };
    }
    backends.push(
      gitAvailable
        ? { id: "git-worktree", available: gitRepo ? gitRepo.ok : true, version: gitVer.stdout.trim(), ...(gitRepo && !gitRepo.ok ? { reason: issue("not_a_git_repo") } : {}) }
        : { id: "git-worktree", available: false, reason: issue("git_unavailable", gitVer) },
    );

    const lf = this.layerfsSettings();
    let layerfs: WorkspaceStatus["layerfs"];
    if (this.platform !== "linux" && this.platform !== "darwin") {
      backends.push({ id: "layerfs", available: false, reason: issue("unsupported_platform") });
    } else {
      const bin = this.layerfsBin();
      const ver = await this.run(bin, ["--version"], { timeoutMs: 10_000, env: this.layerfsEnv() });
      const storePath = lf.storePath || process.env.LAYERFS_STORE;
      const storeExists = !!storePath && fs.existsSync(storePath);
      const docker = await this.probeDocker();
      layerfs = {
        bin,
        ...(storePath ? { storePath } : {}),
        storeExists,
        experimental: this.platform === "darwin",
        docker,
        ...(lf.container ? { container: lf.container } : {}),
      };
      if (ver.code !== 0) {
        backends.push({ id: "layerfs", available: false, reason: issue("layerfs_unavailable", ver) });
      } else if (!storePath) {
        backends.push({ id: "layerfs", available: false, version: ver.stdout.trim(), reason: issue("layerfs_not_configured", "STORE") });
      } else {
        backends.push({ id: "layerfs", available: true, version: ver.stdout.trim() });
      }
    }

    return { selected, backends, ...(gitRepo ? { gitRepo } : {}), ...(layerfs ? { layerfs } : {}) };
  }
}
