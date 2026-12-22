/**
 * 工作流稳定编号：metadata.uid 可查看不可改；改显示名 / 文件名不换身份。
 * metadata.domain：工作流级领域（单领域 id / mixed / 缺省）。
 */
import * as YAML from "yaml";
import { isValidDomainId } from "./domain-catalog";

const UID_RE = /^[0-9a-fA-Z._-]{8,80}$/;

/** 混合领域：节点可选全部目录角色。 */
export const WORKFLOW_DOMAIN_MIXED = "mixed";

export type WorkflowDomainAttr = string; // domain id | "mixed"

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function newWorkflowUid(): string {
  return crypto.randomUUID();
}

function parseRoot(yaml: string): Record<string, unknown> | null {
  try {
    const doc = YAML.parse(yaml);
    return isRecord(doc) ? doc : null;
  } catch {
    return null;
  }
}

export function readWorkflowUid(yaml: string): string | undefined {
  const doc = parseRoot(yaml);
  if (!doc || !isRecord(doc.metadata)) return undefined;
  const uid = doc.metadata.uid;
  return typeof uid === "string" && UID_RE.test(uid.trim()) ? uid.trim() : undefined;
}

function stringifyRoot(root: Record<string, unknown>): string {
  return YAML.stringify(root);
}

/** 若缺少合法 uid 则写入 metadata.uid；已有则原样返回。 */
export function ensureWorkflowUid(yaml: string, uid = newWorkflowUid()): { yaml: string; uid: string; added: boolean } {
  const existing = readWorkflowUid(yaml);
  if (existing) return { yaml, uid: existing, added: false };
  const root = parseRoot(yaml);
  if (!root) return { yaml, uid, added: false };
  const meta = isRecord(root.metadata) ? { ...root.metadata } : {};
  meta.uid = uid;
  root.metadata = meta;
  return { yaml: stringifyRoot(root), uid, added: true };
}

/** 复制工作流：新 name + 新 uid，正文其余尽量保留。 */
export function cloneWorkflowYaml(yaml: string, nextName: string): string {
  const name = nextName.trim();
  const root = parseRoot(yaml);
  if (!root) return yaml;
  const meta = isRecord(root.metadata) ? { ...root.metadata } : {};
  meta.name = name;
  meta.uid = newWorkflowUid();
  root.metadata = meta;
  return stringifyRoot(root);
}

/**
 * 重命名工作流：只改 metadata.name，保留 uid（身份不变）。
 * 文件侧 rename 由主进程完成；此函数只改 YAML 正文。
 */
export function renameWorkflowYaml(yaml: string, nextName: string): string {
  const name = nextName.trim();
  const root = parseRoot(yaml);
  if (!root) return yaml;
  const meta = isRecord(root.metadata) ? { ...root.metadata } : {};
  if (meta.name === name) return yaml;
  meta.name = name;
  root.metadata = meta;
  return stringifyRoot(root);
}

/** 是否合法的工作流级 domain 属性（领域 id 或 mixed）。 */
export function isValidWorkflowDomainAttr(v: string): boolean {
  const s = v.trim().toLowerCase();
  return s === WORKFLOW_DOMAIN_MIXED || isValidDomainId(s);
}

/**
 * 读取 metadata.domain。
 * 返回 domain id、`mixed`，或 undefined（未设置 / 非法）。
 */
export function readWorkflowDomain(yaml: string): WorkflowDomainAttr | undefined {
  const doc = parseRoot(yaml);
  if (!doc || !isRecord(doc.metadata)) return undefined;
  const raw = doc.metadata.domain;
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().toLowerCase();
  if (!isValidWorkflowDomainAttr(s)) return undefined;
  return s;
}

/**
 * 写入 / 清除 metadata.domain。
 * `undefined` / `""` → 删除字段；`mixed` 或合法领域 id → 写入。
 */
export function setWorkflowDomain(
  yaml: string,
  domain: WorkflowDomainAttr | undefined | null,
): string {
  const root = parseRoot(yaml);
  if (!root) return yaml;
  const meta = isRecord(root.metadata) ? { ...root.metadata } : {};
  const next =
    domain == null || !String(domain).trim()
      ? undefined
      : String(domain).trim().toLowerCase();
  if (next !== undefined && !isValidWorkflowDomainAttr(next)) return yaml;
  const prev =
    typeof meta.domain === "string" ? meta.domain.trim().toLowerCase() : undefined;
  if (prev === next) return yaml;
  if (next === undefined) delete meta.domain;
  else meta.domain = next;
  root.metadata = meta;
  return stringifyRoot(root);
}

/**
 * 读取 metadata.enabled。
 * 缺省 / 非布尔 → true（存量工作流默认可运行）。
 */
export function readWorkflowEnabled(yaml: string): boolean {
  const doc = parseRoot(yaml);
  if (!doc || !isRecord(doc.metadata)) return true;
  return doc.metadata.enabled !== false;
}

/**
 * 写入 metadata.enabled。
 * `true` 时删除字段（与缺省同义，避免污染存量 YAML）；`false` 时显式写入。
 */
export function setWorkflowEnabled(yaml: string, enabled: boolean): string {
  const root = parseRoot(yaml);
  if (!root) return yaml;
  const meta = isRecord(root.metadata) ? { ...root.metadata } : {};
  const prev = meta.enabled !== false;
  if (prev === enabled && (enabled ? meta.enabled === undefined : meta.enabled === false)) {
    return yaml;
  }
  if (enabled) delete meta.enabled;
  else meta.enabled = false;
  root.metadata = meta;
  return stringifyRoot(root);
}
