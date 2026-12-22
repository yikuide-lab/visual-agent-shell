/**
 * 知识库门面 + JSON 邻接图（MVP）。
 * 检索结果可喂给 vas-agent 的 context；IPC/UI 见 main/index + KnowledgePanel。
 * 见 docs/knowledge-base.md。
 */

import fs from "node:fs";
import path from "node:path";
import type {
  GraphBackend,
  GraphBackendId,
  KnowledgeChunk,
  KnowledgeDocument,
  KnowledgeEdge,
  KnowledgeEmbeddingSettings,
  KnowledgeEmbeddingStatus,
  KnowledgeEntity,
  KnowledgeGraphSnapshot,
  KnowledgeGraphWriteArgs,
  KnowledgeGraphWriteResult,
  KnowledgeRetrieveQuery,
  KnowledgeRetrieveResult,
  KnowledgeScope,
  KnowledgeTeamPackSettings,
  KnowledgeTeamRefreshResult,
} from "../shared/knowledge";
import {
  clampKnowledgePriority,
  isKnowledgeDocumentEnabled,
  knowledgePriorityBoost,
  sanitizeKnowledgeLabel,
} from "../shared/knowledge";
import { isReadableKnowledgeScope } from "../shared/collab-scope";
import {
  newGraphEdgeId,
  newGraphEntityId,
  validateGraphEdgeInput,
  validateGraphEntityInput,
} from "../shared/knowledge-graph-edit";
import {
  buildKnowledgeSearchIndex,
  knowledgeCatalogSignature,
  readKnowledgeSearchIndex,
  scoreKnowledgeChunk,
  writeKnowledgeSearchIndex,
  type KnowledgeSearchIndex,
} from "./knowledge-search";
import {
  buildScopeEmbeddings,
  cosineSimilarity,
  defaultEmbeddingFetch,
  embedQueryText,
  EmbeddingIndexError,
  knowledgeEmbeddingBackendKey,
  knowledgeEmbeddingSignature,
  readKnowledgeVectors,
  writeKnowledgeVectors,
  type EmbeddingFetch,
  type KnowledgeVectorsFile,
} from "./knowledge-embedding";
import {
  getLocalEmbedder,
  localModelFilesReady,
  type LocalEmbedder,
} from "./local-embedding-engine";
import { findEmbeddingCatalogEntry } from "../shared/embedding-catalog";

const DEFAULT_LIMIT = 8;
const DEFAULT_MAX_CHARS = 8_000;
/** 混合检索固定权重（归一后加权；顺序稳定，测试可依赖）。 */
export const HYBRID_BM25_WEIGHT = 0.5;
export const HYBRID_VECTOR_WEIGHT = 0.5;
/** 字符硬顶命中时的固定尾注（workflow knowledge 步骤据此判断 truncated，勿复制字面量）。 */
export const KNOWLEDGE_CONTEXT_TRUNCATED = "（已截断）";
const TEAM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const TEAM_MAX_DOCS = 500;
const TEAM_MAX_CHUNKS = 5_000;
const TEAM_MAX_ENTITIES = 2_000;
const TEAM_MAX_EDGES = 5_000;
const TEAM_MAX_DOC_TITLE = 200;
const TEAM_MAX_DOC_SUMMARY = 300;
const TEAM_MAX_SOURCE_PATH = 300;
const TEAM_MAX_TAGS = 16;
const TEAM_MAX_TAG = 40;
const TEAM_MAX_CHUNK_TEXT = 12_000;
const TEAM_MAX_ANCHOR = 80;
const TEAM_MAX_PACK_BYTES = 16 * 1024 * 1024;
const TEAM_ID_PART_RE = /^[A-Za-z0-9_./#-]{1,160}$/;

type CatalogFile = {
  version: 1;
  documents: KnowledgeDocument[];
  chunks: KnowledgeChunk[];
};

type GraphFile = {
  version: 1;
  entities: KnowledgeEntity[];
  edges: KnowledgeEdge[];
};

function emptyCatalog(): CatalogFile {
  return { version: 1, documents: [], chunks: [] };
}

function emptyGraph(): GraphFile {
  return { version: 1, entities: [], edges: [] };
}

type TeamCacheMeta = {
  version: 1;
  etag?: string;
  url?: string;
  fetchedAt: string;
};

export type TeamPackFetchInput = {
  url: string;
  /** 上次缓存的 ETag；有则作为 If-None-Match */
  etag?: string;
  token?: string;
};

export type TeamPackFetchResponse = {
  status: number;
  etag?: string;
  body?: unknown;
};

/** 可注入的团队包拉取器（真实实现用 fetch；测试用 fake）。 */
export type TeamPackFetch = (input: TeamPackFetchInput) => Promise<TeamPackFetchResponse>;

export type KnowledgeTeamSource = KnowledgeTeamPackSettings & {
  fetch?: TeamPackFetch;
};

async function defaultTeamPackFetch(input: TeamPackFetchInput): Promise<TeamPackFetchResponse> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (input.etag) headers["if-none-match"] = input.etag;
  if (input.token) headers.authorization = `Bearer ${input.token}`;
  const res = await fetch(input.url, { headers });
  if (res.status === 304) {
    return { status: 304, etag: res.headers.get("etag") ?? input.etag };
  }
  const raw = await res.text();
  if (raw.length > TEAM_MAX_PACK_BYTES) throw new Error("团队知识包超过大小上限");
  let body: unknown = null;
  if (raw.trim()) {
    try {
      body = JSON.parse(raw);
    } catch {
      throw new Error("团队知识包不是合法 JSON");
    }
  }
  const etag = res.headers.get("etag") ?? undefined;
  return { status: res.status, ...(etag ? { etag } : {}), body };
}

function isRecordValue(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function safeText(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s ? s.slice(0, max) : undefined;
}

function safeId(v: unknown, max = 160): string | undefined {
  const s = safeText(v, max);
  if (!s || !TEAM_ID_PART_RE.test(s) || s.includes("..")) return undefined;
  return s;
}

/** 不可信包里的路径只作元数据：绝对路径 / `..` / 盘符一律降级为内联标记。 */
function safeSourcePath(v: unknown, fallback: string): string {
  const s = safeText(v, TEAM_MAX_SOURCE_PATH);
  if (!s) return fallback;
  if (path.isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s)) return fallback;
  if (s.split(/[\\/]/).includes("..")) return fallback;
  return s;
}

