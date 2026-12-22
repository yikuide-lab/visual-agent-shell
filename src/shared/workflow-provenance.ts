/**
 * 工作流来源/发布者元数据：写入 metadata.provenance。
 * - imported_from：从社区/目录导入时标记原作者
 * - published_by：发布到社区时标记发布者
 */
import * as YAML from "yaml";

export type ProvenanceKind = "template" | "catalog" | "share";

export interface ProvenanceAuthor {
  email?: string;
  name?: string;
  /** 平台用户 id（若 API 仅返回 id） */
  userId?: number;
}

export interface ImportedFromProvenance {
  kind: ProvenanceKind;
  id: string;
  author_email?: string;
  author_name?: string;
  author_id?: number;
  imported_at: string;
}

export interface PublishedByProvenance {
  email?: string;
  display_name?: string;
  published_at: string;
}

export interface WorkflowProvenance {
  imported_from?: ImportedFromProvenance;
  published_by?: PublishedByProvenance;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function parseRoot(yaml: string): Record<string, unknown> | null {
  try {
    const doc = YAML.parse(yaml);
    return isRecord(doc) ? doc : null;
  } catch {
    return null;
  }
}

function stringifyRoot(root: Record<string, unknown>): string {
  return YAML.stringify(root);
}

function trimStr(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function positiveInt(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

/** 从 AWF 列表/详情 JSON 抽取作者（兼容 share / catalog / nested owner）。 */
export function authorFromAwfPayload(json: unknown): ProvenanceAuthor {
  if (!isRecord(json)) return {};
  const nested = isRecord(json.author)
    ? json.author
    : isRecord(json.user)
      ? json.user
      : isRecord(json.owner)
        ? json.owner
        : null;
  const email =
    trimStr(json.author_email) ??
    trimStr(json.owner_email) ??
    trimStr(json.email) ??
    trimStr(nested?.email);
  const name =
    trimStr(json.author_name) ??
    trimStr(json.owner_name) ??
    trimStr(json.display_name) ??
    trimStr(nested?.display_name) ??
    trimStr(nested?.name) ??
    (typeof json.author === "string" ? trimStr(json.author) : undefined);
  const userId =
    positiveInt(json.author_id) ??
    positiveInt(json.owner_id) ??
    positiveInt(nested?.id);
  return {
    ...(email ? { email } : {}),
    ...(name ? { name } : {}),
    ...(userId !== undefined ? { userId } : {}),
  };
}

export function readWorkflowProvenance(yaml: string): WorkflowProvenance | undefined {
  const doc = parseRoot(yaml);
  if (!doc || !isRecord(doc.metadata) || !isRecord(doc.metadata.provenance)) return undefined;
  return doc.metadata.provenance as WorkflowProvenance;
}

function mergeProvenance(
  existing: unknown,
  patch: Partial<WorkflowProvenance>,
): WorkflowProvenance {
  const base = isRecord(existing) ? { ...existing } : {};
  if (patch.imported_from) base.imported_from = patch.imported_from;
  if (patch.published_by) base.published_by = patch.published_by;
  return base as WorkflowProvenance;
}

export interface StampImportInput {
  kind: ProvenanceKind;
  id: string;
  author?: ProvenanceAuthor;
  /** 缺省用当前 UTC ISO */
  at?: string;
}

/** 写入 metadata.provenance.imported_from（覆盖同字段，保留 published_by）。 */
export function stampImportProvenance(
  yaml: string,
  input: StampImportInput,
): { yaml: string; stamped: boolean } {
  const root = parseRoot(yaml);
  if (!root) return { yaml, stamped: false };
  const id = String(input.id || "").trim();
  if (!id) return { yaml, stamped: false };

  const author = input.author ?? {};
  const imported_from: ImportedFromProvenance = {
    kind: input.kind,
    id,
    imported_at: input.at ?? new Date().toISOString(),
    ...(author.email ? { author_email: author.email } : {}),
    ...(author.name ? { author_name: author.name } : {}),
    ...(author.userId !== undefined ? { author_id: author.userId } : {}),
  };

  const meta = isRecord(root.metadata) ? { ...root.metadata } : {};
  meta.provenance = mergeProvenance(meta.provenance, { imported_from });
  root.metadata = meta;
  return { yaml: stringifyRoot(root), stamped: true };
}

export interface StampPublishInput {
  email?: string;
  displayName?: string;
  at?: string;
}

/** 写入 metadata.provenance.published_by（覆盖同字段，保留 imported_from）。 */
export function stampPublishProvenance(
  yaml: string,
  input: StampPublishInput,
): { yaml: string; stamped: boolean } {
  const email = trimStr(input.email);
  const displayName = trimStr(input.displayName);
  if (!email && !displayName) return { yaml, stamped: false };

  const root = parseRoot(yaml);
  if (!root) return { yaml, stamped: false };

  const published_by: PublishedByProvenance = {
    published_at: input.at ?? new Date().toISOString(),
    ...(email ? { email } : {}),
    ...(displayName ? { display_name: displayName } : {}),
  };

  const meta = isRecord(root.metadata) ? { ...root.metadata } : {};
  meta.provenance = mergeProvenance(meta.provenance, { published_by });
  root.metadata = meta;
  return { yaml: stringifyRoot(root), stamped: true };
}
