import { useEffect, useId, useRef, type ReactNode } from "react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  testId?: string;
  closeOnBackdrop?: boolean;
}

const FOCUSABLE_FIRST =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * 统一可访问弹窗原语：
 * - role="dialog" + aria-modal="true" + aria-labelledby
 * - 打开时自动把焦点移入弹窗首个可聚焦元素
 * - Tab / Shift+Tab 闭环焦点陷阱，关闭时自动归还焦点给触发元素
 * - Esc 键关闭
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  className = "",
  testId,
  closeOnBackdrop = true,
}: DialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useModalFocusTrap(panelRef, open);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (panel) {
      const first = panel.querySelector<HTMLElement>(FOCUSABLE_FIRST);
      (first ?? panel).focus({ preventScroll: true });
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="vas-dialog-backdrop"
      data-testid={testId ? `${testId}-backdrop` : undefined}
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`modal vas-dialog${className ? ` ${className}` : ""}`}
        data-testid={testId}
      >
        <h2 id={titleId} className="vas-dialog-title">
          {title}
        </h2>
        <div className="vas-dialog-body">{children}</div>
        {footer && <div className="vas-dialog-footer">{footer}</div>}
      </div>
    </div>
  );
}
