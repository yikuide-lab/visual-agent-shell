import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../i18n";

const NAME_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/i;

export function normalizeWorkflowStem(raw: string): string {
  return raw.trim().replace(/\.ya?ml$/, "");
}

export function isValidWorkflowStem(name: string): boolean {
  return NAME_RE.test(name);
}

/**
 * Electron 渲染进程不支持 window.prompt（会立刻返回 null）。
 * 工作流重命名 / 复制名称用本弹窗替代。
 */
export function WorkflowNamePromptModal({
  title,
  initialValue,
  confirmLabel,
  onConfirm,
  onCancel,
  testId = "wf-name-prompt",
}: {
  title: string;
  initialValue: string;
  confirmLabel?: string;
  onConfirm: (name: string) => void;
  onCancel: () => void;
  testId?: string;
}) {
  const t = useTranslation();
  const [draft, setDraft] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(initialValue);
    setError(null);
  }, [initialValue]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const submit = (): void => {
    const name = normalizeWorkflowStem(draft);
    if (!isValidWorkflowStem(name)) {
      setError(t("名称需以字母数字开头，仅含字母/数字/-/_"));
      return;
    }
    onConfirm(name);
  };

  return (
    <div className="modal-mask" role="presentation" data-testid={testId} onClick={onCancel}>
      <div
        className="modal wf-bind-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${testId}-title`}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id={`${testId}-title`}>{title}</h3>
        <label className="wf-inspector-row" style={{ marginTop: 8 }}>
          <span>{t("新名称")}</span>
          <input
            ref={inputRef}
            className="input input-mono"
            data-testid={`${testId}-input`}
            value={draft}
            spellCheck={false}
            onChange={(e) => {
              setDraft(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                onCancel();
              }
            }}
          />
        </label>
        {error && (
          <p className="wf-inspector-error" role="alert" data-testid={`${testId}-error`}>
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {t("取消")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid={`${testId}-confirm`}
            onClick={submit}
          >
            {confirmLabel ?? t("重命名")}
          </button>
        </div>
      </div>
    </div>
  );
}