function safeTags(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, TEAM_MAX_TAGS)
    .map((t) => safeText(t, TEAM_MAX_TAG))
    .filter((t): t is string => !!t);
}

/** 团队包 catalog：只保留文档/文本字段，scope 强制 team，丢弃 projectPath/未知字段。 */
export function sanitizeTeamCatalog(raw: unknown): CatalogFile {
  if (!isRecordValue(raw)) return emptyCatalog();
  const source = isRecordValue(raw.catalog)
    ? raw.catalog
    : isRecordValue(raw.pack)
      ? raw.pack
      : raw;
  const docsRaw = Array.isArray(source.documents) ? source.documents : [];
  const documents: KnowledgeDocument[] = [];
  const seen = new Set<string>();
  for (const item of docsRaw.slice(0, TEAM_MAX_DOCS)) {
    if (!isRecordValue(item)) continue;
    const id = safeId(item.id);
    const title = safeText(item.title, TEAM_MAX_DOC_TITLE);
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const summary = safeText(item.summary, TEAM_MAX_DOC_SUMMARY);
    const category = sanitizeKnowledgeLabel(item.category);
    const domain = sanitizeKnowledgeLabel(item.domain);
    const priority = clampKnowledgePriority(item.priority);
    documents.push({
      id,
      scope: "team",
      title,
      sourcePath: safeSourcePath(item.sourcePath, `inline:${id}.md`),
      tags: safeTags(item.tags),
      mtime:
        typeof item.mtime === "number" && Number.isFinite(item.mtime)
          ? item.mtime
          : 0,
      ...(summary ? { summary } : {}),
      ...(item.enabled === false ? { enabled: false } : {}),
      ...(priority > 0 ? { priority } : {}),
      ...(category ? { category } : {}),
      ...(domain ? { domain } : {}),
    });
  }

  const chunksRaw = Array.isArray(source.chunks) ? source.chunks : [];
  const chunks: KnowledgeChunk[] = [];
  const chunkIds = new Set<string>();
  for (let i = 0; i < chunksRaw.length && chunks.length < TEAM_MAX_CHUNKS; i += 1) {
    const item = chunksRaw[i];
    if (!isRecordValue(item)) continue;
    // docId 为主；兼容跨仓草稿里的 document_id
    const docId = safeId(item.docId) ?? safeId(item.document_id);
    if (!docId || !seen.has(docId)) continue;
    const chunkId = safeId(item.id) ?? `${docId}#${i}`;
    if (!chunkIds.has(chunkId)) chunkIds.add(chunkId);
    const textValue =
      typeof item.text === "string" ? item.text.trim().slice(0, TEAM_MAX_CHUNK_TEXT) : "";
    if (!textValue) continue;
    const anchor = safeText(item.anchor, TEAM_MAX_ANCHOR);
    chunks.push({
      id: chunkId,
      docId,
      scope: "team",
      tags: safeTags(item.tags),
      text: textValue,
      ...(anchor ? { anchor } : {}),
    });
  }
  return { version: 1, documents, chunks };
}

/** 团队包 graph：只保留实体/边白名单字段，丢弃 attrs/projectPath。 */
export function sanitizeTeamGraph(raw: unknown): GraphFile {
  if (!isRecordValue(raw)) return emptyGraph();
  const source = isRecordValue(raw.graph)
    ? raw.graph
    : isRecordValue(raw.catalog) && isRecordValue(raw.catalog.graph)
      ? raw.catalog.graph
      : raw;
  const entitiesRaw = Array.isArray(source.entities) ? source.entities : [];
  const entities: KnowledgeEntity[] = [];
  const entityIds = new Set<string>();
  for (const item of entitiesRaw.slice(0, TEAM_MAX_ENTITIES)) {
    if (!isRecordValue(item)) continue;
    const id = safeId(item.id, 120);
    const name = safeText(item.name, 120);
    if (!id || !name || entityIds.has(id)) continue;
    entityIds.add(id);
    entities.push({
      id,
      type: safeText(item.type, 40) ?? "other",
      name,
      scope: "team",
    });
  }
  const edgesRaw = Array.isArray(source.edges) ? source.edges : [];
  const edges: KnowledgeEdge[] = [];
  const edgeIds = new Set<string>();
  for (let i = 0; i < edgesRaw.length && edges.length < TEAM_MAX_EDGES; i += 1) {
    const item = edgesRaw[i];
    if (!isRecordValue(item)) continue;
    const fromId = safeId(item.fromId, 120);
    const toId = safeId(item.toId, 120);
    const rel = safeText(item.rel, 40);
    if (!fromId || !toId || !rel) continue;
    const id = safeId(item.id, 120) ?? `edge_${i}`;
    if (edgeIds.has(id)) continue;
    edgeIds.add(id);
    edges.push({
      id,
      fromId,
      toId,
      rel,
      ...(typeof item.weight === "number" && Number.isFinite(item.weight)
        ? { weight: item.weight }
        : {}),
    });
  }
  return { version: 1, entities, edges };
}

