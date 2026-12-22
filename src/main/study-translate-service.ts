/**
 * 论文翻译后台服务：按文档持久化的翻译任务。
 *
 * - 一份文档一个任务文件（userData/study-translate/<hash>.json，原子写），关闭阅读器也继续跑；
 * - 一次只跑一个批次（全局串行，省 token、好取消）；批次完成即把译文推给渲染进程（按块流式）；
 * - 已完成的块不会再次调用模型（译文与源文指纹落盘，重启/恢复/补译都只处理未完成块）；
 * - 暂停会中止当前批次（该批结果丢弃，下次恢复重做）；失败连续 N 次后置 failed，等用户重试；
 * - 重启后只恢复「运行中」的任务，暂停/失败/已完成的保持原状。
 *
 * 模型调用由注入的 runBatch 完成（生产里是 readonly 权限的一次性内核回合）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseBilingualTranslationResponse } from "../shared/study-reader";
import {
  TRANSLATE_MAX_BLOCKS,
  TRANSLATE_MAX_CONSECUTIVE_FAILURES,
  TRANSLATE_MAX_MISSES,
  TRANSLATE_MAX_SOURCE_CHARS,
  acceptBatchTranslations,
  blockHash,
  buildTranslateBatchPrompt,
  needsTranslation,
  planTranslateBatches,
  type TranslateBlock,
  type TranslateJobState,
  type TranslateProgressEvent,
  type TranslateStatus,
} from "../shared/study-translate";

export type TranslateRunBatch = (
  args: { prompt: string; kernel: string; model?: string; cwd: string },
  signal: AbortSignal,
) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;

type PersistedJob = {
  version: 1;
  docKey: string;
  status: TranslateStatus;
  kernel: string;
  model?: string;
  cwd: string;
  lang: string;
  blocks: Array<{ id: string; page: number; source: string; hash: string }>;
  translations: Record<string, string>;
  /** 译文对应的源文指纹：源文变化后失效重译。 */
  hashes: Record<string, string>;
  misses: Record<string, number>;
  skipped: string[];
  error?: string;
  updatedAt: number;
};

export type TranslateStartArgs = {
  docKey: string;
  blocks: TranslateBlock[];
  kernel: string;
  model?: string;
  cwd: string;
  lang?: string;
};

export type TranslateOpResult =
  | { ok: true; state: TranslateJobState; translations?: Record<string, string> }
  | { ok: false; error: string };

export class StudyTranslateService {
  private jobs = new Map<string, PersistedJob>();
  private running: { docKey: string; abort: AbortController } | null = null;
  private pumping = false;
  private failures = new Map<string, number>();

