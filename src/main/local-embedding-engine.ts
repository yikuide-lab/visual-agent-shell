/**
 * 本地 embedding 引擎：加载 ~/.vas/kb-models 下已下载的 Xenova/transformers.js 模型。
 *
 * - 可注入 LocalEmbedder（测试）；生产默认尝试动态 import @huggingface/transformers。
 * - 依赖 WASM/ONNX 路径，避免把原生 onnxruntime-node 绑死到 Electron ABI（见 LESSONS）。
 * - 加载失败 → 调用方回落 BM25（unsupported / error）。
 */

import fs from "node:fs";
import path from "node:path";
import { findEmbeddingCatalogEntry } from "../shared/embedding-catalog";
import { readEmbeddingManifest } from "./embedding-model-store";

export type LocalEmbedder = {
  readonly modelId: string;
  readonly dim: number;
  embed(texts: string[]): Promise<number[][]>;
  dispose?: () => void | Promise<void>;
};

export type LocalEmbedderFactory = (input: {
  modelDir: string;
  modelId: string;
  dim: number;
}) => Promise<LocalEmbedder>;

const PROBE_TEXT = "知识库可用性探针";
const PROBE_TIMEOUT_MS = 60_000;

/** 均值池化后 L2 归一（transformers.js feature-extraction 常见后处理）。 */
export function meanPoolNormalize(tensor: {
  data: Float32Array | number[];
  dims: number[];
}): number[] {
  // 期望 [batch=1, seq, hidden]
  const dims = tensor.dims;
  if (dims.length !== 3) {
    throw new Error("local embedding tensor rank mismatch");
  }
  const seq = dims[1] ?? 0;
  const hidden = dims[2] ?? 0;
  if (seq <= 0 || hidden <= 0) {
    throw new Error("local embedding tensor empty");
  }
  const data = tensor.data;
  const out = new Array<number>(hidden).fill(0);
  for (let s = 0; s < seq; s += 1) {
    const offset = s * hidden;
    for (let h = 0; h < hidden; h += 1) {
      out[h] = (out[h] ?? 0) + Number(data[offset + h] ?? 0);
    }
  }
  for (let h = 0; h < hidden; h += 1) {
    out[h] = (out[h] ?? 0) / seq;
  }
  let norm = 0;
  for (const v of out) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return out;
  return out.map((v) => v / norm);
}

/**
 * 确定性假向量（仅测试）：同文同维；dim 固定；含非零有限值。
 * 不用于生产检索质量，只验证 hybrid 接线。
 */
export function createHashLocalEmbedder(modelId: string, dim: number): LocalEmbedder {
  return {
    modelId,
    dim,
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((text) => {
        const vec = new Array<number>(dim).fill(0);
        for (let i = 0; i < text.length; i += 1) {
          const idx = (text.charCodeAt(i) * (i + 1)) % dim;
          vec[idx] = (vec[idx] ?? 0) + 1;
        }
        let norm = 0;
        for (const v of vec) norm += v * v;
        norm = Math.sqrt(norm) || 1;
        return vec.map((v) => v / norm);
      });
    },
  };
}

/** 动态加载 @huggingface/transformers；失败抛 EmbeddingIndexError。 */
export const defaultLocalEmbedderFactory: LocalEmbedderFactory = async ({
  modelDir,
  modelId,
  dim,
}) => {
  let transformers: {
    pipeline: (
      task: string,
      model: string,
      options?: Record<string, unknown>,
    ) => Promise<(text: string, opts?: Record<string, unknown>) => Promise<unknown>>;
    env: {
      allowRemoteModels: boolean;
      allowLocalModels: boolean;
      localModelPath: string;
      backends?: { onnx?: { wasm?: { numThreads?: number } } };
    };
  };
  try {
    transformers = (await import("@huggingface/transformers")) as typeof transformers;
  } catch {
    throw new Error("local embedding engine not installed (@huggingface/transformers)");
  }
  const env = transformers.env;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  // localModelPath + modelId → 在 localModelPath/modelId 下找文件；
  // 我们的落盘是 kb-models/<catalogId>/，故把 parent 设为 modelDir，model 用 "."。
  env.localModelPath = modelDir.endsWith(path.sep) ? modelDir : `${modelDir}${path.sep}`;
  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.numThreads = 1;
  }

  // 目录内直接是 config.json / onnx/…，用本地路径 id
  let extractor: (text: string, opts?: Record<string, unknown>) => Promise<unknown>;
  try {
    extractor = await transformers.pipeline("feature-extraction", modelDir, {
      local_files_only: true,
      dtype: "q8",
    });
  } catch (err) {
    const msg = String((err as Error)?.message ?? err).slice(0, 160);
    throw new Error(`local model load failed: ${msg}`, { cause: err });
  }

  return {
    modelId,
    dim,
    async embed(texts: string[]): Promise<number[][]> {
      const out: number[][] = [];
      for (const text of texts) {
        const sliced = text.slice(0, 4_000);
        let raw: unknown;
        try {
          raw = await extractor(sliced, { pooling: "mean", normalize: true });
        } catch (err) {
          const msg = String((err as Error)?.message ?? err).slice(0, 160);
          throw new Error(`local embed failed: ${msg}`, { cause: err });
        }
        const vector = coerceEmbeddingVector(raw, dim);
        out.push(vector);
      }
      return out;
    },
  };
};

