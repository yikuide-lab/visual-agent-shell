/**
 * 知识库检索索引。
 *
 * 规格原定 SQLite + FTS5；Electron 33 内置 Node 20.18（ABI 130）与测试宿主
 * Node 22（ABI 127）无法共用同一份 better-sqlite3 原生二进制，且 electron-builder
 * 还需 asarUnpack。这里落地等价能力的纯 JS 倒排索引 + BM25，按 scope 持久化为
 * `fts.json`；检索语义（limit / 字符硬顶 / fail-closed）与 KnowledgeStore 保持一致。
 * 升级到 SQLite FTS5 只需替换本模块的 build/load/score 实现（见 docs/knowledge-base.md）。
 */

import fs from "node:fs";
import path from "node:path";
import type { KnowledgeChunk, KnowledgeScope } from "../shared/knowledge";

export const KNOWLEDGE_SEARCH_INDEX_VERSION = 1;
export const BM25_K1 = 1.2;
export const BM25_B = 0.75;
const MAX_INDEX_BYTES = 64 * 1024 * 1024;

export type KnowledgeSearchTerm = {
  /** 文档频率：包含该 token 的 chunk 数 */
  df: number;
  /** chunk id → 词频 */
  tf: Record<string, number>;
};

export type KnowledgeSearchIndex = {
  version: typeof KNOWLEDGE_SEARCH_INDEX_VERSION;
  scope: KnowledgeScope;
  /** chunks（id + text + tags）的稳定签名；不一致即重建 */
  signature: string;
  builtAt: string;
  totalChunks: number;
  avgLen: number;
  /** chunk id → token 数 */
  lengths: Record<string, number>;
  terms: Record<string, KnowledgeSearchTerm>;
};

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const TOKEN_RE = /[a-z0-9_]+|[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;

function isCjkRun(run: string): boolean {
  return CJK_RE.test(run);
}

/**
 * 归一化 + 切词：拉丁/数字按词，CJK 按单字 + 二元组。
 * CJK 二元组保证「知识库」这类无空格查询可命中；单字兜住单字查询。
 */
export function tokenizeKnowledgeText(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const out: string[] = [];
  for (const match of normalized.matchAll(TOKEN_RE)) {
    const run = match[0];
    if (isCjkRun(run)) {
      for (let i = 0; i < run.length; i += 1) {
        out.push(run.charAt(i));
        if (i + 1 < run.length) out.push(run.slice(i, i + 2));
      }
    } else {
      out.push(run);
    }
  }
  return out;
}

/** 查询词去重（重复词不重复加权）。 */
export function tokenizeKnowledgeQuery(query: string): string[] {
  return [...new Set(tokenizeKnowledgeText(query))];
}

function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** 内容签名：任何 chunk 的 id/text/tags 变化都会改变签名。 */
export function knowledgeCatalogSignature(
  scope: KnowledgeScope,
  chunks: KnowledgeChunk[],
): string {
  let h = 0x811c9dc5;
  const feed = (value: string): void => {
    for (let i = 0; i < value.length; i += 1) {
      h ^= value.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= 0x1f;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  feed(scope);
  feed(String(chunks.length));
  for (const chunk of chunks) {
    feed(chunk.id);
    feed(chunk.text);
    feed(chunk.tags.join(","));
  }
  return h.toString(16).padStart(8, "0");
}

export function emptyKnowledgeSearchIndex(
  scope: KnowledgeScope,
  signature = "",
): KnowledgeSearchIndex {
  return {
    version: KNOWLEDGE_SEARCH_INDEX_VERSION,
    scope,
    signature,
    builtAt: new Date().toISOString(),
    totalChunks: 0,
    avgLen: 0,
    lengths: Object.create(null) as Record<string, number>,
    terms: Object.create(null) as Record<string, KnowledgeSearchTerm>,
  };
}

export function buildKnowledgeSearchIndex(
  scope: KnowledgeScope,
  chunks: KnowledgeChunk[],
): KnowledgeSearchIndex {
  const lengths = Object.create(null) as Record<string, number>;
  const terms = Object.create(null) as Record<string, KnowledgeSearchTerm>;
  let totalLen = 0;
  for (const chunk of chunks) {
    const tokens = tokenizeKnowledgeText(chunk.text);
    lengths[chunk.id] = tokens.length;
    totalLen += tokens.length;
    const tf = Object.create(null) as Record<string, number>;
    for (const token of tokens) tf[token] = (tf[token] ?? 0) + 1;
    for (const [token, count] of Object.entries(tf)) {
      let term = terms[token];
      if (!term) {
        term = { df: 0, tf: Object.create(null) as Record<string, number> };
        terms[token] = term;
      }
      term.df += 1;
      term.tf[chunk.id] = count;
    }
  }
  const totalChunks = chunks.length;
  return {
    version: KNOWLEDGE_SEARCH_INDEX_VERSION,
    scope,
    signature: knowledgeCatalogSignature(scope, chunks),
    builtAt: new Date().toISOString(),
    totalChunks,
    avgLen: totalChunks > 0 ? totalLen / totalChunks : 0,
    lengths,
    terms,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIndexShape(raw: unknown): raw is KnowledgeSearchIndex {
  if (!isRecord(raw)) return false;
  if (raw.version !== KNOWLEDGE_SEARCH_INDEX_VERSION) return false;
  if (typeof raw.scope !== "string" || typeof raw.signature !== "string") return false;
  if (typeof raw.totalChunks !== "number" || typeof raw.avgLen !== "number") return false;
  if (!isRecord(raw.lengths) || !isRecord(raw.terms)) return false;
  for (const length of Object.values(raw.lengths)) {
    if (typeof length !== "number" || !Number.isFinite(length)) return false;
  }
  for (const term of Object.values(raw.terms)) {
    if (!isRecord(term)) return false;
    if (typeof term.df !== "number" || !Number.isFinite(term.df)) return false;
    if (!isRecord(term.tf)) return false;
    for (const tf of Object.values(term.tf)) {
      if (typeof tf !== "number" || !Number.isFinite(tf)) return false;
    }
  }
  return true;
}

/** 读取并校验索引；签名不符 / 文件损坏 / 过大 → undefined（由调用方重建）。 */
export function readKnowledgeSearchIndex(
  file: string,
  scope: KnowledgeScope,
  signature: string,
): KnowledgeSearchIndex | undefined {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_INDEX_BYTES) return undefined;
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isIndexShape(raw)) return undefined;
    if (raw.scope !== scope || raw.signature !== signature) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

/** 原子写入（临时文件 + rename），避免并发读到半截 JSON。 */
export function writeKnowledgeSearchIndex(file: string, index: KnowledgeSearchIndex): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(index)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

/**
 * BM25 + 旧版兼容加权：
 * - 文本 token 命中 → BM25；
 * - 索引未覆盖但仍是子串（前缀/词形）→ +2（保持旧版 includes 命中）；
 * - 标签命中 → +3（旧版权重）；
 * - 完整 query 作为短语出现 → +5（旧版加成）。
 */
export function scoreKnowledgeChunk(
  index: KnowledgeSearchIndex,
  query: string,
  chunk: Pick<KnowledgeChunk, "id" | "text" | "tags">,
): number {
  const normalizedQuery = query.normalize("NFKC").trim().toLowerCase();
  if (!normalizedQuery) return 0;
  let tokens = tokenizeKnowledgeQuery(normalizedQuery);
  if (tokens.length === 0) tokens = [normalizedQuery];

  const text = chunk.text.normalize("NFKC").toLowerCase();
  const tags = chunk.tags.map((tag) => tag.normalize("NFKC").toLowerCase());
  const len =
    index.lengths[chunk.id] ??
    (index.totalChunks === 0 ? 0 : tokenizeKnowledgeText(chunk.text).length);
  const avgLen = index.avgLen > 0 ? index.avgLen : 1;
  let score = 0;
  for (const token of tokens) {
    const term = index.terms[token];
    const tf = term?.tf[chunk.id] ?? 0;
    if (tf > 0 && term) {
      const df = Math.max(1, term.df);
      const idf = Math.log(1 + (index.totalChunks - df + 0.5) / (df + 0.5));
      score +=
        (idf * (tf * (BM25_K1 + 1))) /
        (tf + BM25_K1 * (1 - BM25_B + BM25_B * (len / avgLen)));
    } else if (text.includes(token)) {
      score += 2;
    }
    if (tags.some((tag) => tag.includes(token))) score += 3;
  }
  if (text.includes(normalizedQuery)) score += 5;
  return score;
}

/** 文件名/内容短哈希（notes 导入的确定性 id 用）。 */
export function knowledgeStableHash(input: string): string {
  return hashString(input);
}
