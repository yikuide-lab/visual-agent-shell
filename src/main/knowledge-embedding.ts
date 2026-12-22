/**
 * 可选向量检索（OpenAI 兼容 /v1/embeddings，或本机 LocalEmbedder）。
 *
 * 设计约束：
 * - 默认关闭；未配置 / enabled=false 时 KnowledgeStore 完全不读向量缓存、不发网络请求。
 * - 向量按 scope 持久化到 `vectors.json`；签名包含 chunks 内容 + model + endpoint/localPath（不含 apiKey）。
 * - 网络调用通过可注入 fetcher；本地通过可注入 LocalEmbedder。
 * - 错误信息只含 HTTP 状态或固定原因，绝不包含 apiKey 或响应正文。
 */

import fs from "node:fs";
import path from "node:path";
import type {
  KnowledgeChunk,
  KnowledgeEmbeddingSettings,
  KnowledgeScope,
} from "../shared/knowledge";
import type { LocalEmbedder } from "./local-embedding-engine";
import { knowledgeCatalogSignature, knowledgeStableHash } from "./knowledge-search";

export const EMBEDDING_BATCH_SIZE = 32;
export const EMBEDDING_TEXT_MAX_CHARS = 4_000;
export const EMBEDDING_TIMEOUT_MS = 15_000;
/** 超过该 chunk 数不做向量索引（避免一次检索打爆端点）；回落 BM25。 */
export const EMBEDDING_MAX_CHUNKS = 2_000;
const MAX_VECTORS_BYTES = 64 * 1024 * 1024;

export type EmbeddingFetchInput = {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
};

export type EmbeddingFetch = (
  input: EmbeddingFetchInput,
) => Promise<{ status: number; json: unknown }>;

export const defaultEmbeddingFetch: EmbeddingFetch = async (input) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  try {
    const res = await fetch(input.url, {
      method: "POST",
      headers: input.headers,
      body: input.body,
      signal: controller.signal,
    });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
};

export type EmbeddingFailureCode = "too-large" | "bad-response" | "error";

export class EmbeddingIndexError extends Error {
  readonly code: EmbeddingFailureCode;
  constructor(code: EmbeddingFailureCode, message: string) {
    super(message);
    this.name = "EmbeddingIndexError";
    this.code = code;
  }
}

export type KnowledgeVectorsFile = {
  version: 1;
  scope: KnowledgeScope;
  /** chunks 内容 + model + endpoint 的稳定签名 */
  signature: string;
  model: string;
  dim: number;
  builtAt: string;
  chunks: number;
  /** chunkId → 向量（不含 apiKey） */
  vectors: Record<string, number[]>;
};

/** endpoint 可以是 base URL，也可以是完整 /embeddings URL。 */
export function embeddingUrl(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, "");
  return /\/embeddings$/i.test(trimmed) ? trimmed : `${trimmed}/embeddings`;
}

/**
 * 向量缓存签名第二段：remote 用 endpoint URL；local 用 `local:` + 绝对路径（或 catalogId）。
 * 换模型 / 换落盘目录会使签名失效并重建 vectors.json。
 */
export function knowledgeEmbeddingBackendKey(
  cfg: Pick<KnowledgeEmbeddingSettings, "provider" | "endpoint" | "localModelPath" | "catalogId">,
): string {
  if ((cfg.provider ?? "remote") === "local") {
    const local =
      (cfg.localModelPath && cfg.localModelPath.trim()) ||
      (cfg.catalogId ? `catalog:${cfg.catalogId}` : "local:unset");
    return `local:${local}`;
  }
  return embeddingUrl(cfg.endpoint ?? "");
}

