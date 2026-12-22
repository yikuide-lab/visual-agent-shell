import { describe, expect, it } from "vitest";
import {
  applyDiscoveryAclProposal,
  peerIdFromCollabJid,
  proposeDiscoveryAclPeers,
} from "../src/shared/discovery-acl-suggest";
import {
  discoveryAdvertiseLabels,
  shouldAdvertiseDiscoveryViaAwf,
} from "../src/shared/discovery-awf-labels";
import { defaultDiscoveryPolicy, sanitizeDiscoveryPolicy } from "../src/shared/discovery-policy";
import { collectDiscoveryPeerHints } from "../src/main/discovery-acl-hints";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("peerIdFromCollabJid", () => {
  it("keeps bare peer ids", () => {
    expect(peerIdFromCollabJid("peer-abc")).toBe("peer-abc");
  });

  it("uses localpart when jid has @", () => {
    expect(peerIdFromCollabJid("alice@example.com")).toBe("alice");
  });

  it("scrubs illegal characters", () => {
    expect(peerIdFromCollabJid("bob+dev@x")).toBe("bob-dev-x");
  });
});

describe("proposeDiscoveryAclPeers", () => {
  it("filters existing and invalid, keeps notes", () => {
    const proposal = proposeDiscoveryAclPeers({
      hints: [
        { id: "peer-a", source: "remote-cache", note: "cache:http://x" },
        { id: "peer-a", source: "collab-roster" },
        { id: "peer-b", source: "remote-cache" },
        { id: "bad id!", source: "wizard" },
        { id: "already", source: "remote-cache" },
      ],
      existing: [{ id: "already" }],
    });
    expect(proposal.peers.map((p) => p.id)).toEqual(["peer-a", "peer-b"]);
    expect(proposal.peers[0]?.note).toBe("cache:http://x");
    expect(proposal.skipped).toBe(3);
    expect(proposal.suggestionMode).toBe(true);
    expect(proposal.layer).toBe("L0");
  });

  it("fillEmpty merges without dropping existing", () => {
    const merged = applyDiscoveryAclProposal(
      [{ id: "keep" }],
      [{ id: "keep" }, { id: "new", note: "n" }],
      "fillEmpty",
    );
    expect(merged).toEqual([{ id: "keep" }, { id: "new", note: "n" }]);
  });

  it("overwrite replaces list", () => {
    expect(
      applyDiscoveryAclProposal([{ id: "old" }], [{ id: "new" }], "overwrite"),
    ).toEqual([{ id: "new" }]);
  });
});

describe("discoveryAdvertiseLabels", () => {
  it("empty unless advertise + scope awf", () => {
    expect(shouldAdvertiseDiscoveryViaAwf(defaultDiscoveryPolicy())).toBe(false);
    expect(discoveryAdvertiseLabels(defaultDiscoveryPolicy(), "peer-1")).toEqual({});
    const lan = sanitizeDiscoveryPolicy({ advertise: true, scope: "lan", aclMode: "open" });
    expect(discoveryAdvertiseLabels(lan, "peer-1")).toEqual({});
  });

  it("emits labels for awf scope", () => {
    const policy = sanitizeDiscoveryPolicy({
      advertise: true,
      scope: "awf",
      aclMode: "allowlist",
      allowlist: [{ id: "friend" }],
    });
    expect(shouldAdvertiseDiscoveryViaAwf(policy)).toBe(true);
    expect(discoveryAdvertiseLabels(policy, "device-xyz")).toEqual({
      "vas-discovery": "1",
      "vas-peer-id": "device-xyz",
      "vas-discovery-scope": "awf",
    });
  });
});

describe("collectDiscoveryPeerHints", () => {
  it("reads remote cache and collab roster", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-disc-hints-"));
    fs.writeFileSync(
      path.join(dir, "resources-remote.json"),
      JSON.stringify({
        version: 1,
        peers: [{ nodeId: "cache-peer", endpoint: "https://peer.example", fetchedAt: 1, expiresAt: 9e12, signatureStatus: "ok", resources: [] }],
      }),
      "utf8",
    );
    const loopDir = path.join(dir, "workflow", "collab", "loop1");
    fs.mkdirSync(loopDir, { recursive: true });
    fs.writeFileSync(
      path.join(loopDir, "roster.json"),
      JSON.stringify({
        loopId: "loop1",
        updatedAt: "t",
        members: [
          { jid: "carol@host", slot: "s1", lifecycle: "active" },
          { jid: "gone@host", slot: "s2", lifecycle: "left" },
        ],
      }),
      "utf8",
    );
    const hints = collectDiscoveryPeerHints(dir);
    expect(hints.some((h) => h.id === "cache-peer" && h.source === "remote-cache")).toBe(true);
    expect(hints.some((h) => h.id === "carol" && h.source === "collab-roster")).toBe(true);
    expect(hints.some((h) => h.id === "gone")).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
