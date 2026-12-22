/**
 * 知识库 / 知识图谱共享类型（MVP）。
 * 设计见 docs/knowledge-base.md。
 * 存储后端可插拔；默认 JSON 邻接，预留 graph DB（如 FalkorDB）实现。
 */

/**
 * 知识作用域。
 * - `project` / `global`：可写（见 knowledge-store）。
 * - `team`：只读缓存（userData/kb-team/<teamId>/）；写入仍拒绝。
 * - `remote`：跨机器协同预留；检索为空、写入拒绝。
 */
export type KnowledgeScope = "project" | "global" | "team" | "remote";

/** 团队知识包来源（只读；缺省未配置 → team 检索为空）。 */
export type KnowledgeTeamPackSettings = {
  /** 缓存目录名：userData/kb-team/<teamId>；非法/缺省用 default */
  teamId?: string;
  /** HTTP(S) 包地址；与 localPath 二选一 */
  url?: string;
  /** 本机包 JSON 路径（离线兜底 / 测试） */
  localPath?: string;
  /** 拉取 token（仅本机设置，导出/日志不包含） */
  token?: string;
};

/** 团队包拉取结果（etag 304 时保留既有缓存）。 */
export type KnowledgeTeamRefreshResult =
  | {
      ok: true;
      status: "local" | "fetched" | "not-modified";
      documents: number;
      chunks: number;
      etag?: string;
      path: string;
    }
  | { ok: false; notConfigured?: boolean; error: string };

/** 图查询后端标识；MVP 仅落地 json-adjacency。 */
export type GraphBackendId = "json-adjacency" | "sqlite-adjacency" | "falkor";

/**
 * 文档优先级：0–10，缺省 0（不加权）。
 * 检索分数乘以 `1 + priority * 0.1`（priority=10 → ×2）。
 */
export const KNOWLEDGE_PRIORITY_MIN = 0;
export const KNOWLEDGE_PRIORITY_MAX = 10;

/** 侧栏/设置可选类别预设（亦可自由输入，经 sanitize 裁剪）。 */
export const KNOWLEDGE_CATEGORY_PRESETS = [
  "architecture",
  "api",
  "ops",
  "security",
  "product",
  "process",
  "paper",
  "research",
  "other",
] as const;

/** 侧栏可选领域预设。 */
export const KNOWLEDGE_DOMAIN_PRESETS = [
  "frontend",
  "backend",
  "infra",
  "data",
  "ml",
  "research",
  "general",
] as const;

export type KnowledgeDocument = {
  id: string;
  scope: KnowledgeScope;
  /** project 作用域时为绝对路径；global 可省略 */
  projectPath?: string;
  title: string;
  /** 相对知识根目录的源路径，或内联标记 */
  sourcePath: string;
  tags: string[];
  mtime: number;
  summary?: string;
  /**
   * 是否参与检索 / 咨询注入。缺省或 true = 启用；false = 停用（仍可在侧栏管理）。
   */
  enabled?: boolean;
  /** 检索加权 0–10；缺省 0 */
  priority?: number;
  /** 类别（如 architecture / api）；自由文本经 sanitize */
  category?: string;
  /** 领域（如 backend / infra） */
  domain?: string;
};

export type KnowledgeChunk = {
  id: string;
  docId: string;
  scope: KnowledgeScope;
  projectPath?: string;
  tags: string[];
  /** 用于检索与注入的正文 */
  text: string;
  /** 源内偏移或标题锚点（可选） */
  anchor?: string;
};

export type KnowledgeEntityType =
  | "concept"
  | "module"
  | "person"
  | "service"
  | "issue"
  | "other";

export type KnowledgeEntity = {
  id: string;
  type: KnowledgeEntityType | string;
  name: string;
  scope: KnowledgeScope;
  projectPath?: string;
  attrs?: Record<string, string>;
};

/** 起步关系；允许扩展任意字符串。 */
export type KnowledgeRel =
  | "related_to"
  | "part_of"
  | "depends_on"
  | "mentions"
  | "implements"
  | (string & {});

