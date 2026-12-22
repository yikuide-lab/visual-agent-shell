/**
 * 拖放适配反馈对话框：原因 + 结构化建议 + 「同种情况不再提示」。
 *
 * 纯展示组件：选择动作后交给设计控件执行；blocked 的取消/关闭不写任何状态。
 */
import { useEffect, useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, X } from "lucide-react";
import { useTranslation } from "../i18n";
import type { CapabilityToolEntry } from "../../shared/capability-tool-catalog";
import type {
  DropSuggestion,
  ToolDropCompatResult,
} from "../../shared/workflow-tool-compat";

export interface ToolDropDialogProps {
  open: boolean;
  tool: CapabilityToolEntry | null;
  compat: ToolDropCompatResult | null;
  onChoose: (suggestion: DropSuggestion, suppress: boolean) => void;
  onClose: () => void;
}

export function ToolDropDialog({ open, tool, compat, onChoose, onClose }: ToolDropDialogProps) {
  const t = useTranslation();
  const [suppress, setSuppress] = useState(false);
  useEffect(() => {
    if (open) setSuppress(false);
  }, [open]);
  if (!open || !tool || !compat) return null;

  const message = compat.template
    ? t(compat.template).replace(/\{(\d)\}/g, (_m, idx: string) => compat.params[Number(idx)] ?? "")
    : "";
  const Icon = compat.level === "blocked" ? Ban : compat.level === "warn" ? AlertTriangle : CheckCircle2;
  const title =
    compat.level === "blocked" ? t("无法适配") : compat.level === "warn" ? t("适配提醒") : t("适配通过");

  return (
    <div className="wf-drop-backdrop" data-testid="wf-drop-dialog" role="dialog" aria-modal="true">
      <div className={`wf-drop-dialog is-${compat.level}`}>
        <div className="wf-drop-head">
          <Icon size={15} />
          <strong>{title}</strong>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label={t("关闭")}
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </div>
        <p className="wf-drop-tool">
          <code>{tool.title}</code>
        </p>
        {message ? <p className="wf-drop-message">{message}</p> : null}
        <div className="wf-drop-actions">
          {compat.suggestions.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`btn ${s.kind === "apply" || s.kind === "focus" ? "btn-primary" : "btn-ghost"}`}
              data-testid={`wf-drop-action-${s.id}`}
              onClick={() => onChoose(s, suppress)}
            >
              {t(s.label)}
            </button>
          ))}
          {compat.suggestions.length === 0 ? (
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {t("关闭")}
            </button>
          ) : null}
        </div>
        <label className="wf-drop-suppress">
          <input
            type="checkbox"
            data-testid="wf-drop-suppress"
            checked={suppress}
            onChange={(e) => setSuppress(e.target.checked)}
          />
          {t("同种情况不再提示")}
        </label>
        <p className="wf-drop-foot">
          {t("「不再提示」只隐藏弹窗，不会跳过拦截；可在工具面板底部恢复。")}
        </p>
      </div>
    </div>
  );
}
