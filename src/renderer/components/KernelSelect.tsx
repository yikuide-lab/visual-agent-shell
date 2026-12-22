import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import type { KernelAvailability, KernelId } from "../../shared/protocol";
import { sortKernelsForUi } from "../../shared/kernels";
import { kernelInstallHint } from "../../shared/kernel-install-hint";
import { ChevronDown } from "lucide-react";
import { kernelVisual } from "./KernelChips";
import { useTranslation } from "../i18n";

/**
 * 内核单行胶囊下拉：触发器是选中内核的胶囊卡片，弹层是胶囊列表。
 * 取代侧栏展开列表 / 顶栏原生 select —— 一行占位，选中态即胶囊展示。
 * 弹层 fixed 定位（按触发器 rect），避免被侧栏滚动容器裁剪。
 */

const PROTO_LABEL: Record<KernelAvailability["protocol"], string> = {
  acp: "ACP",
  "pi-rpc": "PI",
  "claude-stream": "Claude",
  "codex-json": "Codex",
  "gemini-cli": "CLI",
  builtin: "内置",
  "workflow-acp": "工作流",
};

export function KernelSelect({
  value,
  onChange,
  disabled = false,
  title,
  /** 若给定，仅展示这些内核（评审确认等场景）；仍尊重 available / 非内部过滤 */
  allowKernels,
  testId,
  hideUnavailable = false,
}: {
  value: KernelId | null;
  onChange: (kernel: KernelId) => void;
  disabled?: boolean;
  title?: string;
  allowKernels?: readonly KernelId[];
  testId?: string;
  /** 为 true 时不展示「未安装」分组（候选已收窄时用） */
  hideUnavailable?: boolean;
}) {
  const t = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const [hintKernel, setHintKernel] = useState<string | null>(null);

  const allow = useMemo(
    () => (allowKernels && allowKernels.length > 0 ? new Set(allowKernels) : null),
    [allowKernels],
  );

  // 排序：workflow → llm → 其余
  const available = useMemo(
    () =>
      sortKernelsForUi(
        kernels.filter(
          (k) =>
            k.available &&
            (!allow || allow.has(k.kernel)),
        ),
      ),
    [kernels, allow],
  );
  const unavailable = useMemo(
    () =>
      hideUnavailable
        ? []
        : sortKernelsForUi(
            kernels.filter(
              (k) =>
                !k.available &&
                (!allow || allow.has(k.kernel)),
            ),
          ),
    [kernels, allow, hideUnavailable],
  );
  const current = value ? kernels.find((k) => k.kernel === value) : undefined;
  // 触发器兜底：未预选、探测列表尚未到达，或值不在列表（如归档会话的历史内核）
  const currentLabel = value ? t(current?.label ?? String(value)) : t("选择可用内核");
  const currentOk = current ? current.available : true;
  const currentVisual = kernelVisual(value ?? "custom:unset");
  const CurrentIcon = currentVisual.icon;

  // 可聚焦项 = 可用内核（键盘导航只走可选项）
  const navItems = available;

  // 弹层定位（打开时按触发器 rect；fixed 防裁剪）
  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    // 适度宽度：跟随触发器但限定区间；竖向列表不横向扩张
    const width = Math.min(Math.max(rect.width, 240), 340);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const estHeight = 46 + navItems.length * 32 + (unavailable.length > 0 ? 30 + unavailable.length * 30 : 0);
    const openUp = rect.bottom + Math.min(estHeight, 340) > window.innerHeight && rect.top > 340;
    setMenuPos({
      left,
      top: openUp ? Math.max(8, rect.top - Math.min(estHeight, 340)) : rect.bottom + 6,
      width,
    });
    setFocusIndex(Math.max(0, navItems.findIndex((k) => k.kernel === value)));
  }, [open, value, navItems, unavailable.length]);

  // Esc / 点击外部关闭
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
        const k = navItems[focusIndex];
        if (k) {
          onChange(k.kernel);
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

  const pick = (k: KernelId): void => {
    onChange(k);
    setOpen(false);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`kernel-select ${open ? "open" : ""}`}
        disabled={disabled}
        title={title ?? currentLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={testId}
        data-value={value ?? ""}
        onClick={() => setOpen((v) => !v)}
      >
        <span
          className={`kernel-select-icon ${currentOk ? "" : "off"}`}
          style={{ color: currentVisual.color }}
          aria-hidden
        >
          <CurrentIcon size={14} />
        </span>
        <span className="kernel-select-name">{currentLabel}</span>
        {current && (() => {
          const proto = t(PROTO_LABEL[current.protocol] ?? current.protocol);
          return proto.toLowerCase() !== currentLabel.toLowerCase() ? (
            <span className="kernel-proto-badge">{proto}</span>
          ) : null;
        })()}
        <ChevronDown size={13} className={`kernel-select-caret ${open ? "up" : ""}`} />
      </button>
      {hintKernel ? (
        <p className="kernel-install-hint" data-testid="kernel-install-hint">
          {t(kernelInstallHint(hintKernel, kernels.find((k) => k.kernel === hintKernel)?.hint))}
        </p>
      ) : null}

      {open && menuPos && (
        <div
          ref={menuRef}
          className="kernel-select-menu"
          role="listbox"
          style={{ left: menuPos.left, top: menuPos.top, width: menuPos.width }}
        >
          <div className="kernel-chip-grid">
            {navItems.map((k, i) => {
              const v = kernelVisual(k.kernel);
              const Icon = v.icon;
              return (
                <button
                  key={k.kernel}
                  type="button"
                  role="option"
                  aria-selected={k.kernel === value}
                  className={`kernel-chip-option ${k.kernel === value ? "selected" : ""} ${i === focusIndex ? "focused" : ""}`}
                  title={`${t(k.label)} (${k.protocol})`}
                  onClick={() => pick(k.kernel)}
                  onMouseEnter={() => setFocusIndex(i)}
                >
                  <span className="kernel-select-icon" style={{ color: v.color }} aria-hidden>
                    <Icon size={14} />
                  </span>
                  <span className="kernel-chip-label">{t(k.label)}</span>
                  {(() => {
                    const proto = t(PROTO_LABEL[k.protocol] ?? k.protocol);
                    return proto.toLowerCase() !== t(k.label).toLowerCase() ? (
                      <span className="kernel-proto-badge">{proto}</span>
                    ) : null;
                  })()}
                </button>
              );
            })}
          </div>
          {unavailable.length > 0 && (
            <div className="kernel-select-group">
              <div className="kernel-select-group-title">{t("未安装（")}{unavailable.length}）</div>
              <div className="kernel-chip-grid muted">
                {unavailable.map((k) => {
                  const v = kernelVisual(k.kernel);
                  const Icon = v.icon;
                  return (
                    <button
                      key={k.kernel}
                      type="button"
                      role="option"
                      aria-selected={hintKernel === k.kernel}
                      className="kernel-chip-option unavailable"
                      title={kernelInstallHint(k.kernel, k.hint)}
                      data-testid={`kernel-unavailable-${k.kernel}`}
                      onClick={() => setHintKernel(k.kernel)}
                    >
                      <span className="kernel-select-icon off" style={{ color: v.color }} aria-hidden>
                        <Icon size={14} />
                      </span>
                      <span className="kernel-chip-label">{t(k.label)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
