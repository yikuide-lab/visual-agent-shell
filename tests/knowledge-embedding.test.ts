// @vitest-environment node
/**
 * 可选 embedding 检索：设置 sanitize / 向量缓存 / 混合排序 / 失败回落。
 * 网络全部用 fake fetcher，不真联网。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildScopeEmbeddings,
  cosineSimilarity,
  EMBEDDING_BATCH_SIZE,
  EMBEDDING_MAX_CHUNKS,
  EMBEDDING_TEXT_MAX_CHARS,
  knowledgeEmbeddingSignature,
  readKnowledgeVectors,
  writeKnowledgeVectors,
  type EmbeddingFetch,
} from "../src/main/knowledge-embedding";
import { chunkMarkdownText, KnowledgeStore, knowledgeRoots, KNOWLEDGE_CONTEXT_TRUNCATED } from "../src/main/knowledge-store";
import { sanitizeKnowledge, sanitizeKnowledgeEmbedding } from "../src/main/settings";
import type { KnowledgeChunk, KnowledgeEmbeddingSettings } from "../src/shared/knowledge";

function tempStore(opts?: {
  embedding?: KnowledgeEmbeddingSettings;
  embeddingFetch?: EmbeddingFetch;
  maxContextChars?: number;
  localEmbedder?: import("../src/main/local-embedding-engine").LocalEmbedder;
}): { root: string; cwd: string; store: KnowledgeStore } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-emb-"));
  const cwd = path.join(root, "proj");
  fs.mkdirSync(cwd);
  const store = new KnowledgeStore(knowledgeRoots(root, cwd), {
    ...(opts?.embedding ? { embedding: opts.embedding } : {}),
    ...(opts?.embeddingFetch ? { embeddingFetch: opts.embeddingFetch } : {}),
    ...(opts?.maxContextChars !== undefined ? { maxContextChars: opts.maxContextChars } : {}),
    ...(opts?.localEmbedder ? { localEmbedder: opts.localEmbedder } : {}),
  });
  return { root, cwd, store };
}

function upsertDoc(
  store: KnowledgeStore,
  cwd: string,
  id: string,
  title: string,
  body: string,
): void {
  store.upsertDocument(
    {
      id,
      scope: "project",
      projectPath: cwd,
      title,
      sourcePath: `inline:${id}.md`,
      tags: [],
      mtime: Date.now(),
    },
    chunkMarkdownText(id, "project", body, { projectPath: cwd }),
  );
}

/** 文本 → 固定三维向量：语义 / alpha / 其它各占一个正交轴。 */
function vectorForText(text: string): number[] {
  const t = text.toLowerCase();
  if (t.includes("semantic") || t.includes("needle")) return [1, 0, 0];
  if (t.includes("alpha")) return [0, 1, 0];
  return [0, 0, 1];
}

function fakeEmbeddingFetch(calls: Array<{ model: string; input: string[]; auth?: string }>): EmbeddingFetch {
  return async (input) => {
    const body = JSON.parse(input.body) as { model: string; input: string[] };
    calls.push({
      model: body.model,
      input: body.input,
      ...(input.headers.authorization ? { auth: input.headers.authorization } : {}),
    });
    return {
      status: 200,
      json: {
        data: body.input.map((text) => ({ embedding: vectorForText(text) })),
      },
    };
  };
}

const EMBEDDING: KnowledgeEmbeddingSettings = {
  enabled: true,
  endpoint: "https://embed.example/v1",
  model: "test-embed",
  apiKey: "sk-test-secret",
};

describe("embedding settings sanitize", () => {
  it("keeps whitelisted fields and drops junk", () => {
    expect(
      sanitizeKnowledge({
        embedding: {
          enabled: true,
          endpoint: " https://api.openai.com/v1 ",
          model: " text-embedding-3-small ",
          apiKey: " sk-abc ",
          junk: 1,
        },
      }),
    ).toEqual({
      embedding: {
        enabled: true,
        endpoint: "https://api.openai.com/v1",
        model: "text-embedding-3-small",
        apiKey: "sk-abc",
      },
    });
  });

  it("drops non-http endpoints and empty objects", () => {
    expect(sanitizeKnowledgeEmbedding({ endpoint: "file:///tmp/x", model: "m" })).toEqual({
      model: "m",
    });
    expect(sanitizeKnowledgeEmbedding({ enabled: false })).toEqual({ enabled: false });
    expect(sanitizeKnowledgeEmbedding(null)).toBeUndefined();
    expect(sanitizeKnowledgeEmbedding({})).toBeUndefined();
  });

  it("strips control characters from model / key", () => {
    expect(
      sanitizeKnowledgeEmbedding({ model: "m\u0000odel", apiKey: "sk\nabc" }),
    ).toEqual({ model: "model", apiKey: "skabc" });
  });

  it("keeps provider and absolute localModelPath; drops relative / junk provider", () => {
    expect(
      sanitizeKnowledgeEmbedding({
        enabled: true,
        provider: "local",
        localModelPath: " /opt/models/minilm ",
        catalogId: " minilm-l6-v2 ",
        endpoint: "https://should.remain/v1",
        junk: true,
      }),
    ).toEqual({
      enabled: true,
      provider: "local",
      localModelPath: "/opt/models/minilm",
      catalogId: "minilm-l6-v2",
      endpoint: "https://should.remain/v1",
    });
    expect(
      sanitizeKnowledgeEmbedding({
        provider: "onnx",
        localModelPath: "models/minilm",
      }),
    ).toBeUndefined();
    expect(sanitizeKnowledgeEmbedding({ provider: "remote" })).toEqual({ provider: "remote" });
    expect(sanitizeKnowledgeEmbedding({ catalogId: "../evil" })).toBeUndefined();
  });
});

