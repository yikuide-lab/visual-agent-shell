import type { SessionState } from "../store";
import { ShieldCheck } from "lucide-react";
import { useTranslation } from "../i18n";

/**
 * 自动放行清单。
 *
 * 实时响应档下只读请求不再逐条弹窗——但「自动」不等于「不可见」：
 * 这里把已自动放行的请求折叠成一组，可展开逐条查看，与审计日志逐条对应。
 * 写/执行类请求从不在此出现（它们仍走 PermissionModal 逐条确认）。
 */
export function AutoAllowedNotice({ session }: { session?: SessionState }) {
  const t = useTranslation();
  const items = session?.autoAllowed ?? [];
  if (items.length === 0) return null;
  const latest = items[items.length - 1];
  return (
    <details className="auto-allowed-notice">
      <summary title={latest.title}>
        <ShieldCheck size={12} aria-hidden />
        {t("已自动放行 {count} 条只读请求").replace("{count}", String(items.length))}
      </summary>
      <ul>
        {[...items].reverse().map((r) => (
          <li key={r.id}>
            <span className="auto-allowed-title">{r.title || r.toolCallId || r.id}</span>
            {r.raw !== undefined && (
              <details>
                <summary>{t("原始请求")}</summary>
                <pre>{JSON.stringify(r.raw, null, 2).slice(0, 400)}</pre>
              </details>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}