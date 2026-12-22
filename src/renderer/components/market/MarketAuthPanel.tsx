import { Globe, LogIn } from "lucide-react";
import type { AwfAuthResult } from "../../../shared/ipc";
import type { Settings } from "../../../shared/settings";
import { translateNotice, useLocale, useTranslation } from "../../i18n";

export function MarketAuthPanel({
  signedIn,
  auth,
  settings,
  creditsBalance,
  showAuth,
  authBusy,
  offline,
  msg,
  email,
  password,
  displayName,
  setEmail,
  setPassword,
  setDisplayName,
  onToggleShowAuth,
  onSubmitAuth,
  onLogout,
  onRelogin,
  onUpdateAwf,
}: {
  signedIn: boolean;
  auth: AwfAuthResult | null;
  settings: Settings | null;
  creditsBalance: number | null;
  showAuth: boolean;
  authBusy: boolean;
  offline: string | null;
  msg: { level: "ok" | "err"; text: string } | null;
  email: string;
  password: string;
  displayName: string;
  setEmail: (v: string) => void;
  setPassword: (v: string) => void;
  setDisplayName: (v: string) => void;
  onToggleShowAuth: () => void;
  onSubmitAuth: (action: "login" | "register") => Promise<void>;
  onLogout: () => Promise<void>;
  onRelogin: () => Promise<void>;
  onUpdateAwf: (next: Settings["awf"]) => void;
}) {
  const t = useTranslation();
  const locale = useLocale();

  return (
    <>
      <div className="market-guest-bar">
        {signedIn ? (
          <>
            <div className="toolbar-actions">
              <span>
                {t("已登录")} {auth?.displayName || auth?.email}
                {auth?.tokenFingerprint ? ` · ${auth.tokenFingerprint}` : ""}
              </span>
              {creditsBalance !== null && (
                <span className="badge badge-soft" data-testid="awf-credits-balance">
                  {t("积分余额 {0}").replace(
                    "{0}",
                    Number.isInteger(creditsBalance) ? String(creditsBalance) : creditsBalance.toFixed(2),
                  )}
                </span>
              )}
            </div>
            <div className="toolbar-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={authBusy}
                data-testid="awf-market-relogin"
                onClick={() => void onRelogin()}
              >
                {t("重新登录")}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={authBusy}
                onClick={() => void onLogout()}
              >
                {t("退出")}
              </button>
            </div>
          </>
        ) : (
          <>
            <span>{t("免登录可浏览并导入公开模板与共享工作流。分享到社区、获取未公开内容时再登录。")}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onToggleShowAuth}>
              <LogIn size={13} />
              {showAuth ? t("收起登录") : t("登录以分享 / 获取更多")}
            </button>
          </>
        )}
      </div>

      {offline && (
        <div className="market-offline">
          {t("无法连接 AWF 平台（")}{settings?.awf.baseUrl}）：{offline}
          <span className="muted"> {t("— 可展开登录区调整 API Base。")}</span>
        </div>
      )}
      {!signedIn && settings?.awf.authInvalidReason && (
        <div className="market-msg err" role="status">
          {t("凭据与本机绑定，换设备或损坏需重新登录。")}
        </div>
      )}
      {msg && <div className={`market-msg ${msg.level}`}>{translateNotice(locale, msg.text)}</div>}

      {(showAuth || signedIn || Boolean(settings?.awf.authInvalidReason)) && (
        <div className="market-community-setup">
          <div className="setting-card">
            <div className="setting-row wide">
              <div className="setting-label">
                <div className="setting-name">
                  <span className="setting-icon"><Globe size={14} /></span>API Base
                </div>
                <div className="setting-desc">{t("公开接口无需 Token；登录后自动写入 Bearer，用于分享与更多能力。")}</div>
              </div>
              <div className="setting-control">
                <input
                  className="input"
                  value={settings?.awf.baseUrl ?? ""}
                  onChange={(e) =>
                    onUpdateAwf({ ...(settings?.awf ?? { baseUrl: "" }), baseUrl: e.target.value })
                  }
                  placeholder="https://awf.seedwill.com"
                />
              </div>
            </div>
            <div className="setting-row wide">
              <div className="setting-label">
                <div className="setting-name">
                  <span className="setting-icon"><Globe size={14} /></span>{t("经网络代理访问 AWF")}
                </div>
                <div className="setting-desc">
                  {t("使用设置 → 安全与数据中的共享代理定义；未启用定义时仍直连。默认不走代理。")}
                </div>
              </div>
              <div className="setting-control">
                <input
                  type="checkbox"
                  className="switch"
                  data-testid="awf-use-proxy"
                  checked={settings?.awf.useProxy === true}
                  onChange={(e) => {
                    const base = settings?.awf ?? { baseUrl: "https://awf.seedwill.com" };
                    const next = { ...base };
                    if (e.target.checked) next.useProxy = true;
                    else delete next.useProxy;
                    onUpdateAwf(next);
                  }}
                />
              </div>
            </div>
            {!signedIn && (
              <>
                <div className="market-signin-grid">
                  <label className="welcome-field">
                    <span className="welcome-field-k">{t("邮箱")}</span>
                    <input
                      className="input"
                      value={email}
                      autoComplete="off"
                      placeholder="you@example.com"
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                  <label className="welcome-field">
                    <span className="welcome-field-k">{t("密码")}</span>
                    <input
                      className="input"
                      type="password"
                      value={password}
                      autoComplete="new-password"
                      placeholder={t("至少 6 位")}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                </div>
                <label className="welcome-field">
                  <span className="welcome-field-k">{t("昵称")}</span>
                  <input
                    className="input"
                    value={displayName}
                    placeholder={t("注册时可选")}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                </label>
                <div className="market-signin-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={authBusy}
                    onClick={() => void onSubmitAuth("login")}
                  >
                    {authBusy ? "…" : t("登录并获取 Token")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={authBusy}
                    onClick={() => void onSubmitAuth("register")}
                  >
                    {t("注册")}
                  </button>
                </div>
                <p className="setting-desc">{t("密码仅用于本次请求，不落盘。")}</p>
              </>
            )}
            <details className="market-token-details">
              <summary>{t("高级：手动 Token")}</summary>
              <input
                className="input"
                type="password"
                value={settings?.awf.token ?? ""}
                onChange={(e) =>
                  onUpdateAwf({ ...(settings?.awf ?? { baseUrl: "" }), token: e.target.value || undefined })
                }
                placeholder="eyJhbGciOi…"
              />
            </details>
          </div>
        </div>
      )}
    </>
  );
}