describe("vector cache", () => {
  it("signature changes with chunk content, model or endpoint", () => {
    const chunks: KnowledgeChunk[] = [
      { id: "c1", docId: "d1", scope: "project", tags: [], text: "hello" },
    ];
    const base = knowledgeEmbeddingSignature("project", chunks, "m1", "https://x/v1");
    expect(knowledgeEmbeddingSignature("project", chunks, "m1", "https://x/v1")).toBe(base);
    expect(knowledgeEmbeddingSignature("project", chunks, "m2", "https://x/v1")).not.toBe(base);
    expect(knowledgeEmbeddingSignature("project", chunks, "m1", "https://y/v1")).not.toBe(base);
    expect(
      knowledgeEmbeddingSignature(
        "project",
        [{ ...chunks[0]!, text: "changed" }],
        "m1",
        "https://x/v1",
      ),
    ).not.toBe(base);
    const localA = knowledgeEmbeddingSignature(
      "project",
      chunks,
      "m1",
      "local:/data/kb-models/a",
    );
    const localB = knowledgeEmbeddingSignature(
      "project",
      chunks,
      "m1",
      "local:/data/kb-models/b",
    );
    expect(localA).not.toBe(localB);
    expect(localA).not.toBe(base);
  });

  it("round-trips and rejects mismatched / malformed caches", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-vec-"));
    const file = path.join(dir, "vectors.json");
    const chunks: KnowledgeChunk[] = [
      { id: "c1", docId: "d1", scope: "project", tags: [], text: "hello" },
    ];
    const signature = knowledgeEmbeddingSignature("project", chunks, "m1", "https://x/v1");
    const data = {
      version: 1 as const,
      scope: "project" as const,
      signature,
      model: "m1",
      dim: 2,
      builtAt: "now",
      chunks: 1,
      vectors: { c1: [1, 0] },
    };
    writeKnowledgeVectors(file, data);
    expect(readKnowledgeVectors(file, "project", signature, "m1")?.vectors.c1).toEqual([1, 0]);
    expect(readKnowledgeVectors(file, "project", "other", "m1")).toBeUndefined();
    expect(readKnowledgeVectors(file, "project", signature, "m2")).toBeUndefined();

    fs.writeFileSync(
      file,
      JSON.stringify({ ...data, vectors: { c1: [1, 0, 0] } }),
      "utf8",
    );
    expect(readKnowledgeVectors(file, "project", signature, "m1")).toBeUndefined();
  });

  it("batches and truncates input, and never persists the API key", async () => {
    const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
    const chunks: KnowledgeChunk[] = Array.from(
      { length: EMBEDDING_BATCH_SIZE + 1 },
      (_, i) => ({
        id: `c${i}`,
        docId: `d${i}`,
        scope: "project" as const,
        tags: [],
        text: `${"x".repeat(EMBEDDING_TEXT_MAX_CHARS + 20)} ${i}`,
      }),
    );
    const data = await buildScopeEmbeddings({
      scope: "project",
      chunks,
      cfg: EMBEDDING,
      fetcher: fakeEmbeddingFetch(calls),
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.auth).toBe("Bearer sk-test-secret");
    expect(calls[0]?.input[0]?.length).toBe(EMBEDDING_TEXT_MAX_CHARS);
    expect(Object.keys(data.vectors)).toHaveLength(EMBEDDING_BATCH_SIZE + 1);
    expect(JSON.stringify(data)).not.toContain("sk-test-secret");
  });

  it("refuses corpora above the embedding cap without calling the network", async () => {
    let called = 0;
    const chunks: KnowledgeChunk[] = Array.from(
      { length: EMBEDDING_MAX_CHUNKS + 1 },
      (_, i) => ({
        id: `c${i}`,
        docId: `d${i}`,
        scope: "project" as const,
        tags: [],
        text: "x",
      }),
    );
    await expect(
      buildScopeEmbeddings({
        scope: "project",
        chunks,
        cfg: EMBEDDING,
        fetcher: async () => {
          called += 1;
          return { status: 200, json: { data: [] } };
        },
      }),
    ).rejects.toMatchObject({ code: "too-large" });
    expect(called).toBe(0);
  });
});

