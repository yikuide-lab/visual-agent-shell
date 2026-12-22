/**
 * VAS → AWF 研读知识包：创建草稿 → 发布；浏览 / 购买 / 安装 URL。
 * 经 awfProxy；风格对齐 awf-publish.ts。
 */

import type { AwfProxyFn } from "./awf-publish";
import {
  KNOWLEDGE_PACK_FORMAT,
  type KnowledgePackV1,
  type KnowledgePackVisibility,
  validateKnowledgePackV1,
} from "./knowledge-pack";

export type PublishKnowledgePackInput = {
  pack: KnowledgePackV1;
  visibility?: KnowledgePackVisibility;
  priceCredits?: number;
  teamId?: number;
  license?: string;
  redistributableSources?: boolean;
  /** 创建后立即 publish */
  publish?: boolean;
};

export type PublishKnowledgePackResult =
  | {
      ok: true;
      packId: number;
      status: string;
      visibility: string;
      priceCredits: number;
      etag?: string;
      shareToken?: string;
      downloadPath: string;
    }
  | { ok: false; error: string; needsLogin?: boolean };

export type KnowledgePackListItem = {
  id: number;
  title: string;
  summary?: string;
  visibility: string;
  status: string;
  priceCredits: number;
  teamId?: number;
  entitled?: boolean;
  etag?: string;
  installCount?: number;
  tags?: string[];
  license?: string;
};

export type InstallKnowledgePackResult =
  | {
      ok: true;
      packId: number;
      downloadUrl: string;
      teamId: string;
      purchased: boolean;
    }
  | { ok: false; error: string; needsLogin?: boolean; needsPurchase?: boolean; priceCredits?: number };

function asRecord(json: unknown): Record<string, unknown> | null {
  return json && typeof json === "object" && !Array.isArray(json)
    ? (json as Record<string, unknown>)
    : null;
}

