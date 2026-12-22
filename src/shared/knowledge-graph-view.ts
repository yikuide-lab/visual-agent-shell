/**
 * 知识图谱只读可视化的数据装配（纯函数）。
 * 侧栏 KnowledgePanel 只负责渲染；过滤、度数、截断都在这里完成，便于单测。
 */

import type { KnowledgeEdge, KnowledgeEntity } from "./knowledge";

export const DEFAULT_GRAPH_MAX_NODES = 200;

export type KnowledgeGraphNode = {
  id: string;
  name: string;
  type: string;
  scope: string;
  /** 在当前筛选结果内的度数 */
  degree: number;
};

export type KnowledgeGraphView = {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeEdge[];
  /** 过滤后、截断前的实体数 */
  totalNodes: number;
  /** 过滤后、截断前的边数 */
  totalEdges: number;
  /** 是否因 maxNodes 截断 */
  truncated: boolean;
  /** 全量数据中的实体类型 / 关系（供筛选下拉） */
  types: string[];
  rels: string[];
};

export type KnowledgeGraphViewOptions = {
  /** 实体类型过滤；空串 = 全部 */
  type?: string;
  /** 关系过滤；空串 = 全部 */
  rel?: string;
  /** 实体名 / id 子串过滤 */
  query?: string;
  maxNodes?: number;
};

function normalizeFilter(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  return trimmed && trimmed !== "all" ? trimmed : "";
}

function compareNodes(a: KnowledgeGraphNode, b: KnowledgeGraphNode): number {
  if (b.degree !== a.degree) return b.degree - a.degree;
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

export function buildKnowledgeGraphView(
  entities: KnowledgeEntity[],
  edges: KnowledgeEdge[],
  opts?: KnowledgeGraphViewOptions,
): KnowledgeGraphView {
  const typeFilter = normalizeFilter(opts?.type);
  const relFilter = normalizeFilter(opts?.rel);
  const queryFilter = opts?.query?.trim().toLowerCase() ?? "";
  const maxNodes = Math.max(1, Math.floor(opts?.maxNodes ?? DEFAULT_GRAPH_MAX_NODES));

  const allTypes = [...new Set(entities.map((entity) => entity.type).filter(Boolean))].sort();
  const allRels = [...new Set(edges.map((edge) => edge.rel).filter(Boolean))].sort();

  const byId = new Map<string, KnowledgeEntity>();
  for (const entity of entities) if (!byId.has(entity.id)) byId.set(entity.id, entity);

  const allowedIds = new Set<string>();
  for (const entity of byId.values()) {
    if (typeFilter && entity.type !== typeFilter) continue;
    if (
      queryFilter &&
      !entity.name.toLowerCase().includes(queryFilter) &&
      !entity.id.toLowerCase().includes(queryFilter)
    ) {
      continue;
    }
    allowedIds.add(entity.id);
  }

  const degree = new Map<string, number>();
  const keptEdges: KnowledgeEdge[] = [];
  const seenEdges = new Set<string>();
  for (const edge of edges) {
    if (relFilter && edge.rel !== relFilter) continue;
    if (!allowedIds.has(edge.fromId) || !allowedIds.has(edge.toId)) continue;
    const key = `${edge.fromId}\u0000${edge.toId}\u0000${edge.rel}\u0000${edge.id}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    keptEdges.push(edge);
    degree.set(edge.fromId, (degree.get(edge.fromId) ?? 0) + 1);
    degree.set(edge.toId, (degree.get(edge.toId) ?? 0) + 1);
  }

  let nodes: KnowledgeGraphNode[] = [...allowedIds].map((id) => {
    const entity = byId.get(id)!;
    return {
      id: entity.id,
      name: entity.name,
      type: entity.type,
      scope: entity.scope,
      degree: degree.get(id) ?? 0,
    };
  });
  nodes.sort(compareNodes);

  const totalNodes = nodes.length;
  const totalEdges = keptEdges.length;
  let truncated = false;
  if (nodes.length > maxNodes) {
    truncated = true;
    nodes = nodes.slice(0, maxNodes);
  }
  const visibleIds = new Set(nodes.map((node) => node.id));
  const visibleEdges = truncated
    ? keptEdges.filter((edge) => visibleIds.has(edge.fromId) && visibleIds.has(edge.toId))
    : keptEdges;

  return {
    nodes,
    edges: visibleEdges,
    totalNodes,
    totalEdges,
    truncated,
    types: allTypes,
    rels: allRels,
  };
}
