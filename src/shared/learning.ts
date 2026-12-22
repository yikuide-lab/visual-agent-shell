/**
 * VAS 学习功能：多阶段 Job 类型与纯函数状态机。
 * 语义对齐 NeoRead 的 phase/status；研读/科研扩展见 docs/learning.md。
 */

export const LEARNING_JOB_KINDS = [
  "ingest",
  "distill-lesson",
  "distill-skill",
  "study-paper",
  "distill-survey",
  "distill-hypothesis",
  "distill-experiment",
] as const;
export type LearningJobKind = (typeof LEARNING_JOB_KINDS)[number];

export const LEARNING_STATUSES = [
  "queued",
  "running",
  "waiting",
  "failed",
  "complete",
  "paused",
] as const;
export type LearningStatus = (typeof LEARNING_STATUSES)[number];

/** ingest 阶段 */
export const INGEST_PHASES = ["queued", "extracting", "indexing", "ready"] as const;
export type IngestPhase = (typeof INGEST_PHASES)[number];

/** distill / 读后卡阶段 */
export const DISTILL_PHASES = ["queued", "drafting", "awaiting_confirm", "published"] as const;
export type DistillPhase = (typeof DISTILL_PHASES)[number];

/** study-paper 额外阶段 */
export const STUDY_PHASES = [
  "queued",
  "extracting",
  "structuring",
  "indexing",
  "drafting",
  "awaiting_confirm",
  "published",
] as const;
export type StudyPhase = (typeof STUDY_PHASES)[number];

export type LearningPhase = IngestPhase | DistillPhase | StudyPhase | string;

export type LearningJobScope = "project" | "global";

export type LearningJob = {
  id: string;
  kind: LearningJobKind;
  scope: LearningJobScope;
  /** project 作用域时的绝对路径 */
  projectPath?: string;
  status: LearningStatus;
  phase: LearningPhase;
  unitsDone: number;
  unitsTotal: number;
  message?: string;
  error?: string;
  /** 种别相关载荷 */
  body: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type LearningEnqueueIngest = {
  kind: "ingest";
  scope: LearningJobScope;
  projectPath?: string;
  /** 绝对路径列表 */
  paths: string[];
};

export type LearningEnqueueDistill = {
  kind: "distill-lesson" | "distill-skill" | "distill-hypothesis" | "distill-experiment";
  scope: LearningJobScope;
  projectPath?: string;
  sessionId?: string;
  title?: string;
  /** 预填草稿 / 摘录 */
  excerpt?: string;
  draft?: string;
  /** 确认后尝试创建 beads issue（仅假设/实验） */
  createBeadsIssue?: boolean;
};

export type LearningEnqueueStudyPaper = {
  kind: "study-paper";
  scope: LearningJobScope;
  projectPath?: string;
  /** 本地 PDF/MD 等路径；可与 identifier 二选一或并用 */
  paths?: string[];
  /** DOI / arXiv id / URL */
  identifier?: string;
  title?: string;
};

export type LearningEnqueueSurvey = {
  kind: "distill-survey";
  scope: LearningJobScope;
  projectPath?: string;
  title?: string;
  /** 知识库文档 id 列表 */
  documentIds: string[];
};

export type LearningEnqueueArgs =
  | LearningEnqueueIngest
  | LearningEnqueueDistill
  | LearningEnqueueStudyPaper
  | LearningEnqueueSurvey;

/** 需用户确认后才写入 KB 的 kind */
export const CONFIRMABLE_LEARNING_KINDS: readonly LearningJobKind[] = [
  "distill-lesson",
  "distill-skill",
  "study-paper",
  "distill-survey",
  "distill-hypothesis",
  "distill-experiment",
];

export function isConfirmableLearningKind(k: string): boolean {
  return (CONFIRMABLE_LEARNING_KINDS as readonly string[]).includes(k);
}

export function isLearningJobKind(v: unknown): v is LearningJobKind {
  return typeof v === "string" && (LEARNING_JOB_KINDS as readonly string[]).includes(v);
}

export function isLearningStatus(v: unknown): v is LearningStatus {
  return typeof v === "string" && (LEARNING_STATUSES as readonly string[]).includes(v);
}

const RESET_PHASES = new Set([
  "extracting",
  "indexing",
  "structuring",
  "drafting",
]);

/** 启动恢复：running → queued，保留其余字段。 */
export function recoverLearningJobs(jobs: LearningJob[]): LearningJob[] {
  const now = new Date().toISOString();
  return jobs.map((j) =>
    j.status === "running"
      ? {
          ...j,
          status: "queued" as const,
          phase: RESET_PHASES.has(j.phase) ? "queued" : j.phase,
          message: j.message ?? "重启后重新排队",
          updatedAt: now,
        }
      : j,
  );
}

/** 活跃（进度 UI 应展示）的 job。 */
export function isActiveLearningJob(job: LearningJob): boolean {
  return (
    job.status === "queued" ||
    job.status === "running" ||
    job.status === "waiting" ||
    job.status === "paused" ||
    (job.status === "failed" && !!job.error)
  );
}

/** 渐进披露：优先 running → waiting → queued → paused → failed。 */
export function pickPrimaryLearningJob(jobs: readonly LearningJob[]): LearningJob | null {
  const active = jobs.filter(isActiveLearningJob);
  if (active.length === 0) return null;
  const rank = (s: LearningStatus): number => {
    switch (s) {
      case "running":
        return 0;
      case "waiting":
        return 1;
      case "queued":
        return 2;
      case "paused":
        return 3;
      case "failed":
        return 4;
      default:
        return 9;
    }
  };
  return [...active].sort((a, b) => {
    const d = rank(a.status) - rank(b.status);
    if (d !== 0) return d;
    return a.updatedAt < b.updatedAt ? 1 : -1;
  })[0]!;
}

export function learningPhaseLabel(phase: string): string {
  switch (phase) {
    case "queued":
      return "排队中";
    case "extracting":
      return "解析中";
    case "structuring":
      return "结构化中";
    case "indexing":
      return "入库中";
    case "ready":
      return "已就绪";
    case "drafting":
      return "起草中";
    case "awaiting_confirm":
      return "待确认";
    case "published":
      return "已发布";
    default:
      return phase || "学习";
  }
}

export function learningKindLabel(kind: string): string {
  switch (kind) {
    case "ingest":
      return "资料入库";
    case "distill-lesson":
      return "提炼教训";
    case "distill-skill":
      return "蒸馏 Skill";
    case "study-paper":
      return "研读论文";
    case "distill-survey":
      return "综述草稿";
    case "distill-hypothesis":
      return "假设卡";
    case "distill-experiment":
      return "实验设计";
    default:
      return kind || "学习";
  }
}

export function learningConfirmDialogTitle(kind: string): string {
  switch (kind) {
    case "study-paper":
      return "确认读后卡";
    case "distill-survey":
      return "确认综述";
    case "distill-hypothesis":
      return "确认假设卡";
    case "distill-experiment":
      return "确认实验设计";
    case "distill-skill":
      return "确认 Skill 草稿";
    default:
      return "确认教训";
  }
}

export function newLearningJobId(): string {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `learn-${t}-${r}`;
}
