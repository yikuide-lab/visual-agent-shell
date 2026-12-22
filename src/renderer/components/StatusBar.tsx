import { useStore } from "../store";
import type { SessionState } from "../store";
import { Activity, ArrowUpCircle } from "lucide-react";
import { useTranslation } from "../i18n";
import { kernelDisplayName } from "../../shared/kernels";
import { StatusBarBackgroundTasks } from "./StatusBarBackgroundTasks";

/** 毫秒 → 「1.8s」/「2m05s」。缺省段显示 ?，不补 0 假装测到了。 */
function fmtMs(ms: number | undefined): string {
  if (ms == null) return "?";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`;
}

/** 底部状态栏：仅展示会话状态、目录、内核/上下文与规模统计（不承担导航）。 */
export function StatusBar({ session }: { session?: SessionState }) {
  const t = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const updateCheck = useStore((s) => s.updateCheck);
  const openSettingsSection = useStore((s) => s.openSettingsSection);
  const pending = session?.permissions.length ?? 0;
  const updateAvailable = Boolean(
    updateCheck &&
      (updateCheck.status === "available" || updateCheck.status === "forced") &&
      updateCheck.latest,
  );

  let statusText = t("就绪");
  let statusClass = "ok";
  if (session) {
    if (pending > 0) {
      statusText = `${t("待授权")} ×${pending}`;
      statusClass = "warn";
    } else if (session.busy) {
      // 深度思考型模型的价值在这段时间里，必须看得见：阶段 + 首字/思考分段耗时
      const phaseLabel =
        session.phase === "deliberating"
          ? t("深度思考")
          : session.phase === "acting"
            ? t("调用工具")
            : t("正在回复");
      const seg = [
        session.timing?.ttftMs != null ? `${t("首字")} ${fmtMs(session.timing.ttftMs)}` : "",
        session.timing?.thinkingMs != null ? `${t("思考")} ${fmtMs(session.timing.thinkingMs)}` : "",
      ].filter(Boolean).join(" · ");
      statusText = seg ? `${phaseLabel} · ${seg}` : phaseLabel;
      statusClass = "busy";
    } else if (session.closed) {
      statusText = t("会话已结束");
      statusClass = "off";
    } else {
      statusText = t("空闲");
      statusClass = "ok";
    }
  }

  const kernelLabel = session ? t(kernelDisplayName(session.meta.kernel, kernels)) : "";
  const model = session?.currentModel
    ? session.models.find((m) => m.id === session.currentModel)
    : undefined;
  const ctx = model?.contextWindow;
  const mode = session?.currentMode
    ? session.modes.find((m) => m.id === session.currentMode)
    : undefined;
  const modeLabel = mode ? t(mode.name ?? mode.id) : "";
  // 去重：当 mode 译文与内核名称重复（例如 workflow 引擎下模式也叫 Workflow/工作流）时不再重复显示
  const showMode = Boolean(
    modeLabel &&
      modeLabel.toLowerCase() !== kernelLabel.toLowerCase() &&
      !kernelLabel.toLowerCase().includes(modeLabel.toLowerCase()),
  );

  return (
    <footer className="statusbar">
      <span
        className={`status-item status-${statusClass}`}
        // 诚实边界：无独立思考通道的内核，「深度思考」阶段不可区分，
        // 得说清楚「没测到」而不是让用户以为模型没思考。
        title={
          session?.busy && session.meta.kernelCaps && !session.meta.kernelCaps.phaseAware
            ? t("该内核没有独立思考通道，回合阶段不可区分（不代表模型未思考）")
            : undefined
        }
      >
        <span className={`dot ${statusClass}`} />
        {statusText}
      </span>
      {session && (
        <>
          {session.meta.cwd && (
            <span className="status-item status-session-detail dim" title={session.meta.cwd}>
              {session.meta.cwd.split(/[\\/]/).filter(Boolean).pop() ?? session.meta.cwd}
            </span>
          )}
          <span className="status-item status-session-detail" title={session.meta.cwd}>
            {kernelLabel}
          </span>
          {showMode && <span className="status-item status-session-detail dim">{modeLabel}</span>}
          {ctx !== undefined && (
            <span className="status-item status-session-detail dim" title={t("模型上下文窗口")}>
              {t("上下文")} {(ctx / 1000).toFixed(0)}k
            </span>
          )}
          <span className="status-item status-session-stats dim" title={t("消息数 / 工具调用数")}>
            <Activity size={12} /> {session.items.length} {t("消息")} · {session.toolOrder.length} {t("工具")}
          </span>
        </>
      )}
      <div className="statusbar-trailing">
        {updateAvailable && updateCheck?.latest && (
          <button
            type="button"
            className={`status-update-pill${updateCheck.status === "forced" ? " is-forced" : ""}`}
            data-testid="statusbar-update-pill"
            title={t("点击打开设置 → 关于 查看并下载")}
            onClick={() => openSettingsSection("about")}
          >
            <ArrowUpCircle size={12} strokeWidth={2.2} />
            <span>
              {(updateCheck.status === "forced" ? t("需更新 {0}") : t("新版本 {0}")).replace(
                "{0}",
                `v${updateCheck.latest.version}`,
              )}
            </span>
          </button>
        )}
        <StatusBarBackgroundTasks />
      </div>
    </footer>
  );
}
