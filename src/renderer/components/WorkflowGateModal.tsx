import { useEffect, useRef } from "react";
import { useStore, type SessionState } from "../store";
import { ShieldAlert } from "lucide-react";
import { useTranslation } from "../i18n";

/** approve/continue 语义的选项给主按钮，其余（reject/abort…）给危险按钮。 */
function isAffirmative(option: string): boolean {
  return /approv|allow|apply|continue|ok|yes|pass|joined|join|通过|批准|继续|应用|加入/i.test(option);
}

/**
 * 工作流 approval gate 弹窗：FIFO 队首展示（与权限弹窗同一交互语言），
 * 决议经 store.resolveGate → workflow/resolve_gate 送回内核，Run 随之继续/失败。
 */
export function WorkflowGateModal({ session }: { session?: SessionState }) {
  const t = useTranslation();
  const resolveGate = useStore((s) => s.resolveGate);
  const modalRef = useRef<HTMLDivElement>(null);
  // 旧测试工厂可能不带 workflow 字段；此处防御式取用
  const queue = session?.workflow?.gates ?? [];
  const gate = queue[0];
  const sessionId = session?.meta.sessionId;

  useEffect(() => {
    if (!gate) return;
    modalRef.current?.querySelector<HTMLElement>(".btn-primary")?.focus();
  }, [gate]);

  if (!session || !gate || sessionId === undefined) return null;

  return (
    <div className="modal-mask">
      <div className="modal gate-modal" ref={modalRef}>
        <h2>
          <ShieldAlert size={15} />{" "}
          {gate.stepId === "__budget__"
            ? t("预算超限")
            : gate.options.includes("joined") || /peer join|collab/i.test(gate.question)
              ? t("协作加入")
              : t("工作流审批")}{" "}
          · {gate.stepId}
        </h2>
        <p className="gate-question">{gate.question}</p>
        <ul className="gate-meta">
          <li>
            <code>{gate.runId}</code>
          </li>
          {gate.token && (
            <li>
              {t("令牌")} <code>{gate.token}</code>
            </li>
          )}
        </ul>
        <div className="permission-actions">
          {gate.options.map((o) => (
            <button
              key={o}
              className={`btn ${isAffirmative(o) ? "btn-primary" : "btn-danger"}`}
              onClick={() => void resolveGate(sessionId, gate.id, o)}
            >
              {o}
            </button>
          ))}
        </div>
        <p className="permission-note">
          {t("运行已暂停，等待你确认后继续。")}
          {queue.length > 1 && ` ${t("队列中还有 {count} 个待审批。")}`.replace("{count}", String(queue.length - 1))}
        </p>
      </div>
    </div>
  );
}
