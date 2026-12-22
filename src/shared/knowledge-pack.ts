/**
 * 跨仓契约 `vas.knowledge-pack.v1`：研读读后卡 / 综述等文档元数据 + chunk 索引。
 * 与 `sanitizeTeamCatalog` / `sanitizeTeamGraph` 字段对齐（docId、白名单、无本机绝对路径）。
 */

import type {
  KnowledgeChunk,
  KnowledgeDocument,
  KnowledgeEdge,
  KnowledgeEntity,
  KnowledgeScope,
} from "./knowledge";

export const KNOWLEDGE_PACK_FORMAT = "vas.knowledge-pack.v1" as const;

export type KnowledgePackVisibility = "private" | "team" | "public";

export type KnowledgePackManifest = {
  title: string;
  summary?: string;
  tags?: string[];
  license?: string;
  redistributable_sources?: boolean;
  price_credits?: number;
  /** 作者 / 发布方说明（不含本机路径） */
  provenance?: {
    exported_at?: string;
    source_scopes?: KnowledgeScope[];
    note?: string;
  };
};

export type KnowledgePackCatalog = {
  documents: KnowledgeDocument[];
  chunks: KnowledgeChunk[];
};

export type KnowledgePackGraph = {
  entities: KnowledgeEntity[];
  edges: KnowledgeEdge[];
};

export type KnowledgePackAsset = {
  /** 相对包内路径，禁止绝对路径 */
  path: string;
  sha256: string;
  bytes?: number;
  content_type?: string;
};

export type KnowledgePackV1 = {
  format: typeof KNOWLEDGE_PACK_FORMAT;
  manifest: KnowledgePackManifest;
  catalog: KnowledgePackCatalog;
  graph?: KnowledgePackGraph;
  /** 仅当 redistributable_sources 且作者勾选时附带 */
  assets?: KnowledgePackAsset[];
};

export type BuildKnowledgePackInput = {
  title: string;
  summary?: string;
  tags?: string[];
  license?: string;
  redistributableSources?: boolean;
  priceCredits?: number;
  documents: KnowledgeDocument[];
  chunks: KnowledgeChunk[];
  entities?: KnowledgeEntity[];
  edges?: KnowledgeEdge[];
  assets?: KnowledgePackAsset[];
  provenanceNote?: string;
  sourceScopes?: KnowledgeScope[];
};

