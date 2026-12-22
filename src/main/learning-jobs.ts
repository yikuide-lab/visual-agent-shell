/**
 * 学习 Job 队列：持久化、单 worker、重启恢复、staging→publish。
 * 含研读（study-paper）与科研沉淀（survey / hypothesis / experiment）。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { KnowledgeChunk, KnowledgeDocument, KnowledgeScope } from "../shared/knowledge";
import {
  isConfirmableLearningKind,
  type LearningEnqueueArgs,
  type LearningJob,
  type LearningJobScope,
  newLearningJobId,
  recoverLearningJobs,
} from "../shared/learning";
import { chunkTextForKnowledge, extractLearningSource } from "./learning-extract";
import { sanitizeStudyMarkdownText } from "../shared/study-reader";
import { isRevisionConfirmed } from "../shared/study-revision";
import { buildStudyAttachments } from "../shared/study-attachments";
import {
  appendAnnotationBlock,
  buildExperimentDraft,
  buildHypothesisDraft,
  buildReadingCardDraft,
  buildSurveyDraft,
  parsePaperStructure,
  parseScholarIdentifier,
  resolveScholarMeta,
  type PaperStructure,
  type ScholarMeta,
} from "./learning-research";
import type { KnowledgeStore } from "./knowledge-store";

export type LearningJobsDeps = {
  paths: LearningPathsResolver;
  openKnowledgeStore: (projectPath?: string) => KnowledgeStore;
  onChange?: (jobs: LearningJob[]) => void;
  now?: () => string;
  /** 测试可注入 */
  fetchImpl?: typeof fetch;
};

export type LearningPathsResolver = {
  resolveRoot: (scope: LearningJobScope, projectPath?: string) => string;
};

type JobsFile = { version: 1; jobs: LearningJob[] };

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function jobsFilePath(root: string): string {
  return path.join(root, "jobs.json");
}

function workDir(root: string, jobId: string): string {
  return path.join(root, "work", jobId);
}

function publishedDir(root: string, jobId: string): string {
  return path.join(root, "published", jobId);
}

function readJobs(root: string): LearningJob[] {
  const file = jobsFilePath(root);
  if (!fs.existsSync(file)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as JobsFile;
    return Array.isArray(raw.jobs) ? raw.jobs : [];
  } catch {
    return [];
  }
}

function writeJobs(root: string, jobs: LearningJob[]): void {
  ensureDir(root);
  const payload: JobsFile = { version: 1, jobs };
  fs.writeFileSync(jobsFilePath(root), JSON.stringify(payload, null, 2), "utf8");
}

