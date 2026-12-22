/**
 * 图谱编辑的纯逻辑：输入校验、实体删除的本地邻接更新。
 * 主进程（权威校验）与渲染端表单共用，避免两套规则漂移。
 */

import type {
  KnowledgeEdge,
  KnowledgeEntity,
  KnowledgeGraphEdgeInput,
  KnowledgeGraphEntityInput,
} from "./knowledge";

export const GRAPH_ENTITY_TYPES = [
  "concept",
  "module",
  "service",
  "person",
  "issue",
  "other",
] as const;

export const GRAPH_MAX_ID = 120;
export const GRAPH_MAX_NAME = 120;
export const GRAPH_MAX_TYPE = 40;
export const GRAPH_MAX_SUMMARY = 500;
export const GRAPH_MAX_REL = 40;

export type GraphEditErrorCode =
  | "entity-id-invalid"
  | "entity-name-required"
  | "entity-name-too-long"
  | "entity-type-too-long"
  | "entity-summary-too-long"
  | "edge-id-invalid"
  | "edge-endpoint-invalid"
  | "edge-endpoint-missing"
  | "edge-rel-invalid"
  | "edge-weight-invalid"
  | "entity-not-found"
  | "edge-not-found"
  | "backend-unsupported";

export type GraphEditValidation<T> =
  | { ok: true; value: T }
  | { ok: false; error: GraphEditErrorCode };

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
/** 关系名：安全字符串（字母开头，允许数字/下划线/点/冒号/连字符） */
const REL_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,39}$/;

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code !== 127) out += ch;
  }
  return out.trim();
}

export function validateGraphEntityInput(
  raw: unknown,
): GraphEditValidation<KnowledgeGraphEntityInput & { type: string }> {
  const rec = asRecord(raw);
  if (!rec) return { ok: false, error: "entity-name-required" };
  const idRaw = cleanText(rec.id);
  if (idRaw && !ID_RE.test(idRaw)) return { ok: false, error: "entity-id-invalid" };
  const name = cleanText(rec.name);
  if (!name) return { ok: false, error: "entity-name-required" };
  if (name.length > GRAPH_MAX_NAME) return { ok: false, error: "entity-name-too-long" };
  const type = cleanText(rec.type) || "other";
  if (type.length > GRAPH_MAX_TYPE) return { ok: false, error: "entity-type-too-long" };
  const hasSummary = typeof rec.summary === "string";
  const summary = cleanText(rec.summary).slice(0, GRAPH_MAX_SUMMARY + 1);
  if (summary.length > GRAPH_MAX_SUMMARY) {
    return { ok: false, error: "entity-summary-too-long" };
  }
  return {
    ok: true,
    value: {
      ...(idRaw ? { id: idRaw } : {}),
      name,
      type,
      ...(hasSummary ? { summary } : {}),
    },
  };
}

export function validateGraphEdgeInput(
  raw: unknown,
): GraphEditValidation<KnowledgeGraphEdgeInput> {
  const rec = asRecord(raw);
  if (!rec) return { ok: false, error: "edge-endpoint-invalid" };
  const idRaw = cleanText(rec.id);
  if (idRaw && !ID_RE.test(idRaw)) return { ok: false, error: "edge-id-invalid" };
  const fromId = cleanText(rec.fromId);
  const toId = cleanText(rec.toId);
  if (!fromId || !toId || fromId.length > GRAPH_MAX_ID || toId.length > GRAPH_MAX_ID) {
    return { ok: false, error: "edge-endpoint-invalid" };
  }
  const rel = cleanText(rec.rel);
  if (!rel || rel.length > GRAPH_MAX_REL || !REL_RE.test(rel)) {
    return { ok: false, error: "edge-rel-invalid" };
  }
  const weight = rec.weight;
  if (weight !== undefined && (typeof weight !== "number" || !Number.isFinite(weight))) {
    return { ok: false, error: "edge-weight-invalid" };
  }
  return {
    ok: true,
    value: {
      ...(idRaw ? { id: idRaw } : {}),
      fromId,
      toId,
      rel,
      ...(typeof weight === "number" ? { weight } : {}),
    },
  };
}

/** 删除实体时同步移除的关联边数（UI 提示 / 本地乐观更新）。 */
export function countIncidentEdges(
  edges: readonly Pick<KnowledgeEdge, "fromId" | "toId">[],
  entityId: string,
): number {
  return edges.filter((edge) => edge.fromId === entityId || edge.toId === entityId).length;
}

/** 本地移除实体与关联边（与 JsonAdjacencyBackend.deleteEntity 语义一致）。 */
export function removeEntityLocally(
  entities: readonly KnowledgeEntity[],
  edges: readonly KnowledgeEdge[],
  entityId: string,
): { entities: KnowledgeEntity[]; edges: KnowledgeEdge[]; removedEdges: number } {
  const kept = edges.filter(
    (edge) => edge.fromId !== entityId && edge.toId !== entityId,
  );
  return {
    entities: entities.filter((entity) => entity.id !== entityId),
    edges: [...kept],
    removedEdges: edges.length - kept.length,
  };
}

export function newGraphEntityId(now = Date.now()): string {
  return `entity_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function newGraphEdgeId(now = Date.now()): string {
  return `edge_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
