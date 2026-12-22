import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export interface ChipSelectOption {
  value: string;
  label: string;
  /** 右侧次要说明（如 context window） */
  hint?: string;
  disabled?: boolean;
}

/**
 * 通用胶囊下拉：触发器 = icon + 当前标签 + ChevronDown；弹层 fixed，避免被 modal/滚动裁剪。
 * 视觉对齐 KernelSelect / composer-chip。
 */
export function ChipSelect({
  value,
  options,
  onChange,
  disabled = false,
  icon,
  emptyLabel,
  title,
  testId,
  className = "",
}: {
  value: string;
  options: ChipSelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  icon?: ReactNode;
  emptyLabel?: string;
  title?: string;
  testId?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const current = options.find((o) => o.value === value);
  const currentLabel = current?.label || (value ? value : emptyLabel) || "—";
  const navItems = options.filter((o) => !o.disabled);
  const navCount = navItems.length;

  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 220), 360);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const estHeight = 12 + Math.min(navCount, 10) * 34;
    const openUp = rect.bottom + Math.min(estHeight, 320) > window.innerHeight && rect.top > 280;
    setMenuPos({
      left,
      top: openUp ? Math.max(8, rect.top - Math.min(estHeight, 320)) : rect.bottom + 6,
      width,
    });
    setFocusIndex(Math.max(0, options.findIndex((o) => !o.disabled && o.value === value)));
  }, [open, value, navCount, options]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (
        !menuRef.current?.contains(e.target as Node) &&
        !triggerRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setFocusIndex((i) => {
          if (navItems.length === 0) return 0;
          const delta = e.key === "ArrowDown" ? 1 : -1;
          return (i + delta + navItems.length) % navItems.length;
        });
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const o = navItems[focusIndex];
        if (o) {
          onChange(o.value);
          setOpen(false);
        }
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, focusIndex, navItems, onChange]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`kernel-select chip-select ${open ? "open" : ""} ${className}`.trim()}
        disabled={disabled || options.length === 0}
        title={title ?? currentLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={testId}
        data-value={value}
        onClick={() => setOpen((v) => !v)}
      >
        {icon ? (
          <span className="kernel-select-icon" aria-hidden>
            {icon}
          </span>
        ) : null}
        <span className="kernel-select-name">{currentLabel}</span>
        {current?.hint ? <span className="kernel-proto-badge">{current.hint}</span> : null}
        <ChevronDown size={13} className={`kernel-select-caret ${open ? "up" : ""}`} />
      </button>

      {open && menuPos && (
        <div
          ref={menuRef}
          className="kernel-select-menu"
          role="listbox"
          data-testid={testId ? `${testId}-menu` : undefined}
          style={{ left: menuPos.left, top: menuPos.top, width: menuPos.width }}
        >
          <div className="kernel-chip-grid">
            {navItems.map((o, i) => (
              <button
                key={o.value || "__empty__"}
                type="button"
                role="option"
                aria-selected={o.value === value}
                className={`kernel-chip-option ${o.value === value ? "selected" : ""} ${i === focusIndex ? "focused" : ""}`}
                title={o.label}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                onMouseEnter={() => setFocusIndex(i)}
              >
                <span className="kernel-chip-label">{o.label}</span>
                {o.hint ? <span className="kernel-proto-badge">{o.hint}</span> : null}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
