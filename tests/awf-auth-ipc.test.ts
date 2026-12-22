// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerAwfAuthIpc } from "../src/main/awf-auth-ipc";
import { readAwfAuthMeta, writeAwfAuthMeta } from "../src/main/awf";
import { IPC, type AwfAuthResult } from "../src/shared/ipc";
import type { AwfSettings } from "../src/shared/settings";

type Handler = (event: unknown, args: never) => Promise<AwfAuthResult> | AwfAuthResult;

function setupHarness(opts?: {
  initialAwf?: AwfSettings;
  fetchMe?: ReturnType<typeof vi.fn>;
  accountCredential?: ReturnType<typeof vi.fn>;
  request?: ReturnType<typeof vi.fn>;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-awf-auth-ipc-"));
  let awf: AwfSettings = opts?.initialAwf ?? { baseUrl: "https://awf.example" };
  const handlers = new Map<string, Handler>();
  const registrar = {
    handle: vi.fn((channel: string, listener: (e: unknown, args: never) => unknown) => {
      handlers.set(channel, listener as Handler);
    }),
  };
  const fetchMe = opts?.fetchMe ?? vi.fn(async () => null);
  const authedRequest = vi.fn(async () => ({ ok: false, error: "unused" }));
  const request = opts?.request ?? vi.fn(async () => ({ ok: true }));
  const accountCredential =
    opts?.accountCredential ??
    vi.fn(async () => ({ ok: true as const, access: "tok-login-1234567890", userId: 77 }));

  registerAwfAuthIpc(registrar, {
    getUserData: () => dir,
    getAwf: () => awf,
    updateAwf: (next) => {
      awf = next;
    },
    authedRequest: authedRequest as never,
    request: request as never,
    fetchMe: fetchMe as never,
    accountCredential: accountCredential as never,
  });

  const call = (args: unknown) => {
    const h = handlers.get(IPC.awfAuth);
    if (!h) throw new Error("missing awfAuth handler");
    return Promise.resolve(h(null, args as never));
  };

  return {
    dir,
    call,
    fetchMe,
    accountCredential,
    request,
    getAwf: () => awf,
    setAwf: (next: AwfSettings) => {
      awf = next;
    },
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("registerAwfAuthIpc (L10 status memoization)", () => {
  it("memoizes failed /api/auth/me probe per token fingerprint and resets on token change or logout", async () => {
    const fetchMe = vi.fn(async () => null);
    const h = setupHarness({
      initialAwf: { baseUrl: "https://awf.example", token: "tok-alpha-1234567890" },
      fetchMe,
    });
    dirs.push(h.dir);
    writeAwfAuthMeta(h.dir, { email: "u@awf.test" });

    // First status call probes /api/auth/me once and fails (returns null)
    const r1 = await h.call({ action: "status" });
    expect(r1.ok).toBe(true);
    expect(r1.hasSession).toBe(true);
    expect(r1.userId).toBeUndefined();
    expect(fetchMe).toHaveBeenCalledTimes(1);

    // Repeated status calls with the same token do NOT re-probe /api/auth/me
    const r2 = await h.call({ action: "status" });
    const r3 = await h.call({ action: "status" });
    expect(r2.userId).toBeUndefined();
    expect(r3.userId).toBeUndefined();
    expect(fetchMe).toHaveBeenCalledTimes(1);

    // Switching to a different token invalidates the memoized fingerprint and probes again
    h.setAwf({ baseUrl: "https://awf.example", token: "tok-beta-0987654321" });
    fetchMe.mockResolvedValueOnce({ userId: 42, email: "u@awf.test", displayName: "Ada" });
    const r4 = await h.call({ action: "status" });
    expect(r4.userId).toBe(42);
    expect(r4.displayName).toBe("Ada");
    expect(fetchMe).toHaveBeenCalledTimes(2);
    expect(readAwfAuthMeta(h.dir)?.userId).toBe(42);

    // Subsequent status reads persisted userId without probing again
    const r5 = await h.call({ action: "status" });
    expect(r5.userId).toBe(42);
    expect(fetchMe).toHaveBeenCalledTimes(2);

    // Logout clears memoized fingerprint and auth meta
    const out = await h.call({ action: "logout" });
    expect(out).toEqual({ ok: true, hasSession: false });
    expect(readAwfAuthMeta(h.dir)).toBeNull();
    expect(h.getAwf().token).toBeUndefined();

    // If the same original token is manually restored later, it probes cleanly again
    h.setAwf({ baseUrl: "https://awf.example", token: "tok-alpha-1234567890" });
    fetchMe.mockResolvedValueOnce(null);
    await h.call({ action: "status" });
    expect(fetchMe).toHaveBeenCalledTimes(3);
  });

  it("deduplicates concurrent status calls sharing the same in-flight /api/auth/me probe", async () => {
    let resolveProbe!: (v: { userId: number; email: string } | null) => void;
    const fetchMe = vi.fn(
      () =>
        new Promise<{ userId: number; email: string } | null>((resolve) => {
          resolveProbe = resolve;
        }),
    );
    const h = setupHarness({
      initialAwf: { baseUrl: "https://awf.example", token: "tok-concurrent-123456" },
      fetchMe,
    });
    dirs.push(h.dir);
    writeAwfAuthMeta(h.dir, { email: "c@awf.test" });

    const p1 = h.call({ action: "status" });
    const p2 = h.call({ action: "status" });
    const p3 = h.call({ action: "status" });

    expect(fetchMe).toHaveBeenCalledTimes(1);
    resolveProbe({ userId: 99, email: "c@awf.test" });

    const [a, b, c] = await Promise.all([p1, p2, p3]);
    expect(a.userId).toBe(99);
    expect(b.userId).toBe(99);
    expect(c.userId).toBe(99);
  });

  it("login stores userId and prevents redundant /api/auth/me probe on immediate status", async () => {
    const fetchMe = vi.fn(async () => ({ userId: 55, email: "l@awf.test", displayName: "Lin" }));
    const accountCredential = vi.fn(async () => ({
      ok: true as const,
      access: "tok-new-session-123456",
      refresh: "ref-1",
    }));
    const h = setupHarness({ fetchMe, accountCredential });
    dirs.push(h.dir);

    const loginRes = await h.call({
      action: "login",
      email: "l@awf.test",
      password: "password123",
    });
    expect(loginRes.ok).toBe(true);
    expect(loginRes.hasSession).toBe(true);
    expect(loginRes.userId).toBe(55);
    expect(fetchMe).toHaveBeenCalledTimes(1);

    const st = await h.call({ action: "status" });
    expect(st.userId).toBe(55);
    expect(fetchMe).toHaveBeenCalledTimes(1);
  });

  it("drops stale in-flight /api/auth/me resolution if logout or token switch happens mid-flight", async () => {
    let resolveAlpha!: (v: { userId: number; email: string } | null) => void;
    const fetchMe = vi.fn(
      () =>
        new Promise<{ userId: number; email: string } | null>((resolve) => {
          resolveAlpha = resolve;
        }),
    );
    const h = setupHarness({
      initialAwf: { baseUrl: "https://awf.example", token: "tok-alpha-1234567890" },
      fetchMe,
    });
    dirs.push(h.dir);
    writeAwfAuthMeta(h.dir, { email: "alpha@awf.test" });

    // Start status probe for alpha, then logout before it resolves
    const pendingAlpha = h.call({ action: "status" });
    expect(fetchMe).toHaveBeenCalledTimes(1);
    const out = await h.call({ action: "logout" });
    expect(out).toEqual({ ok: true, hasSession: false });

    resolveAlpha({ userId: 101, email: "alpha@awf.test" });
    const alphaResult = await pendingAlpha;
    expect(alphaResult.hasSession).toBe(false);
    expect(alphaResult.userId).toBeUndefined();
    expect(readAwfAuthMeta(h.dir)).toBeNull();

    // Token switch mid-flight must not overwrite new token meta or skip probing new token
    let resolveBeta!: (v: { userId: number; email: string } | null) => void;
    fetchMe.mockImplementationOnce(
      () =>
        new Promise<{ userId: number; email: string } | null>((resolve) => {
          resolveBeta = resolve;
        }),
    );
    h.setAwf({ baseUrl: "https://awf.example", token: "tok-beta-1234567890" });
    writeAwfAuthMeta(h.dir, { email: "beta@awf.test" });
    const pendingBeta = h.call({ action: "status" });

    h.setAwf({ baseUrl: "https://awf.example", token: "tok-gamma-1234567890" });
    writeAwfAuthMeta(h.dir, { email: "gamma@awf.test" });
    resolveBeta({ userId: 202, email: "beta@awf.test" });
    const betaResult = await pendingBeta;
    expect(betaResult.userId).toBeUndefined();
    expect(readAwfAuthMeta(h.dir)?.email).toBe("gamma@awf.test");
    expect(readAwfAuthMeta(h.dir)?.userId).toBeUndefined();

    fetchMe.mockResolvedValueOnce({ userId: 303, email: "gamma@awf.test" });
    const gammaResult = await h.call({ action: "status" });
    expect(gammaResult.userId).toBe(303);
    expect(fetchMe).toHaveBeenCalledTimes(3);
  });
});
