import { useRef } from "react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

/** 主进程 app:quit-request：有进行中任务时的退出确认。 */
export function QuitConfirmModal() {
  const t = useTranslation();
  const quitConfirm = useStore((s) => s.quitConfirm);
  const busy = useStore((s) => s.quitConfirmBusy);
  const cancel = useStore((s) => s.cancelQuitConfirm);
  const confirm = useStore((s) => s.confirmQuitAndExit);
  const modalRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(modalRef, Boolean(quitConfirm));
  if (!quitConfirm) return null;

  return (
    <div className="modal-mask" data-testid="quit-confirm-modal">
      <div
        ref={modalRef}
        className="modal quit-confirm-modal"
        role="dialog"
        aria-labelledby="quit-confirm-title"
        aria-busy={busy}
      >
        <h2 id="quit-confirm-title">{t("仍有任务在执行")}</h2>
        <p>{t("关闭应用将中断下列进行中的任务。确定终止并退出吗？")}</p>
        {quitConfirm.labels.length > 0 && (
          <ul className="quit-confirm-list" data-testid="quit-confirm-labels">
            {quitConfirm.labels.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="quit-confirm-cancel"
            disabled={busy}
            onClick={() => cancel()}
          >
            {t("继续工作")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="quit-confirm-proceed"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? t("正在终止并保存…") : t("终止并退出")}
          </button>
        </div>
      </div>
    </div>
  );
}
