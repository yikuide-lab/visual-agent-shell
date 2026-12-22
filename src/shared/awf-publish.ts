/**
 * 将本机工作流 YAML 发布到 AWF：创建 → 发布冻结 → 分享到社区广场。
 * 渲染端经 awfProxy 调用；主进程可注入同类 request。
 *
 * 平台 name 用「显示名--uid前8位」降低冲突；完整 metadata.uid 写入 YAML 作为隐藏身份。
 * 发布时写入 metadata.provenance.published_by（邮箱/显示名）。
 */

import { ensureWorkflowUid } from "./workflow-identity";
import { stampPublishProvenance } from "./workflow-provenance";

export type AwfProxyFn = (args: {
  path: string;
  method?: string;
  body?: unknown;
}) => Promise<{ ok: boolean; status?: number; json?: unknown; error?: string }>;

export interface PublishToCommunityInput {
  /** 人类可读名（文件名 / metadata.name）；平台唯一名会再拼 uid */
  name: string;
  title?: string;
  description?: string;
  yamlText: string;
  /** 可选：显式 uid；缺省从 yaml metadata.uid 读取或生成 */
  uid?: string;
  caption?: string;
  /** 发布冻结备注 */
  note?: string;
  /** 当前登录用户；写入 metadata.provenance.published_by */
  publisher?: { email?: string; displayName?: string };
}

export type PublishToCommunityResult =
  | {
      ok: true;
      workflowId: number;
      shareId?: number;
      name: string;
      uid: string;
      /** 若补写了 uid / 发布者元数据，调用方应落盘 */
      yamlText: string;
      uidAdded: boolean;
      provenanceAdded: boolean;
    }
  | { ok: false; error: string; needsLogin?: boolean };

function asRecord(json: unknown): Record<string, unknown> | null {
  return json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
}