export function knowledgeEmbeddingSignature(
  scope: KnowledgeScope,
  chunks: KnowledgeChunk[],
  model: string,
  endpointOrBackendKey: string,
): string {
  const content = knowledgeCatalogSignature(scope, chunks);
  const backend = endpointOrBackendKey.startsWith("local:")
    ? endpointOrBackendKey
    : embeddingUrl(endpointOrBackendKey);
  return `${content}-${knowledgeStableHash(`${model}\u0000${backend}`)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEmbeddingResponse(
  json: unknown,
  expected: number,
): { vectors: number[][]; dim: number } {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new EmbeddingIndexError("bad-response", "embedding response missing data");
  }
  const rows = json.data;
  if (rows.length !== expected) {
    throw new EmbeddingIndexError("bad-response", "embedding response size mismatch");
  }
  const vectors: number[][] = [];
  let dim = 0;
  for (const row of rows) {
    const embedding = isRecord(row) ? row.embedding : undefined;
    if (!Array.isArray(embedding) || embedding.length === 0) {
      throw new EmbeddingIndexError("bad-response", "embedding vector missing");
    }
    if (
      embedding.some((value) => typeof value !== "number" || !Number.isFinite(value))
    ) {
      throw new EmbeddingIndexError("bad-response", "embedding vector contains non-finite values");
    }
    if (dim === 0) dim = embedding.length;
    else if (embedding.length !== dim) {
      throw new EmbeddingIndexError("bad-response", "embedding dimensions differ");
    }
    vectors.push(embedding as number[]);
  }
  return { vectors, dim };
}

export async function requestEmbeddings(
  texts: string[],
  cfg: Pick<KnowledgeEmbeddingSettings, "endpoint" | "model" | "apiKey">,
  fetcher: EmbeddingFetch,
): Promise<number[][]> {
  if (!cfg.endpoint || !cfg.model) {
    throw new EmbeddingIndexError("error", "embedding endpoint or model not configured");
  }
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  let response: { status: number; json: unknown };
  try {
    response = await fetcher({
      url: embeddingUrl(cfg.endpoint),
      headers,
      body: JSON.stringify({
        model: cfg.model,
        input: texts.map((text) => text.slice(0, EMBEDDING_TEXT_MAX_CHARS)),
      }),
      timeoutMs: EMBEDDING_TIMEOUT_MS,
    });
  } catch (err) {
    const name = (err as Error)?.name;
    throw new EmbeddingIndexError(
      "error",
      name === "AbortError" ? "embedding request timed out" : "embedding request failed",
    );
  }
  if (response.status < 200 || response.status >= 300) {
    throw new EmbeddingIndexError("error", `embedding HTTP ${response.status}`);
  }
  return parseEmbeddingResponse(response.json, texts.length).vectors;
}

export async function buildScopeEmbeddings(input: {
  scope: KnowledgeScope;
  chunks: KnowledgeChunk[];
  cfg: KnowledgeEmbeddingSettings;
  fetcher: EmbeddingFetch;
  localEmbedder?: LocalEmbedder;
}): Promise<KnowledgeVectorsFile> {
  const { scope, chunks, cfg, fetcher, localEmbedder } = input;
  if (chunks.length > EMBEDDING_MAX_CHUNKS) {
    throw new EmbeddingIndexError("too-large", "knowledge corpus exceeds embedding limit");
  }
  const signature = knowledgeEmbeddingSignature(
    scope,
    chunks,
    cfg.model ?? "",
    knowledgeEmbeddingBackendKey(cfg),
  );
  const vectors: Record<string, number[]> = Object.create(null) as Record<string, number[]>;
  let dim = 0;
  for (let start = 0; start < chunks.length; start += EMBEDDING_BATCH_SIZE) {
    const batch = chunks.slice(start, start + EMBEDDING_BATCH_SIZE);
    const texts = batch.map((chunk) => chunk.text);
    const embedded = localEmbedder
      ? await localEmbedder.embed(texts.map((t) => t.slice(0, EMBEDDING_TEXT_MAX_CHARS)))
      : await requestEmbeddings(texts, cfg, fetcher);
    if (dim === 0 && embedded[0]) dim = embedded[0].length;
    batch.forEach((chunk, index) => {
      const vector = embedded[index];
      if (vector) vectors[chunk.id] = vector;
    });
  }
  return {
    version: 1,
    scope,
    signature,
    model: cfg.model ?? "",
    dim,
    builtAt: new Date().toISOString(),
    chunks: chunks.length,
    vectors,
  };
}

export async function embedQueryText(
  text: string,
  cfg: KnowledgeEmbeddingSettings,
  fetcher: EmbeddingFetch,
  localEmbedder?: LocalEmbedder,
): Promise<number[]> {
  if (localEmbedder) {
    const vectors = await localEmbedder.embed([text.slice(0, EMBEDDING_TEXT_MAX_CHARS)]);
    const first = vectors[0];
    if (!first) throw new EmbeddingIndexError("bad-response", "embedding vector missing");
    return first;
  }
  const vectors = await requestEmbeddings([text], cfg, fetcher);
  const first = vectors[0];
  if (!first) throw new EmbeddingIndexError("bad-response", "embedding vector missing");
  return first;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function isVectorsFile(raw: unknown, scope: KnowledgeScope, signature: string, model: string): raw is KnowledgeVectorsFile {
  if (!isRecord(raw)) return false;
  if (
    raw.version !== 1 ||
    raw.scope !== scope ||
    raw.signature !== signature ||
    raw.model !== model
  ) {
    return false;
  }
  if (typeof raw.dim !== "number" || !Number.isInteger(raw.dim) || raw.dim <= 0) return false;
  if (!isRecord(raw.vectors)) return false;
  for (const vector of Object.values(raw.vectors)) {
    if (!Array.isArray(vector) || vector.length !== raw.dim) return false;
    if (vector.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
      return false;
    }
  }
  return true;
}

export function readKnowledgeVectors(
  file: string,
  scope: KnowledgeScope,
  signature: string,
  model: string,
): KnowledgeVectorsFile | undefined {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_VECTORS_BYTES) return undefined;
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return isVectorsFile(raw, scope, signature, model) ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function writeKnowledgeVectors(file: string, data: KnowledgeVectorsFile): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, "utf8");
  fs.renameSync(tmp, file);
}
