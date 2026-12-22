import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useTranslation } from "../i18n";
import {
  WORKFLOW_PARAM_TEMPLATES,
  applyParamTemplate,
  paramsJsonFromRows,
  rowsFromParamsJson,
  type WorkflowParamRow,
  type WorkflowParamTemplateId,
} from "../../shared/workflow-param-form";

type Props = {
  value: string;
  onChange: (json: string) => void;
};

type Mode = "form" | "json";

/**
 * 工作流启动参数：默认键值表单 + 常用模板；可切换原始 JSON（高级）。
 */
export function WorkflowParamEditor({ value, onChange }: Props) {
  const t = useTranslation();
  const [mode, setMode] = useState<Mode>("form");
  const [rows, setRows] = useState<WorkflowParamRow[]>(() => rowsFromParamsJson(value) ?? []);
  const [jsonDraft, setJsonDraft] = useState(value);
  const [activeTemplate, setActiveTemplate] = useState<WorkflowParamTemplateId | null>(null);

  // 外部武装（再次提问）改写 value 时同步表单
  useEffect(() => {
    const parsed = rowsFromParamsJson(value);
    if (parsed) setRows(parsed);
    setJsonDraft(value.trim() ? value : "{}");
  }, [value]);

  const commitRows = (next: WorkflowParamRow[]) => {
    setRows(next);
    setActiveTemplate(null);
    onChange(paramsJsonFromRows(next));
  };

  const applyTemplate = (id: WorkflowParamTemplateId) => {
    const next = applyParamTemplate(id);
    setRows(next);
    setActiveTemplate(id);
    const json = paramsJsonFromRows(next);
    setJsonDraft(json);
    onChange(json);
  };

  const switchMode = (next: Mode) => {
    if (next === mode) return;
    if (next === "json") {
      setJsonDraft(paramsJsonFromRows(rows));
    } else {
      const parsed = rowsFromParamsJson(jsonDraft);
      if (parsed) {
        setRows(parsed);
        onChange(paramsJsonFromRows(parsed));
      } else {
        // 非法 JSON：留在 JSON 模式，由上层发送时再报错
        return;
      }
    }
    setMode(next);
  };

  return (
    <div className="wf-param-editor" data-testid="wf-param-editor">
      <div className="wf-param-editor-head">
        <div className="composer-popup-title">{t("启动参数（可选）")}</div>
        <div className="wf-param-mode" role="tablist" aria-label={t("参数编辑模式")}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "form"}
            className={`wf-param-mode-btn ${mode === "form" ? "active" : ""}`}
            data-testid="wf-param-mode-form"
            onClick={() => switchMode("form")}
          >
            {t("表单")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "json"}
            className={`wf-param-mode-btn ${mode === "json" ? "active" : ""}`}
            data-testid="wf-param-mode-json"
            onClick={() => switchMode("json")}
          >
            JSON
          </button>
        </div>
      </div>

      {mode === "form" ? (
        <>
          <div className="wf-param-templates" data-testid="wf-param-templates">
            <span className="composer-popup-note">{t("常用模板")}</span>
            {WORKFLOW_PARAM_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className={`wf-param-tpl ${activeTemplate === tpl.id ? "active" : ""}`}
                data-testid={`wf-param-tpl-${tpl.id}`}
                onClick={() => applyTemplate(tpl.id)}
              >
                {t(tpl.label)}
              </button>
            ))}
          </div>
          <div className="wf-param-rows">
            {rows.length === 0 && (
              <div className="composer-popup-note">{t("无额外参数；任务描述单独填写即可。")}</div>
            )}
            {rows.map((row, i) => (
              <div key={i} className="wf-param-row">
                <input
                  className="input"
                  placeholder={t("键（如 CONTEXT）")}
                  value={row.key}
                  aria-label={t("参数键")}
                  data-testid={`wf-param-key-${i}`}
                  onChange={(e) => {
                    const next = rows.map((r, j) => (j === i ? { ...r, key: e.target.value } : r));
                    commitRows(next);
                  }}
                />
                <input
                  className="input"
                  placeholder={t("值")}
                  value={row.value}
                  aria-label={t("参数值")}
                  data-testid={`wf-param-value-${i}`}
                  onChange={(e) => {
                    const next = rows.map((r, j) => (j === i ? { ...r, value: e.target.value } : r));
                    commitRows(next);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm wf-param-remove"
                  title={t("移除参数")}
                  aria-label={t("移除参数")}
                  data-testid={`wf-param-remove-${i}`}
                  onClick={() => commitRows(rows.filter((_, j) => j !== i))}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm wf-param-add"
            data-testid="wf-param-add"
            onClick={() => commitRows([...rows, { key: "", value: "" }])}
          >
            <Plus size={12} /> {t("添加参数")}
          </button>
        </>
      ) : (
        <textarea
          className="input input-mono"
          rows={3}
          placeholder='{"CONTEXT": "…"}'
          value={jsonDraft}
          data-testid="wf-param-json"
          onChange={(e) => {
            setJsonDraft(e.target.value);
            onChange(e.target.value);
          }}
        />
      )}
    </div>
  );
}