function pickId(json: unknown): number | null {
  const o = asRecord(json);
  if (!o) return null;
  const id = o.id;
  const n = typeof id === "number" ? id : Number(id);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function isAuthFailure(status?: number, error?: string): boolean {
  if (status === 401 || status === 403) return true;
  if (!error) return false;
  return /无效令牌|invalid\s*token|unauthorized|请先登录|未授权|鉴权/i.test(error);
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function parseKnowledgePackList(json: unknown): KnowledgePackListItem[] {
  const o = asRecord(json);
  const items = o && Array.isArray(o.items) ? o.items : Array.isArray(json) ? json : [];
  const out: KnowledgePackListItem[] = [];
  for (const raw of items) {
    const r = asRecord(raw);
    if (!r) continue;
    const id = pickId(r);
    if (!id) continue;
    out.push({
      id,
      title: typeof r.title === "string" ? r.title : `Pack #${id}`,
      ...(typeof r.summary === "string" ? { summary: r.summary } : {}),
      visibility: typeof r.visibility === "string" ? r.visibility : "private",
      status: typeof r.status === "string" ? r.status : "draft",
      priceCredits: num(r.price_credits),
      ...(typeof r.team_id === "number" ? { teamId: r.team_id } : {}),
      entitled: r.entitled === true,
      ...(typeof r.etag === "string" ? { etag: r.etag } : {}),
      ...(typeof r.install_count === "number" ? { installCount: r.install_count } : {}),
      ...(Array.isArray(r.tags) ? { tags: r.tags.filter((t): t is string => typeof t === "string") } : {}),
      ...(typeof r.license === "string" ? { license: r.license } : {}),
    });
  }
  return out;
}

/** 创建（可选发布）知识包。 */
export async function publishKnowledgePackToAwf(
  request: AwfProxyFn,
  input: PublishKnowledgePackInput,
): Promise<PublishKnowledgePackResult> {
  const checked = validateKnowledgePackV1(input.pack);
  if (!checked.ok) return { ok: false, error: checked.error };
  const pack = checked.pack;
  const visibility = input.visibility ?? "private";
  const price =
    typeof input.priceCredits === "number"
      ? Math.max(0, input.priceCredits)
      : pack.manifest.price_credits ?? 0;

  const created = await request({
    path: "/api/knowledge-packs",
    method: "POST",
    body: {
      title: pack.manifest.title,
      summary: pack.manifest.summary ?? "",
      license: input.license ?? pack.manifest.license ?? "all-rights-reserved",
      tags: pack.manifest.tags ?? [],
      visibility,
      price_credits: price,
      redistributable_sources:
        input.redistributableSources ?? pack.manifest.redistributable_sources === true,
      ...(typeof input.teamId === "number" && input.teamId > 0 ? { team_id: input.teamId } : {}),
      pack: {
        ...pack,
        format: KNOWLEDGE_PACK_FORMAT,
      },
    },
  });
  if (!created.ok) {
    if (isAuthFailure(created.status, created.error)) {
      return { ok: false, error: created.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    return { ok: false, error: created.error ?? `创建知识包失败 HTTP ${created.status ?? "?"}` };
  }
  const packId = pickId(created.json);
  if (!packId) return { ok: false, error: "平台未返回知识包 id" };

  let meta = asRecord(created.json) ?? {};
  if (input.publish !== false) {
    const published = await request({
      path: `/api/knowledge-packs/${packId}/publish`,
      method: "POST",
    });
    if (!published.ok) {
      if (isAuthFailure(published.status, published.error)) {
        return { ok: false, error: published.error ?? "请先登录 AWF 平台账号", needsLogin: true };
      }
      return {
        ok: false,
        error: `知识包已创建(#${packId})，发布失败：${published.error ?? published.status}`,
      };
    }
    meta = asRecord(published.json) ?? meta;
  }

  return {
    ok: true,
    packId,
    status: typeof meta.status === "string" ? meta.status : "draft",
    visibility: typeof meta.visibility === "string" ? meta.visibility : visibility,
    priceCredits: num(meta.price_credits, price),
    ...(typeof meta.etag === "string" ? { etag: meta.etag } : {}),
    ...(typeof meta.share_token === "string" ? { shareToken: meta.share_token } : {}),
    downloadPath: `/api/knowledge-packs/${packId}/download`,
  };
}

/** 浏览公开/可见知识包。 */
export async function listKnowledgePacks(
  request: AwfProxyFn,
  opts?: { q?: string; mine?: boolean; teamId?: number; visibility?: string },
): Promise<{ ok: true; items: KnowledgePackListItem[] } | { ok: false; error: string; needsLogin?: boolean }> {
  const qs = new URLSearchParams();
  if (opts?.q?.trim()) qs.set("q", opts.q.trim());
  if (opts?.mine) qs.set("mine", "1");
  if (opts?.teamId && opts.teamId > 0) qs.set("team_id", String(opts.teamId));
  if (opts?.visibility) qs.set("visibility", opts.visibility);
  const path = `/api/knowledge-packs${qs.toString() ? `?${qs}` : ""}`;
  const r = await request({ path, method: "GET" });
  if (!r.ok) {
    if (isAuthFailure(r.status, r.error)) {
      return { ok: false, error: r.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    return { ok: false, error: r.error ?? `浏览失败 HTTP ${r.status ?? "?"}` };
  }
  return { ok: true, items: parseKnowledgePackList(r.json) };
}

/** 个人购买（0 价直接 entitlement）。 */
export async function purchaseKnowledgePack(
  request: AwfProxyFn,
  packId: number,
  idempotencyKey?: string,
): Promise<{ ok: true } | { ok: false; error: string; needsLogin?: boolean; needsCredits?: boolean }> {
  if (!Number.isFinite(packId) || packId <= 0) return { ok: false, error: "无效的知识包 id" };
  const r = await request({
    path: `/api/knowledge-packs/${packId}/purchase`,
    method: "POST",
    body: {
      ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    },
  });
  if (!r.ok) {
    if (isAuthFailure(r.status, r.error)) {
      return { ok: false, error: r.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    if (r.status === 402) {
      return { ok: false, error: r.error ?? "积分不足", needsCredits: true };
    }
    return { ok: false, error: r.error ?? `购买失败 HTTP ${r.status ?? "?"}` };
  }
  return { ok: true };
}

/** Owner 为团队全员购入。 */
export async function teamPurchaseKnowledgePack(
  request: AwfProxyFn,
  packId: number,
): Promise<{ ok: true; membersEntitled?: number; creditsCharged?: number } | { ok: false; error: string; needsLogin?: boolean }> {
  if (!Number.isFinite(packId) || packId <= 0) return { ok: false, error: "无效的知识包 id" };
  const r = await request({
    path: `/api/knowledge-packs/${packId}/team-purchase`,
    method: "POST",
  });
  if (!r.ok) {
    if (isAuthFailure(r.status, r.error)) {
      return { ok: false, error: r.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    return { ok: false, error: r.error ?? `团队购入失败 HTTP ${r.status ?? "?"}` };
  }
  const o = asRecord(r.json);
  return {
    ok: true,
    ...(o && typeof o.members_entitled === "number" ? { membersEntitled: o.members_entitled } : {}),
    ...(o && typeof o.credits_charged === "number" ? { creditsCharged: o.credits_charged } : {}),
  };
}

/** 拼下载 URL（供 settings.knowledge.teamPack.url）。 */
export function knowledgePackDownloadUrl(baseUrl: string, packId: number, shareToken?: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const path = `/api/knowledge-packs/${packId}/download`;
  if (shareToken?.trim()) {
    return `${base}${path}?token=${encodeURIComponent(shareToken.trim())}`;
  }
  return `${base}${path}`;
}

/**
 * 购买（若需要）并返回应写入 teamPack 的 url / teamId。
 * 调用方负责 updateSettings + knowledgeTeamRefresh。
 */
export async function prepareKnowledgePackInstall(
  request: AwfProxyFn,
  args: {
    packId: number;
    baseUrl: string;
    priceCredits?: number;
    entitled?: boolean;
    shareToken?: string;
    teamId?: string | number;
    skipPurchase?: boolean;
  },
): Promise<InstallKnowledgePackResult> {
  const packId = args.packId;
  if (!Number.isFinite(packId) || packId <= 0) return { ok: false, error: "无效的知识包 id" };
  const price = args.priceCredits ?? 0;
  let purchased = false;
  if (!args.skipPurchase && !args.entitled && !args.shareToken) {
    if (price > 0 || price === 0) {
      const buy = await purchaseKnowledgePack(
        request,
        packId,
        `vas-install-${packId}-${Date.now().toString(36)}`,
      );
      if (!buy.ok) {
        return {
          ok: false,
          error: buy.error,
          needsLogin: buy.needsLogin,
          needsPurchase: buy.needsCredits || price > 0,
          priceCredits: price,
        };
      }
      purchased = price > 0;
    }
  }
  const teamId =
    typeof args.teamId === "number"
      ? `awf-${args.teamId}`
      : typeof args.teamId === "string" && args.teamId.trim()
        ? args.teamId.trim().slice(0, 64)
        : `pack-${packId}`;
  return {
    ok: true,
    packId,
    downloadUrl: knowledgePackDownloadUrl(args.baseUrl, packId, args.shareToken),
    teamId,
    purchased,
  };
}
