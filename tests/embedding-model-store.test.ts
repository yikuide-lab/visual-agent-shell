// @vitest-environment node
/**
 * 本地 embedding 模型：目录、下载进度、sha256、取消、探针（假引擎）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EMBEDDING_MODEL_CATALOG,
  findEmbeddingCatalogEntry,
  formatApproxBytes,
} from "../src/shared/embedding-catalog";
import {
  defaultKbModelsRootDir,
  EmbeddingModelStore,
  ensureKbModelsRootDir,
  readEmbeddingManifest,
  type EmbeddingDownloadFetcher,
} from "../src/main/embedding-model-store";
import {
  createHashLocalEmbedder,
  probeLocalEmbedding,
} from "../src/main/local-embedding-engine";

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("embedding catalog", () => {
  it("exposes at least one recommended model with size and license", () => {
    expect(EMBEDDING_MODEL_CATALOG.length).toBeGreaterThanOrEqual(1);
    const first = EMBEDDING_MODEL_CATALOG[0]!;
    expect(first.name.length).toBeGreaterThan(0);
    expect(first.approxBytes).toBeGreaterThan(1_000_000);
    expect(first.license.length).toBeGreaterThan(0);
    expect(first.files.length).toBeGreaterThan(0);
    expect(findEmbeddingCatalogEntry(first.id)?.id).toBe(first.id);
    expect(formatApproxBytes(23_000_000)).toMatch(/MB/);
  });
});

describe("defaultKbModelsRootDir", () => {
  it("points at ~/.vas/kb-models under the given home", () => {
    expect(defaultKbModelsRootDir("/tmp/fake-home")).toBe(
      path.join("/tmp/fake-home", ".vas", "kb-models"),
    );
  });

  it("creates missing root directories", () => {
    const root = path.join(os.tmpdir(), `vas-kb-models-ensure-${Date.now().toString(36)}`);
    expect(fs.existsSync(root)).toBe(false);
    expect(ensureKbModelsRootDir(root)).toBe(path.resolve(root));
    expect(fs.statSync(root).isDirectory()).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("EmbeddingModelStore", () => {
  it("creates missing root on construct and before download", async () => {
    const root = path.join(os.tmpdir(), `vas-kb-models-mkdir-${Date.now().toString(36)}`);
    expect(fs.existsSync(root)).toBe(false);
    const payload = "weights";
    const store = new EmbeddingModelStore({
      rootDir: root,
      catalog: [
        {
          id: "fixture-mkdir",
          modelId: "fixture/mkdir",
          name: "Fixture",
          dim: 4,
          license: "MIT",
          approxBytes: payload.length,
          languages: "test",
          files: [{ path: "w.bin", url: "https://example.test/w.bin", approxBytes: payload.length }],
        },
      ],
      fetcher: async ({ onChunk }) => {
        onChunk(bytesOf(payload));
        return { contentLength: payload.length };
      },
    });
    expect(fs.statSync(root).isDirectory()).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
    expect(fs.existsSync(root)).toBe(false);

    const start = await store.download("fixture-mkdir");
    expect(start.ok).toBe(true);
    if (!start.ok || !start.jobId) throw new Error("job");
    const done = await store.awaitJob(start.jobId);
    expect(done.ok).toBe(true);
    expect(fs.existsSync(path.join(root, "fixture-mkdir", "w.bin"))).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("downloads with progress, verifies sha256, writes manifest atomically", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-models-"));
    const progress: string[] = [];
    const payload = "hello-model-weights";
    const digest = crypto.createHash("sha256").update(payload).digest("hex");
    const catalog = [
      {
        id: "fixture-mini",
        modelId: "fixture/mini",
        name: "Fixture Mini",
        dim: 8,
        license: "MIT",
        approxBytes: payload.length,
        languages: "test",
        files: [
          {
            path: "weights.bin",
            url: "https://example.test/weights.bin",
            sha256: digest,
            approxBytes: payload.length,
          },
        ],
      },
    ] as const;

    const fetcher: EmbeddingDownloadFetcher = async ({ onChunk }) => {
      onChunk(bytesOf(payload));
      return { contentLength: payload.length };
    };
    const store = new EmbeddingModelStore({
      rootDir: root,
      catalog,
      fetcher,
      onProgress: (p) => progress.push(`${p.phase}:${p.catalogId}`),
    });

    const start = await store.download("fixture-mini");
    expect(start.ok).toBe(true);
    if (!start.ok || !start.jobId) throw new Error("expected jobId");
    const done = await store.awaitJob(start.jobId);
    expect(done.ok).toBe(true);
    if (!done.ok) throw new Error(done.error);

    const status = store.listStatus().find((s) => s.catalogId === "fixture-mini");
    expect(status?.installed).toBe(true);
    expect(status?.modelPath).toBe(path.join(root, "fixture-mini"));
    const manifest = readEmbeddingManifest(path.join(root, "fixture-mini"));
    expect(manifest?.files["weights.bin"]).toBe(digest);
    expect(progress.some((p) => p.startsWith("done:"))).toBe(true);

    // sha256 mismatch → 不落盘
    const badRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-models-bad-"));
    const badStore = new EmbeddingModelStore({
      rootDir: badRoot,
      catalog,
      fetcher: async ({ onChunk }) => {
        onChunk(bytesOf("wrong-bytes"));
        return {};
      },
    });
    const badStart = await badStore.download("fixture-mini");
    if (!badStart.ok || !badStart.jobId) throw new Error("job");
    const badDone = await badStore.awaitJob(badStart.jobId);
    expect(badDone.ok).toBe(false);
    expect(fs.existsSync(path.join(badRoot, "fixture-mini"))).toBe(false);
  });

  it("cancel aborts and leaves no usable install", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-models-cancel-"));
    let resolveChunk: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      resolveChunk = r;
    });
    const store = new EmbeddingModelStore({
      rootDir: root,
      fetcher: async ({ signal, onChunk }) => {
        await gate;
        if (signal.aborted) throw new DOMException("aborted", "AbortError");
        onChunk(bytesOf("data"));
        return {};
      },
    });
    const entry = EMBEDDING_MODEL_CATALOG[0]!;
    const start = await store.download(entry.id);
    expect(start.ok && start.jobId).toBeTruthy();
    if (!start.ok || !start.jobId) return;
    store.cancel(start.jobId);
    resolveChunk?.();
    const result = await store.awaitJob(start.jobId);
    expect(result.ok).toBe(false);
    expect(store.statusFor(entry).installed).toBe(false);
    expect(fs.existsSync(path.join(root, entry.id))).toBe(false);
  });
});

describe("local probe", () => {
  it("hash embedder probe passes dim and non-zero checks", async () => {
    const embedder = createHashLocalEmbedder("hash", 16);
    const result = await probeLocalEmbedding({
      modelDir: "/tmp",
      modelId: "hash",
      dim: 16,
      factory: async () => embedder,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.dim).toBe(16);
  });

  it("probe fails on dim mismatch", async () => {
    const embedder = createHashLocalEmbedder("hash", 8);
    const result = await probeLocalEmbedding({
      modelDir: "/tmp",
      modelId: "hash",
      dim: 16,
      factory: async () => embedder,
    });
    expect(result.ok).toBe(false);
  });
});
