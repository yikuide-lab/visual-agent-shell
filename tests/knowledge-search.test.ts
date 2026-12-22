import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildKnowledgeSearchIndex,
  knowledgeCatalogSignature,
  readKnowledgeSearchIndex,
  scoreKnowledgeChunk,
  tokenizeKnowledgeQuery,
  tokenizeKnowledgeText,
} from "../src/main/knowledge-search";
import {
  chunkMarkdownText,
  KnowledgeStore,
  knowledgeRoots,
} from "../src/main/knowledge-store";

function tempStore(): { root: string; cwd: string; store: KnowledgeStore } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-fts-"));
  const cwd = path.join(root, "proj");
  fs.mkdirSync(cwd);
  return { root, cwd, store: new KnowledgeStore(knowledgeRoots(root, cwd)) };
}

function upsert(
  store: KnowledgeStore,
  cwd: string,
  scope: "project" | "global",
  id: string,
  title: string,
  body: string,
  tags: string[] = [],
): void {
  store.upsertDocument(
    {
      id,
      scope,
      ...(scope === "project" ? { projectPath: cwd } : {}),
      title,
      sourcePath: `inline:${id}.md`,
      tags,
      mtime: Date.now(),
    },
    chunkMarkdownText(id, scope, body, {
      ...(scope === "project" ? { projectPath: cwd } : {}),
      tags,
    }),
  );
}

describe("knowledge search index", () => {
  it("tokenizes Latin words and CJK unigrams + bigrams", () => {
    expect(tokenizeKnowledgeText("Gateway route_coerce v2")).toEqual([
      "gateway",
      "route_coerce",
      "v2",
    ]);
    expect(tokenizeKnowledgeQuery("知识库")).toEqual(["知", "知识", "识", "识库", "库"]);
    expect(tokenizeKnowledgeQuery("JWT JWT")).toEqual(["jwt"]);
  });

  it("BM25 prefers repeated/phrase matches and honors tag boosts", () => {
    const chunks = [
      {
        id: "a#0",
        docId: "a",
        scope: "global" as const,
        tags: [],
        text: "gateway route coerce helpers",
      },
      {
        id: "b#0",
        docId: "b",
        scope: "global" as const,
        tags: [],
        text: "gateway gateway gateway route route",
      },
      {
        id: "c#0",
        docId: "c",
        scope: "global" as const,
        tags: ["gateway"],
        text: "unrelated deployment notes",
      },
    ];
    const index = buildKnowledgeSearchIndex("global", chunks);
    const a = scoreKnowledgeChunk(index, "gateway route", chunks[0]!);
    const b = scoreKnowledgeChunk(index, "gateway route", chunks[1]!);
    const c = scoreKnowledgeChunk(index, "gateway", chunks[2]!);
    expect(b).toBeGreaterThan(a);
    expect(a).toBeGreaterThan(0);
    // 文本完全不命中，但标签命中仍可返回（旧版语义）
    expect(c).toBeGreaterThan(0);
  });

  it("rejects malformed index files so the store rebuilds them", () => {
    const chunks = [
      {
        id: "a#0",
        docId: "a",
        scope: "global" as const,
        tags: [],
        text: "gateway",
      },
    ];
    const signature = knowledgeCatalogSignature("global", chunks);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-index-shape-"));
    const file = path.join(dir, "fts.json");
    const base = {
      version: 1,
      scope: "global",
      signature,
      builtAt: "",
      totalChunks: 1,
      avgLen: 1,
    };
    fs.writeFileSync(
      file,
      JSON.stringify({ ...base, lengths: { "a#0": "bad" }, terms: {} }),
      "utf8",
    );
    expect(readKnowledgeSearchIndex(file, "global", signature)).toBeUndefined();

    fs.writeFileSync(
      file,
      JSON.stringify({
        ...base,
        lengths: { "a#0": 1 },
        terms: { gateway: { df: 1, tf: { "a#0": 1 } } },
      }),
      "utf8",
    );
    expect(readKnowledgeSearchIndex(file, "global", signature)?.totalChunks).toBe(1);
  });
});

