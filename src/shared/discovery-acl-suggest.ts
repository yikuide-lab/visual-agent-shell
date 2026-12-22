/**
 * Discovery ACL 建议态：从近期发现缓存 / 协作 roster 提出 peer 名单，
 * 不自动写盘——须用户确认后合并进 DiscoveryPolicy。
 */
import {
  sanitizePeerId,
  type DiscoveryPeerRef,
} from "./discovery-policy";

export type DiscoveryPeerHintSource = "remote-cache" | "collab-roster" | "wizard";

export interface DiscoveryPeerHint {
  id: string;
  note?: string;
  source: DiscoveryPeerHintSource;
}

export interface DiscoveryAclProposal {
  peers: DiscoveryPeerRef[];
  /** 固定建议态 */
  suggestionMode: true;
  layer: "L0";
  /** 因已在名单 / 非法 / 去重而跳过的条数 */
  skipped: number;
  notice?: string;
}

const MAX_PROPOSAL = 64;

/**
 * 协作 jid → 可用 peer id。
 * 完整 jid 常含 `@`，不符合 Discovery peer 规则时改用 localpart，
 * 再不行则把非法字符替换为 `-`。
 */
export function peerIdFromCollabJid(raw: string): string | undefined {
  const jid = raw.trim();
  if (!jid) return undefined;
  const direct = sanitizePeerId(jid);
  if (direct) return direct;
  const at = jid.indexOf("@");
  const local = (at >= 0 ? jid.slice(0, at) : jid).trim();
  const fromLocal = sanitizePeerId(local);
  if (fromLocal) return fromLocal;
  const scrubbed = jid
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return sanitizePeerId(scrubbed);
}

function existingKeySet(existing: readonly DiscoveryPeerRef[]): Set<string> {
  return new Set(existing.map((p) => p.id.toLowerCase()));
}

/**
 * L0：合并 hint → 提案（去重、过滤已在名单、sanitize）。
 */
export function proposeDiscoveryAclPeers(input: {
  hints: readonly DiscoveryPeerHint[];
  existing: readonly DiscoveryPeerRef[];
  max?: number;
}): DiscoveryAclProposal {
  const max = Math.min(MAX_PROPOSAL, Math.max(1, input.max ?? MAX_PROPOSAL));
  const seen = existingKeySet(input.existing);
  const peers: DiscoveryPeerRef[] = [];
  let skipped = 0;

  for (const hint of input.hints) {
    if (peers.length >= max) {
      skipped += 1;
      continue;
    }
    const id = sanitizePeerId(hint.id);
    if (!id) {
      skipped += 1;
      continue;
    }
    const key = id.toLowerCase();
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    const note = hint.note?.trim().slice(0, 120);
    peers.push(note ? { id, note } : { id });
  }

  return {
    peers,
    suggestionMode: true,
    layer: "L0",
    skipped,
    notice:
      peers.length === 0
        ? "没有可建议的新 peer（缓存与协作名册为空，或均已在名单中）"
        : undefined,
  };
}

/** 将提案合并进现有名单：fillEmpty 仅追加；overwrite 用提案替换。 */
export function applyDiscoveryAclProposal(
  existing: readonly DiscoveryPeerRef[],
  proposal: readonly DiscoveryPeerRef[],
  mode: "fillEmpty" | "overwrite" = "fillEmpty",
): DiscoveryPeerRef[] {
  if (mode === "overwrite") {
    const out: DiscoveryPeerRef[] = [];
    const seen = new Set<string>();
    for (const p of proposal) {
      const id = sanitizePeerId(p.id);
      if (!id) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p.note ? { id, note: p.note.slice(0, 120) } : { id });
    }
    return out;
  }
  const out = [...existing];
  const seen = existingKeySet(out);
  for (const p of proposal) {
    const id = sanitizePeerId(p.id);
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p.note ? { id, note: p.note.slice(0, 120) } : { id });
  }
  return out;
}
