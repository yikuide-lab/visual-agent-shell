import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronRight, GripVertical, Pin, PinOff, X } from "lucide-react";
import { PanelResizer, useResizableWidth } from "./Resizable";
import { useTranslation } from "../i18n";

export type InspectorPlacement = "dock" | "float";

const MODE_KEY = "vas.wfInspector.mode";
const FLOAT_KEY = "vas.wfInspector.float";
const COLLAPSE_KEY = "vas.wfInspector.collapsed";
const DOCK_DEFAULT = 220;
const DOCK_MIN = 180;
const DOCK_MAX = 360;
/** dock 卷起后只留窄轨，把横向空间还给画布 */
const DOCK_COLLAPSED_W = 40;
const FLOAT_DEFAULT = { left: 24, top: 24, width: 240, height: 320 };
const FLOAT_MIN_W = 200;
const FLOAT_MIN_H = 180;

interface FloatRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function readMode(): InspectorPlacement {
  if (typeof localStorage === "undefined") return "dock";
  try {
    return localStorage.getItem(MODE_KEY) === "float" ? "float" : "dock";
  } catch {
    return "dock";
  }
}

function writeMode(mode: InspectorPlacement): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* ignore */
  }
}

function readFloat(): FloatRect {
  if (typeof localStorage === "undefined") return { ...FLOAT_DEFAULT };
  try {
    const raw = localStorage.getItem(FLOAT_KEY);
    if (!raw) return { ...FLOAT_DEFAULT };
    const parsed = JSON.parse(raw) as Partial<FloatRect>;
    return {
      left: Number.isFinite(parsed.left) ? Number(parsed.left) : FLOAT_DEFAULT.left,
      top: Number.isFinite(parsed.top) ? Number(parsed.top) : FLOAT_DEFAULT.top,
      width: Number.isFinite(parsed.width) ? Number(parsed.width) : FLOAT_DEFAULT.width,
      height: Number.isFinite(parsed.height) ? Number(parsed.height) : FLOAT_DEFAULT.height,
    };
  } catch {
    return { ...FLOAT_DEFAULT };
  }
}

function writeFloat(rect: FloatRect): void {
  try {
    localStorage.setItem(FLOAT_KEY, JSON.stringify(rect));
  } catch {
    /* ignore */
  }
}

