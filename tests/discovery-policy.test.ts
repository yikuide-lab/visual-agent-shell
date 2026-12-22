// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDiscoveryClientHeaders,
  defaultDiscoveryPolicy,
  evaluateDiscoveryAccess,
  isDiscoveryServing,
  peerIdFromHeaders,
  sanitizeDiscoveryPolicy,
  sanitizePeerId,
  VAS_PEER_ID_HEADER,
} from "../src/shared/discovery-policy";
import { readDiscoveryPolicy, writeDiscoveryPolicy } from "../src/main/vas-discovery";
import { gateDiscoveryRequest } from "../src/main/resource-discovery-server";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("sanitizeDiscoveryPolicy", () => {
  it("defaults fail-closed", () => {
    expect(sanitizeDiscoveryPolicy(undefined)).toEqual(defaultDiscoveryPolicy());
    expect(defaultDiscoveryPolicy()).toMatchObject({
      advertise: false,
      scope: "off",
      aclMode: "allowlist",
      allowlist: [],
      denylist: [],
    });
  });

  it("keeps valid fields and drops bad peers", () => {
    const p = sanitizeDiscoveryPolicy({
      advertise: true,
      scope: "loopback",
      aclMode: "denylist",
      allowlist: [{ id: "peer-a" }, { id: "!!bad" }, { id: "peer-a" }, { id: "peer-b", note: "x".repeat(200) }],
      denylist: [{ id: "evil.1" }],
    });
    expect(p.advertise).toBe(true);
    expect(p.scope).toBe("loopback");
    expect(p.aclMode).toBe("denylist");
    expect(p.allowlist.map((x) => x.id)).toEqual(["peer-a", "peer-b"]);
    expect(p.allowlist[1]?.note?.length).toBe(120);
    expect(p.denylist).toEqual([{ id: "evil.1" }]);
  });

  it("rejects illegal peer ids", () => {
    expect(sanitizePeerId("")).toBeUndefined();
    expect(sanitizePeerId("-bad")).toBeUndefined();
    expect(sanitizePeerId("ok_peer-1")).toBe("ok_peer-1");
  });
});

describe("evaluateDiscoveryAccess", () => {
  it("disables when advertise off or scope off", () => {
    expect(isDiscoveryServing({ ...defaultDiscoveryPolicy(), advertise: true, scope: "off" })).toBe(false);
    expect(
      evaluateDiscoveryAccess({ ...defaultDiscoveryPolicy(), advertise: false, scope: "loopback" }, "peer-a"),
    ).toEqual({ ok: false, code: "disabled" });
  });

  it("open mode allows without peer id", () => {
    const policy = sanitizeDiscoveryPolicy({ advertise: true, scope: "loopback", aclMode: "open" });
    expect(evaluateDiscoveryAccess(policy, null)).toEqual({ ok: true });
  });

  it("allowlist requires listed peer", () => {
    const policy = sanitizeDiscoveryPolicy({
      advertise: true,
      scope: "loopback",
      aclMode: "allowlist",
      allowlist: [{ id: "Friend" }],
    });
    expect(evaluateDiscoveryAccess(policy, undefined)).toEqual({ ok: false, code: "peer-required" });
    expect(evaluateDiscoveryAccess(policy, "other")).toEqual({ ok: false, code: "not-allowlisted" });
    expect(evaluateDiscoveryAccess(policy, "friend")).toEqual({ ok: true });
  });

  it("denylist blocks listed peers and requires identity", () => {
    const policy = sanitizeDiscoveryPolicy({
      advertise: true,
      scope: "lan",
      aclMode: "denylist",
      denylist: [{ id: "blocked" }],
    });
    expect(evaluateDiscoveryAccess(policy, null)).toEqual({ ok: false, code: "peer-required" });
    expect(evaluateDiscoveryAccess(policy, "blocked")).toEqual({ ok: false, code: "denylisted" });
    expect(evaluateDiscoveryAccess(policy, "ok-peer")).toEqual({ ok: true });
  });
});

describe("buildDiscoveryClientHeaders", () => {
  it("always sets accept; adds peer + bearer when valid", () => {
    expect(buildDiscoveryClientHeaders({})).toEqual({ accept: "application/json" });
    expect(
      buildDiscoveryClientHeaders({ localPeerId: "me-1", authToken: " tok " }),
    ).toEqual({
      accept: "application/json",
      [VAS_PEER_ID_HEADER]: "me-1",
      authorization: "Bearer tok",
    });
    expect(buildDiscoveryClientHeaders({ localPeerId: "!!bad" })[VAS_PEER_ID_HEADER]).toBeUndefined();
  });
});

describe("peerIdFromHeaders / gateDiscoveryRequest", () => {
  it("reads x-vas-peer-id", () => {
    expect(peerIdFromHeaders({ [VAS_PEER_ID_HEADER]: "peer-9" })).toBe("peer-9");
    expect(peerIdFromHeaders({ [VAS_PEER_ID_HEADER]: ["peer-9", "x"] })).toBe("peer-9");
  });

  it("gates 404 when policy disables discovery", () => {
    const gate = gateDiscoveryRequest(
      {
        node: () => ({ id: "n" }),
        resources: () => [],
        discoveryPolicy: () => defaultDiscoveryPolicy(),
      },
      "peer-a",
    );
    expect(gate).toMatchObject({ ok: false, httpStatus: 404 });
  });

  it("gates 403 when allowlist misses peer", () => {
    const gate = gateDiscoveryRequest(
      {
        node: () => ({ id: "n" }),
        resources: () => [],
        discoveryPolicy: () =>
          sanitizeDiscoveryPolicy({
            advertise: true,
            scope: "loopback",
            aclMode: "allowlist",
            allowlist: [{ id: "only-me" }],
          }),
      },
      "stranger",
    );
    expect(gate).toMatchObject({ ok: false, httpStatus: 403, code: "not-allowlisted" });
  });

  it("preserves legacy open behavior when policy hook absent", () => {
    expect(
      gateDiscoveryRequest({ node: () => ({ id: "n" }), resources: () => [] }, null),
    ).toEqual({ ok: true });
  });
});

describe("vas-discovery.json persistence", () => {
  it("round-trips with 0600-ish write", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-disc-"));
    tmpDirs.push(dir);
    const saved = writeDiscoveryPolicy(dir, {
      advertise: true,
      scope: "loopback",
      aclMode: "open",
      allowlist: [],
      denylist: [],
    });
    expect(saved.advertise).toBe(true);
    expect(readDiscoveryPolicy(dir)).toEqual(saved);
    expect(fs.existsSync(path.join(dir, "vas-discovery.json"))).toBe(true);
  });
});