export type KnowledgeEdge = {
  id: string;
  fromId: string;
  toId: string;
  rel: KnowledgeRel;
  weight?: number;
  attrs?: Record<string, string>;
};

export type KnowledgeRetrieveQuery = {
  query: string;
  /** 单层、"all"（全部可读层）或多层组合 */
  scope?: KnowledgeScope | "all" | KnowledgeScope[];
  projectPath?: string;
  tags?: string[];
  /** 按文档 category 精确匹配（大小写不敏感） */
  category?: string;
  /** 按文档 domain 精确匹配（大小写不敏感） */
  domain?: string;
  /** 注入块上限（默认由 store 决定，建议 ≤8） */
  limit?: number;
  /** 是否附带命中实体的 1 跳邻居 */
  includeNeighbors?: boolean;
};

/** 停用文档不参与检索。 */
export function isKnowledgeDocumentEnabled(doc: Pick<KnowledgeDocument, "enabled">): boolean {
  return doc.enabled !== false;
}

/** 将 priority 夹到 0–10；非法 → 0。 */
export function clampKnowledgePriority(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(
    KNOWLEDGE_PRIORITY_MIN,
    Math.min(KNOWLEDGE_PRIORITY_MAX, Math.round(value)),
  );
}

/** 检索分倍率：1 + priority×0.1。 */
export function knowledgePriorityBoost(doc: Pick<KnowledgeDocument, "priority">): number {
  return 1 + clampKnowledgePriority(doc.priority) * 0.1;
}

/** 类别/领域字段：字母数字 ._- 与常见汉字，≤40。 */
export function sanitizeKnowledgeLabel(value: unknown, max = 40): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, max);
  if (!trimmed) return undefined;
  let out = "";
  for (const ch of trimmed) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) continue;
    out += ch;
  }
  out = out.trim().slice(0, max);
  return out || undefined;
}

export type KnowledgeRetrieveHit = {
  chunk: KnowledgeChunk;
  score: number;
  docTitle?: string;
};

/** 可选向量检索状态（enabled=false 时缺省，保持旧行为完全不变）。 */
export type KnowledgeEmbeddingStatus = {
  enabled: boolean;
  /** 本次是否实际使用向量分数 */
  applied: boolean;
  /**
   * 未应用原因：未配置 / 调用失败 / 语料超上限 / 响应非法 /
   * 本地引擎不可用（未下载 / 加载失败等）。
   */
  fallback?: "not-configured" | "error" | "too-large" | "bad-response" | "unsupported";
  /** 已脱敏的失败原因（不含 apiKey / 响应正文） */
  error?: string;
  model?: string;
  /** 本次参与打分的向量数 */
  vectors?: number;
};

/** 向量检索后端：远程 OpenAI 兼容 API，或本机已下载模型。 */
export type KnowledgeEmbeddingProvider = "remote" | "local";

export type KnowledgeRetrieveResult = {
  hits: KnowledgeRetrieveHit[];
  neighbors: Array<{ entity: KnowledgeEntity; edges: KnowledgeEdge[] }>;
  /** 已格式化、可直接作 VAS Agent context 后缀 */
  contextBlock: string;
  /** 仅 embedding 开启时出现 */
  embedding?: KnowledgeEmbeddingStatus;
};

/** 可选向量检索（默认关闭；远程为 OpenAI 兼容 /v1/embeddings）。 */
export type KnowledgeEmbeddingSettings = {
  enabled?: boolean;
  /** 缺省 remote，兼容旧设置（仅有 endpoint/model 时行为不变） */
  provider?: KnowledgeEmbeddingProvider;
  /** OpenAI 兼容 base URL（如 https://api.openai.com/v1）或完整 /embeddings URL */
  endpoint?: string;
  model?: string;
  /** 仅存本机设置；不写向量缓存 / 日志 / transcript */
  apiKey?: string;
  /**
   * 本地 embedding 模型目录的绝对路径（通常为 ~/.vas/kb-models/<catalogId>）。
   * 未下载 / 探针失败 / 引擎加载失败时检索回落 BM25。
   */
  localModelPath?: string;
  /** 内置推荐目录条目 id（见 embedding-catalog）；与 localModelPath 一起用于签名与 UI。 */
  catalogId?: string;
};