function readJson<T>(file: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function formatContextBlock(
  hits: KnowledgeRetrieveResult["hits"],
  neighbors: KnowledgeRetrieveResult["neighbors"],
  maxChars: number,
): string {
  const lines: string[] = ["【知识库检索】"];
  if (hits.length === 0) {
    lines.push("（无命中）");
  } else {
    for (const h of hits) {
      const title = h.docTitle ?? h.chunk.docId;
      const anchor = h.chunk.anchor ? `#${h.chunk.anchor}` : "";
      lines.push(`\n## ${title}${anchor}`);
      lines.push(h.chunk.text.trim());
    }
  }
  if (neighbors.length > 0) {
    lines.push("\n【图谱邻居】");
    for (const n of neighbors) {
      for (const e of n.edges) {
        const other = e.fromId === n.entity.id ? e.toId : e.fromId;
        lines.push(`${n.entity.name} --${e.rel}--> ${other}`);
      }
    }
  }
  let out = lines.join("\n");
  if (out.length > maxChars) {
    out = `${out.slice(0, maxChars)}\n\n${KNOWLEDGE_CONTEXT_TRUNCATED}`;
  }
  return out;
}

/** 内存/文件 JSON 邻接后端。 */
export class JsonAdjacencyBackend implements GraphBackend {
  readonly id: GraphBackendId = "json-adjacency";
  private file: string;
  private data: GraphFile;

  constructor(graphFile: string) {
    this.file = graphFile;
    this.data = readJson(graphFile, emptyGraph());
  }

  private persist(): void {
    writeJson(this.file, this.data);
  }

  upsertEntity(entity: KnowledgeEntity): void {
    const i = this.data.entities.findIndex((e) => e.id === entity.id);
    if (i >= 0) this.data.entities[i] = entity;
    else this.data.entities.push(entity);
    this.persist();
  }

  upsertEdge(edge: KnowledgeEdge): void {
    const i = this.data.edges.findIndex((e) => e.id === edge.id);
    if (i >= 0) this.data.edges[i] = edge;
    else this.data.edges.push(edge);
    this.persist();
  }

  getEntity(id: string): KnowledgeEntity | undefined {
    return this.data.entities.find((e) => e.id === id);
  }

  listEntities(): KnowledgeEntity[] {
    return [...this.data.entities];
  }

  listEdges(): KnowledgeEdge[] {
    return [...this.data.edges];
  }

  /** 删除实体并同步移除关联边；返回移除的边数。 */
  deleteEntity(id: string): number {
    const beforeEdges = this.data.edges.length;
    this.data.entities = this.data.entities.filter((e) => e.id !== id);
    this.data.edges = this.data.edges.filter((e) => e.fromId !== id && e.toId !== id);
    const removed = beforeEdges - this.data.edges.length;
    this.persist();
    return removed;
  }

  deleteEdge(id: string): boolean {
    const before = this.data.edges.length;
    this.data.edges = this.data.edges.filter((e) => e.id !== id);
    if (this.data.edges.length === before) return false;
    this.persist();
    return true;
  }

  neighbors(entityId: string, depth = 1): { entities: KnowledgeEntity[]; edges: KnowledgeEdge[] } {
    const maxDepth = Math.max(1, Math.min(depth, 2));
    const seen = new Set<string>([entityId]);
    const edgeAcc: KnowledgeEdge[] = [];
    let frontier = [entityId];
    for (let d = 0; d < maxDepth; d++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const e of this.data.edges) {
          if (e.fromId !== id && e.toId !== id) continue;
          edgeAcc.push(e);
          const other = e.fromId === id ? e.toId : e.fromId;
          if (!seen.has(other)) {
            seen.add(other);
            next.push(other);
          }
        }
      }
      frontier = next;
    }
    const entities = this.data.entities.filter((e) => seen.has(e.id));
    return { entities, edges: edgeAcc };
  }
}

export type KnowledgeStorePaths = {
  /** 全局库根：userData/kb */
  globalRoot: string;
  /** 当前项目库根：cwd/.vca/kb；无项目时 undefined */
  projectRoot?: string;
  /** 团队只读缓存根：userData/kb-team/<teamId>；未配置时 team 检索为空 */
  teamRoot?: string;
};

/**
 * 知识库门面：文档目录 + 可插拔图后端。
 * Falkor 等实现应只换 GraphBackend，不改检索拼装。
 */
export class KnowledgeStore {
  private globalRoot: string;
  private projectRoot?: string;
  private globalCatalogFile: string;
  private projectCatalogFile?: string;
  private teamCatalogFile?: string;
  private teamRoot?: string;
  private teamSource?: KnowledgeTeamSource;
  private graph: GraphBackend;
  private maxContextChars: number;
  private embedding?: KnowledgeEmbeddingSettings;
  private embeddingFetch: EmbeddingFetch;
  /** 测试/主进程注入的本地引擎；缺省按 localModelPath 动态加载 */
  private localEmbedderFactory?: import("./local-embedding-engine").LocalEmbedderFactory;
  private localEmbedderOverride?: import("./local-embedding-engine").LocalEmbedder;
  /** 本实例内按 scope 缓存；fts.json 的签名不符时重建 */
  private searchIndexes = new Map<KnowledgeScope, KnowledgeSearchIndex>();
  /** 向量索引（team 只放内存；project/global 落 vectors.json） */
  private embeddingIndexes = new Map<KnowledgeScope, KnowledgeVectorsFile>();

  constructor(
    paths: KnowledgeStorePaths,
    opts?: {
      graph?: GraphBackend;
      maxContextChars?: number;
      /** 团队包来源；缺省只读既有 userData/kb-team 缓存 */
      team?: KnowledgeTeamSource;
      /** 可选向量检索；缺省关闭 */
      embedding?: KnowledgeEmbeddingSettings;
      /** 测试注入；缺省 fetch */
      embeddingFetch?: EmbeddingFetch;
      /** 测试注入本地引擎工厂 */
      localEmbedderFactory?: import("./local-embedding-engine").LocalEmbedderFactory;
      /** 测试直接注入已构造的 LocalEmbedder */
      localEmbedder?: import("./local-embedding-engine").LocalEmbedder;
    },
  ) {
    this.globalRoot = paths.globalRoot;
    this.projectRoot = paths.projectRoot;
    this.globalCatalogFile = path.join(paths.globalRoot, "index.json");
    this.projectCatalogFile = paths.projectRoot
      ? path.join(paths.projectRoot, "index.json")
      : undefined;
    this.teamRoot = paths.teamRoot;
    this.teamCatalogFile = paths.teamRoot
      ? path.join(paths.teamRoot, "index.json")
      : undefined;
    this.teamSource = opts?.team;
    this.graph =
      opts?.graph ??
      new JsonAdjacencyBackend(
        path.join(paths.projectRoot ?? paths.globalRoot, "graph.json"),
      );
    this.maxContextChars = opts?.maxContextChars ?? DEFAULT_MAX_CHARS;
    this.embedding = opts?.embedding;
    this.embeddingFetch = opts?.embeddingFetch ?? defaultEmbeddingFetch;
    this.localEmbedderFactory = opts?.localEmbedderFactory;
    this.localEmbedderOverride = opts?.localEmbedder;
  }

