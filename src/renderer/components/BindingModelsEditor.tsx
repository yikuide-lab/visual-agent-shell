import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { WorkflowModelRoute } from "../../shared/workflow-settings";
import { ModelRouteSelect } from "./ModelRouteSelect";
import { useTranslation } from "../i18n";

/**
 * 绑定行内有序多模型编辑：首条为默认路由；可增删与上下移动。
 */
export function BindingModelsEditor({
  models,
  routes,
  onChange,
  disabled = false,
  ariaPrefix,
}: {
  models: string[];
  routes: WorkflowModelRoute[];
  onChange: (models: string[]) => void;
  disabled?: boolean;
  /** 无障碍前缀（如能力名） */
  ariaPrefix?: string;
}) {
  const t = useTranslation();
  const list = models.length > 0 ? models : [""];

  const setAt = (idx: number, value: string) => {
    const next = [...list];
    next[idx] = value;
    onChange(next.filter((m) => m.trim().length > 0));
  };

  const removeAt = (idx: number) => {
    if (list.length <= 1) {
      onChange([]);
      return;
    }
    onChange(list.filter((_, i) => i !== idx).filter((m) => m.trim().length > 0));
  };

  const move = (idx: number, delta: -1 | 1) => {
    const j = idx + delta;
    if (j < 0 || j >= list.length) return;
    const next = [...list];
    const tmp = next[idx]!;
    next[idx] = next[j]!;
    next[j] = tmp;
    onChange(next.filter((m) => m.trim().length > 0));
  };

  const addSlot = () => {
    const unused = routes.find((r) => !list.includes(r.value));
    onChange([...list.filter((m) => m.trim().length > 0), unused?.value ?? ""]);
  };

  return (
    <div className="wf-settings-models" data-testid="wf-binding-models">
      <p className="muted wf-settings-models-hint" data-testid="wf-binding-models-hint">
        {t("多模型按序 failover；可选 group:id 引用路由组（组内策略优先）。")}
      </p>
      {list.map((model, idx) => (
        <div key={`m-${idx}`} className="wf-settings-model-slot">
          {idx === 0 ? (
            <span className="wf-settings-model-default" title={t("首条为默认；失败时按后续候选 failover")}>
              {t("默认")}
            </span>
          ) : (
            <span className="wf-settings-model-rank" title={t("failover 候选")} aria-hidden>
              {idx + 1}
            </span>
          )}
          <ModelRouteSelect
            value={model}
            routes={routes}
            disabled={disabled}
            ariaLabel={
              ariaPrefix
                ? t("{0} 模型 {1}")
                    .replace("{0}", String(ariaPrefix))
                    .replace("{1}", String(idx + 1))
                : t("模型 {0}").replace("{0}", String(idx + 1))
            }
            onChange={(v) => setAt(idx, v)}
          />
          <div className="wf-settings-model-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={disabled || idx === 0}
              title={t("上移（更优先）")}
              aria-label={t("上移模型")}
              onClick={() => move(idx, -1)}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={disabled || idx >= list.length - 1}
              title={t("下移")}
              aria-label={t("下移模型")}
              onClick={() => move(idx, 1)}
            >
              <ArrowDown size={13} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={disabled || (list.length <= 1 && !model)}
              title={t("移除候选")}
              aria-label={t("移除模型")}
              onClick={() => removeAt(idx)}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-ghost btn-sm wf-settings-model-add"
        disabled={disabled || routes.length === 0}
        data-testid="wf-binding-model-add"
        onClick={addSlot}
      >
        <Plus size={13} /> {t("添加候选模型")}
      </button>
    </div>
  );
}
