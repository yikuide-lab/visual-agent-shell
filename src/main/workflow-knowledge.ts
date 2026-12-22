/**
 * 工作流 `knowledge` 步骤的宿主实现（只读）。
 *
 * - scope 解析与咨询注入完全同源：步骤 scope → CollabScope.knowledge → Host 设置默认；
 *   `resolveConsultRetrieveScope` 负责把 remote / 非法层收成 null（fail-closed → 空结果）。
 * - 字符硬顶沿用 KnowledgeStore.retrieve（settings.knowledge.maxContextChars）；
 *   这里不复制任何长度魔法数，只把 contextBlock 原样作为步骤 output.text。
 * - 绝不调用 upsertDocument / deleteDocument；未命中返回 ok=true + miss=true + 空 text。
 */

import type { CollabScope } from "../shared/collab-scope";
import type {
  KnowledgeEmbeddingStatus,
  KnowledgeRetrieveResult,
  KnowledgeScope,
  KnowledgeSettingsSlice,
} from "../shared/knowledge";
import { resolveConsultRetrieveScope } from "./knowledge-inject";
import { KNOWLEDGE_CONTEXT_TRUNCATED, type KnowledgeStore } from "./knowledge-store";

const MAX_STEP_HITS = 8;
const MAX_TAGS = 16;
const MAX_TAG_LENGTH = 40;

export type WorkflowKnowledgeHit = {
  chunkId: string;
  docId: string;
  title?: string;
  score: number;
  anchor?: string;
};

export type WorkflowKnowledgeResult = {
  ok: boolean;
  /** 已格式化、已按 maxContextChars 截断的检索块；未命中为空串 */
  text: string;
  /** 命中元数据（不含正文，正文只在 text 中，避免步骤输出膨胀） */
  hits: WorkflowKnowledgeHit[];
  count: number;
  miss: boolean;
  truncated: boolean;
  /** 实际生效的检索层；fail-closed 时为空数组 */
  scope: string[];
  /** embedding 开启时的混合检索状态（未开启时缺省） */
  embedding?: KnowledgeEmbeddingStatus;
};

export type WorkflowKnowledgeStepInput = {
  store: KnowledgeStore;
  knowledge?: KnowledgeSettingsSlice | null;
  query: unknown;
  /** 步骤显式 scope（优先于 collabKnowledge） */
  stepScope?: unknown;
  /** 内核解析出的 CollabScope.knowledge */
  collabKnowledge?: unknown;
  tags?: unknown;
  limit?: unknown;
  projectPath?: string;
};

function normalizeScope(scope: KnowledgeScope | "all" | KnowledgeScope[] | null): string[] {
  if (scope === null) return [];
  return Array.isArray(scope) ? [...scope] : [scope];
}

function sanitizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = [
    ...new Set(
      raw
        .filter((tag): tag is string => typeof tag === "string")
        .map((tag) => tag.trim().slice(0, MAX_TAG_LENGTH))
        .filter(Boolean),
    ),
  ].slice(0, MAX_TAGS);
  return out.length > 0 ? out : undefined;
}

function sanitizeLimit(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return Math.max(1, Math.min(MAX_STEP_HITS, Math.floor(raw)));
}

function emptyResult(scope: string[]): WorkflowKnowledgeResult {
  return {
    ok: true,
    text: "",
    hits: [],
    count: 0,
    miss: true,
    truncated: false,
    scope,
  };
}

/** 纯装配：scope → retrieve → 步骤输出。测试可直接传临时 store。 */
export async function retrieveForWorkflowStep(
  input: WorkflowKnowledgeStepInput,
): Promise<WorkflowKnowledgeResult> {
  const query = typeof input.query === "string" ? input.query.trim() : "";
  const explicit =
    input.stepScope !== undefined ? input.stepScope : input.collabKnowledge;
  const scope =
    explicit === undefined
      ? resolveConsultRetrieveScope(input.knowledge)
      : resolveConsultRetrieveScope(
          input.knowledge,
          explicit as CollabScope["knowledge"],
        );
  const scopes = normalizeScope(scope);
  if (!query || scope === null) return emptyResult(scopes);

  const tags = sanitizeTags(input.tags);
  const limit = sanitizeLimit(input.limit);
  let result: KnowledgeRetrieveResult;
  try {
    result = await input.store.retrieveHybrid({
      query,
      scope,
      ...(input.projectPath ? { projectPath: input.projectPath } : {}),
      ...(tags ? { tags } : {}),
      ...(limit ? { limit } : {}),
      includeNeighbors: true,
    });
  } catch {
    // 与咨询注入一致：知识库故障不阻断工作流，按未命中处理。
    return emptyResult(scopes);
  }

  const hits: WorkflowKnowledgeHit[] = result.hits.map((hit) => ({
    chunkId: hit.chunk.id,
    docId: hit.chunk.docId,
    ...(hit.docTitle ? { title: hit.docTitle } : {}),
    score: hit.score,
    ...(hit.chunk.anchor ? { anchor: hit.chunk.anchor } : {}),
  }));
  const text = hits.length > 0 ? result.contextBlock : "";
  return {
    ok: true,
    text,
    hits,
    count: hits.length,
    miss: hits.length === 0,
    truncated: text.endsWith(KNOWLEDGE_CONTEXT_TRUNCATED),
    scope: scopes,
    ...(result.embedding ? { embedding: result.embedding } : {}),
  };
}