function pickId(json: unknown): number | null {
  const o = asRecord(json);
  if (!o) return null;
  const id = o.id ?? o.workflow_id;
  const n = typeof id === "number" ? id : Number(id);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isAuthFailure(status?: number, error?: string): boolean {
  if (status === 401 || status === 403) return true;
  if (!error) return false;
  return /无效令牌|invalid\s*token|unauthorized|请先登录|未授权|鉴权/i.test(error);
}

/** 清洗显示名片段（不含 uid 后缀）。 */
export function cleanWorkflowNamePart(base: string): string {
  return base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "workflow";
}

/**
 * 平台唯一 name：`{cleanName}--{uid8}`，总长 ≤ 63。
 * uid 完整值仍在 YAML metadata.uid。
 */
export function platformWorkflowName(displayName: string, uid: string): string {
  const uidPart = uid.replace(/[^A-Za-z0-9._-]+/g, "").slice(0, 8) || "uid";
  const suffix = `--${uidPart}`;
  const clean = cleanWorkflowNamePart(displayName);
  return (clean.slice(0, Math.max(1, 63 - suffix.length)) + suffix).slice(0, 63);
}

function uniqueName(base: string, attempt: number): string {
  if (attempt <= 0) return base.slice(0, 63);
  const bump = `-${Date.now().toString(36).slice(-4)}${attempt > 1 ? attempt : ""}`;
  return (base.slice(0, Math.max(1, 63 - bump.length)) + bump).slice(0, 63);
}

/**
 * Create + Publish + Community share。
 * 名称冲突时最多重试 3 次（加后缀）。
 */
export async function publishWorkflowToCommunity(
  request: AwfProxyFn,
  input: PublishToCommunityInput,
): Promise<PublishToCommunityResult> {
  const rawYaml = input.yamlText.trim();
  if (!rawYaml) return { ok: false, error: "工作流 YAML 为空" };
  if (!/workflow-wise|workflow_id|\bsteps\s*:/.test(rawYaml)) {
    return { ok: false, error: "内容不像 workflow DSL，无法发布" };
  }

  const ensured = ensureWorkflowUid(rawYaml, input.uid?.trim() || undefined);
  const stamped = stampPublishProvenance(ensured.yaml, {
    email: input.publisher?.email,
    displayName: input.publisher?.displayName,
  });
  const yaml = stamped.yaml;
  const uid = ensured.uid;
  const baseName = platformWorkflowName(input.name, uid);
  const title = input.title?.trim() || cleanWorkflowNamePart(input.name);

  let createdId: number | null = null;
  let usedName = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    usedName = uniqueName(baseName, attempt);
    const created = await request({
      path: "/api/workflows",
      method: "POST",
      body: {
        name: usedName,
        title,
        description: input.description?.trim() || "",
        yaml_text: yaml,
        visibility: "public",
      },
    });
    if (created.ok) {
      createdId = pickId(created.json);
      break;
    }
    if (isAuthFailure(created.status, created.error)) {
      return { ok: false, error: created.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    const detail = created.error ?? "";
    const nameClash = /名称重复|duplicate|already exists|唯一|unique/i.test(detail);
    if (!nameClash || attempt === 3) {
      return { ok: false, error: detail || `创建工作流失败 HTTP ${created.status ?? "?"}` };
    }
  }
  if (!createdId) return { ok: false, error: "平台未返回工作流 id" };

  const published = await request({
    path: `/api/workflows/${createdId}/publish`,
    method: "POST",
    body: { note: input.note?.trim() || "published from VAS desktop" },
  });
  if (!published.ok) {
    if (isAuthFailure(published.status, published.error)) {
      return { ok: false, error: published.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    // 委员会硬门等：仍尝试分享草稿
    console.warn("[awf-publish] publish freeze skipped:", published.error ?? published.status);
  }

  const share = await request({
    path: "/api/community/shares",
    method: "POST",
    body: {
      workflow_id: createdId,
      title,
      caption: input.caption?.trim() || "",
    },
  });
  if (!share.ok) {
    if (isAuthFailure(share.status, share.error)) {
      return { ok: false, error: share.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    return {
      ok: false,
      error: `工作流已创建(#${createdId})，分享到社区失败：${share.error ?? share.status}`,
    };
  }
  const shareId = pickId(share.json) ?? undefined;
  return {
    ok: true,
    workflowId: createdId,
    shareId,
    name: usedName,
    uid,
    yamlText: yaml,
    uidAdded: ensured.added,
    provenanceAdded: stamped.stamped,
  };
}

export type HideShareResult =
  | { ok: true; shareId: number; hidden: boolean }
  | { ok: false; error: string; needsLogin?: boolean };

/** 隐藏/恢复社区发布；可选同步将原工作流从目录下架。不影响已 fork 副本。 */
export async function hideCommunityShare(
  request: AwfProxyFn,
  shareId: number,
  opts?: { hidden?: boolean; hideFromCatalog?: boolean },
): Promise<HideShareResult> {
  if (!Number.isFinite(shareId) || shareId <= 0) return { ok: false, error: "无效的分享 id" };
  const hidden = opts?.hidden !== false;
  const r = await request({
    path: `/api/community/shares/${shareId}/hide`,
    method: "POST",
    body: {
      hidden,
      hide_from_catalog: opts?.hideFromCatalog ?? hidden,
    },
  });
  if (!r.ok) {
    if (isAuthFailure(r.status, r.error)) {
      return { ok: false, error: r.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    return { ok: false, error: r.error ?? `隐藏失败 HTTP ${r.status ?? "?"}` };
  }
  const o = asRecord(r.json);
  return { ok: true, shareId, hidden: o?.hidden === true || hidden };
}

export type WithdrawShareResult =
  | { ok: true; shareId: number; forksUntouched: boolean }
  | { ok: false; error: string; needsLogin?: boolean; expired?: boolean };

/** 发布时间窗口内撤回社区发布（隐藏分享 + 原工作流退回草稿）；不影响已 fork。 */
export async function withdrawCommunityShare(
  request: AwfProxyFn,
  shareId: number,
): Promise<WithdrawShareResult> {
  if (!Number.isFinite(shareId) || shareId <= 0) return { ok: false, error: "无效的分享 id" };
  const r = await request({
    path: `/api/community/shares/${shareId}/withdraw`,
    method: "POST",
  });
  if (!r.ok) {
    const expired = /超过撤回|withdraw window|expired/i.test(r.error ?? "");
    // 撤回超时也常返回 403；优先识别业务过期，避免误判为鉴权失败
    if (expired) {
      return { ok: false, error: r.error ?? "已超过撤回时限", expired: true };
    }
    if (isAuthFailure(r.status, r.error)) {
      return { ok: false, error: r.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    return { ok: false, error: r.error ?? `撤回失败 HTTP ${r.status ?? "?"}`, expired: false };
  }
  const o = asRecord(r.json);
  return { ok: true, shareId, forksUntouched: o?.forks_untouched !== false };
}
