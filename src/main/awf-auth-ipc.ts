import { IPC, type AwfAuthResult } from "../shared/ipc";
import type { AwfSettings } from "../shared/settings";
import {
  awfAccountCredential,
  awfFetchMe,
  awfRequest,
  clearAwfAuthMeta,
  normalizeAwfEmail,
  readAwfAuthMeta,
  tokenFingerprint,
  writeAwfAuthMeta,
} from "./awf";

export interface AwfAuthIpcRegistrar {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handle: (channel: string, listener: (event: any, ...args: any[]) => any) => void;
}

export interface AwfAuthIpcDeps {
  getUserData: () => string;
  getAwf: () => AwfSettings;
  updateAwf: (awf: AwfSettings) => void;
  authedRequest: typeof awfRequest;
  request?: typeof awfRequest;
  fetchMe?: typeof awfFetchMe;
  accountCredential?: typeof awfAccountCredential;
}

type MeInfo = { userId?: number; email?: string; displayName?: string };

export function registerAwfAuthIpc(
  registrar: AwfAuthIpcRegistrar,
  deps: AwfAuthIpcDeps,
): void {
  const reqFn = deps.request ?? awfRequest;
  const fetchMeFn = deps.fetchMe ?? awfFetchMe;
  const credFn = deps.accountCredential ?? awfAccountCredential;

  let lastAwfMeProbeFp: string | null = null;
  let inFlightMeProbe: { fp: string; promise: Promise<MeInfo | null> } | null = null;

  registrar.handle(
    IPC.awfAuth,
    async (
      _e,
      args: { action?: string; email?: string; password?: string; displayName?: string },
    ): Promise<AwfAuthResult> => {
      if (typeof args !== "object" || args === null) {
        return { ok: false, hasSession: false, error: "无效的请求" };
      }
      const userData = deps.getUserData();
      const awf = deps.getAwf();
      const meta = readAwfAuthMeta(userData);

      const statusOf = (token?: string, resolved?: MeInfo | null): AwfAuthResult => {
        // 以有效 Bearer 为准；仅有 auth meta 邮箱不算已登录（token 失效/清空后可重新登录）
        const latestMeta = readAwfAuthMeta(userData) ?? meta;
        const hasSession = Boolean(token);
        const userId = resolved?.userId ?? latestMeta?.userId;
        const resolvedEmail = latestMeta?.email ?? resolved?.email;
        const resolvedDisplayName = latestMeta?.displayName ?? resolved?.displayName;
        return {
          ok: true,
          hasSession,
          ...(hasSession && userId !== undefined ? { userId } : {}),
          ...(resolvedEmail ? { email: resolvedEmail } : {}),
          ...(resolvedDisplayName ? { displayName: resolvedDisplayName } : {}),
          ...(token ? { tokenFingerprint: tokenFingerprint(token) } : {}),
        };
      };

      if (args.action === "status") {
        let resolved: MeInfo | null = null;
        const fp = awf.token ? tokenFingerprint(awf.token) : null;
        if (awf.token && meta?.userId === undefined && fp) {
          if (inFlightMeProbe && inFlightMeProbe.fp === fp) {
            resolved = await inFlightMeProbe.promise;
          } else if (fp !== lastAwfMeProbeFp) {
            lastAwfMeProbeFp = fp;
            const probePromise = fetchMeFn(awf, deps.authedRequest)
              .then((res) => {
                const postToken = deps.getAwf().token;
                const postFp = postToken ? tokenFingerprint(postToken) : null;
                // 若探测期间已退出或切换了 token，丢弃过期结果，避免把旧账号写入 meta 或污染新 token 状态
                if (postFp !== fp) return null;
                lastAwfMeProbeFp = postFp;
                const latestMeta = readAwfAuthMeta(userData);
                const nextEmail = latestMeta?.email ?? res?.email;
                if (res?.userId !== undefined && nextEmail) {
                  writeAwfAuthMeta(userData, {
                    email: nextEmail,
                    userId: res.userId,
                    ...(latestMeta?.displayName ?? res.displayName
                      ? { displayName: latestMeta?.displayName ?? res.displayName }
                      : {}),
                    ...(latestMeta?.refreshToken ? { refreshToken: latestMeta.refreshToken } : {}),
                  });
                }
                return res;
              })
              .catch(() => null)
              .finally(() => {
                if (inFlightMeProbe?.fp === fp) inFlightMeProbe = null;
              });
            inFlightMeProbe = { fp, promise: probePromise };
            resolved = await probePromise;
          }
        }
        const curToken = deps.getAwf().token;
        const curFp = curToken ? tokenFingerprint(curToken) : null;
        return statusOf(curToken, curFp === fp ? resolved : null);
      }

      if (args.action === "logout") {
        lastAwfMeProbeFp = null;
        inFlightMeProbe = null;
        if (awf.token) {
          await reqFn(awf, "/api/auth/logout", {
            method: "POST",
            body: meta?.refreshToken ? { refresh_token: meta.refreshToken } : {},
          }).catch(() => ({ ok: false }));
        }
        const next = { ...awf };
        delete next.token;
        deps.updateAwf(next);
        clearAwfAuthMeta(userData);
        return { ok: true, hasSession: false };
      }

      if (args.action !== "login" && args.action !== "register") {
        return { ok: false, hasSession: false, error: "未知操作" };
      }
      const email = normalizeAwfEmail(args.email);
      if (!email) return { ok: false, hasSession: false, error: "邮箱格式不正确" };
      if (typeof args.password !== "string" || args.password.length < 6) {
        return { ok: false, hasSession: false, error: "密码至少 6 位" };
      }
      if (args.password.length > 200) return { ok: false, hasSession: false, error: "密码过长" };
      const displayName =
        typeof args.displayName === "string" && args.displayName.trim()
          ? args.displayName.trim().slice(0, 80)
          : undefined;
      const cred = await credFn(awf, {
        path: args.action === "register" ? "/api/auth/register" : "/api/auth/login",
        email,
        password: args.password,
        displayName,
      });
      if (!cred.ok) return { ok: false, hasSession: false, error: cred.error };
      lastAwfMeProbeFp = tokenFingerprint(cred.access);
      inFlightMeProbe = null;
      const me =
        cred.userId === undefined
          ? await fetchMeFn({ ...awf, token: cred.access }).catch(() => null)
          : null;
      const userId = cred.userId ?? me?.userId;
      const effectiveDisplayName = displayName ?? me?.displayName;
      deps.updateAwf({ ...awf, token: cred.access });
      writeAwfAuthMeta(userData, {
        email,
        ...(userId !== undefined ? { userId } : {}),
        ...(effectiveDisplayName ? { displayName: effectiveDisplayName } : {}),
        ...(cred.refresh ? { refreshToken: cred.refresh } : {}),
      });
      return {
        ok: true,
        hasSession: true,
        ...(userId !== undefined ? { userId } : {}),
        email,
        ...(effectiveDisplayName ? { displayName: effectiveDisplayName } : {}),
        tokenFingerprint: tokenFingerprint(cred.access),
      };
    },
  );
}
