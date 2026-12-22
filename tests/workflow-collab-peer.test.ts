import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bindCollabPeer, ensureCollabLoop } from "../resources/workflow-collab-peer.mjs";

describe("workflow-collab-peer FS client", () => {
  it("ensureLoop + bind closed jid", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-collab-peer-"));
    const ensured = ensureCollabLoop(root, { loopId: "loop-peer", workflowName: "demo" });
    expect(ensured.ok).toBe(true);
    const bound = bindCollabPeer(root, {
      loopId: "loop-peer",
      slot: "coder",
      role: "coder",
      jid: "alice@desk.local/bot",
      open: false,
    });
    expect(bound.ok).toBe(true);
    expect(bound.jid).toBe("alice@desk.local/bot");
    const roster = JSON.parse(
      fs.readFileSync(path.join(root, "loop-peer", "roster.json"), "utf8"),
    ) as { members: Array<{ slot: string; jid?: string; lifecycle: string }> };
    expect(roster.members.some((m) => m.slot === "coder" && m.lifecycle === "active")).toBe(true);
  });

  it("open slot synthesizes local jid when vacant", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-collab-peer-"));
    const bound = bindCollabPeer(root, {
      loopId: "loop-open",
      slot: "s1",
      role: "peer",
      open: true,
    });
    expect(bound.ok).toBe(true);
    expect(bound.jid).toBe("peer@desktop.local/s1");
  });
});