const STUDY_ID_PREFIXES = ["paper-card-", "survey-", "hypothesis-", "experiment-"] as const;
const STUDY_CATEGORIES = new Set(["paper", "research"]);
const STUDY_TAGS = new Set([
  "paper",
  "reading-card",
  "survey",
  "hypothesis",
  "experiment",
  "research",
  "distill",
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function clampText(s: string, max: number): string {
  return s.trim().slice(0, max);
}

/** 导出时剔除本机绝对路径，改为 inline 标记。 */
export function sanitizeExportSourcePath(raw: unknown, fallbackId: string): string {
  if (typeof raw !== "string" || !raw.trim()) return `inline:${fallbackId}.md`;
  const t = raw.trim();
  if (/^inline:/i.test(t)) return t.slice(0, 240);
  if (t.startsWith("/") || /^[A-Za-z]:[\\/]/.test(t) || t.startsWith("\\\\")) {
    return `inline:${fallbackId}.md`;
  }
  // 相对路径保留 basename 语义
  const base = t.replace(/\\/g, "/").split("/").pop() || fallbackId;
  return `inline:${clampText(base, 180)}`;
}

/** 是否像研读/科研沉淀产物（读后卡、综述等）。 */
export function isStudyRelatedDocument(doc: KnowledgeDocument): boolean {
  const id = doc.id.toLowerCase();
  if (STUDY_ID_PREFIXES.some((p) => id.startsWith(p))) return true;
  if (doc.category && STUDY_CATEGORIES.has(doc.category.toLowerCase())) return true;
  for (const tag of doc.tags ?? []) {
    if (STUDY_TAGS.has(tag.toLowerCase())) return true;
  }
  return false;
}

/** 从文档/分块白名单序列化为 v1 pack（不含版权不明二进制）。 */
export function buildKnowledgePackV1(input: BuildKnowledgePackInput): KnowledgePackV1 {
  const title = clampText(input.title || "Untitled knowledge pack", 200) || "Untitled knowledge pack";
  const docIds = new Set<string>();
  const documents: KnowledgeDocument[] = [];
  for (const d of input.documents) {
    if (!d?.id || !d.title || docIds.has(d.id)) continue;
    docIds.add(d.id);
    documents.push({
      id: d.id,
      scope: "team",
      title: clampText(d.title, 200),
      sourcePath: sanitizeExportSourcePath(d.sourcePath, d.id),
      tags: (d.tags ?? []).slice(0, 24).map((t) => clampText(t, 40)).filter(Boolean),
      mtime: typeof d.mtime === "number" && Number.isFinite(d.mtime) ? d.mtime : 0,
      ...(d.summary ? { summary: clampText(d.summary, 2000) } : {}),
      ...(d.enabled === false ? { enabled: false } : {}),
      ...(typeof d.priority === "number" && d.priority > 0 ? { priority: d.priority } : {}),
      ...(d.category ? { category: clampText(d.category, 40) } : {}),
      ...(d.domain ? { domain: clampText(d.domain, 40) } : {}),
    });
  }
  const chunks: KnowledgeChunk[] = [];
  const chunkIds = new Set<string>();
  for (const c of input.chunks) {
    if (!c?.docId || !docIds.has(c.docId)) continue;
    const id = c.id || `${c.docId}#${chunks.length}`;
    if (chunkIds.has(id)) continue;
    const text = typeof c.text === "string" ? c.text.trim().slice(0, 8000) : "";
    if (!text) continue;
    chunkIds.add(id);
    chunks.push({
      id,
      docId: c.docId,
      scope: "team",
      tags: (c.tags ?? []).slice(0, 24).map((t) => clampText(t, 40)).filter(Boolean),
      text,
      ...(c.anchor ? { anchor: clampText(c.anchor, 120) } : {}),
    });
  }

  const pack: KnowledgePackV1 = {
    format: KNOWLEDGE_PACK_FORMAT,
    manifest: {
      title,
      ...(input.summary ? { summary: clampText(input.summary, 2000) } : {}),
      ...(input.tags?.length
        ? { tags: input.tags.slice(0, 24).map((t) => clampText(t, 40)).filter(Boolean) }
        : {}),
      license: clampText(input.license || "all-rights-reserved", 64) || "all-rights-reserved",
      redistributable_sources: input.redistributableSources === true,
      price_credits:
        typeof input.priceCredits === "number" && Number.isFinite(input.priceCredits)
          ? Math.max(0, input.priceCredits)
          : 0,
      provenance: {
        exported_at: new Date().toISOString(),
        ...(input.sourceScopes?.length ? { source_scopes: input.sourceScopes } : {}),
        ...(input.provenanceNote ? { note: clampText(input.provenanceNote, 500) } : {}),
      },
    },
    catalog: { documents, chunks },
  };

  if (input.entities?.length || input.edges?.length) {
    const entityIds = new Set<string>();
    const entities: KnowledgeEntity[] = [];
    for (const e of input.entities ?? []) {
      if (!e?.id || !e.name || entityIds.has(e.id)) continue;
      entityIds.add(e.id);
      entities.push({
        id: e.id,
        type: clampText(e.type || "other", 40) || "other",
        name: clampText(e.name, 120),
        scope: "team",
      });
    }
    const edges: KnowledgeEdge[] = [];
    const edgeIds = new Set<string>();
    for (const edge of input.edges ?? []) {
      if (!edge?.fromId || !edge?.toId || !edge.rel) continue;
      if (!entityIds.has(edge.fromId) || !entityIds.has(edge.toId)) continue;
      const id = edge.id || `edge_${edges.length}`;
      if (edgeIds.has(id)) continue;
      edgeIds.add(id);
      edges.push({
        id,
        fromId: edge.fromId,
        toId: edge.toId,
        rel: clampText(edge.rel, 40),
        ...(typeof edge.weight === "number" && Number.isFinite(edge.weight)
          ? { weight: edge.weight }
          : {}),
      });
    }
    if (entities.length || edges.length) pack.graph = { entities, edges };
  }

  if (input.redistributableSources === true && input.assets?.length) {
    pack.assets = input.assets
      .filter((a) => a.path && !a.path.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(a.path))
      .slice(0, 64)
      .map((a) => ({
        path: clampText(a.path.replace(/\\/g, "/"), 240),
        sha256: clampText(a.sha256, 64),
        ...(typeof a.bytes === "number" ? { bytes: a.bytes } : {}),
        ...(a.content_type ? { content_type: clampText(a.content_type, 80) } : {}),
      }));
  }

  return pack;
}

/** 过滤研读相关文档及其 chunks。 */
export function selectStudyPackSources(
  documents: KnowledgeDocument[],
  chunks: KnowledgeChunk[],
  opts?: { docIds?: string[]; studyOnly?: boolean },
): { documents: KnowledgeDocument[]; chunks: KnowledgeChunk[] } {
  let docs = documents;
  if (opts?.docIds?.length) {
    const want = new Set(opts.docIds);
    docs = docs.filter((d) => want.has(d.id));
  } else if (opts?.studyOnly !== false) {
    docs = docs.filter(isStudyRelatedDocument);
  }
  const ids = new Set(docs.map((d) => d.id));
  return {
    documents: docs,
    chunks: chunks.filter((c) => ids.has(c.docId)),
  };
}

/** 轻量校验：format + catalog 形状；供发布前自检。 */
export function validateKnowledgePackV1(raw: unknown): {
  ok: true;
  pack: KnowledgePackV1;
} | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "知识包不是对象" };
  const format = typeof raw.format === "string" ? raw.format : "";
  if (format && format !== KNOWLEDGE_PACK_FORMAT) {
    return { ok: false, error: `不支持的 format（期望 ${KNOWLEDGE_PACK_FORMAT}）` };
  }
  const catalog = isRecord(raw.catalog) ? raw.catalog : raw;
  if (!Array.isArray(catalog.documents) || !Array.isArray(catalog.chunks)) {
    return { ok: false, error: "缺少 catalog.documents / catalog.chunks" };
  }
  const manifest = isRecord(raw.manifest)
    ? (raw.manifest as KnowledgePackManifest)
    : { title: "Untitled" };
  const pack: KnowledgePackV1 = {
    format: KNOWLEDGE_PACK_FORMAT,
    manifest: {
      title: clampText(String(manifest.title || "Untitled"), 200) || "Untitled",
      ...(typeof manifest.summary === "string" ? { summary: manifest.summary } : {}),
      ...(Array.isArray(manifest.tags) ? { tags: manifest.tags as string[] } : {}),
      ...(typeof manifest.license === "string" ? { license: manifest.license } : {}),
      redistributable_sources: manifest.redistributable_sources === true,
      price_credits:
        typeof manifest.price_credits === "number" ? Math.max(0, manifest.price_credits) : 0,
    },
    catalog: {
      documents: catalog.documents as KnowledgeDocument[],
      chunks: catalog.chunks as KnowledgeChunk[],
    },
  };
  if (isRecord(raw.graph)) {
    pack.graph = {
      entities: Array.isArray(raw.graph.entities) ? (raw.graph.entities as KnowledgeEntity[]) : [],
      edges: Array.isArray(raw.graph.edges) ? (raw.graph.edges as KnowledgeEdge[]) : [],
    };
  }
  return { ok: true, pack };
}

/** 供 team sanitize 的根对象（catalog 嵌套）。 */
export function knowledgePackToTeamPayload(pack: KnowledgePackV1): Record<string, unknown> {
  return {
    format: pack.format,
    catalog: pack.catalog,
    ...(pack.graph ? { graph: pack.graph } : {}),
  };
}