function readCollapsed(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    const raw = localStorage.getItem(COLLAPSE_KEY);
    if (raw === null) return false;
    return raw === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * 节点属性面板外壳：dock 固定到设计区右侧（可调宽），float 可拖动/缩放。
 * selectionBias：选中节点在画布左/右半区时，浮动面板自动摆到对侧，避免盖住节点。
 */
export function WorkflowInspectorShell({
  label,
  children,
  onClose,
  selectionBias = null,
  onDockWidthChange,
  onPlacementChange,
}: {
  label: string;
  children: ReactNode;
  onClose?: () => void;
  selectionBias?: "left" | "right" | null;
  onDockWidthChange?: (width: number) => void;
  onPlacementChange?: (mode: InspectorPlacement) => void;
}): JSX.Element {
  const t = useTranslation();
  const [mode, setMode] = useState<InspectorPlacement>(readMode);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [dockWidth, setDockWidth] = useResizableWidth("wfInspector", DOCK_DEFAULT, DOCK_MIN, DOCK_MAX);
  const [floatRect, setFloatRect] = useState<FloatRect>(readFloat);
  const rootRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
  } | null>(null);
  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originW: number;
    originH: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);

  const updateFloat = useCallback((patch: Partial<FloatRect>) => {
    setFloatRect((prev) => {
      const next = { ...prev, ...patch };
      writeFloat(next);
      return next;
    });
  }, []);

  /** 按选中节点偏向，把浮动面板摆到对侧，避免盖住编辑中的节点 */
  const placeFloatAwayFromSelection = useCallback(
    (bias: "left" | "right" | null, width: number, height: number) => {
      const root = rootRef.current;
      const parent = root?.offsetParent as HTMLElement | null;
      if (!parent) return;
      const parentRect = parent.getBoundingClientRect();
      const margin = 12;
      const preferRight = bias !== "right";
      const left = preferRight
        ? Math.max(margin, parentRect.width - width - margin)
        : margin;
      const top = margin;
      updateFloat({
        left: clamp(left, margin, Math.max(margin, parentRect.width - width - margin)),
        top: clamp(top, margin, Math.max(margin, parentRect.height - 48)),
        width,
        height,
      });
    },
    [updateFloat],
  );

  const setPlacement = useCallback(
    (next: InspectorPlacement) => {
      setMode(next);
      writeMode(next);
      if (next === "float") {
        requestAnimationFrame(() =>
          placeFloatAwayFromSelection(selectionBias, floatRect.width, floatRect.height),
        );
      }
    },
    [selectionBias, floatRect.width, floatRect.height, placeFloatAwayFromSelection],
  );

  const setCollapsedPersist = useCallback((next: boolean) => {
    setCollapsed(next);
    writeCollapsed(next);
  }, []);

  useEffect(() => {
    onDockWidthChange?.(collapsed && mode === "dock" ? DOCK_COLLAPSED_W : dockWidth);
  }, [dockWidth, collapsed, mode, onDockWidthChange]);

  useEffect(() => {
    onPlacementChange?.(mode);
  }, [mode, onPlacementChange]);

  useEffect(() => {
    if (mode !== "float" || !selectionBias) return;
    requestAnimationFrame(() =>
      placeFloatAwayFromSelection(selectionBias, floatRect.width, floatRect.height),
    );
    // 仅随选中偏向变化；拖动手动位置后若再选同侧节点不强制跳动（bias 变了才动）
    // eslint-disable-next-line react-hooks/exhaustive-deps -- floatRect 尺寸变化不自动重摆
  }, [mode, selectionBias, placeFloatAwayFromSelection]);

  const onDragDown = (e: ReactPointerEvent<HTMLButtonElement>): void => {
    if (mode !== "float" || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originLeft: floatRect.left,
      originTop: floatRect.top,
    };
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onDragMove = (e: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.preventDefault();
    const root = rootRef.current;
    const parent = root?.offsetParent as HTMLElement | null;
    if (!parent) return;
    const parentRect = parent.getBoundingClientRect();
    const nextLeft = drag.originLeft + (e.clientX - drag.startX);
    const nextTop = drag.originTop + (e.clientY - drag.startY);
    updateFloat({
      left: clamp(nextLeft, 8, Math.max(8, parentRect.width - floatRect.width - 8)),
      top: clamp(nextTop, 8, Math.max(8, parentRect.height - 48)),
    });
  };

  const endDrag = (e: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onResizeDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (mode !== "float" || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originW: floatRect.width,
      originH: floatRect.height,
    };
    setResizing(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onResizeMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== e.pointerId) return;
    e.preventDefault();
    const root = rootRef.current;
    const parent = root?.offsetParent as HTMLElement | null;
    const maxW = parent ? Math.max(FLOAT_MIN_W, parent.getBoundingClientRect().width - floatRect.left - 8) : 480;
    const maxH = parent ? Math.max(FLOAT_MIN_H, parent.getBoundingClientRect().height - floatRect.top - 8) : 640;
    updateFloat({
      width: clamp(resize.originW + (e.clientX - resize.startX), FLOAT_MIN_W, maxW),
      height: clamp(resize.originH + (e.clientY - resize.startY), FLOAT_MIN_H, maxH),
    });
  };

  const endResize = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== e.pointerId) return;
    resizeRef.current = null;
    setResizing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const floatStyle: CSSProperties | undefined =
    mode === "float"
      ? {
          left: floatRect.left,
          top: floatRect.top,
          width: floatRect.width,
          height: collapsed ? undefined : floatRect.height,
        }
      : { width: collapsed ? DOCK_COLLAPSED_W : dockWidth };

  return (
    <aside
      ref={rootRef}
      className={`wf-inspector-shell is-${mode}${collapsed ? " is-collapsed" : ""}${dragging ? " is-dragging" : ""}${resizing ? " is-resizing" : ""}`}
      style={floatStyle}
      aria-label={label}
      data-testid="wf-inspector-shell"
      data-placement={mode}
      data-collapsed={collapsed ? "1" : "0"}
    >
      {mode === "dock" && !collapsed ? (
        <PanelResizer
          width={dockWidth}
          setWidth={setDockWidth}
          side="right"
          min={DOCK_MIN}
          max={DOCK_MAX}
          defaultWidth={DOCK_DEFAULT}
          label={t("调整节点属性面板宽度")}
        />
      ) : null}
      <div className="wf-inspector-chrome">
        <button
          type="button"
          className="btn btn-ghost btn-icon wf-inspector-collapse"
          data-testid="wf-inspector-collapse"
          title={collapsed ? t("展开面板") : t("卷起面板")}
          aria-label={collapsed ? t("展开节点属性") : t("卷起节点属性")}
          aria-expanded={!collapsed}
          onClick={() => setCollapsedPersist(!collapsed)}
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </button>
        {mode === "float" && !collapsed ? (
          <button
            type="button"
            className="btn btn-ghost btn-icon wf-inspector-drag"
            title={t("拖动面板")}
            aria-label={t("拖动面板")}
            data-testid="wf-inspector-drag"
            onPointerDown={onDragDown}
            onPointerMove={onDragMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <GripVertical size={13} />
          </button>
        ) : null}
        <span className="wf-inspector-chrome-title">{label}</span>
        {!collapsed ? (
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={mode === "float" ? t("固定到面板") : t("浮动面板")}
            aria-label={mode === "float" ? t("固定到面板") : t("浮动面板")}
            data-testid="wf-inspector-placement"
            onClick={() => setPlacement(mode === "float" ? "dock" : "float")}
          >
            {mode === "float" ? <Pin size={13} /> : <PinOff size={13} />}
          </button>
        ) : null}
        {onClose ? (
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={t("关闭")}
            aria-label={t("关闭")}
            data-testid="wf-inspector-close"
            onClick={onClose}
          >
            <X size={13} />
          </button>
        ) : null}
      </div>
      {!collapsed ? <div className="wf-inspector-body">{children}</div> : null}
      {mode === "float" && !collapsed ? (
        <div
          className="wf-inspector-resize"
          role="separator"
          aria-label={t("调整节点属性面板大小")}
          title={t("调整节点属性面板大小")}
          data-testid="wf-inspector-resize"
          onPointerDown={onResizeDown}
          onPointerMove={onResizeMove}
          onPointerUp={endResize}
          onPointerCancel={endResize}
        />
      ) : null}
    </aside>
  );
}