/** 只读图谱快照（侧栏可视化用；只含已存在的实体端点）。 */
export type KnowledgeGraphSnapshot = {
  entities: KnowledgeEntity[];
  edges: KnowledgeEdge[];
};

/** 从 `.vca/notes` 一键导入 Markdown 的结果计数。 */
export type KnowledgeNotesImportResult =
  | {
      ok: true;
      notesDir: string;
      total: number;
      imported: number;
      updated: number;
      skipped: number;
      failed: number;
    }
  | { ok: false; error: string };

/** 图后端可插拔契约（Falkor 等实现时遵守同一形状）。 */
export interface GraphBackend {
  readonly id: GraphBackendId;
  upsertEntity(entity: KnowledgeEntity): Promise<void> | void;
  upsertEdge(edge: KnowledgeEdge): Promise<void> | void;
  getEntity(id: string): Promise<KnowledgeEntity | undefined> | KnowledgeEntity | undefined;
  listEntities?(): Promise<KnowledgeEntity[]> | KnowledgeEntity[];
  /** 只读可视化需要列出全部边；未实现的后端由 KnowledgeStore 返回空边。 */
  listEdges?(): Promise<KnowledgeEdge[]> | KnowledgeEdge[];
  /** 删除实体并返回同时移除的关联边数；未实现的后端拒绝删除。 */
  deleteEntity?(id: string): Promise<number> | number;
  deleteEdge?(id: string): Promise<boolean> | boolean;
  neighbors(
    entityId: string,
    depth?: number,
  ): Promise<{ entities: KnowledgeEntity[]; edges: KnowledgeEdge[] }> | {
    entities: KnowledgeEntity[];
    edges: KnowledgeEdge[];
  };
}

export type KnowledgeSettingsSlice = {
  /** 讨论咨询时是否检索并注入；库空则 no-op */
  injectOnConsult?: boolean;
  defaultScope?: KnowledgeScope | "all";
  /** 注入字符硬顶 */
  maxContextChars?: number;
  graphBackend?: GraphBackendId;
  /** team 只读缓存来源；未配置时 team 检索为空 */
  teamPack?: KnowledgeTeamPackSettings;
  /** 可选向量检索；缺省 / enabled=false 时检索行为与 BM25 完全一致 */
  embedding?: KnowledgeEmbeddingSettings;
};

/** 图谱编辑只允许 project/global（team/remote 由 store 拒绝）。 */
export type KnowledgeGraphWriteScope = Extract<KnowledgeScope, "project" | "global">;

export type KnowledgeGraphEntityInput = {
  id?: string;
  name: string;
  type?: string;
  /** 存入 entity.attrs.summary（≤500 字符） */
  summary?: string;
};

export type KnowledgeGraphEdgeInput = {
  id?: string;
  fromId: string;
  toId: string;
  rel: string;
  weight?: number;
};

export type KnowledgeGraphWriteArgs =
  | { op: "upsert-entity"; scope: KnowledgeGraphWriteScope; entity: KnowledgeGraphEntityInput }
  | { op: "delete-entity"; scope: KnowledgeGraphWriteScope; id: string }
  | { op: "upsert-edge"; scope: KnowledgeGraphWriteScope; edge: KnowledgeGraphEdgeInput }
  | { op: "delete-edge"; scope: KnowledgeGraphWriteScope; id: string };

/** error 为稳定错误码（UI 翻译）或 store 的 fail-closed 中文消息。 */
export type KnowledgeGraphWriteResult =
  | { ok: true; entity?: KnowledgeEntity; edge?: KnowledgeEdge; removedEdges?: number }
  | { ok: false; error: string };
