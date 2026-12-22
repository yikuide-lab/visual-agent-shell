import { memo } from "react";
import type { SessionState } from "../store";
import { useTranslation } from "../i18n";

const STATUS_MARK: Record<string, string> = {
  pending: "○",
  in_progress: "◐",
  completed: "●",
  failed: "✕",
};

/** 渲染 chip 上限：长会话数百工具一次性挂载是切换卡顿来源之一。 */
const MAX_CHIPS = 40;

/** 会话内工具执行时间线条：展示最近 MAX_CHIPS 个调用与状态，点击定位到对应卡片。 */
export const ToolTimeline = memo(function ToolTimeline({ session }: { session: SessionState }) {
  const tr = useTranslation();
  if (session.toolOrder.length === 0) return null;
  const hidden = Math.max(0, session.toolOrder.length - MAX_CHIPS);
  const visible = hidden > 0 ? session.toolOrder.slice(hidden) : session.toolOrder;
  const jump = (id: string): void => {
    document.getElementById(`tool-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  return (
    <div className="tool-timeline" role="list" aria-label={tr("工具执行时间线")}>
      {hidden > 0 && (
        <span className="timeline-chip s-more" title={tr("更早的 {count} 个调用已折叠").replace("{count}", String(hidden))}>
          +{hidden}
        </span>
      )}
      {visible.map((id) => {
        const t = session.tools[id];
        if (!t) return null;
        const dur = t.updatedAt && t.startedAt ? Math.max(0, t.updatedAt - t.startedAt) : 0;
        return (
          <button
            key={id}
            role="listitem"
            className={`timeline-chip s-${t.status}`}
            onClick={() => jump(id)}
            title={`${t.title} · ${tr(t.status)}${dur >= 1000 ? ` · ${(dur / 1000).toFixed(1)}s` : ""}`}
          >
            <span className="timeline-mark">{STATUS_MARK[t.status] ?? "●"}</span>
            <span className="timeline-label">{t.title}</span>
            {dur >= 1000 && <span className="timeline-dur">{(dur / 1000).toFixed(1)}s</span>}
          </button>
        );
      })}
    </div>
  );
});
