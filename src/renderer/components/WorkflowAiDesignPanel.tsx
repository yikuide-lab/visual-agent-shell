import { useState } from "react";
import { useStore } from "../store";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import { localizeEngineIssue } from "../../shared/workflow-engine-messages";
import { renderReasonParts } from "../../shared/route-suggest";
import { isDesignCostBias, type DesignCostBias } from "../../shared/model-pricing";

/**
 * 辅助 CWF 设计面板：自然语言生成/改写概念 YAML。
 * 开关由设计器工具栏统一放置。
 */
export function WorkflowAiDesignPanel({
  yaml,
  onApply,
  open,
}: {
  yaml: string;
  onApply: (next: string) => void;
  open: boolean;
}) {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const [prompt, setPrompt] = useState("");
  const [useCurrent, setUseCurrent] = useState(true);
  const costBias: DesignCostBias = isDesignCostBias(settings?.ui?.modelCostBias)
    ? settings!.ui.modelCostBias!
    : "balanced";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [validNote, setValidNote] = useState("");

  if (!open) return null;

  const setCostBias = (next: DesignCostBias): void => {
    if (!settings) return;
    void updateSettings({ ui: { ...settings.ui, modelCostBias: next } });
  };

  const generate = async (): Promise<void> => {
    if (!bridge?.workflowDesign || !prompt.trim()) return;
    setBusy(true);
    setError("");
    setValidNote("");
    try {
      const r = await bridge.workflowDesign({
        prompt: prompt.trim(),
        yaml: useCurrent && yaml.trim() ? yaml : undefined,
        mode: useCurrent && yaml.trim() ? "modify" : "create",
        costBias,
      });
      if (!r.ok || !r.yaml) {
        setError(r.error ?? t("生成失败"));
        return;
      }
      setDraft(r.yaml);
      if (r.validation && !r.validation.ok) {
        setValidNote(
          t("引擎校验未通过：{0}").replace(
            "{0}",
            String(
              r.validation.errors
                .map((e) => {
                  const loc = localizeEngineIssue(e);
                  return `${e.path}: ${renderReasonParts(loc.messageParts, t)}`;
                })
                .join(t("；"))
                .slice(0, 240),
            ),
          ),
        );
      } else {
        setValidNote(t("校验通过（概念 YAML，未写入物理 model）"));
      }
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wf-ai open" data-testid="wf-ai-panel">
      <div className="wf-ai-panel">
        <div className="wf-ai-compose">
          <textarea
            className="input wf-ai-prompt"
            rows={3}
            placeholder={t("描述要设计的工作流，例如：并行代码审查后汇总成 Markdown 报告并人工审批")}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="wf-ai-side">
            <label className="wf-ai-check">
              <input type="checkbox" checked={useCurrent} onChange={(e) => setUseCurrent(e.target.checked)} />
              {t("基于当前 YAML 改写")}
            </label>
            <div className="wf-ai-cost is-prominent" data-testid="wf-ai-cost-bias">
              <span className="wf-ai-cost-label">{t("成本偏向")}</span>
              <div className="wf-ai-cost-opts" role="group" aria-label={t("成本偏向")}>
                {(
                  [
                    ["cheap", t("便宜")],
                    ["balanced", t("中等")],
                    ["ignore", t("无需考虑成本")],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`wf-ai-cost-opt${costBias === value ? " active" : ""}`}
                    data-testid={`wf-ai-cost-${value}`}
                    aria-pressed={costBias === value}
                    onClick={() => setCostBias(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="muted wf-ai-cost-hint">{t("与设置「模型与套餐」成本偏向同步")}</span>
            </div>
            <div className="wf-ai-actions">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="wf-ai-generate"
                disabled={busy || !prompt.trim()}
                onClick={() => void generate()}
              >
                {busy ? t("生成中…") : t("生成")}
              </button>
              {draft && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    onApply(draft);
                    setDraft(null);
                  }}
                >
                  {t("应用到编辑器")}
                </button>
              )}
            </div>
          </div>
        </div>
        {error && <div className="wf-designer-msg">{translateNotice(locale, error)}</div>}
        {validNote && <div className="wf-designer-msg">{translateNotice(locale, validNote)}</div>}
        {draft && <pre className="wf-ai-draft">{draft}</pre>}
      </div>
    </div>
  );
}
