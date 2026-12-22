import { useStore } from "../store";
import { useTranslation } from "../i18n";

/** 对话控件式改进：待确认的形态 patch（禁止静默大改）。 */
export function MorphPatchModal() {
  const t = useTranslation();
  const patch = useStore((s) => s.pendingMorphPatch);
  const resolve = useStore((s) => s.resolveMorphPatch);
  if (!patch || patch.status !== "pending") return null;

  return (
    <div className="modal-mask" data-testid="morph-patch-modal">
      <div className="modal morph-patch-modal" role="dialog" aria-labelledby="morph-patch-title">
        <h2 id="morph-patch-title">{t("建议调整形态")}</h2>
        <p className="morph-patch-reason">{patch.reason || t("对话建议武装/还原模块，确认后生效。")}</p>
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
