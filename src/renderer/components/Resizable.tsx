import { useCallback, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "../i18n";

const STORAGE_PREFIX = "vas.panelWidth.";

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * 面板宽度状态：初值读 localStorage，set 时按 [min,max] 收敛并落盘。
 * key 建议用稳定短名（如 "sidebar" / "filePanel"）。
 */
export function useResizableWidth(
  key: string,
  defaultWidth: number,
  min = 200,
  max = 900,
): [number, (w: number) => void] {
  const [width, setWidth] = useState<number>(() => {
    if (typeof localStorage === "undefined") return defaultWidth;
    try {
      const raw = localStorage.getItem(STORAGE_PREFIX + key);
      const n = raw ? Number(raw) : NaN;
      return Number.isFinite(n) ? clamp(n, min, max) : defaultWidth;
    } catch {
      return defaultWidth;
    }
  });
  const set = useCallback(
    (w: number) => {
      const next = clamp(Math.round(w), min, max);
      setWidth(next);
      try {
        localStorage.setItem(STORAGE_PREFIX + key, String(next));
      } catch {
        /* localStorage 不可用时忽略（仅本次会话生效） */
      }
    },
    [key, min, max],
  );
  return [width, set];
}

/**
 * 面板宽度拖拽分隔条（绝对定位贴合面板边缘）。
 * side="left"：面板在分隔条左侧，向右拖增宽；side="right"：面板在右侧，向左拖增宽。
 * 支持双击复位默认宽度、方向键微调（Shift 加速）。
 */
export function PanelResizer({
  width,
  setWidth,
  side,
  min = 200,
  max = 900,
  defaultWidth,
  label = "Resize panel",
}: {
  width: number;
  setWidth: (w: number) => void;
  side: "left" | "right";
  min?: number;
  max?: number;
  defaultWidth?: number;
  label?: string;
}): JSX.Element {
  const start = useRef<{ x: number; w: number } | null>(null);
  const [active, setActive] = useState(false);

  const resizeBy = (delta: number): void => {
    setWidth(clamp(side === "left" ? width + delta : width - delta, min, max));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    start.current = { x: e.clientX, w: width };
    setActive(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!start.current) return;
    const delta = e.clientX - start.current.x;
    setWidth(side === "left" ? start.current.w + delta : start.current.w - delta);
  };

  const finish = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!start.current) return;
    start.current = null;
    setActive(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = e.shiftKey ? 32 : 8;
    // resizeBy 已按面板侧向取反：左移分隔条 = 左侧面板收窄 / 右侧面板增宽
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      resizeBy(-step);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      resizeBy(step);
    } else if (e.key === "Home" && defaultWidth !== undefined) {
      e.preventDefault();
      setWidth(defaultWidth);
    }
  };

  return (
    <div
      className={`panel-resizer ${side}${active ? " active" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={() => {
        if (defaultWidth !== undefined) setWidth(defaultWidth);
      }}
      onKeyDown={onKeyDown}
    />
  );
}

/**
 * 瀑布流子面板：固定宽度可拖拽（不挤压同级），父容器 flex-wrap 时放不下自动换行。
 * fullWidth 时占满一行（如运行策略通栏）。
 */
export function FlowTile({
  storageKey,
  defaultWidth,
  min = 280,
  max = 1200,
  fullWidth = false,
  className,
  children,
}: {
  storageKey: string;
  defaultWidth: number;
  min?: number;
  max?: number;
  fullWidth?: boolean;
  className?: string;
  children: ReactNode;
}): JSX.Element {
  const t = useTranslation();
  const [width, setWidth] = useResizableWidth(storageKey, defaultWidth, min, max);
  if (fullWidth) {
    return (
      <div
        className={`wf-machine-tile is-full${className ? ` ${className}` : ""}`}
        data-testid={`wf-flow-tile-${storageKey}`}
      >
        {children}
      </div>
    );
  }
  return (
    <div
      className={`wf-machine-tile${className ? ` ${className}` : ""}`}
      style={{ width, flex: `0 0 ${width}px` }}
      data-testid={`wf-flow-tile-${storageKey}`}
    >
      {children}
      <PanelResizer
        width={width}
        setWidth={setWidth}
        side="left"
        min={min}
        max={max}
        defaultWidth={defaultWidth}
        label={t("调整面板宽度")}
      />
    </div>
  );
}
