/**
 * 本地 embedding 模型下载 / 校验 / 落盘（默认 ~/.vas/kb-models/<id>/）。
 *
 * - 流式下载到临时目录；sha256 校验（目录有声明时）；原子 rename 到目标。
 * - 可取消；取消/失败清理临时文件，不污染可用状态。
 * - 下载器可注入（测试用）。
 * - 根目录不存在时在构造与下载前自动创建。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EMBEDDING_MODEL_CATALOG,
  findEmbeddingCatalogEntry,
  type EmbeddingCatalogEntry,
  type EmbeddingDownloadPhase,
  type EmbeddingDownloadProgress,
  type EmbeddingModelManifest,
  type EmbeddingModelStatus,
} from "../shared/embedding-catalog";

export type {
  EmbeddingDownloadPhase,
  EmbeddingDownloadProgress,
  EmbeddingModelStatus,
};

export type EmbeddingDownloadFetcher = (input: {
  url: string;
  signal: AbortSignal;
  onChunk: (chunk: Uint8Array) => void;
}) => Promise<{ contentLength?: number }>;

const defaultFetcher: EmbeddingDownloadFetcher = async ({ url, signal, onChunk }) => {
  const res = await fetch(url, { signal, redirect: "follow" });
  if (!res.ok) {
    throw new Error(`download HTTP ${res.status}`);
  }
  const contentLengthHeader = res.headers.get("content-length");
  const contentLength = contentLengthHeader ? Number(contentLengthHeader) : undefined;
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onChunk(buf);
    return { contentLength: contentLength ?? buf.byteLength };
  }
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) onChunk(value);
  }
  return {
    contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
  };
};

function isManifest(raw: unknown): raw is EmbeddingModelManifest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const m = raw as Record<string, unknown>;
  return (
    m.version === 1 &&
    typeof m.id === "string" &&
    typeof m.modelId === "string" &&
    typeof m.dim === "number" &&
    typeof m.downloadedAt === "string" &&
    typeof m.files === "object" &&
    m.files !== null
  );
}

export function readEmbeddingManifest(modelDir: string): EmbeddingModelManifest | undefined {
  try {
    const file = path.join(modelDir, "manifest.json");
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return isManifest(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function writeEmbeddingManifest(modelDir: string, manifest: EmbeddingModelManifest): void {
  fs.mkdirSync(modelDir, { recursive: true });
  const file = path.join(modelDir, "manifest.json");
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function rmrf(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function sha256File(file: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

/** 知识库本地模型默认根：`~/.vas/kb-models`（与 Electron userData 解耦，跨安装可复用）。 */
export function defaultKbModelsRootDir(home = os.homedir()): string {
  return path.join(home, ".vas", "kb-models");
}

