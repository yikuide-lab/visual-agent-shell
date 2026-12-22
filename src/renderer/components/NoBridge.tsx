import { useTranslation } from "../i18n";

export function NoBridge() {
  const t = useTranslation();
  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-logo">⚠️</div>
        <h1>{t("需要在 Electron 中运行")}</h1>
        <p>
          {t("Visual Agent Shell 的内核子进程由 Electron 主进程托管。")}
          {t("请使用 ")}<code>npm run dev</code>{t(" 或安装后的桌面应用打开。")}
        </p>
        <p className="welcome-hint">{t("纯浏览器模式没有系统桥接（window.vca 不存在）。")}</p>
      </div>
    </div>
  );
}
