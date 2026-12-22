/**
 * 会话级工作区后端（WorkspaceBackend）的共享类型与纯函数。
 *
 * - passthrough：默认，会话直接使用项目 cwd；
 * - git-worktree：每个会话一棵独立 git 工作树（全平台，需 git 仓）；
 * - layerfs：可选/实验，仅在探测到 LayerFS 时启用（Linux 正式支持）。
 *
 * 主进程实现 src/main/workspace-backend.ts；渲染端只读这里的状态形状。
 */

export const WORKSPACE_BACKENDS = ["passthrough", "git-worktree", "layerfs"] as const;
export type WorkspaceBackendId = (typeof WORKSPACE_BACKENDS)[number];

export function isWorkspaceBackendId(v: unknown): v is WorkspaceBackendId {
  return typeof v === "string" && (WORKSPACE_BACKENDS as readonly string[]).includes(v);
}

export const WORKSPACE_BACKEND_LABELS: Record<WorkspaceBackendId, string> = {
  passthrough: "passthrough（共用项目目录）",
  "git-worktree": "git-worktree（会话独立工作树）",
  layerfs: "layerfs（实验：LayerFS Workspace）",
};

export interface WorkspaceLayerfsSettings {
  /** layerfs 可执行文件；缺省读 LAYERFS_BIN，再回落到 PATH 中的 layerfs */
  bin?: string;
  /** Store 路径；缺省读 LAYERFS_CONTEXT 同目录约定，仍为空则禁用 */
  storePath?: string;
  /** LayerStack 名（项目初始化时使用） */
  layerstack?: string;
  /** fork 的基线 layer id（可选；缺失时让 CLI 选默认） */
  baseLayer?: string;
  /** 每次会话 workspace 的挂载根；缺省 userData/layerfs-workspaces */
  mountRoot?: string;
  /** 投影方式；缺省 materialize（宿主真实目录，v0.1.6 FUSE 宿主写入兼容性差） */
  projection?: "fuse" | "materialize";
  /**
   * 可选：托管容器名（`workspace create --container`）。
   * 配置后强制 FUSE，且 `--at` 为容器内 `/workspace/<sessionId>`（不可为 `/workspace` 本身）；
   * 无 Docker 时 prepare 降级并带 `layerfs_docker_unavailable`。
   */
  container?: string;
}

export interface WorkspaceSessionInfo {
  sessionId: string;
  backend: WorkspaceBackendId;
  /** 会话实际 cwd（内核、fs-guard、checkpoints 都用它） */
  cwd: string;
  /** 用户选择的项目目录（合并/归档时的对照） */
  requestedCwd: string;
  createdAt: number;
  updatedAt: number;
  /** git-worktree：仓库根、分支名、基线提交 */
  repoRoot?: string;
  branch?: string;
  baseCommit?: string;
  worktreePath?: string;
  /** layerfs：Workspace id / Branch id / 投影路径 */
  layerfs?: {
    workspaceId?: string;
    branchId?: string;
    mountPath: string;
    storePath?: string;
    projection?: "fuse" | "materialize";
  };
  /**
   * 请求的后端不可用时的降级说明。存在即表示**隔离未生效**，
   * UI 必须显示原因，不可按后端名渲染成功态。
   */
  degraded?: { requested: WorkspaceBackendId; reason: WorkspaceIssue };
}

/** 结构化原因码：主进程只给码 + 原始细节，渲染端负责本地化。 */
export type WorkspaceIssueCode =
  | "not_a_git_repo"
  | "no_initial_commit"
  | "git_unavailable"
  | "worktree_add_failed"
  | "worktree_not_found"
  | "worktree_dirty"
  | "worktree_commits"
  | "worktree_cleanup_failed"
  | "merge_main_dirty"
  | "merge_conflict"
  | "merge_failed"
  | "layerfs_unavailable"
  | "layerfs_not_configured"
  | "layerfs_store_failed"
  | "layerfs_fork_failed"
  | "layerfs_workspace_failed"
  | "layerfs_id_unparsed"
  | "layerfs_command_failed"
  | "layerfs_docker_unavailable"
  | "unsupported_platform"
  | "unsupported_backend";

export interface WorkspaceIssue {
  code: WorkspaceIssueCode;
  /** 原始命令输出等，不翻译，供排障 */
  detail?: string;
}

export interface WorkspaceBackendProbe {
  id: WorkspaceBackendId;
  available: boolean;
  reason?: WorkspaceIssue;
  /** layerfs 版本或 git 版本 */
  version?: string;
}

export interface WorkspaceStatus {
  /** 设置里选择的后端（不保证可用） */
  selected: WorkspaceBackendId;
  /** 探测结果：不可用项必须带 reason，供 UI 灰显说明 */
  backends: WorkspaceBackendProbe[];
  /** 当前项目是否 git 仓（worktree 可用性的人话原因） */
  gitRepo?: { ok: boolean; root?: string; reason?: WorkspaceIssueCode };
  layerfs?: {
    bin?: string;
    storePath?: string;
    storeExists?: boolean;
    experimental?: boolean;
    /** Docker 是否可用于 `--container` 投影（灰显用） */
    docker?: { available: boolean; detail?: string };
    /** 设置中配置的容器名（未配置则不做容器投影） */
    container?: string;
  };
}

export interface WorkspaceReleaseResult {
  removed: boolean;
  kept?: boolean;
  reason?: WorkspaceIssue;
  path?: string;
}

export interface WorkspaceMergeResult {
  ok: boolean;
  error?: string;
  errorCode?: WorkspaceIssueCode;
  conflicts?: string[];
  branch?: string;
  committed?: boolean;
}

/** 设置里的默认值（渲染端表单与主进程 sanitize 共用）。 */
export const DEFAULT_WORKSPACE_BACKEND: WorkspaceBackendId = "passthrough";

export function normalizeWorktreeCleanup(v: unknown): "clean" | "keep" {
  return v === "keep" ? "keep" : "clean";
}

/** 校验后端选择；非法值回落 passthrough（默认行为永不变）。 */
export function normalizeWorkspaceBackend(v: unknown): WorkspaceBackendId {
  return isWorkspaceBackendId(v) ? v : DEFAULT_WORKSPACE_BACKEND;
}

/**
 * 会话在侧栏/项目维度归属的项目目录。
 * 隔离会话的 cwd 是 worktree（或 LayerFS 挂载点），但用户仍按原项目分组。
 */
export function workspaceProjectPath(meta: {
  cwd: string;
  workspace?: { requestedCwd?: string };
}): string {
  return meta.workspace?.requestedCwd ?? meta.cwd;
}
