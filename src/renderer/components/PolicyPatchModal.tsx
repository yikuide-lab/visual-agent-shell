import { useStore } from "../store";
import { useTranslation } from "../i18n";

/** 对话控件式策略改进：待确认的 permissionMode 等（禁止静默大改）。 */
export function PolicyPatchModal() {
  const t = useTranslation();
  const patch = useStore((s) => s.pendingPolicyPatch);
  const resolve = useStore((s) => s.resolvePolicyPatch);
  if (!patch || patch.status !== "pending") return null;

  return (
    <div className="modal-mask" data-testid="policy-patch-modal">
      <div className="modal morph-patch-modal" role="dialog" aria-labelledby="policy-patch-title">
        <h2 id="policy-patch-title">{t("建议调整策略")}</h2>
        <p className="morph-patch-reason">{patch.reason || t("对话建议修改会话策略，确认后生效。")}</p>
        <pre className="morph-patch-json">{JSON.stringify(patch.proposed, null, 2)}</pre>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={() => resolve(false)}>
            {t("拒绝")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => resolve(true)}>
            {t("应用")}
          </button>
        </div>
      </div>
    </div>
  );
}