  get graphBackend(): GraphBackend {
    return this.graph;
  }

  get teamCacheRoot(): string | undefined {
    return this.teamRoot;
  }

  /** project|global 可落盘；team 只读；remote 未接线 → undefined（fail-closed）。 */
  private catalogFile(scope: KnowledgeScope): string | undefined {
    if (scope === "global") return this.globalCatalogFile;
    if (scope === "project") return this.projectCatalogFile;
    if (scope === "team") return this.teamCatalogFile;
    return undefined;
  }

  private loadCatalog(scope: KnowledgeScope): CatalogFile {
    const file = this.catalogFile(scope);
    if (!file) return emptyCatalog();
    // 团队包不可信：读取时再次白名单重建（也兜住手工改坏/旧版本缓存）
    if (scope === "team") return sanitizeTeamCatalog(readJson<unknown>(file, null));
    return readJson(file, emptyCatalog());
  }

  private saveCatalog(scope: KnowledgeScope, catalog: CatalogFile): void {
    // team 只读缓存 / remote 未接线：写入一律拒绝（即便缓存目录存在）。
    if (scope === "team" || scope === "remote") {
      throw new Error(`知识库 scope「${scope}」为只读或未接线，拒绝写入`);
    }
    const file = this.catalogFile(scope);
    if (!file) throw new Error("无项目知识库路径");
    writeJson(file, catalog);
  }

  /** 索引文件与 index.json 同目录：project=.vca/kb/fts.json；global=userData/kb/fts.json。 */
  private searchIndexFile(scope: KnowledgeScope): string | undefined {
    const catalog = this.catalogFile(scope);
    if (!catalog) return undefined;
    // team 缓存目录只读：索引只放内存，不落盘。
    if (scope === "team") return undefined;
    return path.join(path.dirname(catalog), "fts.json");
  }

  /** 读取/重建 scope 索引；落盘失败（只读目录等）不影响检索。 */
  private searchIndexFor(scope: KnowledgeScope, catalog: CatalogFile): KnowledgeSearchIndex {
    const signature = knowledgeCatalogSignature(scope, catalog.chunks);
    const cached = this.searchIndexes.get(scope);
    if (cached?.signature === signature) return cached;
    const file = this.searchIndexFile(scope);
    const loaded = file ? readKnowledgeSearchIndex(file, scope, signature) : undefined;
    const index = loaded ?? buildKnowledgeSearchIndex(scope, catalog.chunks);
    if (!loaded && file && catalog.chunks.length > 0) {
      try {
        writeKnowledgeSearchIndex(file, index);
      } catch {
        // 只读工作区/权限不足：本次检索仍走内存索引。
      }
    }
    this.searchIndexes.set(scope, index);
    return index;
  }

  /** 向量缓存：project/global 与 index.json 同目录；team 只放内存。 */
  private vectorsFile(scope: KnowledgeScope): string | undefined {
    const catalog = this.catalogFile(scope);
    if (!catalog || scope === "team") return undefined;
    return path.join(path.dirname(catalog), "vectors.json");
  }

  /** 解析本地引擎；缺模型 / 加载失败抛 EmbeddingIndexError。 */
  private async resolveLocalEmbedder(
    cfg: KnowledgeEmbeddingSettings,
  ): Promise<LocalEmbedder> {
    if (this.localEmbedderOverride) return this.localEmbedderOverride;
    const modelPath = cfg.localModelPath?.trim();
    if (!modelPath || !localModelFilesReady(modelPath, cfg.catalogId)) {
      throw new EmbeddingIndexError(
        "error",
        "local embedding model not downloaded",
      );
    }
    const entry = cfg.catalogId ? findEmbeddingCatalogEntry(cfg.catalogId) : undefined;
    const dim = entry?.dim ?? 384;
    const modelId = cfg.model || entry?.modelId || "local";
    try {
      return await getLocalEmbedder({
        modelDir: modelPath,
        modelId,
        dim,
        factory: this.localEmbedderFactory,
      });
    } catch (err) {
      if (err instanceof EmbeddingIndexError) throw err;
      throw new EmbeddingIndexError(
        "error",
        String((err as Error)?.message ?? err).slice(0, 160),
      );
    }
  }

  /** 读取 / 重建 scope 向量索引；签名（chunks+model+backend）不符即重建。 */
  private async vectorsFor(
    scope: KnowledgeScope,
    catalog: CatalogFile,
    cfg: KnowledgeEmbeddingSettings,
    localEmbedder?: LocalEmbedder,
  ): Promise<KnowledgeVectorsFile> {
    const signature = knowledgeEmbeddingSignature(
      scope,
      catalog.chunks,
      cfg.model ?? "",
      knowledgeEmbeddingBackendKey(cfg),
    );
    const cached = this.embeddingIndexes.get(scope);
    if (cached?.signature === signature) return cached;
    const file = this.vectorsFile(scope);
    const loaded = file
      ? readKnowledgeVectors(file, scope, signature, cfg.model ?? "")
      : undefined;
    const data =
      loaded ??
      (await buildScopeEmbeddings({
        scope,
        chunks: catalog.chunks,
        cfg,
        fetcher: this.embeddingFetch,
        localEmbedder,
      }));
    if (!loaded && file && catalog.chunks.length > 0) {
      try {
        writeKnowledgeVectors(file, data);
      } catch {
        // 只读工作区：本次仍用内存向量。
      }
    }
    this.embeddingIndexes.set(scope, data);
    return data;
  }

  listDocuments(scope: KnowledgeScope | "all" = "all"): KnowledgeDocument[] {
    const out: KnowledgeDocument[] = [];
    if (scope === "all" || scope === "global") {
      out.push(...this.loadCatalog("global").documents);
    }
    if ((scope === "all" || scope === "project") && this.projectCatalogFile) {
      out.push(...this.loadCatalog("project").documents);
    }
    if ((scope === "all" || scope === "team") && this.teamCatalogFile) {
      out.push(...this.loadCatalog("team").documents);
    }
    return out;
  }

