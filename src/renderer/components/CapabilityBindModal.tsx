import { useRef, useState } from "react";
import { useStore } from "../store";
import {
  DIFFICULTY_TIERS,
  type DifficultyTier,
  type WorkflowCapabilityBinding,
} from "../../shared/workflow-settings";
import { BindingModelsEditor } from "./BindingModelsEditor";
import { useTranslation } from "../i18n";
import { renderReasonParts } from "../../shared/route-suggest";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

const TIER_LABEL: Record<DifficultyTier, string> = {
  easy: "简单",
  standard: "标准",
  hard: "困难",
};

type CapDraft = {
  difficulty: DifficultyTier;
  models: string[];
};

/**
 * 首次运行：把概念能力（CWF）绑到本机物理模型（PWF）。
 * 写回格式：{ capability, difficulty, models[] }。
 * 深度编辑以节点配置为权威面；本弹窗仅启动闸门确认。
 */
export function CapabilityBindModal() {
  const t = useTranslation();
  const prompt = useStore((s) => s.capabilityBindPrompt);
  const resolveBind = useStore((s) => s.resolveCapabilityBind);
  const openMachine = useStore((s) => s.openWorkflowMachineSettings);
  const [draft, setDraft] = useState<Record<string, CapDraft>>({});
  const modalRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(modalRef, Boolean(prompt));

  if (!prompt) return null;

  const entryFor = (cap: string): CapDraft => {
    const existing = draft[cap];
    if (existing) return existing;
    const fallback = prompt.defaults[cap] || prompt.routes[0]?.value || "";
    return {
      difficulty: "standard",
      models: fallback.includes("/") ? [fallback] : [],
    };
  };

  const patch = (cap: string, next: Partial<CapDraft>) => {
    setDraft((d) => {
      const existing = d[cap];
      const fallback = prompt.defaults[cap] || prompt.routes[0]?.value || "";
      const base: CapDraft = existing ?? {
        difficulty: "standard",
        models: fallback.includes("/") ? [fallback] : [],
      };
      return { ...d, [cap]: { ...base, ...next } };
    });
  };

  const confirm = (): void => {
    const bindings: WorkflowCapabilityBinding[] = [];
    for (const cap of prompt.capabilities) {
      const entry = entryFor(cap);
      const models = entry.models.filter((m) => m.includes("/"));
      if (models.length === 0) return;
      bindings.push({
        capability: cap,
        difficulty: entry.difficulty,
        models,
      });
    }
    resolveBind({ kind: "confirmed", bindings });
    setDraft({});
  };

  const goMachineSettings = (): void => {
    resolveBind({ kind: "cancelled" });
    setDraft({});
    openMachine();
  };

  return (
    <div className="modal-mask" role="presentation" onClick={() => resolveBind({ kind: "cancelled" })}>
      <div
        ref={modalRef}
        className="modal wf-bind-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-bind-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="wf-bind-title">{t("绑定能力到模型")}</h3>
        <p className="setting-desc">
          {t("这些步骤使用 CWF capability。请为每个能力选择难度与有序模型候选（首条默认）；确认后写入工作流设置（PWF）。")}
        </p>
        <p className="setting-desc muted">
          {t("深度路由与意图档案请在节点配置中编辑；此处仅确认启动摘要。")}
          {" "}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="wf-bind-open-machine"
            onClick={goMachineSettings}
          >
            {t("打开节点配置")}
          </button>
        </p>
        {prompt.routes.length === 0 ? (
          <p className="setting-desc">{t("没有可用模型。请先在「设置 → 模型与套餐」启用提供方。")}</p>
        ) : (
          <ul className="wf-settings-bind-list">
            {prompt.capabilities.map((cap) => {
              const entry = entryFor(cap);
              const sug = prompt.suggestions?.[cap];
              return (
                <li
                  key={cap}
                  className="wf-settings-bind-row wf-settings-bind-row-multi"
                  data-testid={`bind-cap-${cap}`}
                >
                  <div className="wf-settings-bind-main">
                    <span className="wf-library-row-id">{cap}</span>
                    <select
                      className="input"
                      value={entry.difficulty}
                      aria-label={t("难度 {0}").replace("{0}", String(cap))}
                      data-testid={`bind-difficulty-${cap}`}
                      onChange={(e) =>
                        patch(cap, { difficulty: e.target.value as DifficultyTier })
                      }
                    >
                      {DIFFICULTY_TIERS.map((tier) => (
                        <option key={tier} value={tier}>
                          {t(TIER_LABEL[tier])} ({tier})
                        </option>
                      ))}
                    </select>
                  </div>
                  <BindingModelsEditor
                    models={entry.models}
                    routes={prompt.routes}
                    ariaPrefix={cap}
                    onChange={(models) => patch(cap, { models })}
                  />
                  {sug && (
                    <span className="wf-bind-suggest" data-testid={`bind-suggest-${cap}`}>
                      <span className="wf-bind-suggest-tag">
                        {t("推荐")} {renderReasonParts(sug.reasonParts, t)}
                      </span>
                      {entry.models[0] && entry.models[0] !== sug.model && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() =>
                            patch(cap, {
                              models: [
                                sug.model,
                                ...entry.models.filter((m) => m !== sug.model),
                              ],
                            })
                          }
                        >
                          {t("改回推荐")}
                        </button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={() => resolveBind({ kind: "cancelled" })}>
            {t("取消")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={prompt.routes.length === 0}
            data-testid="wf-bind-confirm"
            onClick={confirm}
          >
            {t("记住并继续")}
          </button>
        </div>
      </div>
    </div>
  );
}