  constructor(
    private readonly deps: {
      dir: string;
      runBatch: TranslateRunBatch;
      emit: (ev: TranslateProgressEvent) => void;
      now?: () => number;
    },
  ) {
    this.loadAll();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private fileFor(docKey: string): string {
    const h = crypto.createHash("sha1").update(docKey).digest("hex").slice(0, 32);
    return path.join(this.deps.dir, `${h}.json`);
  }

  private loadAll(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.deps.dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(this.deps.dir, n), "utf8")) as PersistedJob;
        if (j?.version === 1 && typeof j.docKey === "string" && Array.isArray(j.blocks)) {
          this.jobs.set(j.docKey, j);
        }
      } catch {
        /* 损坏的任务文件忽略 */
      }
    }
  }

  private persist(job: PersistedJob): void {
    job.updatedAt = this.now();
    fs.mkdirSync(this.deps.dir, { recursive: true });
    const file = this.fileFor(job.docKey);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(job), "utf8");
    fs.renameSync(tmp, file);
  }

  private stateOf(job: PersistedJob): TranslateJobState {
    const need = job.blocks.filter((b) => needsTranslation(b.source));
    const skipped = new Set(job.skipped);
    const done = need.filter(
      (b) => (job.hashes[b.id] === b.hash && Boolean(job.translations[b.id])) || skipped.has(b.id),
    ).length;
    return {
      docKey: job.docKey,
      status: job.status,
      total: need.length,
      done,
      skipped: need.filter((b) => skipped.has(b.id)).length,
      ...(job.error ? { error: job.error } : {}),
      updatedAt: job.updatedAt,
    };
  }

  private doneIds(job: PersistedJob): Set<string> {
    const ids = new Set<string>();
    for (const b of job.blocks) {
      if ((job.hashes[b.id] === b.hash && job.translations[b.id]) || job.skipped.includes(b.id)) ids.add(b.id);
    }
    return ids;
  }

  private emitState(job: PersistedJob, updates: Record<string, string> = {}): void {
    this.deps.emit({ docKey: job.docKey, state: this.stateOf(job), updates });
  }

  get(docKey: string): TranslateOpResult {
    const job = this.jobs.get(docKey);
    if (!job) return { ok: false, error: "no-job" };
    const valid: Record<string, string> = {};
    for (const b of job.blocks) {
      if (job.hashes[b.id] === b.hash && job.translations[b.id]) valid[b.id] = job.translations[b.id]!;
    }
    return { ok: true, state: this.stateOf(job), translations: valid };
  }

  /** 开始 / 补译：用最新的块列表合并既有任务，只处理未完成块。 */
  start(args: TranslateStartArgs): TranslateOpResult {
    if (typeof args?.docKey !== "string" || !args.docKey || args.docKey.length > 2000) {
      return { ok: false, error: "无效的文档标识" };
    }
    if (!Array.isArray(args.blocks) || args.blocks.length === 0) return { ok: false, error: "没有可翻译的正文" };
    if (args.blocks.length > TRANSLATE_MAX_BLOCKS) return { ok: false, error: "正文块过多" };
    if (typeof args.kernel !== "string" || !args.kernel.trim()) return { ok: false, error: "缺少内核" };
    if (typeof args.cwd !== "string" || !path.isAbsolute(args.cwd)) return { ok: false, error: "无效的工作目录" };
    const blocks: PersistedJob["blocks"] = [];
    const seen = new Set<string>();
    for (const b of args.blocks) {
      if (
        typeof b?.id !== "string" ||
        !/^p\d+-b\d+$/.test(b.id) ||
        typeof b.source !== "string" ||
        seen.has(b.id)
      ) {
        return { ok: false, error: "无效的正文块" };
      }
      seen.add(b.id);
      const source = b.source.slice(0, TRANSLATE_MAX_SOURCE_CHARS);
      blocks.push({ id: b.id, page: Number.isFinite(b.page) ? Math.max(1, Math.floor(b.page)) : 1, source, hash: blockHash(source) });
    }
    const prev = this.jobs.get(args.docKey);
    if (this.running?.docKey === args.docKey) this.running.abort.abort();
    const job: PersistedJob = {
      version: 1,
      docKey: args.docKey,
      status: "running",
      kernel: args.kernel.trim(),
      ...(args.model ? { model: args.model } : {}),
      cwd: args.cwd,
      lang: args.lang?.trim() || "中文",
      blocks,
      translations: prev?.translations ?? {},
      hashes: prev?.hashes ?? {},
      misses: {},
      skipped: [],
      updatedAt: this.now(),
    };
    this.jobs.set(job.docKey, job);
    this.failures.delete(job.docKey);
    if (this.doneIds(job).size >= blocks.filter((b) => needsTranslation(b.source)).length) job.status = "done";
    this.persist(job);
    this.emitState(job);
    void this.pump();
    return { ok: true, state: this.stateOf(job) };
  }

  pause(docKey: string): TranslateOpResult {
    const job = this.jobs.get(docKey);
    if (!job) return { ok: false, error: "no-job" };
    if (job.status !== "running") return { ok: true, state: this.stateOf(job) };
    job.status = "paused";
    this.persist(job);
    if (this.running?.docKey === docKey) this.running.abort.abort();
    this.emitState(job);
    return { ok: true, state: this.stateOf(job) };
  }

  /** 恢复暂停 / 重试失败：已完成块不重做；失败累计与「放弃块」清零。 */
  resume(docKey: string): TranslateOpResult {
    const job = this.jobs.get(docKey);
    if (!job) return { ok: false, error: "no-job" };
    if (job.status === "running" || job.status === "done") return { ok: true, state: this.stateOf(job) };
    job.status = "running";
    delete job.error;
    job.misses = {};
    job.skipped = [];
    this.failures.delete(docKey);
    this.persist(job);
    this.emitState(job);
    void this.pump();
    return { ok: true, state: this.stateOf(job) };
  }

  /** 删除任务（含译文缓存文件）。 */
  remove(docKey: string): TranslateOpResult {
    const job = this.jobs.get(docKey);
    if (!job) return { ok: false, error: "no-job" };
    if (this.running?.docKey === docKey) this.running.abort.abort();
    this.jobs.delete(docKey);
    try {
      fs.rmSync(this.fileFor(docKey), { force: true });
    } catch {
      /* ignore */
    }
    return { ok: true, state: { ...this.stateOf(job), status: "paused" } };
  }

  /** 启动时调用：只恢复「运行中」的任务。 */
  resumeAll(): void {
    void this.pump();
  }

  /** 等待当前泵空闲（测试用）。 */
  async idle(): Promise<void> {
    while (this.pumping) await new Promise((r) => setTimeout(r, 5));
  }

  private nextRunnable(): PersistedJob | null {
    for (const j of this.jobs.values()) if (j.status === "running") return j;
    return null;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let job = this.nextRunnable(); job; job = this.nextRunnable()) {
        const batches = planTranslateBatches(job.blocks, this.doneIds(job));
        const batch = batches[0];
        if (!batch) {
          job.status = "done";
          this.persist(job);
          this.emitState(job);
          continue;
        }
        const abort = new AbortController();
        this.running = { docKey: job.docKey, abort };
        let res: Awaited<ReturnType<TranslateRunBatch>>;
        try {
          res = await this.deps.runBatch(
            {
              prompt: buildTranslateBatchPrompt(batch, job.lang),
              kernel: job.kernel,
              ...(job.model ? { model: job.model } : {}),
              cwd: job.cwd,
            },
            abort.signal,
          );
        } catch (err) {
          res = { ok: false, error: String((err as Error)?.message ?? err) };
        }
        this.running = null;
        // 暂停/删除期间返回的结果丢弃（保持「暂停即不再改动」的语义）
        if (abort.signal.aborted || this.jobs.get(job.docKey) !== job || job.status !== "running") continue;

        if (!res.ok) {
          const n = (this.failures.get(job.docKey) ?? 0) + 1;
          this.failures.set(job.docKey, n);
          if (n >= TRANSLATE_MAX_CONSECUTIVE_FAILURES) {
            job.status = "failed";
            job.error = res.error.slice(0, 300);
            this.persist(job);
          }
          this.emitState(job);
          continue;
        }
        this.failures.delete(job.docKey);
        const accepted = acceptBatchTranslations(parseBilingualTranslationResponse(res.text), batch);
        for (const b of batch) {
          const tr = accepted[b.id];
          if (tr) {
            job.translations[b.id] = tr;
            job.hashes[b.id] = blockHash(b.source);
          } else {
            const m = (job.misses[b.id] ?? 0) + 1;
            job.misses[b.id] = m;
            if (m >= TRANSLATE_MAX_MISSES && !job.skipped.includes(b.id)) job.skipped.push(b.id);
          }
        }
        this.persist(job);
        this.emitState(job, accepted);
      }
    } finally {
      this.running = null;
      this.pumping = false;
    }
  }
}
