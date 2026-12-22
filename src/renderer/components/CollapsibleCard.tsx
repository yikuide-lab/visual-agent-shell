import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, type LucideIcon } from "lucide-react";
import { useTranslation } from "../i18n";

/**
 * 可折叠设置卡片：头部 = 图标 + 标题 +（展开时描述 / 卷起时一行摘要）+ 右侧状态区。
 * 卷起后只剩一行紧凑摘要，用于「节点配置 / 协作」等多卡片页面控制视觉高度。
 */
export function CollapsibleCard({
  icon: Icon,
  title,
  desc,
  summary,
  aside,
  defaultOpen = true,
  className,
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  /** 展开时标题下的说明 */
  desc?: ReactNode;
  /** 卷起时标题下的一行紧凑摘要 */
  summary?: ReactNode;
  /** 头部右侧状态区（状态 pill / 快捷操作），不触发折叠 */
  aside?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const t = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div
      className={`setting-card awf-node-card collapsible-card${open ? "" : " collapsed"}${className ? ` ${className}` : ""}`}
    >
      <header className="awf-node-head collapsible-head">
        <button
          type="button"
          className="collapsible-toggle"
          aria-expanded={open}
          title={open ? t("卷起面板") : t("展开面板")}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="collapsible-chev">
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
          <span className="awf-node-head-text">
            <h3>
              <Icon size={15} />
              {title}
            </h3>
            {open && desc ? <p>{desc}</p> : null}
            {!open && summary ? <p className="collapsible-summary">{summary}</p> : null}
          </span>
        </button>
        {aside ? <div className="collapsible-aside">{aside}</div> : null}
      </header>
      {open ? children : null}
    </div>
  );
}