describe("cosineSimilarity", () => {
  it("handles orthogonal / identical / mismatched vectors", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 0], [1, 1])).toBeCloseTo(Math.SQRT1_2);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
  });
});

describe("KnowledgeStore.retrieveHybrid", () => {
  it("disabled → byte-for-byte BM25 behavior, no network, no vectors.json", () => {
    const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
    const { cwd, store } = tempStore({ embeddingFetch: fakeEmbeddingFetch(calls) });
    upsertDoc(store, cwd, "d1", "Auth", "gateway jwt");
    const result = store.retrieve({ query: "gateway", scope: "project" });
    expect(calls).toHaveLength(0);
    expect(result.embedding).toBeUndefined();
    expect(fs.existsSync(path.join(cwd, ".vca", "kb", "vectors.json"))).toBe(false);
  });

  it("enabled but unconfigured → BM25 fallback marker, no network", async () => {
    const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
    const { cwd, store } = tempStore({
      embedding: { enabled: true },
      embeddingFetch: fakeEmbeddingFetch(calls),
    });
    upsertDoc(store, cwd, "d1", "Auth", "gateway jwt");
    const result = await store.retrieveHybrid({ query: "gateway", scope: "project" });
    expect(result.embedding).toMatchObject({ enabled: true, applied: false, fallback: "not-configured" });
    expect(result.hits).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });

  it("provider=local without installed model → unsupported fallback, no network", async () => {
    const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
    const { cwd, store } = tempStore({
      embedding: {
        enabled: true,
        provider: "local",
        localModelPath: "/opt/models/minilm-missing",
        catalogId: "minilm-l6-v2",
        endpoint: "https://embed.example/v1",
        model: "ignored-while-local",
        apiKey: "sk-should-not-call",
      },
      embeddingFetch: fakeEmbeddingFetch(calls),
    });
    upsertDoc(store, cwd, "d1", "Auth", "gateway jwt");
    const result = await store.retrieveHybrid({ query: "gateway", scope: "project" });
    expect(result.embedding).toMatchObject({
      enabled: true,
      applied: false,
      fallback: "unsupported",
      model: "ignored-while-local",
    });
    expect(result.hits).toHaveLength(1);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path.join(cwd, ".vca", "kb", "vectors.json"))).toBe(false);
  });

  it("provider=local with injected embedder → applied hybrid, no HTTP", async () => {
    const { createHashLocalEmbedder } = await import("../src/main/local-embedding-engine");
    const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
    const embedder = createHashLocalEmbedder("test-local", 8);
    const { cwd, store } = tempStore({
      embedding: {
        enabled: true,
        provider: "local",
        catalogId: "minilm-l6-v2",
        localModelPath: "/tmp/vas-fake-model",
        model: "test-local",
      },
      embeddingFetch: fakeEmbeddingFetch(calls),
      localEmbedder: embedder,
    });
    upsertDoc(store, cwd, "d1", "Auth", "gateway jwt authentication token");
    upsertDoc(store, cwd, "d2", "Other", "unrelated gardening tips");
    const result = await store.retrieveHybrid({ query: "gateway jwt", scope: "project" });
    expect(result.embedding).toMatchObject({
      enabled: true,
      applied: true,
      model: "test-local",
    });
    expect(result.hits.length).toBeGreaterThan(0);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path.join(cwd, ".vca", "kb", "vectors.json"))).toBe(true);
  });

  it("ranks semantic-only hits and mixes BM25 + vector", async () => {
    const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
    const { cwd, store } = tempStore({
      embedding: EMBEDDING,
      embeddingFetch: fakeEmbeddingFetch(calls),
    });
    upsertDoc(store, cwd, "semantic", "Semantic", "semantic concept");
    upsertDoc(store, cwd, "keyword", "Keyword", "alpha beta");
    upsertDoc(store, cwd, "other", "Other", "unrelated wording");

    const semanticOnly = await store.retrieveHybrid({
      query: "needle",
      scope: "project",
    });
    expect(semanticOnly.embedding).toMatchObject({
      enabled: true,
      applied: true,
      model: "test-embed",
    });
    expect(semanticOnly.hits.map((hit) => hit.chunk.docId)).toEqual(["semantic"]);

    const mixed = await store.retrieveHybrid({ query: "alpha semantic", scope: "project" });
    expect(mixed.embedding?.applied).toBe(true);
    expect(new Set(mixed.hits.map((hit) => hit.chunk.docId))).toEqual(
      new Set(["keyword", "semantic"]),
    );
    // 向量缓存已落盘，且不含 apiKey
    const vectorsFile = path.join(cwd, ".vca", "kb", "vectors.json");
    expect(fs.existsSync(vectorsFile)).toBe(true);
    expect(fs.readFileSync(vectorsFile, "utf8")).not.toContain("sk-test-secret");
  });

  it("reuses vectors.json (only the query is re-embedded)", async () => {
    const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
    const { cwd, store } = tempStore({
      embedding: EMBEDDING,
      embeddingFetch: fakeEmbeddingFetch(calls),
    });
    upsertDoc(store, cwd, "semantic", "Semantic", "semantic concept");
    upsertDoc(store, cwd, "other", "Other", "unrelated wording");

    await store.retrieveHybrid({ query: "needle", scope: "project" });
    const firstDocCalls = calls.filter((call) => call.input.length > 1).length;
    expect(firstDocCalls).toBe(1);

    await store.retrieveHybrid({ query: "needle", scope: "project" });
    expect(calls.filter((call) => call.input.length > 1)).toHaveLength(firstDocCalls);
    // 两次检索各一次 query embedding
    expect(calls.filter((call) => call.input.length === 1)).toHaveLength(2);
  });

  it("rebuilds vectors when a document changes", async () => {
    const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
    const { cwd, store } = tempStore({
      embedding: EMBEDDING,
      embeddingFetch: fakeEmbeddingFetch(calls),
    });
    upsertDoc(store, cwd, "d1", "One", "semantic one");
    upsertDoc(store, cwd, "d2", "Two", "unrelated two");
    await store.retrieveHybrid({ query: "needle", scope: "project" });
    const docBatchCalls = () => calls.filter((call) => call.input.length > 1).length;
    expect(docBatchCalls()).toBe(1);

    upsertDoc(store, cwd, "d1", "One", "changed semantic content");
    await store.retrieveHybrid({ query: "needle", scope: "project" });
    expect(docBatchCalls()).toBe(2);
    const vectors = JSON.parse(
      fs.readFileSync(path.join(cwd, ".vca", "kb", "vectors.json"), "utf8"),
    ) as { signature: string };
    expect(vectors.signature).toBeTruthy();
  });

  it("keeps the maxContextChars hard cap in hybrid mode", async () => {
    const maxChars = 120;
    const { cwd, store } = tempStore({
      embedding: EMBEDDING,
      embeddingFetch: fakeEmbeddingFetch([]),
      maxContextChars: maxChars,
    });
    upsertDoc(store, cwd, "d1", "Long", `alpha semantic ${"very long token ".repeat(40)}`);
    const result = await store.retrieveHybrid({ query: "alpha semantic", scope: "project" });
    expect(result.embedding?.applied).toBe(true);
    expect(result.contextBlock.endsWith(KNOWLEDGE_CONTEXT_TRUNCATED)).toBe(true);
    expect(result.contextBlock.length).toBeLessThanOrEqual(
      maxChars + 2 + KNOWLEDGE_CONTEXT_TRUNCATED.length,
    );
  });

  it("falls back to BM25 when the endpoint fails, without leaking the key", async () => {
    const { cwd, store } = tempStore({
      embedding: EMBEDDING,
      embeddingFetch: async () => {
        throw new Error("network down");
      },
    });
    upsertDoc(store, cwd, "d1", "Auth", "gateway jwt");
    const result = await store.retrieveHybrid({ query: "gateway", scope: "project" });
    expect(result.embedding).toMatchObject({ enabled: true, applied: false, fallback: "error" });
    expect(result.embedding?.error ?? "").not.toContain("sk-test-secret");
    expect(result.hits.map((hit) => hit.chunk.docId)).toEqual(["d1"]);
    expect(fs.existsSync(path.join(cwd, ".vca", "kb", "vectors.json"))).toBe(false);
  });

  it("marks HTTP failures and falls back", async () => {
    const { cwd, store } = tempStore({
      embedding: EMBEDDING,
      embeddingFetch: async () => ({ status: 500, json: null }),
    });
    upsertDoc(store, cwd, "d1", "Auth", "gateway jwt");
    const result = await store.retrieveHybrid({ query: "gateway", scope: "project" });
    expect(result.embedding).toMatchObject({
      applied: false,
      fallback: "error",
      error: "embedding HTTP 500",
    });
    expect(result.hits).toHaveLength(1);
  });
});