function coerceEmbeddingVector(raw: unknown, expectedDim: number): number[] {
  // transformers.js 可能返回 Tensor 或嵌套数组
  if (
    raw &&
    typeof raw === "object" &&
    "data" in raw &&
    "dims" in raw &&
    Array.isArray((raw as { dims: unknown }).dims)
  ) {
    const tensor = raw as { data: Float32Array | number[]; dims: number[] };
    if (tensor.dims.length === 1 && tensor.dims[0] === expectedDim) {
      return Array.from(tensor.data as ArrayLike<number>).slice(0, expectedDim);
    }
    if (tensor.dims.length === 2 && tensor.dims[1] === expectedDim) {
      return Array.from(tensor.data as ArrayLike<number>).slice(0, expectedDim);
    }
    if (tensor.dims.length === 3) {
      const pooled = meanPoolNormalize(tensor);
      if (pooled.length !== expectedDim) {
        throw new Error("local embedding dim mismatch");
      }
      return pooled;
    }
  }
  if (Array.isArray(raw)) {
    const flat = flattenNumbers(raw);
    if (flat.length === expectedDim) return flat;
    if (flat.length > expectedDim && flat.length % expectedDim === 0) {
      // 未池化的 [seq*hidden]：简单均值
      const seq = flat.length / expectedDim;
      const out = new Array<number>(expectedDim).fill(0);
      for (let s = 0; s < seq; s += 1) {
        for (let h = 0; h < expectedDim; h += 1) {
          out[h] = (out[h] ?? 0) + (flat[s * expectedDim + h] ?? 0);
        }
      }
      return out.map((v) => v / seq);
    }
  }
  throw new Error("local embedding vector missing");
}

function flattenNumbers(value: unknown): number[] {
  if (typeof value === "number" && Number.isFinite(value)) return [value];
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) out.push(...flattenNumbers(item));
  return out;
}

export type LocalEngineCache = {
  key: string;
  embedder: LocalEmbedder;
};

let cached: LocalEngineCache | undefined;

export async function getLocalEmbedder(input: {
  modelDir: string;
  modelId: string;
  dim: number;
  factory?: LocalEmbedderFactory;
}): Promise<LocalEmbedder> {
  const factory = input.factory ?? defaultLocalEmbedderFactory;
  // 自定义 factory（测试）不走全局缓存，避免串测
  if (input.factory) {
    return factory({
      modelDir: input.modelDir,
      modelId: input.modelId,
      dim: input.dim,
    });
  }
  const key = `${input.modelDir}\u0000${input.modelId}\u0000${input.dim}`;
  if (cached?.key === key) return cached.embedder;
  if (cached?.embedder.dispose) await cached.embedder.dispose();
  const embedder = await factory({
    modelDir: input.modelDir,
    modelId: input.modelId,
    dim: input.dim,
  });
  cached = { key, embedder };
  return embedder;
}

export function clearLocalEmbedderCache(): void {
  const prev = cached;
  cached = undefined;
  void prev?.embedder.dispose?.();
}

/** 模型目录是否具备最小文件集。 */
export function localModelFilesReady(modelDir: string, catalogId?: string): boolean {
  if (!modelDir || !fs.existsSync(modelDir)) return false;
  const manifest = readEmbeddingManifest(modelDir);
  if (!manifest) return false;
  const entry = catalogId ? findEmbeddingCatalogEntry(catalogId) : undefined;
  const files = entry?.files.map((f) => f.path) ?? Object.keys(manifest.files);
  return files.every((rel) => fs.existsSync(path.join(modelDir, rel)));
}

export type EmbeddingProbeResult =
  | { ok: true; dim: number; ms: number }
  | { ok: false; error: string; ms?: number };

/** 嵌入固定句，检查维度与有限非零。 */
export async function probeLocalEmbedding(input: {
  modelDir: string;
  modelId: string;
  dim: number;
  factory?: LocalEmbedderFactory;
  timeoutMs?: number;
}): Promise<EmbeddingProbeResult> {
  const started = Date.now();
  const timeoutMs = input.timeoutMs ?? PROBE_TIMEOUT_MS;
  try {
    const embedder = await Promise.race([
      getLocalEmbedder(input),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("probe timed out")), timeoutMs);
      }),
    ]);
    const vectors = await embedder.embed([PROBE_TEXT]);
    const vector = vectors[0];
    const ms = Date.now() - started;
    if (!vector || vector.length !== input.dim) {
      return { ok: false, error: `dim mismatch: got ${vector?.length ?? 0}, want ${input.dim}`, ms };
    }
    if (vector.some((v) => typeof v !== "number" || !Number.isFinite(v))) {
      return { ok: false, error: "non-finite values in probe vector", ms };
    }
    if (!vector.some((v) => v !== 0)) {
      return { ok: false, error: "probe vector is all zeros", ms };
    }
    return { ok: true, dim: vector.length, ms };
  } catch (err) {
    return {
      ok: false,
      error: String((err as Error)?.message ?? err).slice(0, 200),
      ms: Date.now() - started,
    };
  }
}

export { PROBE_TEXT };