/** 确保模型根目录存在（下载 / 列表前可调用）。 */
export function ensureKbModelsRootDir(rootDir: string): string {
  const resolved = path.resolve(rootDir);
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

export type EmbeddingModelStoreOptions = {
  /** 默认 ~/.vas/kb-models；测试可注入临时目录 */
  rootDir: string;
  fetcher?: EmbeddingDownloadFetcher;
  onProgress?: (progress: EmbeddingDownloadProgress) => void;
  /** 测试可注入；缺省用内置 EMBEDDING_MODEL_CATALOG */
  catalog?: readonly EmbeddingCatalogEntry[];
};

type Job = {
  jobId: string;
  catalogId: string;
  controller: AbortController;
  promise: Promise<{ ok: true; modelPath: string } | { ok: false; error: string }>;
};

export class EmbeddingModelStore {
  private rootDir: string;
  private fetcher: EmbeddingDownloadFetcher;
  private onProgress?: (progress: EmbeddingDownloadProgress) => void;
  private catalog: readonly EmbeddingCatalogEntry[];
  private jobs = new Map<string, Job>();

  constructor(opts: EmbeddingModelStoreOptions) {
    this.rootDir = ensureKbModelsRootDir(opts.rootDir);
    this.fetcher = opts.fetcher ?? defaultFetcher;
    this.onProgress = opts.onProgress;
    this.catalog = opts.catalog ?? EMBEDDING_MODEL_CATALOG;
  }

  private findEntry(id: string): EmbeddingCatalogEntry | undefined {
    return this.catalog.find((entry) => entry.id === id);
  }

  getRootDir(): string {
    return this.rootDir;
  }

  /** 再次确保根目录存在（例如用户删掉了 ~/.vas）。 */
  ensureRoot(): string {
    this.rootDir = ensureKbModelsRootDir(this.rootDir);
    return this.rootDir;
  }

  modelDir(catalogId: string): string {
    return path.join(this.rootDir, catalogId);
  }

  listStatus(): EmbeddingModelStatus[] {
    return this.catalog.map((entry) => this.statusFor(entry));
  }

  statusFor(entry: EmbeddingCatalogEntry): EmbeddingModelStatus {
    const dir = this.modelDir(entry.id);
    const manifest = readEmbeddingManifest(dir);
    const installed = Boolean(manifest && this.filesPresent(dir, entry, manifest));
    return {
      catalogId: entry.id,
      modelId: entry.modelId,
      name: entry.name,
      dim: entry.dim,
      license: entry.license,
      approxBytes: entry.approxBytes,
      languages: entry.languages,
      installed,
      ...(installed ? { modelPath: dir } : {}),
      ...(manifest?.probe
        ? {
            probeOk: manifest.probe.ok,
            probeError: manifest.probe.error,
            probeAt: manifest.probe.at,
          }
        : {}),
    };
  }

  private filesPresent(
    dir: string,
    entry: EmbeddingCatalogEntry,
    manifest: EmbeddingModelManifest,
  ): boolean {
    for (const file of entry.files) {
      const abs = path.join(dir, file.path);
      if (!fs.existsSync(abs)) return false;
      const expected = manifest.files[file.path];
      if (expected && sha256File(abs) !== expected) return false;
    }
    return true;
  }

  /** 若已安装则返回绝对路径，否则 undefined。 */
  resolveInstalledPath(catalogId: string): string | undefined {
    const entry = this.findEntry(catalogId) ?? findEmbeddingCatalogEntry(catalogId);
    if (!entry) return undefined;
    const status = this.statusFor(entry);
    return status.installed ? status.modelPath : undefined;
  }

  cancel(jobId: string): { ok: boolean } {
    const job = this.jobs.get(jobId);
    if (!job) return { ok: false };
    job.controller.abort();
    return { ok: true };
  }

  async download(
    catalogId: string,
  ): Promise<{ ok: true; jobId: string; modelPath?: string } | { ok: false; error: string }> {
    try {
      this.ensureRoot();
    } catch (err) {
      return { ok: false, error: `无法创建模型目录：${String((err as Error)?.message ?? err).slice(0, 160)}` };
    }
    const entry = this.findEntry(catalogId);
    if (!entry) return { ok: false, error: "catalog entry not found" };

    const existing = [...this.jobs.values()].find(
      (j) => j.catalogId === catalogId && !j.controller.signal.aborted,
    );
    if (existing) return { ok: true, jobId: existing.jobId };

    const jobId = `emb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    const promise = this.runDownload(jobId, entry, controller.signal);
    this.jobs.set(jobId, { jobId, catalogId, controller, promise });
    void promise.finally(() => {
      this.jobs.delete(jobId);
    });
    // 异步跑；立即返回 jobId 供 UI 订阅进度
    void promise;
    return { ok: true, jobId };
  }

  /** 等待某次 download 完成（测试 / 探针前可用）。 */
  awaitJob(
    jobId: string,
  ): Promise<{ ok: true; modelPath: string } | { ok: false; error: string }> {
    const job = this.jobs.get(jobId);
    if (!job) return Promise.resolve({ ok: false, error: "job not found" });
    return job.promise;
  }

  private emit(progress: EmbeddingDownloadProgress): void {
    this.onProgress?.(progress);
  }

  private async runDownload(
    jobId: string,
    entry: EmbeddingCatalogEntry,
    signal: AbortSignal,
  ): Promise<{ ok: true; modelPath: string } | { ok: false; error: string }> {
    this.ensureRoot();
    const dest = this.modelDir(entry.id);
    const tmpRoot = path.join(
      this.rootDir,
      `.tmp-${entry.id}-${process.pid}-${Date.now().toString(36)}`,
    );
    const approxTotal = entry.files.reduce(
      (sum, f) => sum + (f.approxBytes ?? 0),
      0,
    );
    let received = 0;
    let total = approxTotal > 0 ? approxTotal : undefined;

    const fail = (error: string, phase: EmbeddingDownloadPhase = "error") => {
      this.emit({ jobId, catalogId: entry.id, phase, received, total, error });
      rmrf(tmpRoot);
      return { ok: false as const, error };
    };

    try {
      this.emit({
        jobId,
        catalogId: entry.id,
        phase: "queued",
        received: 0,
        total,
      });
      fs.mkdirSync(tmpRoot, { recursive: true });
      const hashes: Record<string, string> = Object.create(null) as Record<string, string>;

      for (const file of entry.files) {
        if (signal.aborted) return fail("cancelled", "cancelled");
        const rel = file.path;
        const abs = path.join(tmpRoot, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        this.emit({
          jobId,
          catalogId: entry.id,
          phase: "downloading",
          received,
          total,
          file: rel,
        });

        const hash = crypto.createHash("sha256");
        const fd = fs.openSync(abs, "w");
        try {
          const meta = await this.fetcher({
            url: file.url,
            signal,
            onChunk: (chunk) => {
              fs.writeSync(fd, chunk);
              hash.update(chunk);
              received += chunk.byteLength;
              this.emit({
                jobId,
                catalogId: entry.id,
                phase: "downloading",
                received,
                total,
                file: rel,
              });
            },
          });
          if (
            meta.contentLength &&
            Number.isFinite(meta.contentLength) &&
            (!file.approxBytes || meta.contentLength > 0)
          ) {
            // 用真实 Content-Length 修正 total（仅当之前用 approx）
            const others = entry.files
              .filter((f) => f.path !== rel)
              .reduce((s, f) => s + (f.approxBytes ?? 0), 0);
            total = others + meta.contentLength;
          }
        } finally {
          fs.closeSync(fd);
        }

        this.emit({
          jobId,
          catalogId: entry.id,
          phase: "verifying",
          received,
          total,
          file: rel,
        });
        const digest = hash.digest("hex");
        if (file.sha256 && file.sha256.toLowerCase() !== digest) {
          return fail(`sha256 mismatch for ${rel}`);
        }
        hashes[rel] = digest;
      }

      if (signal.aborted) return fail("cancelled", "cancelled");
      this.emit({
        jobId,
        catalogId: entry.id,
        phase: "finalizing",
        received,
        total,
      });

      rmrf(dest);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(tmpRoot, dest);

      const manifest: EmbeddingModelManifest = {
        version: 1,
        id: entry.id,
        modelId: entry.modelId,
        dim: entry.dim,
        license: entry.license,
        downloadedAt: new Date().toISOString(),
        files: hashes,
      };
      writeEmbeddingManifest(dest, manifest);

      this.emit({
        jobId,
        catalogId: entry.id,
        phase: "done",
        received,
        total,
      });
      return { ok: true, modelPath: dest };
    } catch (err) {
      if (signal.aborted || (err as Error)?.name === "AbortError") {
        return fail("cancelled", "cancelled");
      }
      const message = String((err as Error)?.message ?? err).slice(0, 200);
      return fail(message);
    }
  }

  updateProbe(
    catalogId: string,
    probe: NonNullable<EmbeddingModelManifest["probe"]>,
  ): { ok: boolean; error?: string } {
    const dir = this.modelDir(catalogId);
    const manifest = readEmbeddingManifest(dir);
    if (!manifest) return { ok: false, error: "model not installed" };
    writeEmbeddingManifest(dir, { ...manifest, probe });
    return { ok: true };
  }
}