function hashText(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function newDocIdFromPath(filePath: string): string {
  const base = path
    .basename(filePath)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `ingest-${base || "doc"}-${hashText(filePath).slice(0, 8)}`;
}

export class LearningJobService {
  private jobs = new Map<string, LearningJob>();
  private roots = new Set<string>();
  private running = false;
  private readonly now: () => string;

  constructor(private readonly deps: LearningJobsDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  bootstrap(known: Array<{ scope: LearningJobScope; projectPath?: string }>): void {
    for (const k of known) {
      const root = this.deps.paths.resolveRoot(k.scope, k.projectPath);
      this.roots.add(root);
      for (const j of recoverLearningJobs(readJobs(root))) {
        this.jobs.set(j.id, j);
      }
      writeJobs(
        root,
        [...this.jobs.values()].filter((j) => this.jobRoot(j) === root),
      );
    }
    this.emit();
    void this.pump();
  }

  list(filter?: { projectPath?: string }): LearningJob[] {
    const all = [...this.jobs.values()];
    if (!filter?.projectPath) return all.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    return all
      .filter((j) => j.scope === "global" || j.projectPath === filter.projectPath)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  get(id: string): LearningJob | undefined {
    return this.jobs.get(id);
  }

  enqueue(args: LearningEnqueueArgs): { ok: true; job: LearningJob } | { ok: false; error: string } {
    if (args.kind === "ingest") {
      const paths = (args.paths ?? []).map((p) => path.resolve(String(p))).filter(Boolean);
      if (paths.length === 0) return { ok: false, error: "paths 不能为空" };
      if (args.scope === "project" && !args.projectPath) {
        return { ok: false, error: "项目作用域需要 projectPath" };
      }
    } else if (args.kind === "study-paper") {
      const paths = (args.paths ?? []).map((p) => path.resolve(String(p))).filter(Boolean);
      const idRaw = typeof args.identifier === "string" ? args.identifier.trim() : "";
      if (paths.length === 0 && !idRaw) {
        return { ok: false, error: "研读需要本地文件或 DOI/arXiv 标识" };
      }
      if (args.scope === "project" && !args.projectPath) {
        return { ok: false, error: "项目作用域需要 projectPath" };
      }
    } else if (args.kind === "distill-survey") {
      if (!Array.isArray(args.documentIds) || args.documentIds.length === 0) {
        return { ok: false, error: "综述需要至少一个知识库文档 id" };
      }
      if (args.scope === "project" && !args.projectPath) {
        return { ok: false, error: "项目作用域需要 projectPath" };
      }
    } else if (args.scope === "project" && !args.projectPath) {
      return { ok: false, error: "项目作用域需要 projectPath" };
    }

    const id = newLearningJobId();
    const ts = this.now();
    let unitsTotal = 1;
    let body: Record<string, unknown>;
    if (args.kind === "ingest") {
      body = { paths: args.paths.map((p) => path.resolve(p)) };
      unitsTotal = args.paths.length;
    } else if (args.kind === "study-paper") {
      body = {
        paths: (args.paths ?? []).map((p) => path.resolve(p)),
        identifier: args.identifier,
        title: args.title,
      };
      unitsTotal = Math.max(1, (args.paths ?? []).length);
    } else if (args.kind === "distill-survey") {
      body = { documentIds: args.documentIds, title: args.title };
    } else {
      body = {
        sessionId: "sessionId" in args ? args.sessionId : undefined,
        title: args.title,
        excerpt: "excerpt" in args ? args.excerpt : undefined,
        draft: "draft" in args ? args.draft : undefined,
        createBeadsIssue: "createBeadsIssue" in args ? args.createBeadsIssue : undefined,
      };
    }

    const job: LearningJob = {
      id,
      kind: args.kind,
      scope: args.scope,
      ...(args.projectPath ? { projectPath: args.projectPath } : {}),
      status: "queued",
      phase: "queued",
      unitsDone: 0,
      unitsTotal,
      message: "已排队",
      body,
      createdAt: ts,
      updatedAt: ts,
    };
    this.persist(job);
    void this.pump();
    return { ok: true, job };
  }

  pause(id: string): { ok: true; job: LearningJob } | { ok: false; error: string } {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, error: "job 不存在" };
    if (job.status !== "queued" && job.status !== "running" && job.status !== "waiting") {
      return { ok: false, error: `无法暂停: ${job.status}` };
    }
    return { ok: true, job: this.patch(job, { status: "paused", message: "已暂停" }) };
  }

  retry(id: string): { ok: true; job: LearningJob } | { ok: false; error: string } {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, error: "job 不存在" };
    if (job.status !== "failed" && job.status !== "paused") {
      return { ok: false, error: `无法重试: ${job.status}` };
    }
    const next = this.patch(job, {
      status: "queued",
      phase: "queued",
      error: undefined,
      message: "重新排队",
      unitsDone: 0,
    });
    void this.pump();
    return { ok: true, job: next };
  }

  cancel(id: string): { ok: true; job: LearningJob } | { ok: false; error: string } {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, error: "job 不存在" };
    if (job.status === "complete") return { ok: false, error: "已完成，无法取消" };
    return {
      ok: true,
      job: this.patch(job, { status: "failed", error: "已取消", message: "已取消", phase: job.phase }),
    };
  }

  /**
   * 用户确认沉淀草稿并写入 KB。
   * createBeadsIssue：假设/实验卡可选创建 beads 任务（正文仍在 KB）。
   */
  confirmDistill(
    id: string,
    args: {
      draft: string;
      title?: string;
      target: "knowledge" | "skill-pending";
      createBeadsIssue?: boolean;
    },
  ):
    | { ok: true; job: LearningJob; knowledgeDocId?: string; beadsCreateHint?: string }
    | { ok: false; error: string } {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, error: "job 不存在" };
    if (!isConfirmableLearningKind(job.kind)) {
      return { ok: false, error: "非沉淀类 job" };
    }
    if (job.status !== "waiting" && job.phase !== "awaiting_confirm") {
      return { ok: false, error: "当前不在待确认状态" };
    }
    const draft = args.draft.trim();
    if (!draft) return { ok: false, error: "草稿不能为空" };

    if (args.target === "skill-pending" || job.kind === "distill-skill") {
      const next = this.patch(job, {
        status: "complete",
        phase: "published",
        message: "草稿已确认，请保存为 Skill",
        unitsDone: 1,
        body: { ...job.body, draft, title: args.title ?? job.body.title },
      });
      return { ok: true, job: next };
    }

    const store = this.deps.openKnowledgeStore(job.projectPath);
    const title = (args.title?.trim() || String(job.body.title ?? defaultTitleForKind(job.kind))).slice(
      0,
      200,
    );
    const { docId, tags, category, domain } = docMetaForKind(job);
    const wantBeadsHint =
      args.createBeadsIssue === true ||
      job.body.createBeadsIssue === true ||
      job.kind === "distill-hypothesis" ||
      job.kind === "distill-experiment";
    const beadsCreateHint = wantBeadsHint
      ? `bd create ${JSON.stringify(title.slice(0, 80))} --description=${JSON.stringify(`知识库文档: ${docId}`)} -t task -p 2`
      : undefined;
    const finalDraft =
      beadsCreateHint && !draft.includes("bd create")
        ? `${draft.trimEnd()}\n\n## Beads 任务链接（手动）\n\n\`\`\`bash\n${beadsCreateHint}\n\`\`\`\n`
        : draft;

    const doc = this.toDocument(job, docId, title, finalDraft, tags, category, domain);
    const chunks = this.toChunks(doc, finalDraft, tags);
    store.upsertDocument(doc, chunks);

    const next = this.patch(job, {
      status: "complete",
      phase: "published",
      message: "已写入知识库",
      unitsDone: 1,
      body: {
        ...job.body,
        draft: finalDraft,
        knowledgeDocId: docId,
        title,
        ...(beadsCreateHint ? { beadsCreateHint } : {}),
      },
    });
    return {
      ok: true,
      job: next,
      knowledgeDocId: docId,
      ...(beadsCreateHint ? { beadsCreateHint } : {}),
    };
  }

  /** 给已有知识文档追加锚定批注并重建分块。 */
  annotateDocument(args: {
    scope: KnowledgeScope;
    projectPath?: string;
    docId: string;
    anchor: string;
    note: string;
  }): { ok: true; document: KnowledgeDocument } | { ok: false; error: string } {
    const store = this.deps.openKnowledgeStore(args.projectPath);
    const scope = args.scope === "global" ? "global" : "project";
    const existing = store.listDocuments(scope).find((d) => d.id === args.docId);
    if (!existing) return { ok: false, error: "文档不存在" };
    const text = store.getDocumentText(scope, args.docId) ?? "";
    const nextBody = appendAnnotationBlock(text, {
      anchor: args.anchor,
      note: args.note,
      at: this.now(),
    });
    const tags = Array.from(new Set([...existing.tags, "annotation"]));
    const doc: KnowledgeDocument = {
      ...existing,
      tags,
      mtime: Date.now(),
      summary: nextBody.replace(/\s+/g, " ").trim().slice(0, 280),
    };
    store.upsertDocument(doc, this.toChunks(doc, nextBody, tags));
    return { ok: true, document: doc };
  }

  private jobRoot(job: LearningJob): string {
    return this.deps.paths.resolveRoot(job.scope, job.projectPath);
  }

  private persist(job: LearningJob): void {
    this.jobs.set(job.id, job);
    const root = this.jobRoot(job);
    this.roots.add(root);
    const sibling = [...this.jobs.values()].filter((j) => this.jobRoot(j) === root);
    writeJobs(root, sibling);
    this.emit();
  }

  private patch(
    job: LearningJob,
    patch: Partial<Omit<LearningJob, "id" | "kind" | "createdAt">> & {
      error?: string | undefined;
    },
  ): LearningJob {
    const next: LearningJob = {
      ...job,
      ...patch,
      updatedAt: this.now(),
    };
    if ("error" in patch && patch.error === undefined) delete next.error;
    this.persist(next);
    return next;
  }

  private emit(): void {
    this.deps.onChange?.(this.list());
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const next = [...this.jobs.values()].find((j) => j.status === "queued");
        if (!next) break;
        await this.runOne(next.id);
      }
    } finally {
      this.running = false;
    }
  }

  private async runOne(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.status !== "queued") return;
    this.patch(job, { status: "running", message: "运行中" });
    try {
      if (job.kind === "ingest") await this.runIngest(id);
      else if (job.kind === "study-paper") await this.runStudyPaper(id);
      else await this.runDistill(id);
    } catch (err) {
      const cur = this.jobs.get(id);
      if (cur) {
        this.patch(cur, {
          status: "failed",
          error: String(err),
          message: "失败",
        });
      }
    }
  }

  private async runIngest(id: string): Promise<void> {
    let job = this.jobs.get(id)!;
    const paths = Array.isArray(job.body.paths)
      ? job.body.paths.filter((p): p is string => typeof p === "string")
      : [];
    if (paths.length === 0) {
      this.patch(job, { status: "failed", error: "无文件路径", message: "失败" });
      return;
    }

    const root = this.jobRoot(job);
    const staging = workDir(root, job.id);
    ensureDir(staging);

    this.patch(job, {
      phase: "extracting",
      unitsTotal: paths.length,
      unitsDone: 0,
      message: "解析中",
    });

    const extracted: Array<{
      sourcePath: string;
      title: string;
      text: string;
      pages?: number;
      revision: string;
    }> = [];

    for (let i = 0; i < paths.length; i += 1) {
      const filePath = paths[i]!;
      const fileStaging = path.join(staging, `f${String(i).padStart(3, "0")}`);
      ensureDir(fileStaging);
      const result = await extractLearningSource(filePath, {
        layout: true,
        figuresOutDir: fileStaging,
      });
      if (!result.ok) {
        this.patch(this.jobs.get(id)!, {
          status: "failed",
          phase: "extracting",
          error: `文件解析失败（${path.basename(filePath)}）: ${result.error}`,
          message: "解析失败",
          unitsDone: i,
        });
        return;
      }
      const revision = hashText(result.text);
      const base = path.basename(filePath).replace(/[^\w.-]+/g, "_").slice(0, 80);
      const outMd = path.join(fileStaging, `${base || "source"}.md`);
      fs.writeFileSync(outMd, `# ${result.title}\n\n${result.text}\n`, "utf8");
      if (result.layout) {
        fs.writeFileSync(
          path.join(fileStaging, "layout.json"),
          JSON.stringify(
            {
              pages: result.layout.pages,
              blocks: result.layout.blocks,
              figures: result.layout.figures.map((f) => ({
                page: f.page,
                caption: f.caption,
                bbox: f.bbox,
                anchor: f.anchor,
                fileName: f.fileName,
              })),
            },
            null,
            2,
          ),
          "utf8",
        );
      }
      extracted.push({
        sourcePath: filePath,
        title: result.title,
        text: result.text,
        pages: result.pages,
        revision,
      });
      this.patch(this.jobs.get(id)!, {
        unitsDone: i + 1,
        message: `解析 ${i + 1}/${paths.length}`,
      });
    }

    const manifest = {
      version: 1,
      jobId: id,
      files: extracted.map((e) => ({
        sourcePath: e.sourcePath,
        title: e.title,
        revision: e.revision,
        pages: e.pages,
        chars: e.text.length,
      })),
    };
    fs.writeFileSync(path.join(staging, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

    job = this.patch(this.jobs.get(id)!, {
      phase: "indexing",
      message: "入库中",
      unitsDone: 0,
      unitsTotal: extracted.length,
    });

    const store = this.deps.openKnowledgeStore(job.projectPath);
    const docIds: string[] = [];
    for (let i = 0; i < extracted.length; i += 1) {
      const item = extracted[i]!;
      const docId = newDocIdFromPath(item.sourcePath);
      const ext = path.extname(item.sourcePath).replace(/^\./, "") || "txt";
      const doc = this.toDocument(
        job,
        docId,
        item.title,
        item.text,
        ["ingest", "lesson-source", `source:${ext}`],
        "other",
        "general",
      );
      store.upsertDocument(doc, this.toChunks(doc, item.text, doc.tags));
      docIds.push(docId);
      job = this.patch(this.jobs.get(id)!, {
        unitsDone: i + 1,
        message: `入库 ${i + 1}/${extracted.length}`,
      });
    }

    const pub = publishedDir(root, id);
    if (fs.existsSync(pub)) fs.rmSync(pub, { recursive: true, force: true });
    ensureDir(path.dirname(pub));
    fs.renameSync(staging, pub);

    this.patch(this.jobs.get(id)!, {
      status: "complete",
      phase: "ready",
      message: "已就绪",
      unitsDone: extracted.length,
      unitsTotal: extracted.length,
      body: {
        ...job.body,
        documentIds: docIds,
        revision: hashText(docIds.join(",")),
        publishedPath: pub,
      },
    });
  }

  private async runStudyPaper(id: string): Promise<void> {
    let job = this.jobs.get(id)!;
    const paths = Array.isArray(job.body.paths)
      ? job.body.paths.filter((p): p is string => typeof p === "string")
      : [];
    const identifier = typeof job.body.identifier === "string" ? job.body.identifier.trim() : "";
    const parsedId = identifier ? parseScholarIdentifier(identifier) : {};

    const root = this.jobRoot(job);
    const staging = workDir(root, job.id);
    ensureDir(staging);

    let text: string;
    let titleHint =
      typeof job.body.title === "string" && job.body.title.trim()
        ? job.body.title.trim()
        : "研读文献";
    let pages: number | undefined;

    this.patch(job, {
      phase: "extracting",
      message: paths.length > 0 ? `解析中 · ${path.basename(paths[0]!)}` : "解析中",
      unitsTotal: 4,
      unitsDone: 0,
    });

    let layoutSummary: unknown;
    if (paths.length > 0) {
      const filePath = paths[0]!;
      const result = await extractLearningSource(filePath, {
        layout: true,
        figuresOutDir: staging,
        onProgress: ({ page, pages }) => {
          const cur = this.jobs.get(id);
          if (!cur || cur.status !== "running") return;
          // 解析阶段占 0→1：按页推进小数进度感（unitsDone 仍为阶段整数，message 露页码）
          this.patch(cur, {
            phase: "extracting",
            message: `解析中 · ${page}/${pages} 页`,
            unitsTotal: 4,
            unitsDone: 0,
          });
        },
      });
      if (!result.ok) {
        this.patch(this.jobs.get(id)!, {
          status: "failed",
          phase: "extracting",
          error: `文件解析失败（${path.basename(filePath)}）: ${result.error}`,
          message: "解析失败",
        });
        return;
      }
      text = sanitizeStudyMarkdownText(result.text);
      titleHint = result.title || titleHint;
      pages = result.pages;
      if (result.layout) {
        layoutSummary = {
          pages: result.layout.pages,
          blockCount: result.layout.blocks.length,
          figureCount: result.layout.figures.length,
          figures: result.layout.figures.map((f) => ({
            page: f.page,
            caption: f.caption,
            bbox: f.bbox,
            anchor: f.anchor,
            fileName: f.fileName,
          })),
          blocks: result.layout.blocks,
          // 图/表/公式附件：类别、页码、归一化区域、图注与位图文件名（悬停提示 / 点击送图 / 公式渲染用）
          attachments: buildStudyAttachments(result.layout),
        };
        fs.writeFileSync(
          path.join(staging, "layout.json"),
          JSON.stringify(layoutSummary, null, 2),
          "utf8",
        );
      }
      const stagingSourceMd = path.join(staging, "source.md");
      fs.writeFileSync(stagingSourceMd, `# ${titleHint}\n\n${text}\n`, "utf8");
      this.patch(this.jobs.get(id)!, {
        body: { ...this.jobs.get(id)!.body, sourceMdPath: stagingSourceMd },
      });
    } else if (parsedId.doi || parsedId.arxivId) {
      // 仅标识：先拉元数据，正文用摘要占位（完整 PDF 需用户本地导入）
      text = "";
    } else {
      this.patch(this.jobs.get(id)!, {
        status: "failed",
        error: "研读需要本地文件或 DOI/arXiv 标识",
        message: "失败",
      });
      return;
    }

    job = this.patch(this.jobs.get(id)!, {
      phase: "structuring",
      message: "结构化中",
      unitsDone: 1,
    });

    const structure: PaperStructure = text
      ? parsePaperStructure(text, titleHint)
      : {
          title: titleHint,
          sections: [],
          doi: parsedId.doi,
          arxivId: parsedId.arxivId,
        };

    const meta: ScholarMeta = await resolveScholarMeta(
      {
        doi: parsedId.doi || structure.doi,
        arxivId: parsedId.arxivId || structure.arxivId,
        localText: text || undefined,
        titleHint: structure.title,
      },
      this.deps.fetchImpl ?? fetch,
    );

    if (!text && meta.abstract) {
      text = `# ${meta.title || titleHint}\n\n## Abstract\n\n${meta.abstract}\n`;
      structure.abstract = meta.abstract;
      if (meta.title) structure.title = meta.title;
      fs.writeFileSync(path.join(staging, "source.md"), text, "utf8");
    }

    if (!text.trim()) {
      this.patch(this.jobs.get(id)!, {
        status: "failed",
        error: "无法取得文献正文：请导入 PDF/Markdown，或提供可解析的 arXiv/DOI",
        message: "失败",
      });
      return;
    }

    fs.writeFileSync(
      path.join(staging, "manifest.json"),
      JSON.stringify(
        {
          version: 1,
          jobId: id,
          structure,
          meta,
          pages,
          layout: layoutSummary
            ? {
                pages: (layoutSummary as { pages?: number }).pages,
                blockCount: (layoutSummary as { blockCount?: number }).blockCount,
                figureCount: (layoutSummary as { figureCount?: number }).figureCount,
                figures: (layoutSummary as { figures?: unknown }).figures,
              }
            : undefined,
          revision: hashText(text),
        },
        null,
        2,
      ),
      "utf8",
    );

    job = this.patch(this.jobs.get(id)!, {
      phase: "indexing",
      message: "入库中",
      unitsDone: 2,
      body: { ...job.body, structure, meta, layout: layoutSummary },
    });

    const store = this.deps.openKnowledgeStore(job.projectPath);
    const sourceDocId = `paper-${job.id}`;
    const paperTitle = (meta.title || structure.title).slice(0, 200);
    const tags = [
      "paper",
      "study",
      ...(meta.doi || structure.doi ? [`doi:${meta.doi || structure.doi}`] : []),
      ...(meta.arxivId || structure.arxivId ? [`arxiv:${meta.arxivId || structure.arxivId}`] : []),
      ...(layoutSummary ? ["pdf-layout"] : []),
    ];
    const sourceDoc = this.toDocument(job, sourceDocId, paperTitle, text, tags, "paper", "research");
    const sectionChunks: KnowledgeChunk[] =
      structure.sections.length > 0
        ? structure.sections.map((s) => ({
            id: `${sourceDocId}#${s.anchor}`,
            docId: sourceDocId,
            scope: sourceDoc.scope,
            ...(sourceDoc.projectPath ? { projectPath: sourceDoc.projectPath } : {}),
            tags,
            text: `## ${s.heading}\n\n${s.text}`.slice(0, 12_000),
            anchor: s.anchor,
          }))
        : this.toChunks(sourceDoc, text, tags);
    const layoutFigures = (
      layoutSummary && typeof layoutSummary === "object" && "figures" in layoutSummary
        ? (layoutSummary as { figures: Array<{ caption?: string; anchor: string; page: number; fileName?: string }> })
            .figures
        : []
    ).filter((f) => f.caption || f.fileName);
    const figureChunks: KnowledgeChunk[] = layoutFigures.map((f) => ({
      id: `${sourceDocId}#${f.anchor}`,
      docId: sourceDocId,
      scope: sourceDoc.scope,
      ...(sourceDoc.projectPath ? { projectPath: sourceDoc.projectPath } : {}),
      tags: [...tags, "figure"],
      text: `图注 ${f.caption ?? f.anchor}（page ${f.page}${f.fileName ? ` · figures/${f.fileName}` : ""}）`,
      anchor: f.anchor,
    }));
    const chunks = [...(sectionChunks.length ? sectionChunks : this.toChunks(sourceDoc, text, tags)), ...figureChunks];
    const uniqChunks = chunks.map((c, i) => ({ ...c, id: `${sourceDocId}#${i}` }));
    // 人工确认过的修订稿（revision:confirmed）不被自动预处理（重试/重解析）覆盖
    const existingSource = store.listDocuments(sourceDoc.scope).find((d) => d.id === sourceDocId);
    if (!isRevisionConfirmed(existingSource?.tags)) {
      store.upsertDocument(sourceDoc, uniqChunks);
    }

    this.patch(this.jobs.get(id)!, {
      phase: "drafting",
      message: "起草读后卡",
      unitsDone: 3,
      body: { ...job.body, structure, meta, sourceDocId },
    });

    const draft = buildReadingCardDraft(structure, meta);
    const cardTitle = `读后卡 · ${paperTitle}`.slice(0, 200);

    const pub = publishedDir(root, id);
    if (fs.existsSync(pub)) fs.rmSync(pub, { recursive: true, force: true });
    ensureDir(path.dirname(pub));
    fs.renameSync(staging, pub);

    this.patch(this.jobs.get(id)!, {
      status: "waiting",
      phase: "awaiting_confirm",
      message: "待确认读后卡",
      unitsDone: 4,
      unitsTotal: 4,
      body: {
        ...this.jobs.get(id)!.body,
        title: cardTitle,
        draft,
        sourceDocId,
        structure,
        meta,
        publishedPath: pub,
        sourceMdPath: path.join(pub, "source.md"),
      },
    });
  }

  private async runDistill(id: string): Promise<void> {
    let job = this.jobs.get(id)!;
    job = this.patch(job, { phase: "drafting", message: "起草中", unitsTotal: 1, unitsDone: 0 });

    const title =
      typeof job.body.title === "string" && job.body.title.trim()
        ? job.body.title.trim().slice(0, 200)
        : defaultTitleForKind(job.kind);

    let draft =
      typeof job.body.draft === "string" && job.body.draft.trim()
        ? job.body.draft.trim()
        : "";

    if (!draft) {
      if (job.kind === "distill-survey") {
        const ids = Array.isArray(job.body.documentIds)
          ? job.body.documentIds.filter((x): x is string => typeof x === "string")
          : [];
        const store = this.deps.openKnowledgeStore(job.projectPath);
        const papers: Array<{ title: string; excerpt: string }> = [];
        for (const docId of ids) {
          const docs = [
            ...store.listDocuments("project"),
            ...store.listDocuments("global"),
          ];
          const hit = docs.find((d) => d.id === docId);
          const text = hit
            ? store.getDocumentText(hit.scope, docId) ?? ""
            : "";
          papers.push({
            title: hit?.title ?? docId,
            excerpt: text.slice(0, 600),
          });
        }
        draft = buildSurveyDraft(title, papers);
      } else if (job.kind === "distill-hypothesis") {
        const excerpt = typeof job.body.excerpt === "string" ? job.body.excerpt : "";
        draft = buildHypothesisDraft(title, excerpt);
      } else if (job.kind === "distill-experiment") {
        const excerpt = typeof job.body.excerpt === "string" ? job.body.excerpt : "";
        draft = buildExperimentDraft(title, excerpt);
      } else if (job.kind === "distill-skill") {
        draft = `# ${title}\n\n（Skill 草稿，确认后请保存为 Skill）\n`;
      } else {
        const excerpt = typeof job.body.excerpt === "string" ? job.body.excerpt : "";
        draft = buildDefaultLessonDraft(title, excerpt);
      }
    }

    this.patch(this.jobs.get(id)!, {
      status: "waiting",
      phase: "awaiting_confirm",
      message: "待确认",
      unitsDone: 1,
      body: { ...job.body, title, draft },
    });
  }

  private toDocument(
    job: LearningJob,
    id: string,
    title: string,
    text: string,
    tags: string[],
    category: string,
    domain: string,
  ): KnowledgeDocument {
    const scope: KnowledgeScope = job.scope === "global" ? "global" : "project";
    const summary = text.replace(/\s+/g, " ").trim().slice(0, 280);
    return {
      id,
      scope,
      ...(job.projectPath ? { projectPath: job.projectPath } : {}),
      title,
      sourcePath: `learning://${job.id}/${id}`,
      tags,
      mtime: Date.now(),
      summary,
      category,
      domain,
      enabled: true,
      priority: tags.includes("paper") || tags.includes("hypothesis") ? 4 : 3,
    };
  }

  private toChunks(doc: KnowledgeDocument, text: string, tags: string[]): KnowledgeChunk[] {
    return chunkTextForKnowledge(text).map((t, i) => ({
      id: `${doc.id}#${i}`,
      docId: doc.id,
      scope: doc.scope,
      ...(doc.projectPath ? { projectPath: doc.projectPath } : {}),
      tags,
      text: t,
      anchor: `c${i}`,
    }));
  }
}

function defaultTitleForKind(kind: string): string {
  switch (kind) {
    case "distill-skill":
      return "会话 Skill 草稿";
    case "distill-survey":
      return "文献综述";
    case "distill-hypothesis":
      return "研究假设";
    case "distill-experiment":
      return "实验设计";
    case "study-paper":
      return "读后卡";
    default:
      return "会话教训";
  }
}

function docMetaForKind(
  job: LearningJob,
): { docId: string; tags: string[]; category: string; domain: string } {
  switch (job.kind) {
    case "study-paper":
      return {
        docId: `paper-card-${job.id}`,
        tags: ["paper", "reading-card", "distill"],
        category: "paper",
        domain: "research",
      };
    case "distill-survey":
      return {
        docId: `survey-${job.id}`,
        tags: ["survey", "research", "distill"],
        category: "research",
        domain: "research",
      };
    case "distill-hypothesis":
      return {
        docId: `hypothesis-${job.id}`,
        tags: ["hypothesis", "research", "distill"],
        category: "research",
        domain: "research",
      };
    case "distill-experiment":
      return {
        docId: `experiment-${job.id}`,
        tags: ["experiment", "research", "distill"],
        category: "research",
        domain: "research",
      };
    default:
      return {
        docId: `lesson-${job.id}`,
        tags: ["lesson", "distill"],
        category: "process",
        domain: "general",
      };
  }
}

function buildDefaultLessonDraft(title: string, excerpt: string): string {
  const body = excerpt.trim()
    ? excerpt.trim().slice(0, 6000)
    : "（在此补充：问题现象、根因、规避做法、涉及路径）";
  return `# ${title}\n\n## 现象\n\n${body}\n\n## 根因\n\n（待填）\n\n## 规避\n\n（待填）\n\n## 路径\n\n（待填）\n`;
}

export function createLearningPathsResolver(userDataLearningDir: string): LearningPathsResolver {
  return {
    resolveRoot(scope, projectPath) {
      if (scope === "project" && projectPath) {
        return path.join(projectPath, ".vca", "learning");
      }
      return userDataLearningDir;
    },
  };
}
