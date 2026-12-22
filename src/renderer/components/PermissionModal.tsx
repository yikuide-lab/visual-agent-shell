import { useEffect, useMemo, useRef, useState } from "react";
import { notifyApp, useStore } from "../store";
import type { PermissionRequest } from "../../shared/protocol";
import { extractPermissionMeta, sanitizePermissionAllowRules } from "../../shared/permission-policy";
import { Lock, ShieldAlert, ShieldCheck } from "lucide-react";
import { useTranslation } from "../i18n";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";
import { permissionOptionButtonClass, permissionOptionLabel } from "../permission-labels";

export function PermissionModal({
  session,
  open = true,
  onClose,
}: {
  session?: { meta: { sessionId: string }; permissions: PermissionRequest[] };
  open?: boolean;
  onClose?: () => void;
}) {
  const t = useTranslation();
  const respond = useStore((s) => s.respondPermission);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const modalRef = useRef<HTMLDivElement>(null);
  const queue = session?.permissions ?? [];
  const req = open ? queue[0] : undefined;
  const sessionId = session?.meta.sessionId;
  const [rememberRule, setRememberRule] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  useModalFocusTrap(modalRef, Boolean(req));

  const meta = useMemo(() => (req ? extractPermissionMeta(req) : null), [req]);

  // 切换到新请求时重置表单状态
  useEffect(() => {
    setRememberRule(false);
    setRejectReason("");
  }, [req?.id]);

  useEffect(() => {
    if (!req || sessionId === undefined) return;
    const sid = sessionId;
    const rid = req.id;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (onClose) onClose();
        else void useStore.getState().respondPermission(sid, rid, null);
      }
    };
    window.addEventListener("keydown", onKey);
    modalRef.current?.querySelector<HTMLElement>(".btn-primary")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [req, sessionId, onClose]);

  if (!session || !req || !meta || sessionId === undefined) return null;

  const handleOption = async (optionId: string, kind: string): Promise<void> => {
    const isAllow = kind.startsWith("allow");
    const isReject = kind.startsWith("reject");
    if (isAllow && rememberRule && meta.suggestedRule) {
      const existing = settings?.permissionAllowRules ?? [];
      const next = sanitizePermissionAllowRules([
        ...existing,
        {
          id: `${meta.suggestedRule.scope}:${meta.suggestedRule.pattern.toLowerCase()}`,
          scope: meta.suggestedRule.scope,
          pattern: meta.suggestedRule.pattern,
          createdAt: new Date().toISOString(),
        },
      ]);
      await updateSettings({ permissionAllowRules: next });
    }
    if (isReject && rejectReason.trim()) {
      notifyApp(
        "info",
        `${t("已拒绝授权")}${meta.objectName ? `（${meta.objectName}）` : ""}：${rejectReason.trim()}`,
      );
    }
    await respond(sessionId, req.id, optionId);
  };

  const handleCancel = async (): Promise<void> => {
    if (onClose) {
      onClose();
      return;
    }
    if (rejectReason.trim()) {
      notifyApp(
        "info",
        `${t("已拒绝授权")}${meta.objectName ? `（${meta.objectName}）` : ""}：${rejectReason.trim()}`,
      );
    }
    await respond(sessionId, req.id, null);
  };

  return (
    <div className="modal-mask">
      <div
        className="modal permission-modal"
        ref={modalRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="permission-modal-title"
        data-testid="permission-modal"
      >
        <div className="permission-modal-head">
          <h2 id="permission-modal-title">
            <Lock size={15} /> {req.title}
          </h2>
          <span
            className={`permission-risk-badge risk-${meta.risk}`}
            data-testid="permission-risk-badge"
          >
            {meta.risk === "read" ? (
              <>
                <ShieldCheck size={12} aria-hidden /> {t("只读")}
              </>
            ) : (
              <>
                <ShieldAlert size={12} aria-hidden /> {t("写入 / 执行")}
              </>
            )}
          </span>
        </div>

        <ul className="permission-summary">
          {meta.objectName && (
            <li>
              <span className="permission-field-label">{t("操作对象：")}</span>
              <span>{meta.objectName}</span>
            </li>
          )}
          {meta.kind && (
            <li>
              <span className="permission-field-label">{t("操作类型：")}</span>
              <code>{meta.kind}</code>
            </li>
          )}
          {meta.command && (
            <li>
              <span className="permission-field-label">{t("命令：")}</span>
              <code className="permission-code-block" data-testid="permission-command">
                {meta.command}
              </code>
            </li>
          )}
          {meta.path && (
            <li>
              <span className="permission-field-label">{t("路径：")}</span>
              <code className="permission-code-block" data-testid="permission-path">
                {meta.path}
              </code>
            </li>
          )}
          {!meta.objectName && !meta.kind && !meta.command && !meta.path && (
            <li>{t("内核请求执行一个需要你授权的操作。")}</li>
          )}
        </ul>

        {req.raw !== undefined && (
          <details className="permission-raw">
            <summary>{t("完整参数与原始请求")}</summary>
            <pre>{JSON.stringify(req.raw, null, 2).slice(0, 8000)}</pre>
          </details>
        )}

        {meta.suggestedRule && (
          <label className="permission-remember-row" data-testid="permission-remember-rule">
            <input
              type="checkbox"
              checked={rememberRule}
              onChange={(e) => setRememberRule(e.target.checked)}
            />
            <span>
              {t("记住规则（允许后自动放行同类请求）")}
              <code className="permission-rule-chip">
                {meta.suggestedRule.scope === "command" ? t("命令") : t("工具")}: {meta.suggestedRule.pattern}
              </code>
            </span>
          </label>
        )}

        <div className="permission-reject-row">
          <input
            type="text"
            className="input"
            data-testid="permission-reject-reason"
            placeholder={t("拒绝原因（可选，点击拒绝时记入会话记录）")}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
        </div>

        <div className="permission-actions">
          {req.options.map((o) => (
            <button
              key={o.optionId}
              type="button"
              className={permissionOptionButtonClass(o.kind)}
              onClick={() => void handleOption(o.optionId, o.kind)}
            >
              {permissionOptionLabel(o, t)}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void handleCancel()}
          >
            {onClose ? t("关闭") : `${t("取消")} (Esc)`}
          </button>
        </div>
        <p className="permission-note">
          {t("等待你确认期间，内核将暂停。")}
          {queue.length > 1 && ` ${t("队列中还有 {count} 个待处理请求。")}`.replace("{count}", String(queue.length - 1))}
        </p>
      </div>
    </div>
  );
}
