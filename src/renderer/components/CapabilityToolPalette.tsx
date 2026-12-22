/**
 * 设计器左侧「能力工具」页签：模型 / MCP / 技能 / 工具 / 通知 / 知识。
 *
 * 只负责筛选、分组、拖拽载荷与无障碍“添加”按钮；目录由主进程构建，
 * 落点判定与 YAML 改动在设计控件（WorkflowDesignControl）里完成。
 */
import { useMemo, useState, type DragEvent } from "react";
import {
  BookMarked,
  BookOpen,
  Cpu,
  Plug,
  RefreshCw,
  Search,
  UserRound,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import {
  CAPABILITY_TOOL_DND_TYPE,
  capabilityToolKindLabel,
  filterCapabilityTools,
  groupCapabilityTools,
  toDragPayload,
  type CapabilityToolCatalogSnapshot,
  type CapabilityToolEntry,
  type CapabilityToolKind,
} from "../../shared/capability-tool-catalog";
import { useTranslation } from "../i18n";

const KIND_ICON: Record<CapabilityToolKind, LucideIcon> = {
  model: Cpu,
  mcp: Plug,
  skill: BookOpen,
  tool: Wrench,
  knowledge: BookMarked,
  workflow: Workflow,
  agent: UserRound,
};

const AVAILABILITY_CLASS: Record<CapabilityToolEntry["availability"], string> = {
  ready: "is-ready",
  "needs-config": "is-needs-config",
  disabled: "is-disabled",
};

export interface CapabilityToolPaletteProps {
  catalog: CapabilityToolCatalogSnapshot | null;
  loading?: boolean;
  /** 工作流目录里的领域（用于 chips）；缺省只用目录自带 facets。 */
  domains?: readonly { id: string; title: string }[];
  /** 当前工作流领域：作为默认 chip 的提示（不强制过滤）。 */
  workflowDomain?: string;
  onRefresh?: () => void;
  onDragStart?: (entry: CapabilityToolEntry) => void;
  onDragEnd?: () => void;
  /** 键盘/点击添加（不依赖 HTML5 DnD）。 */
  onAdd?: (entry: CapabilityToolEntry) => void;
}

export function CapabilityToolPalette({
  catalog,
  loading,
  domains,
  workflowDomain,
  onRefresh,
  onDragStart,
  onDragEnd,
  onAdd,
}: CapabilityToolPaletteProps) {
  const t = useTranslation();
  const [text, setText] = useState("");
  const [domain, setDomain] = useState<string>("all");
  const [onlyReady, setOnlyReady] = useState(false);

  const entries = useMemo(() => catalog?.entries ?? [], [catalog]);
  const domainChips = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of domains ?? []) map.set(d.id, d.title);
    for (const d of catalog?.domains ?? []) if (!map.has(d.id)) map.set(d.id, d.title);
    return [...map.entries()].slice(0, 12);
  }, [catalog?.domains, domains]);

  const filtered = useMemo(
    () =>
      filterCapabilityTools(entries, {
        text,
        domainId: domain,
        availability: onlyReady ? "ready" : "all",
      }),
    [entries, text, domain, onlyReady],
  );
  const groups = useMemo(() => groupCapabilityTools(filtered), [filtered]);

  const handleDragStart = (event: DragEvent, entry: CapabilityToolEntry) => {
    const payload = toDragPayload(entry);
    event.dataTransfer.setData(CAPABILITY_TOOL_DND_TYPE, JSON.stringify(payload));
    event.dataTransfer.setData("text/plain", entry.title);
    event.dataTransfer.effectAllowed = "copy";
    onDragStart?.(entry);
  };

  return (
    <div className="wf-tool-palette" data-testid="wf-tool-palette">
      <label className="wf-tool-search">
        <Search size={12} aria-hidden />
        <input
          className="input"
          value={text}
          placeholder={t("搜索模型、MCP、技能、通知…")}
          data-testid="wf-tool-search"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="wf-tool-filters">
        <button
          type="button"
          className={`wf-tool-chip${onlyReady ? " active" : ""}`}
          data-testid="wf-tool-only-ready"
          aria-pressed={onlyReady}
          title={t("只看可用")}
          onClick={() => setOnlyReady((v) => !v)}
        >
          {t("只看可用")}
        </button>
        <button
          type="button"
          className="wf-tool-chip"
          title={t("刷新工具清单")}
          data-testid="wf-tool-refresh"
          onClick={() => onRefresh?.()}
        >
          <RefreshCw size={11} className={loading ? "spin" : undefined} />
        </button>
      </div>
      {domainChips.length > 0 ? (
        <div className="wf-tool-domains" role="tablist" aria-label={t("领域")}>
          <button
            type="button"
            role="tab"
            aria-selected={domain === "all"}
            className={`wf-tool-chip${domain === "all" ? " active" : ""}`}
            onClick={() => setDomain("all")}
          >
            {t("全部")}
          </button>
          {domainChips.map(([id, title]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={domain === id}
              className={`wf-tool-chip${domain === id ? " active" : ""}`}
              title={workflowDomain === id ? t("当前工作流领域") : title}
              onClick={() => setDomain(id)}
            >
              {t(title)}
            </button>
          ))}
        </div>
      ) : null}
      <div className="wf-tool-groups">
        {groups.length === 0 ? (
          <p className="wf-canvas-palette-hint" data-testid="wf-tool-empty">
            {loading ? t("加载中…") : t("没有匹配的工具")}
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.category} className="wf-tool-group" data-testid={`wf-tool-group-${group.category}`}>
              <h5>
                {t(group.category)}
                <span>{group.entries.length}</span>
              </h5>
              {group.entries.map((entry, index) => {
                const Icon = KIND_ICON[entry.kind] ?? Wrench;
                const testId = `wf-tool-item-${entry.kind}-${index}`;
                return (
                  <div
                    key={entry.id}
                    className={`wf-tool-item ${AVAILABILITY_CLASS[entry.availability]}`}
                    data-testid={testId}
                    data-tool-id={entry.id}
                    data-tool-kind={entry.kind}
                    draggable
                    title={`${entry.title} · ${capabilityToolKindLabel(entry.kind)}${
                      entry.summary ? ` · ${entry.summary}` : ""
                    }`}
                    onDragStart={(event) => handleDragStart(event, entry)}
                    onDragEnd={() => onDragEnd?.()}
                  >
                    <span className={`wf-tool-icon kind-${entry.kind}`} aria-hidden>
                      <Icon size={13} />
                    </span>
                    <span className="wf-tool-meta">
                      <span className="wf-tool-title">{entry.title}</span>
                      <span className="wf-tool-sub">
                        {entry.summary || capabilityToolKindLabel(entry.kind)}
                      </span>
                    </span>
                    <span className="wf-tool-badges">
                      {entry.availability !== "ready" ? (
                        <span className="wf-tool-badge">
                          {entry.availability === "needs-config" ? t("需配置") : t("禁用")}
                        </span>
                      ) : null}
                      {entry.tags.slice(0, 1).map((tag) => (
                        <span key={tag} className="wf-tool-badge is-tag">
                          {tag}
                        </span>
                      ))}
                    </span>
                    {onAdd ? (
                      <button
                        type="button"
                        className="wf-tool-add"
                        title={t("添加到画布")}
                        aria-label={`${t("添加到画布")}：${entry.title}`}
                        data-testid={`${testId}-add`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onAdd(entry);
                        }}
                      >
                        +
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