  /**
   * 导出用：合并指定可读层的 documents + chunks（不含 team 只读层，避免再分发他人包）。
   */
  collectExportCatalog(
    scope: "project" | "global" | "all" = "all",
  ): { documents: KnowledgeDocument[]; chunks: KnowledgeChunk[]; scopes: KnowledgeScope[] } {
    const scopes: KnowledgeScope[] = [];
    const documents: KnowledgeDocument[] = [];
    const chunks: KnowledgeChunk[] = [];
    const take = (s: "project" | "global") => {
      if (s === "project" && !this.projectCatalogFile) return;
      const cat = this.loadCatalog(s);
      scopes.push(s);
      documents.push(...cat.documents);
      chunks.push(...cat.chunks);
    };
    if (scope === "all" || scope === "global") take("global");
    if (scope === "all" || scope === "project") take("project");
    return { documents, chunks, scopes };
  }

  /** 写入/更新一个文档及其 chunks（MVP ingest 入口）。 */
  upsertDocument(
    doc: KnowledgeDocument,
    chunks: KnowledgeChunk[],
  ): void {
    const catalog = this.loadCatalog(doc.scope);
    const di = catalog.documents.findIndex((d) => d.id === doc.id);
    if (di >= 0) catalog.documents[di] = doc;
    else catalog.documents.push(doc);
    catalog.chunks = catalog.chunks.filter((c) => c.docId !== doc.id);
    catalog.chunks.push(...chunks);
    this.saveCatalog(doc.scope, catalog);
  }

  /** 拼回文档正文（按 chunk 顺序）；不存在则 undefined。 */
  getDocumentText(scope: KnowledgeScope, id: string): string | undefined {
    const catalog = this.loadCatalog(scope);
    if (!catalog.documents.some((d) => d.id === id)) return undefined;
    const chunks = catalog.chunks.filter((c) => c.docId === id);
    if (chunks.length === 0) return "";
    return chunks.map((c) => c.text).join("\n\n");
  }

  /** 删除文档及其 chunks；不存在则 no-op。 */
  deleteDocument(scope: KnowledgeScope, id: string): boolean {
    const catalog = this.loadCatalog(scope);
    const before = catalog.documents.length;
    catalog.documents = catalog.documents.filter((d) => d.id !== id);
    if (catalog.documents.length === before) return false;
    catalog.chunks = catalog.chunks.filter((c) => c.docId !== id);
    this.saveCatalog(scope, catalog);
    return true;
  }

  /** 归一化检索层：all → 全部可读层；数组去重；remote 忽略。 */
  private retrieveScopes(scope: KnowledgeRetrieveQuery["scope"]): KnowledgeScope[] {
    if (scope === "all" || scope === undefined) {
      return [
        "global",
        ...(this.projectCatalogFile ? (["project"] as const) : []),
        ...(this.teamCatalogFile ? (["team"] as const) : []),
      ];
    }
    const requested = Array.isArray(scope) ? scope : [scope];
    return [...new Set(requested)].filter((s) => isReadableKnowledgeScope(s));
  }

  /** 过滤后的候选（BM25 分数已算好）；hybrid 复用同一批候选。 */
  private collectRetrievalEntries(query: KnowledgeRetrieveQuery): {
    scopes: KnowledgeScope[];
    docs: Map<string, KnowledgeDocument>;
    catalogs: Map<KnowledgeScope, CatalogFile>;
    entries: Array<{ scope: KnowledgeScope; chunk: KnowledgeChunk; bm25: number }>;
  } {
    const scopes = this.retrieveScopes(query.scope);
    const catalogs = new Map<KnowledgeScope, CatalogFile>();
    for (const scope of scopes) {
      if (scope === "project" && !this.projectCatalogFile) continue;
      if (scope === "team" && !this.teamCatalogFile) continue;
      catalogs.set(scope, this.loadCatalog(scope));
    }
    const docs = new Map<string, KnowledgeDocument>();
    const entries: Array<{ scope: KnowledgeScope; chunk: KnowledgeChunk; bm25: number }> = [];
    const categoryFilter = query.category?.trim().toLowerCase();
    const domainFilter = query.domain?.trim().toLowerCase();
    for (const [scope, cat] of catalogs) {
      const index = this.searchIndexFor(scope, cat);
      for (const d of cat.documents) docs.set(d.id, d);
      for (const chunk of cat.chunks) {
        const doc = docs.get(chunk.docId);
        if (doc && !isKnowledgeDocumentEnabled(doc)) continue;
        if (categoryFilter) {
          if ((doc?.category ?? "").toLowerCase() !== categoryFilter) continue;
        }
        if (domainFilter) {
          if ((doc?.domain ?? "").toLowerCase() !== domainFilter) continue;
        }
        if (query.projectPath && chunk.projectPath && chunk.projectPath !== query.projectPath) {
          continue;
        }
        if (query.tags?.length) {
          const set = new Set(chunk.tags.map((t) => t.toLowerCase()));
          if (!query.tags.every((t) => set.has(t.toLowerCase()))) continue;
        }
        const raw = scoreKnowledgeChunk(index, query.query, chunk);
        const boost = doc ? knowledgePriorityBoost(doc) : 1;
        entries.push({
          scope,
          chunk,
          bm25: raw * boost,
        });
      }
    }
    return { scopes, docs, catalogs, entries };
  }

