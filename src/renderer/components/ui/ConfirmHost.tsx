import { useEffect, useState } from "react";
import { useTranslation } from "../../i18n";
import { Dialog } from "./Dialog";

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

type ConfirmListener = (req: PendingConfirm | null) => void;

const listeners = new Set<ConfirmListener>();
let activeReq: PendingConfirm | null = null;

function notifyListeners(): void {
  for (const fn of listeners) fn(activeReq);
}

/**
 * 主题一致的异步确认框（完全替代浏览器原生 window.confirm）。
 * 若当前环境未挂载 <ConfirmHost />（例如无宿主单测），安全返回 false 避免触发阻塞式原生弹窗。
 */
export function requestConfirm(opts: ConfirmOptions | string): Promise<boolean> {
  const normalized: ConfirmOptions = typeof opts === "string" ? { message: opts } : opts;
  if (listeners.size === 0) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    if (activeReq) {
      activeReq.resolve(false);
    }
    activeReq = { ...normalized, resolve };
    notifyListeners();
  });
}

export function ConfirmHost() {
  const t = useTranslation();
  const [req, setReq] = useState<PendingConfirm | null>(activeReq);

  useEffect(() => {
    const onUpdate: ConfirmListener = (next) => setReq(next);
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const finish = (ok: boolean): void => {
    const cur = activeReq;
    activeReq = null;
    notifyListeners();
    cur?.resolve(ok);
  };

  return (
    <Dialog
      open={Boolean(req)}
      onClose={() => finish(false)}
      title={req?.title ?? t("确认操作")}
      className="vas-confirm-dialog"
      testId="vas-confirm-dialog"
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vas-confirm-cancel"
            onClick={() => finish(false)}
          >
            {req?.cancelLabel ?? t("取消")}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${req?.danger ? "btn-danger" : "btn-primary"}`}
            data-testid="vas-confirm-ok"
            onClick={() => finish(true)}
          >
            {req?.confirmLabel ?? t("确定")}
          </button>
        </>
      }
    >
      <p className="vas-confirm-message">{req?.message}</p>
    </Dialog>
  );
}
