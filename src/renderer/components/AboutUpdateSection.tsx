import { useCallback, useEffect } from "react";
import { Download, Info, RefreshCw } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";

function fmt(template: string, ...args: string[]): string {
  return args.reduce((s, a, i) => s.replace(`{${i}}`, a), template);
}

function formatReleaseDate(raw?: string): string {
  if (!raw) return "";
  const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1]! : raw.trim();
}

function formatCheckedTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** 设置 → 关于：当前版本 + 经 AWF 检查更新（与启动静默检查共享 store 状态）。 */
export function AboutUpdateSection() {
  const t = useTranslation();
  const appVersion = useStore((s) => s.appVersion) || "0.1.0";
  const bridge = useStore((s) => s.bridge);
  const settings = useStore((s) => s.settings);
  const openUrl = useStore((s) => s.openUrl);
  const result = useStore((s) => s.updateCheck);
  const lastCheckedAt = useStore((s) => s.updateLastCheckedAt);
  const checkForUpdates = useStore((s) => s.checkForUpdates);
  const markUpdateSeen = useStore((s) => s.markUpdateSeen);
  const busy = result?.status === "checking";

  const check = useCallback(() => {
    void checkForUpdates({ silent: false });
  }, [checkForUpdates]);

  const seenCandidate =
    result && (result.status === "available" || result.status === "forced") && result.latest
      ? result.latest.version
      : null;

  useEffect(() => {
    if (seenCandidate) markUpdateSeen(seenCandidate);
  }, [seenCandidate, markUpdateSeen]);

  const statusLine = (() => {
    if (!result) return null;
    switch (result.status) {
      case "checking":
        return t("正在检查…");
      case "up-to-date":
        return t("已是最新版本");
      case "available":
        return fmt(t("发现新版本 {0}"), result.latest?.version ?? "");
      case "forced":
        return fmt(t("需要更新到 {0}（强制）"), result.latest?.version ?? "");
      case "unavailable":
        return t("平台尚未发布版本信息");
      case "error":
        return fmt(t("检查失败：{0}"), result.error ?? "");
      default:
        return null;
    }
  })();

  const showUpdate =
    result &&
    (result.status === "available" || result.status === "forced") &&
    result.latest;

  return (
    <section className="settings-section" data-testid="about-update-section">
      <p className="settings-hint">
        {t("AWF 平台地址来自设置中的连接配置；检查更新无需登录。")}
        {settings?.awf?.baseUrl ? (
          <>
            {" "}
            <code>{settings.awf.baseUrl}</code>
          </>
        ) : null}
      </p>
      <div className="setting-card">
        <div className="setting-row wide">
          <div className="setting-label">
            <div className="setting-name">
              <span className="setting-icon">
                <Info size={14} strokeWidth={2} />
              </span>
              {t("当前版本")}
            </div>
            <div className="setting-desc has-icon">{t("本机已安装的 Visual Agent Shell 版本。")}</div>
          </div>
          <div className="setting-control">
            <span className="badge badge-soft" data-testid="about-current-version">
              v{appVersion}
            </span>
          </div>
        </div>
        <div className="setting-row wide">
          <div className="setting-label">
            <div className="setting-name">
              <span className="setting-icon">
                <RefreshCw size={14} strokeWidth={2} />
              </span>
              {t("检查更新")}
            </div>
            {(statusLine || (!busy && lastCheckedAt != null)) && (
              <div
                className={`setting-desc has-icon ${result?.status === "error" ? "error" : ""}`}
                data-testid="about-update-status"
              >
                {statusLine}
                {!busy && lastCheckedAt != null ? (
                  <span className="about-last-checked" data-testid="about-last-checked">
                    {statusLine ? " · " : ""}
                    {fmt(t("上次检查：{0}"), formatCheckedTime(lastCheckedAt))}
                  </span>
                ) : null}
              </div>
            )}
          </div>
          <div className="setting-control">
            <button
              type="button"
              className="btn"
              data-testid="about-check-update"
              disabled={!bridge?.awfProxy || busy || !settings?.awf?.baseUrl}
              onClick={() => void check()}
            >
              {busy ? t("正在检查…") : t("检查更新")}
            </button>
          </div>
        </div>
      </div>

      {showUpdate && result.latest && (
        <div className="setting-card" style={{ marginTop: 12 }} data-testid="about-update-detail">
          <div className="about-release-meta">
            <h3 className="settings-group-title">
              {t("更新说明")} · v{result.latest.version}
            </h3>
            {result.latest.releasedAt ? (
              <span className="badge badge-soft" data-testid="about-release-date">
                {fmt(t("发布日期：{0}"), formatReleaseDate(result.latest.releasedAt))}
              </span>
            ) : null}
          </div>
          {result.latest.changelog?.trim() ? (
            <pre className="about-changelog" data-testid="about-changelog">
              {result.latest.changelog.trim()}
            </pre>
          ) : null}
          <div className="about-update-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="about-open-download"
              onClick={() => openUrl(result.latest!.downloadUrl)}
            >
              <Download size={14} strokeWidth={2} />
              {t("打开下载页")}
            </button>
            {result.latest.notesUrl ? (
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="about-open-notes"
                onClick={() => openUrl(result.latest!.notesUrl!)}
              >
                {t("查看详情")}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
