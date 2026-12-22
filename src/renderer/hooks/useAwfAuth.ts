import { useStore } from "../store";

/**
 * 订阅并操作全局单一 AWF 登录态（store.awfAuth）。
 */
export function useAwfAuth() {
  const auth = useStore((s) => s.awfAuth);
  const refreshAwfAuth = useStore((s) => s.refreshAwfAuth);
  const submitAwfAuth = useStore((s) => s.submitAwfAuth);
  const logoutAwfAuth = useStore((s) => s.logoutAwfAuth);
  const signedIn = Boolean(auth?.hasSession);
  const authUserId = typeof auth?.userId === "number" ? auth.userId : undefined;
  return {
    auth,
    signedIn,
    authUserId,
    refreshAwfAuth,
    submitAwfAuth,
    logoutAwfAuth,
  };
}