  private collectNeighbors(
    query: KnowledgeRetrieveQuery,
    scopes: KnowledgeScope[],
  ): KnowledgeRetrieveResult["neighbors"] {
    const neighbors: KnowledgeRetrieveResult["neighbors"] = [];
    if (query.includeNeighbors === false) return neighbors;
    const q = query.query.trim().toLowerCase();
    if (!q) return neighbors;
    const graphs: GraphBackend[] = [];
    for (const scope of scopes) {
      const graph = this.graphBackendFor(scope);
      if (graph) graphs.push(graph);
    }
    const seen = new Set<string>();
    for (const graph of graphs) {
      const entities = graph.listEntities ? graph.listEntities() : [];
      if (entities instanceof Promise) continue;
      const matched = entities
        .filter((e) => e.name.toLowerCase().includes(q) || e.id.toLowerCase().includes(q))
        .slice(0, 5);
      for (const entity of matched) {
        if (seen.has(entity.id)) continue;
        seen.add(entity.id);
        const result = graph.neighbors(entity.id, 1);
        if (result instanceof Promise) continue;
        if (result.edges.length) neighbors.push({ entity, edges: result.edges });
      }
    }
    return neighbors;
  }

  /** 组装最终结果（排序 / limit / 邻居 / 字符硬顶）。 */
  private buildRetrievalResult(
    query: KnowledgeRetrieveQuery,
    scored: KnowledgeRetrieveResult["hits"],
    scopes: KnowledgeScope[],
    embedding?: KnowledgeEmbeddingStatus,
  ): KnowledgeRetrieveResult {
    const limit = query.limit ?? DEFAULT_LIMIT;
    scored.sort((a, b) => b.score - a.score);
    const hits = scored.slice(0, limit);
    const neighbors = this.collectNeighbors(query, scopes);
    const contextBlock = formatContextBlock(hits, neighbors, this.maxContextChars);
    return {
      hits,
      neighbors,
      contextBlock,
      ...(embedding ? { embedding } : {}),
    };
  }

  retrieve(query: KnowledgeRetrieveQuery): KnowledgeRetrieveResult {
    const { scopes, docs, entries } = this.collectRetrievalEntries(query);
    const scored: KnowledgeRetrieveResult["hits"] = [];
    for (const entry of entries) {
      if (entry.bm25 <= 0) continue;
      scored.push({
        chunk: entry.chunk,
        score: entry.bm25,
        docTitle: docs.get(entry.chunk.docId)?.title,
      });
    }
    return this.buildRetrievalResult(query, scored, scopes);
  }

  /**
   * embedding 开启时的混合检索：BM25 与向量分数各自按最大值归一后 0.5/0.5 加权。
   * - 未启用：完全走 retrieve（零网络、零 vectors.json 读取）。
   * - 未配置 / 调用失败 / 语料超上限：回落 retrieve，并在 `embedding` 标记原因。
   */
  async retrieveHybrid(query: KnowledgeRetrieveQuery): Promise<KnowledgeRetrieveResult> {
    const cfg = this.embedding;
    if (!cfg?.enabled) return this.retrieve(query);
    if (!query.query.trim()) return this.retrieve(query);

    const isLocal = (cfg.provider ?? "remote") === "local";
    if (isLocal) {
      if (!cfg.localModelPath && !cfg.catalogId) {
        return {
          ...this.retrieve(query),
          embedding: {
            enabled: true,
            applied: false,
            fallback: "not-configured",
            ...(cfg.model ? { model: cfg.model } : {}),
          },
        };
      }
    } else if (!cfg.endpoint || !cfg.model) {
      return {
        ...this.retrieve(query),
        embedding: { enabled: true, applied: false, fallback: "not-configured" },
      };
    }

    const { scopes, docs, catalogs, entries } = this.collectRetrievalEntries(query);
    if (scopes.length === 0) {
      return {
        ...this.retrieve(query),
        embedding: { enabled: true, applied: false, fallback: "not-configured" },
      };
    }
    try {
      const localEmbedder = isLocal ? await this.resolveLocalEmbedder(cfg) : undefined;
      const vectorsByScope = new Map<KnowledgeScope, KnowledgeVectorsFile>();
      let vectorCount = 0;
      for (const scope of scopes) {
        const catalog = catalogs.get(scope);
        if (!catalog || catalog.chunks.length === 0) continue;
        const file = await this.vectorsFor(scope, catalog, cfg, localEmbedder);
        vectorsByScope.set(scope, file);
        vectorCount += Object.keys(file.vectors).length;
      }
      const queryVector =
        entries.length > 0
          ? await embedQueryText(query.query, cfg, this.embeddingFetch, localEmbedder)
          : [];
      const cosScores = entries.map((entry) => {
        const vector = vectorsByScope.get(entry.scope)?.vectors[entry.chunk.id];
        return vector ? Math.max(0, cosineSimilarity(queryVector, vector)) : 0;
      });
      const bm25Max = entries.reduce((max, entry) => Math.max(max, entry.bm25), 0);
      const cosMax = cosScores.reduce((max, value) => Math.max(max, value), 0);
      const scored: KnowledgeRetrieveResult["hits"] = [];
      entries.forEach((entry, index) => {
        const bm25Norm = bm25Max > 0 ? entry.bm25 / bm25Max : 0;
        const vectorNorm = cosMax > 0 ? (cosScores[index] ?? 0) / cosMax : 0;
        const score =
          HYBRID_BM25_WEIGHT * bm25Norm + HYBRID_VECTOR_WEIGHT * vectorNorm;
        if (score <= 0) return;
        scored.push({
          chunk: entry.chunk,
          score,
          docTitle: docs.get(entry.chunk.docId)?.title,
        });
      });
      return this.buildRetrievalResult(query, scored, scopes, {
        enabled: true,
        applied: true,
        model: cfg.model,
        vectors: vectorCount,
      });
    } catch (err) {
      const code = err instanceof EmbeddingIndexError ? err.code : "error";
      const message =
        err instanceof EmbeddingIndexError ? err.message : "embedding request failed";
      const notDownloaded =
        isLocal &&
        (message.includes("not downloaded") ||
          message.includes("not installed") ||
          message.includes("engine not installed"));
      const fallback =
        code === "too-large"
          ? ("too-large" as const)
          : code === "bad-response"
            ? ("bad-response" as const)
            : notDownloaded
              ? ("unsupported" as const)
              : ("error" as const);
      return {
        ...this.retrieve(query),
        embedding: {
          enabled: true,
          applied: false,
          fallback,
          error: message.slice(0, 200),
          model: cfg.model,
        },
      };
    }
  }

