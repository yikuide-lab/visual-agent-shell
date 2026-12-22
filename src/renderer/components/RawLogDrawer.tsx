import { useEffect, useState } from "react";
import { ScrollText, X } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";

export function RawLogDrawer() {
  const t = useTranslation();
  const open = useStore((s) => s.rawLogOpen);
  const toggle = useStore((s) => s.toggleRawLog);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const bridge = useStore((s) => s.bridge);
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    if (!open || !activeSessionId || !bridge) return;
    let stop = false;
    const refresh = () => {
      void bridge.sessionRawLog(activeSessionId).then((r) => {
        if (!stop) setLines(r.lines);
      });
    };
    refresh();
    const timer = setInterval(refresh, 1000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [open, activeSessionId, bridge]);

  if (!open) return null;
  return (
    <div className="drawer">
      <div className="drawer-head">
        <span className="file-panel-title">
          <ScrollText size={14} aria-hidden /> {t("内核调试日志（最近 500 行）")}
        </span>
        <button className="btn btn-ghost btn-icon" title={t("关闭")} aria-label={t("关闭")} onClick={toggle}>
          <X size={14} />
        </button>
      </div>
      <pre className="drawer-body">{lines.join("\n") || t("（暂无日志）")}</pre>
    </div>
  );
}
