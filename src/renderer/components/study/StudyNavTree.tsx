import { useEffect, useRef, useState } from "react";
import { Bookmark } from "lucide-react";
import { useTranslation } from "../../i18n";
import {
  canIndent,
  canOutdent,
  deleteNavNodes,
  indentNavNodes,
  navRangeIds,
  outdentNavNodes,
  renameNavNode,
  restoreNavTitles,
  toggleNavKinds,
  type NavNode,
} from "../../../shared/study-nav-tree";

type Props = {
  nodes: readonly NavNode[];
  /** 当前页对应的节点 id（高亮） */
  activeId: string | null;
  onJump: (page: number) => void;
  /** 提交新的有效列表；removed 为被删除的节点（书签需同步移除） */
  onChange: (next: NavNode[], removed: NavNode[]) => void;
};

type MenuState = { x: number; y: number } | null;

/**
 * 目录 + 书签同树：F2 改名（Enter 保存 / Esc 取消）、右键菜单、Cmd/Ctrl/Shift 多选、Delete 批量删除。
 * 结构编辑全部走 study-nav-tree 的纯函数，保证先序与原文一致、无循环。
 */
export function StudyNavTree({ nodes, activeId, onJump, onChange }: Props): React.JSX.Element {
  const t = useTranslation();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [menu, setMenu] = useState<MenuState>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const editRef = useRef<HTMLInputElement>(null);

  // 节点集合变化后，丢弃已不存在的选中项
  useEffect(() => {
    setSelected((prev) => {
      const ids = new Set(nodes.map((n) => n.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [nodes]);

  useEffect(() => {
    if (editingId) editRef.current?.focus();
  }, [editingId]);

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

  const selectedNodes = nodes.filter((n) => selected.has(n.id));
  const hasSelection = selectedNodes.length > 0;
  const anyRenamed = selectedNodes.some((n) => n.title !== n.origTitle);

  const commit = (next: NavNode[]): void => {
    const keep = new Set(next.map((n) => n.id));
    onChange(
      next,
      nodes.filter((n) => !keep.has(n.id)),
    );
  };

  const startEdit = (id?: string): void => {
    const target =
      (id && nodes.find((n) => n.id === id)) ||
      (selectedNodes.length === 1 ? selectedNodes[0] : undefined);
    if (!target) return;
    setEditingId(target.id);
    setEditText(target.title);
    setMenu(null);
  };

  const saveEdit = (): void => {
    if (!editingId) return;
    const text = editText.trim();
    if (text) commit(renameNavNode(nodes, editingId, text));
    setEditingId(null);
    listRef.current?.focus();
  };

  const cancelEdit = (): void => {
    setEditingId(null);
    listRef.current?.focus();
  };

  const doDelete = (): void => {
    if (!hasSelection) return;
    commit(deleteNavNodes(nodes, selected));
    setSelected(new Set());
    setMenu(null);
  };

  const onRowClick = (e: React.MouseEvent, node: NavNode): void => {
    listRef.current?.focus();
    if (e.shiftKey && anchorId) {
      setSelected(new Set(navRangeIds(nodes, anchorId, node.id)));
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(node.id)) next.delete(node.id);
        else next.add(node.id);
        return next;
      });
      setAnchorId(node.id);
      return;
    }
    setSelected(new Set([node.id]));
    setAnchorId(node.id);
    onJump(node.page);
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (editingId) return;
    if (e.key === "F2") {
      e.preventDefault();
      startEdit();
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (hasSelection) {
        e.preventDefault();
        doDelete();
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected(new Set(nodes.map((n) => n.id)));
    } else if (e.key === "Escape") {
      setSelected(new Set());
    }
  };

  const menuItem = (
    label: string,
    action: () => void,
    opts: { disabled?: boolean; hint?: string; testid: string },
  ): React.JSX.Element => (
    <button
      type="button"
      role="menuitem"
      className="study-nav-menu-item"
      data-testid={opts.testid}
      disabled={opts.disabled}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => {
        action();
        setMenu(null);
      }}
    >
      <span>{label}</span>
      {opts.hint ? <span className="muted small">{opts.hint}</span> : null}
    </button>
  );

  return (
    <>
      <ul
        ref={listRef}
        className="study-toc-list study-nav-tree"
        data-testid="study-nav-tree"
        role="tree"
        aria-multiselectable="true"
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {nodes.map((node) => {
          const isSel = selected.has(node.id);
          return (
            <li
              key={node.id}
              role="treeitem"
              aria-level={node.depth + 1}
              aria-selected={isSel}
              data-nav-kind={node.kind}
              data-testid="study-nav-item"
            >
              {editingId === node.id ? (
                <input
                  ref={editRef}
                  className="input study-nav-edit"
                  style={{ marginLeft: node.depth * 12 }}
                  value={editText}
                  data-testid="study-nav-edit"
                  aria-label={t("改名")}
                  onChange={(e) => setEditText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    // Enter/Esc 之后输入框卸载会再触发 blur：用 DOM 标记去重，避免二次保存/Esc 后误保存
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.dataset.done = "1";
                      saveEdit();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.currentTarget.dataset.done = "1";
                      cancelEdit();
                    }
                    e.stopPropagation();
                  }}
                  onBlur={(e) => {
                    if (e.currentTarget.dataset.done === "1") return;
                    saveEdit();
                  }}
                />
              ) : (
                <button
                  type="button"
                  className={`study-toc-item${node.id === activeId ? " active" : ""}${isSel ? " selected" : ""}`}
                  style={{ paddingLeft: 8 + node.depth * 12 }}
                  onClick={(e) => onRowClick(e, node)}
                  onDoubleClick={() => startEdit(node.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!selected.has(node.id)) {
                      setSelected(new Set([node.id]));
                      setAnchorId(node.id);
                    }
                    setMenu({ x: e.clientX, y: e.clientY });
                  }}
                  title={node.title !== node.origTitle ? `${node.title}\n(${node.origTitle})` : node.title}
                >
                  <span className="study-toc-label">
                    {node.kind === "bookmark" ? (
                      <Bookmark size={11} aria-label={t("书签")} className="study-nav-kind-icon" />
                    ) : null}
                    {node.title}
                  </span>
                  <span className="muted small">{node.page}</span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {menu ? (
        <div
          className="study-nav-menu"
          role="menu"
          data-testid="study-nav-menu"
          style={{ left: menu.x, top: menu.y }}
        >
          {menuItem(t("改名"), () => startEdit(), {
            disabled: selectedNodes.length !== 1,
            hint: "F2",
            testid: "study-nav-menu-rename",
          })}
          {menuItem(t("恢复原名"), () => commit(restoreNavTitles(nodes, selected)), {
            disabled: !anyRenamed,
            testid: "study-nav-menu-restore",
          })}
          {menuItem(t("切换类型（目录/书签）"), () => commit(toggleNavKinds(nodes, selected)), {
            disabled: !hasSelection,
            testid: "study-nav-menu-kind",
          })}
          {menuItem(t("提升一级"), () => commit(outdentNavNodes(nodes, selected)), {
            disabled: !canOutdent(nodes, selected),
            testid: "study-nav-menu-outdent",
          })}
          {menuItem(t("移入前一项"), () => commit(indentNavNodes(nodes, selected)), {
            disabled: !canIndent(nodes, selected),
            testid: "study-nav-menu-indent",
          })}
          {menuItem(t("删除"), doDelete, {
            disabled: !hasSelection,
            hint: "Del",
            testid: "study-nav-menu-delete",
          })}
        </div>
      ) : null}
    </>
  );
}