  /** 供讨论咨询：命中则返回 context 字符串，否则空串（调用方可跳过注入）。 */
  retrieveContextForConsult(query: KnowledgeRetrieveQuery): string {
    const result = this.retrieve({ ...query, includeNeighbors: true });
    if (result.hits.length === 0) return "";
    return result.contextBlock;
  }

  /** embedding 可选版本；未启用时与同步版本完全一致。 */
  async retrieveContextForConsultAsync(query: KnowledgeRetrieveQuery): Promise<string> {
    const result = await this.retrieveHybrid({ ...query, includeNeighbors: true });
    if (result.hits.length === 0) return "";
    return result.contextBlock;
  }

  /** scope 对应的图后端；project/global 使用注入后端或各自 graph.json。 */
  private graphBackendFor(scope: KnowledgeScope): GraphBackend | undefined {
    if (scope === "project") return this.projectRoot ? this.graph : undefined;
    if (scope === "global") {
      // 有项目时 this.graph 指向项目图，全局图需单独读 userData/kb/graph.json。
      if (!this.projectRoot) return this.graph;
      return new JsonAdjacencyBackend(path.join(this.globalRoot, "graph.json"));
    }
    if (scope === "team") {
      // 每次现读：refreshTeamCache 可能刚改写缓存，构造时的内存快照会过期。
      return this.teamRoot
        ? new JsonAdjacencyBackend(path.join(this.teamRoot, "graph.json"))
        : undefined;
    }
    return undefined;
  }

  private writableGraph(scope: KnowledgeScope): GraphBackend {
    if (scope !== "project" && scope !== "global") {
      throw new Error(`知识库 scope「${scope}」为只读或未接线，拒绝写入`);
    }
    const backend = this.graphBackendFor(scope);
    if (!backend) throw new Error("无项目知识库路径");
    return backend;
  }

