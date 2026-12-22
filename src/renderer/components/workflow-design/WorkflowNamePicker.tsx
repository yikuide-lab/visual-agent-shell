import type { RefObject } from "react";
import { ChevronDown, Globe, List } from "lucide-react";
import type { WorkflowScope } from "../../../shared/workflow-scope";
import { useTranslation } from "../../i18n";

/** 当前工作流名称 + 列表/下三角组合下拉，用于侧栏卷起时切换工作流。 */
export function WorkflowNamePicker({
  selected,
  names,
  open,
  setOpen,
  pickerRef,
  sideCollapsed,
  onPick,
  onExpandSide,
  scope,
}: {
  selected: string | null;
  names: string[];
  open: boolean;
  setOpen: (v: boolean) => void;
  pickerRef: RefObject<HTMLDivElement>;
  sideCollapsed: boolean;
  onPick: (name: string) => void;
  onExpandSide: () => void;
  /** 编辑作用域（rcvq）：global 时标题旁标注「全局」 */
  scope?: WorkflowScope;
}) {
  const t = useTranslation();
  return (
    <div className="wf-designer-title-group" ref={pickerRef}>
      <span className="wf-designer-name" data-testid="wf-designer-name">
        {selected ?? t("选择工作流")}
      </span>
      {/* 编辑作用域常驻标注：防止「以为在改项目、实际存进全局库」（rcvq） */}
      {scope === "global" ? (
        <span
          className="wf-designer-scope-badge"
          data-testid="wf-designer-scope-global"
          title={t("正在编辑全局工作流：保存会写入全局库，可在任意项目运行")}
        >
          <Globe size={11} /> {t("全局")}
        </span>
      ) : null}
      <button
        type="button"
        className={`btn btn-ghost btn-icon wf-designer-picker-btn${open ? " is-on" : ""}`}
        title={t("打开工作流列表")}
        aria-label={t("打开工作流列表")}
        aria-expanded={open}
        aria-haspopup="listbox"
        data-testid="wf-designer-workflow-picker"
        onClick={() => setOpen(!open)}
      >
        <List size={13} />
        <ChevronDown size={11} className={open ? "is-open" : undefined} />
      </button>
      {open ? (
        <div className="wf-designer-picker-menu" role="listbox" aria-label={t("打开工作流列表")}>
          {names.length === 0 ? (
            <div className="wf-designer-picker-empty">{t(".vca/workflows 为空")}</div>
          ) : (
            names.map((n) => (
              <button
                key={n}
                type="button"
                role="option"
                aria-selected={n === selected}
                className={`wf-designer-picker-item${n === selected ? " active" : ""}`}
                onClick={() => onPick(n)}
              >
                {n}
              </button>
            ))
          )}
          {sideCollapsed ? (
            <button type="button" className="wf-designer-picker-footer" onClick={onExpandSide}>
              {t("展开项目列表")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
