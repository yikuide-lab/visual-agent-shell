/**
 * AWF 社区动态 / ASP 社区 JID 辅助（纯函数，渲染端与测试共用）。
 */

export interface CommunityFeedItem {
  id: string;
  title: string;
  /** 作者数字 userId（用于统一权限判断） */
  authorId?: number;
  /** 展示用作者名 */
  author?: string;
  /** 用于派生 ASP JID 的稳定身份（email / handle） */
  identity?: string;
}

/** 将平台用户身份映射为 ASP 社区 JID。 */
export function awfCommunityJid(identity: string): string {
  const raw = identity.trim().toLowerCase();
  const localPart = (raw.includes("@") ? raw.split("@")[0]! : raw)
    .replace(/[^a-z0-9._+-]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 64);
  return `${localPart || "anon"}@awf.community/vas`;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function idOf(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.id === "string" || typeof raw.id === "number") return String(raw.id);
  if (typeof raw.share_id === "string" || typeof raw.share_id === "number") return String(raw.share_id);
  return undefined;
}

function titleOf(raw: Record<string, unknown>): string {
  return (
    str(raw.title) ??
    str(raw.name) ??
    str(raw.workflow_title) ??
    str(raw.caption) ??
    str(raw.description)?.slice(0, 80) ??
    ""
  );
}

function authorOf(raw: Record<string, unknown>): { authorId?: number; author?: string; identity?: string } {
  const nested = asRecord(raw.author) ?? asRecord(raw.user) ?? asRecord(raw.owner);
  let authorId: number | undefined;
  for (const cand of [raw.author_id, raw.user_id, raw.owner_id, nested?.id]) {
    if (typeof cand === "number" && Number.isFinite(cand) && cand > 0) {
      authorId = Math.floor(cand);
      break;
    }
  }
  const identity =
    str(raw.author_email) ??
    str(raw.email) ??
    str(nested?.email) ??
    str(raw.username) ??
    str(nested?.username) ??
    str(raw.handle) ??
    str(nested?.handle);
  const author =
    str(raw.author_name) ??
    str(raw.display_name) ??
    str(nested?.display_name) ??
    str(nested?.name) ??
    str(raw.author) ??
    identity;
  return {
    ...(authorId !== undefined ? { authorId } : {}),
    ...(author ? { author } : {}),
    ...(identity ? { identity } : {}),
  };
}

/** 从 awfProxy `/api/community/feed` JSON 抽出条目。 */
export function parseCommunityFeed(json: unknown): CommunityFeedItem[] {
  let list: unknown[] = [];
  if (Array.isArray(json)) list = json;
  else {
    const obj = asRecord(json);
    if (obj) {
      for (const key of ["items", "data", "shares", "results", "feed"]) {
        const v = obj[key];
        if (Array.isArray(v)) {
          list = v;
          break;
        }
      }
    }
  }
  const out: CommunityFeedItem[] = [];
  for (const row of list) {
    const raw = asRecord(row);
    if (!raw) continue;
    const id = idOf(raw);
    if (!id) continue;
    const title = titleOf(raw) || `share #${id}`;
    const { authorId, author, identity } = authorOf(raw);
    out.push({
      id,
      title,
      ...(authorId !== undefined ? { authorId } : {}),
      ...(author ? { author } : {}),
      ...(identity ? { identity } : {}),
    });
  }
  return out;
}