  /**
   * 只读图谱快照：project/global 合并各自图后端，team 合并只读缓存图。
   * 边只保留两端都在快照中的（避免悬空边）；remote 为空。
   */
  async listGraph(scope: KnowledgeScope | "all" = "all"): Promise<KnowledgeGraphSnapshot> {
    if (scope === "remote") return { entities: [], edges: [] };
    const scopes: KnowledgeScope[] =
      scope === "all"
        ? ["project", "global", ...(this.teamRoot ? (["team"] as const) : [])]
        : [scope];
    const backends: GraphBackend[] = [];
    for (const item of scopes) {
      const backend = this.graphBackendFor(item);
      if (backend && !backends.includes(backend)) backends.push(backend);
    }

    const entities: KnowledgeEntity[] = [];
    const edges: KnowledgeEdge[] = [];
    const entityIds = new Set<string>();
    const edgeKeys = new Set<string>();
    for (const backend of backends) {
      const list = backend.listEntities ? await backend.listEntities() : [];
      for (const entity of list) {
        if (scope !== "all" && entity.scope !== scope) continue;
        if (entityIds.has(entity.id)) continue;
        entityIds.add(entity.id);
        entities.push(entity);
      }
      const edgeList = backend.listEdges ? await backend.listEdges() : [];
      for (const edge of edgeList) {
        const key = `${edge.fromId}\u0000${edge.toId}\u0000${edge.rel}\u0000${edge.id}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        edges.push(edge);
      }
    }
    const connected = edges.filter(
      (edge) => entityIds.has(edge.fromId) && entityIds.has(edge.toId),
    );
    return { entities, edges: connected };
  }

  /** 新增/更新实体（project/global）；summary 存入 attrs.summary。 */
  async upsertGraphEntity(
    scope: KnowledgeGraphWriteArgs["scope"],
    raw: unknown,
  ): Promise<KnowledgeGraphWriteResult> {
    const parsed = validateGraphEntityInput(raw);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      const backend = this.writableGraph(scope);
      const id = parsed.value.id ?? newGraphEntityId();
      const existing = await backend.getEntity(id);
      const attrs: Record<string, string> = { ...(existing?.attrs ?? {}) };
      if (parsed.value.summary !== undefined) {
        if (parsed.value.summary) attrs.summary = parsed.value.summary;
        else delete attrs.summary;
      }
      const entity: KnowledgeEntity = {
        id,
        type: parsed.value.type || "other",
        name: parsed.value.name,
        scope,
        ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
      };
      await backend.upsertEntity(entity);
      return { ok: true, entity };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  }

  /** 删除实体并同步删除关联边（返回 removedEdges 供 UI 提示）。 */
  async deleteGraphEntity(
    scope: KnowledgeGraphWriteArgs["scope"],
    id: string,
  ): Promise<KnowledgeGraphWriteResult> {
    if (typeof id !== "string" || !id.trim()) return { ok: false, error: "entity-id-invalid" };
    try {
      const backend = this.writableGraph(scope);
      if (!backend.deleteEntity) return { ok: false, error: "backend-unsupported" };
      const existing = await backend.getEntity(id);
      if (!existing) return { ok: false, error: "entity-not-found" };
      const removedEdges = await backend.deleteEntity(id);
      return { ok: true, removedEdges };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  }

  /** 新增/更新边；两端实体必须存在于同一 scope 图。 */
  async upsertGraphEdge(
    scope: KnowledgeGraphWriteArgs["scope"],
    raw: unknown,
  ): Promise<KnowledgeGraphWriteResult> {
    const parsed = validateGraphEdgeInput(raw);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      const backend = this.writableGraph(scope);
      const from = await backend.getEntity(parsed.value.fromId);
      const to = await backend.getEntity(parsed.value.toId);
      if (!from || !to) return { ok: false, error: "edge-endpoint-missing" };
      const id = parsed.value.id ?? newGraphEdgeId();
      const edges = backend.listEdges ? await backend.listEdges() : [];
      const existing = edges.find((edge) => edge.id === id);
      const edge: KnowledgeEdge = {
        id,
        fromId: parsed.value.fromId,
        toId: parsed.value.toId,
        rel: parsed.value.rel,
        ...(typeof parsed.value.weight === "number"
          ? { weight: parsed.value.weight }
          : {}),
        ...(existing?.attrs ? { attrs: existing.attrs } : {}),
      };
      await backend.upsertEdge(edge);
      return { ok: true, edge };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  }

  async deleteGraphEdge(
    scope: KnowledgeGraphWriteArgs["scope"],
    id: string,
  ): Promise<KnowledgeGraphWriteResult> {
    if (typeof id !== "string" || !id.trim()) return { ok: false, error: "edge-id-invalid" };
    try {
      const backend = this.writableGraph(scope);
      if (!backend.deleteEdge) return { ok: false, error: "backend-unsupported" };
      const edges = backend.listEdges ? await backend.listEdges() : [];
      if (!edges.some((edge) => edge.id === id)) {
        return { ok: false, error: "edge-not-found" };
      }
      await backend.deleteEdge(id);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  }

  /**
   * 只读拉取团队知识包到 teamRoot（etag 缓存）：
   * - localPath：直接读取本机 JSON 包；
   * - url：带 If-None-Match 拉取，304 保留既有缓存；
   * - 未配置来源：不联网，返回 notConfigured（检索仍为空命中）。
   * 目标目录固定为构造时传入的 teamRoot，包内容只经白名单 sanitize 后落盘。
   */
  async refreshTeamCache(): Promise<KnowledgeTeamRefreshResult> {
    if (!this.teamRoot || !this.teamCatalogFile) {
      return { ok: false, notConfigured: true, error: "未配置团队知识库缓存目录" };
    }
    const source = this.teamSource;
    if (!source || (!source.url && !source.localPath)) {
      return { ok: false, notConfigured: true, error: "未配置团队知识包来源（url / localPath）" };
    }
    const writePack = (raw: unknown, meta: TeamCacheMeta): KnowledgeTeamRefreshResult => {
      const catalog = sanitizeTeamCatalog(raw);
      const graph = sanitizeTeamGraph(raw);
      writeJson(this.teamCatalogFile!, catalog);
      writeJson(path.join(this.teamRoot!, "graph.json"), graph);
      writeJson(path.join(this.teamRoot!, "team-cache.json"), meta);
      return {
        ok: true,
        status: meta.etag ? "fetched" : "local",
        documents: catalog.documents.length,
        chunks: catalog.chunks.length,
        ...(meta.etag ? { etag: meta.etag } : {}),
        path: this.teamRoot!,
      };
    };

    try {
      if (source.localPath) {
        const file = path.resolve(source.localPath);
        const raw = fs.readFileSync(file, "utf8");
        if (raw.length > TEAM_MAX_PACK_BYTES) {
          return { ok: false, error: "团队知识包超过大小上限" };
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return { ok: false, error: "团队知识包不是合法 JSON" };
        }
        const result = writePack(parsed, {
          version: 1,
          url: `file:${file}`,
          fetchedAt: new Date().toISOString(),
        });
        if (result.ok) result.status = "local";
        return result;
      }

      const metaFile = path.join(this.teamRoot, "team-cache.json");
      const cached = readJson<TeamCacheMeta | null>(metaFile, null);
      const fetcher = source.fetch ?? defaultTeamPackFetch;
      const response = await fetcher({
        url: source.url!,
        ...(cached?.etag ? { etag: cached.etag } : {}),
        ...(source.token ? { token: source.token } : {}),
      });
      if (response.status === 304) {
        const existing = sanitizeTeamCatalog(readJson<unknown>(this.teamCatalogFile, null));
        return {
          ok: true,
          status: "not-modified",
          documents: existing.documents.length,
          chunks: existing.chunks.length,
          ...(cached?.etag ? { etag: cached.etag } : {}),
          path: this.teamRoot,
        };
      }
      if (response.status < 200 || response.status >= 300) {
        return { ok: false, error: `团队知识包拉取失败（HTTP ${response.status}）` };
      }
      const result = writePack(response.body, {
        version: 1,
        ...(response.etag ? { etag: response.etag } : {}),
        url: source.url!,
        fetchedAt: new Date().toISOString(),
      });
      return result;
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message ?? err) };
    }
  }
}

/** 团队缓存 id：只允许路径安全字符；非法/缺省回落 default。 */
export function safeKnowledgeTeamId(raw: unknown): string {
  const id = typeof raw === "string" ? raw.trim() : "";
  return TEAM_ID_RE.test(id) ? id : "default";
}

/** 团队只读缓存根：userData/kb-team/<teamId>。 */
export function knowledgeTeamRoot(userData: string, teamId?: unknown): string {
  return path.join(userData, "kb-team", safeKnowledgeTeamId(teamId));
}

/** 解析标准路径：global = userData/kb；project = cwd/.vca/kb；team = userData/kb-team/<id>。 */
export function knowledgeRoots(
  userData: string,
  projectCwd?: string,
  teamId?: unknown,
): KnowledgeStorePaths {
  return {
    globalRoot: path.join(userData, "kb"),
    projectRoot: projectCwd ? path.join(projectCwd, ".vca", "kb") : undefined,
    teamRoot: knowledgeTeamRoot(userData, teamId),
  };
}

/** 按标题切分 Markdown；无标题则整篇一块（上限 40 块）。 */
export function chunkMarkdownText(
  docId: string,
  scope: KnowledgeScope,
  text: string,
  opts?: { projectPath?: string; tags?: string[] },
): KnowledgeChunk[] {
  const tags = opts?.tags ?? [];
  const trimmed = text.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/(?=^#{1,3}\s)/m).map((s) => s.trim()).filter(Boolean);
  const blocks = parts.length > 0 ? parts : [trimmed];
  return blocks.slice(0, 40).map((part, i) => {
    const heading = part.match(/^#{1,3}\s+(.+)/)?.[1]?.trim();
    return {
      id: `${docId}#${i}`,
      docId,
      scope,
      ...(opts?.projectPath ? { projectPath: opts.projectPath } : {}),
      tags,
      text: part.slice(0, 12_000),
      ...(heading ? { anchor: heading.slice(0, 80) } : {}),
    };
  });
}

/** 生成短文档 id。 */
export function newKnowledgeDocId(): string {
  return `doc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
