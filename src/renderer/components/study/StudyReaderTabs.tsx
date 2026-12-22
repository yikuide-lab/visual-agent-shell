import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useTranslation } from "../../i18n";
import { studySourceBasename } from "../../../shared/study-reader";

type Props = {
  paths: readonly string[];
  activePath: string | null;
  /** 有未发送草稿的标签（显示小圆点） */
  draftPaths?: ReadonlySet<string>;
  /** 各标签的翻译进度徽标（单行文案 + 是否失败）；失败徽标可点击重试 */
  badges?: Readonly<Record<string, { text: string; failed: boolean }>>;
  onBadgeRetry?: (path: string) => void;
  onSelect: (path: string) => void;
  /** 关闭一个或多个标签（批量一次回调，便于整体重开） */
  onClose: (paths: string[]) => void;
  onReorder: (from: number, to: number) => void;
};

type MenuState = { x: number; y: number; path: string } | null;

/** 研读多文档标签栏：点击切换、× / 中键关闭、拖动排序、右键批量关闭。 */
export function StudyReaderTabs({
  paths,
  activePath,
  draftPaths,
  badges,
  onBadgeRetry,
  onSelect,
  onClose,
  onReorder,
}: Props): React.JSX.Element {
  const t = useTranslation();
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const [menu, setMenu] = useState<MenuState>(null);
  /** 用 × 连续关闭时冻结标签宽度（像素），指针离开标签栏才恢复，下一个 × 仍落在指针下 */
  const [frozenWidth, setFrozenWidth] = useState<number | null>(null);
  const activeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activePath]);

  useEffect(() => {
    if (!menu) return;
    const close = (): void => setMenu(null);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  return (
    <>
      <div
        className="study-tabs"
        role="tablist"
        data-testid="study-reader-tabs"
        aria-label={t("文档标签")}
        onMouseLeave={() => setFrozenWidth(null)}
      >
        {paths.map((p, i) => {
          const active = p === activePath;
          const name = studySourceBasename(p);
          return (
            <div
              key={p}
              ref={active ? activeRef : undefined}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              draggable
              data-testid="study-reader-tab"
              data-active={active ? "true" : undefined}
              className={`study-tab${active ? " active" : ""}${dragOver === i && dragFrom !== i ? " drag-over" : ""}`}
              title={p}
              style={frozenWidth !== null ? { width: frozenWidth, flex: "0 0 auto" } : undefined}
              onClick={() => onSelect(p)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onClose([p]);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, path: p });
              }}
              onDragStart={(e) => {
                setDragFrom(i);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", p);
              }}
              onDragOver={(e) => {
                if (dragFrom === null) return;
                e.preventDefault();
                setDragOver(i);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragFrom !== null && dragFrom !== i) onReorder(dragFrom, i);
                setDragFrom(null);
                setDragOver(null);
              }}
              onDragEnd={() => {
                setDragFrom(null);
                setDragOver(null);
              }}
            >
              {draftPaths?.has(p) ? (
                <span className="study-tab-draft" aria-label={t("有未发送的草稿")} title={t("有未发送的草稿")} />
              ) : null}
              <span className="study-tab-title">{name}</span>
              {badges?.[p] ? (
                badges[p]!.failed ? (
                  <button
                    type="button"
                    className="study-tab-badge failed"
                    data-testid="study-tab-badge"
                    title={t("翻译失败，点击重试")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onBadgeRetry?.(p);
                    }}
                  >
                    {t("重试")}
                  </button>
                ) : (
                  <span className="study-tab-badge" data-testid="study-tab-badge" title={t("翻译进度")}>
                    {badges[p]!.text}
                  </span>
                )
              ) : null}
              <button
                type="button"
                className="study-tab-close"
                aria-label={t("关闭标签")}
                title={`${t("关闭标签")} (Cmd/Ctrl+W)`}
                data-testid="study-reader-tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  const tab = (e.currentTarget as HTMLElement).closest<HTMLElement>('[role="tab"]');
                  const w = tab?.getBoundingClientRect().width ?? 0;
                  if (w > 0 && paths.length > 1) setFrozenWidth(Math.round(w));
                  onClose([p]);
                }}
              >
                <X size={11} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
      {menu ? (
        <div
          className="study-nav-menu"
          role="menu"
          data-testid="study-reader-tab-menu"
          style={{ left: menu.x, top: menu.y }}
        >
          {[
            { id: "one", label: t("关闭标签"), paths: [menu.path] },
            {
              id: "others",
              label: t("关闭其他标签"),
              paths: paths.filter((p) => p !== menu.path),
            },
            {
              id: "right",
              label: t("关闭右侧标签"),
              paths: paths.slice(paths.indexOf(menu.path) + 1),
            },
          ].map((it) => (
            <button
              key={it.id}
              type="button"
              role="menuitem"
              className="study-nav-menu-item"
              data-testid={`study-reader-tab-menu-${it.id}`}
              disabled={it.paths.length === 0}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                setMenu(null);
                onClose(it.paths);
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