describe("KnowledgeStore + fts.json", () => {
  it("persists a per-scope index and reuses it for a fresh store instance", () => {
    const { root, cwd, store } = tempStore();
    upsert(store, cwd, "project", "doc1", "Auth", "# Auth\n\nJWT refresh flow.");
    expect(store.retrieve({ query: "JWT", scope: "project" }).hits).toHaveLength(1);

    const indexFile = path.join(cwd, ".vca", "kb", "fts.json");
    expect(fs.existsSync(indexFile)).toBe(true);
    const before = fs.readFileSync(indexFile, "utf8");

    // 新实例（模拟一次 IPC 调用）应直接复用 fts.json
    const fresh = new KnowledgeStore(knowledgeRoots(root, cwd));
    expect(fresh.retrieve({ query: "JWT", scope: "project" }).hits).toHaveLength(1);
    expect(fs.readFileSync(indexFile, "utf8")).toBe(before);
  });

  it("rebuilds when the catalog changes or fts.json is corrupted", () => {
    const { root, cwd, store } = tempStore();
    upsert(store, cwd, "project", "doc1", "Auth", "# Auth\n\nJWT refresh flow.");
    store.retrieve({ query: "JWT", scope: "project" });
    const indexFile = path.join(cwd, ".vca", "kb", "fts.json");

    fs.writeFileSync(indexFile, "{not json", "utf8");
    upsert(store, cwd, "project", "doc2", "Billing", "# Billing\n\nInvoice settlement.");
    const reopened = new KnowledgeStore(knowledgeRoots(root, cwd));
    expect(reopened.retrieve({ query: "invoice", scope: "project" }).hits).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(indexFile, "utf8"))).toHaveProperty("terms");
  });

  it("keeps Chinese full-text lookup working without spaces", () => {
    const { cwd, store } = tempStore();
    upsert(store, cwd, "global", "zh1", "部署", "# 部署\n\n知识库检索与图谱可视化。");
    const hits = store.retrieve({ query: "知识库", scope: "global" }).hits;
    expect(hits).toHaveLength(1);
    expect(hits[0]?.chunk.text).toContain("知识库");
  });

  it("keeps limit and character hard caps", () => {
    const { cwd } = tempStore();
    const store = new KnowledgeStore(knowledgeRoots(cwd, cwd), { maxContextChars: 120 });
    for (let i = 0; i < 5; i += 1) {
      upsert(store, cwd, "global", `d${i}`, `Doc ${i}`, `gateway ${"long ".repeat(40)}`);
    }
    const result = store.retrieve({ query: "gateway", scope: "global", limit: 3 });
    expect(result.hits).toHaveLength(3);
    expect(result.contextBlock.length).toBeLessThanOrEqual(140);
    expect(result.contextBlock).toContain("（已截断）");
  });

  it("does not write fts.json into the read-only team cache", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-team-fts-"));
    const cwd = path.join(root, "proj");
    fs.mkdirSync(cwd);
    const packFile = path.join(root, "team-pack.json");
    fs.writeFileSync(
      packFile,
      JSON.stringify({
        documents: [{ id: "t1", title: "Team", tags: ["team"], mtime: 1 }],
        chunks: [{ id: "t1#0", docId: "t1", tags: ["team"], text: "team gateway notes" }],
      }),
      "utf8",
    );
    const store = new KnowledgeStore(knowledgeRoots(root, cwd, "acme"), {
      team: { teamId: "acme", localPath: packFile },
    });
    await store.refreshTeamCache();
    expect(store.retrieve({ query: "gateway", scope: "team" }).hits).toHaveLength(1);
    expect(fs.existsSync(path.join(root, "kb-team", "acme", "fts.json"))).toBe(false);
  });

  it("remote scope remains fail-closed", () => {
    const { store } = tempStore();
    expect(store.retrieve({ query: "anything", scope: "remote" }).hits).toEqual([]);
  });
});
