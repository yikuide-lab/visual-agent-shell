/**
 * VAS Agent 讨论咨询前的知识库检索注入（纯函数，便于单测）。
 * 见 docs/knowledge-base.md。
 */

import {
  isReadableKnowledgeScope,
  pickCollabKnowledgeForConsult,
  resolveKnowledgeScopesForRetrieve,
  type CollabScope,
  type VasTaskRef,
} from "../shared/collab-scope";
import type { KnowledgeScope, KnowledgeSettingsSlice } from "../shared/knowledge";
import type { KnowledgeStore } from "./knowledge-store";

const KB_RULE =
  "【知识库规则】仅依据下方检索块与用户消息作答；未命中则说明，不臆造知识库内容。";

export { pickCollabKnowledgeForConsult };

/** 将设置 / CollabScope 收成可检索 scope；未实现层 fail-closed → null。 */
export function resolveConsultRetrieveScope(
  knowledge?: KnowledgeSettingsSlice | null,
  collabKnowledge?: CollabScope["knowledge"],
): KnowledgeScope | "all" | KnowledgeScope[] | null {
  // collabKnowledge 显式传入时优先（remote 仍 fail-closed → null）
  const raw =
    collabKnowledge !== undefined
      ? collabKnowledge
      : (knowledge?.defaultScope ?? "project");
  const scopes = resolveKnowledgeScopesForRetrieve(raw);
  if (scopes.length === 0) return null;
  if (scopes.includes("all")) return "all";
  const readable = [
    ...new Set(
      scopes.filter((s): s is KnowledgeScope => s !== "all" && isReadableKnowledgeScope(s)),
    ),
  ];
  if (readable.length === 0) return null;
  if (readable.length === 1) return readable[0]!;
  return readable;
}

/** 从 chat 参数解析应传入 retrieve 的 CollabScope.knowledge（无则 undefined → 走设置默认）。 */
export function resolveChatCollabKnowledge(input: {
  explicit?: CollabScope["knowledge"];
  taskRef?: VasTaskRef | null;
  loop?: { collabScope?: CollabScope } | null;
}): CollabScope["knowledge"] | undefined {
  return pickCollabKnowledgeForConsult(input);
}

/**
 * 若开启注入且有命中，返回可拼进 runVasAgentChat.context 的后缀；否则 ""。
 * injectOnConsult 缺省 true（库空 no-op）。
 */
export function buildKnowledgeConsultContext(input: {
  store: KnowledgeStore;
  query: string;
  knowledge?: KnowledgeSettingsSlice | null;
  projectPath?: string;
  /** 协作上下文覆盖默认 scope；未实现层 fail-closed */
  collabKnowledge?: CollabScope["knowledge"];
}): string {
  const { store, query, knowledge, projectPath, collabKnowledge } = input;
  if (knowledge?.injectOnConsult === false) return "";
  const q = query.trim();
  if (!q) return "";
  const scope = resolveConsultRetrieveScope(knowledge, collabKnowledge);
  if (scope === null) return "";
  const block = store.retrieveContextForConsult({
    query: q,
    scope,
    ...(projectPath ? { projectPath } : {}),
    limit: 8,
    includeNeighbors: true,
  });
  if (!block.trim()) return "";
  return `${KB_RULE}\n\n${block}`;
}

/** 合并调用方已有 context 与知识库块。 */
export function mergeConsultContext(
  existing: string | undefined,
  knowledgeBlock: string,
): string | undefined {
  const a = existing?.trim() ?? "";
  const b = knowledgeBlock.trim();
  if (!a && !b) return undefined;
  if (!a) return b;
  if (!b) return a;
  return `${a}\n\n${b}`;
}

/**
 * `buildKnowledgeConsultContext` 的异步版本：embedding 开启时走混合检索，
 * 未启用 / 调用失败时与同步版本结果一致。讨论咨询生产路径使用本函数。
 */
export async function buildKnowledgeConsultContextAsync(input: {
  store: KnowledgeStore;
  query: string;
  knowledge?: KnowledgeSettingsSlice | null;
  projectPath?: string;
  collabKnowledge?: CollabScope["knowledge"];
}): Promise<string> {
  const { store, query, knowledge, projectPath, collabKnowledge } = input;
  if (knowledge?.injectOnConsult === false) return "";
  const q = query.trim();
  if (!q) return "";
  const scope = resolveConsultRetrieveScope(knowledge, collabKnowledge);
  if (scope === null) return "";
  const block = await store.retrieveContextForConsultAsync({
    query: q,
    scope,
    ...(projectPath ? { projectPath } : {}),
    limit: 8,
    includeNeighbors: true,
  });
  if (!block.trim()) return "";
  return `${KB_RULE}\n\n${block}`;
}
