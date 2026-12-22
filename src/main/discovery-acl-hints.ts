/**
 * 主进程：从远端发现缓存 + 协作 roster 收集 ACL peer 候选。
 */
import fs from "node:fs";
import path from "node:path";
import {
  peerIdFromCollabJid,
  type DiscoveryPeerHint,
} from "../shared/discovery-acl-suggest";
import { sanitizePeerId } from "../shared/discovery-policy";
import { RESOURCE_REMOTE_CACHE_FILE } from "./resource-discovery";

const LOOP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function collabRoot(userData: string): string {
  return path.join(userData, "workflow", "collab");
}

function readRemoteCacheHints(userData: string): DiscoveryPeerHint[] {
  const file = path.join(userData, RESOURCE_REMOTE_CACHE_FILE);
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
      peers?: Array<{ nodeId?: unknown; endpoint?: unknown }>;
    };
    if (!Array.isArray(raw.peers)) return [];
    const out: DiscoveryPeerHint[] = [];
    for (const p of raw.peers) {
      const id = sanitizePeerId(p.nodeId);
      if (!id) continue;
      const endpoint = typeof p.endpoint === "string" ? p.endpoint.trim().slice(0, 120) : "";
      out.push({
        id,
        source: "remote-cache",
        ...(endpoint ? { note: `cache:${endpoint}` } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function readCollabRosterHints(userData: string): DiscoveryPeerHint[] {
  const root = collabRoot(userData);
  if (!fs.existsSync(root)) return [];
  const out: DiscoveryPeerHint[] = [];
  let dirs: string[];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return [];
  }
  for (const name of dirs) {
    if (!LOOP_ID_RE.test(name)) continue;
    const rosterPath = path.join(root, name, "roster.json");
    try {
      const roster = JSON.parse(fs.readFileSync(rosterPath, "utf8")) as {
        members?: Array<{ jid?: unknown; slot?: unknown; lifecycle?: unknown }>;
      };
      if (!Array.isArray(roster.members)) continue;
      for (const m of roster.members) {
        if (m.lifecycle === "vacant" || m.lifecycle === "left") continue;
        const jid = typeof m.jid === "string" ? m.jid.trim() : "";
        if (!jid) continue;
        const id = peerIdFromCollabJid(jid);
        if (!id) continue;
        const slot = typeof m.slot === "string" ? m.slot.trim().slice(0, 40) : "";
        out.push({
          id,
          source: "collab-roster",
          note: slot ? `collab:${name}/${slot}` : `collab:${name}`,
        });
      }
    } catch {
      /* skip broken roster */
    }
  }
  return out;
}

/** 合并远程缓存与协作名册候选（调用方再经 proposeDiscoveryAclPeers 过滤）。 */
export function collectDiscoveryPeerHints(userData: string): DiscoveryPeerHint[] {
  return [...readRemoteCacheHints(userData), ...readCollabRosterHints(userData)];
}
