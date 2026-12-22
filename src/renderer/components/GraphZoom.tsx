import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { GripVertical, Maximize2, ZoomIn, ZoomOut } from "lucide-react";

export interface WheelZoom {
  zoom: number;
  setZoom: (z: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  fit: () => void;
  /**
   * 把内容坐标矩形滚入可视区（不改缩放）。
   * padLeft/padRight 用于避开浮动/停靠属性面板遮挡。
   */
  ensureVisible: (
    rect: { x: number; y: number; w: number; h: number },
    opts?: { pad?: number; padLeft?: number; padRight?: number; padBottom?: number },
  ) => void;
  /** 是否正在拖拽平移（供容器加 is-panning 样式；钩子内也会同步 class） */
  panning: boolean;
}

const DEFAULT_MIN = 0.3;
const DEFAULT_MAX = 3;
const STEP = 1.2;

/** 这些目标上的左键按下用于点选/连线，不启动平移；中键仍可平移。 */
const NO_PAN_SELECTOR =
  '[data-graph-no-pan],button,a,input,textarea,select,.wf-birdseye-node-hit,.wf-graph-node-hit,.wf-dag-node,.wf-dag-handle,.wf-dag-edge,.graph-zoom-controls';

/**
 * 图视图滚轮缩放 + 拖拽平移：
 * - 滚轮以光标为锚点缩放，并同步修正容器滚动位置
 * - 左键在空白处拖动、或中键任意处拖动 → 平移（改 scrollLeft/Top）
 * 用原生非 passive 监听器接管 wheel，避免浏览器默认滚动/整页缩放。
 * 容器需 `position: relative; overflow: auto`，内容尺寸由 width/height × zoom + viewBox 缩放。
 */
export function useWheelZoom(
  containerRef: RefObject<HTMLElement | null>,
  contentSize: { w: number; h: number } | null,
  opts: { min?: number; max?: number } = {},
): WheelZoom {
  const min = opts.min ?? DEFAULT_MIN;
  const max = opts.max ?? DEFAULT_MAX;
  const [zoom, setZoomState] = useState(1);
  const [panning, setPanning] = useState(false);
  const zoomRef = useRef(1);
  const sizeW = contentSize?.w ?? 0;
  const sizeH = contentSize?.h ?? 0;

  const setZoomAt = useCallback(
    (next: number, anchor?: { x: number; y: number }) => {
      const el = containerRef.current;
      const clamped = Math.min(max, Math.max(min, next));
      const prev = zoomRef.current;
      if (Math.abs(clamped - prev) < 1e-4) return;
      const a = anchor ?? (el ? { x: el.clientWidth / 2, y: el.clientHeight / 2 } : { x: 0, y: 0 });
      const scrollLeft = el?.scrollLeft ?? 0;
      const scrollTop = el?.scrollTop ?? 0;
      const contentX = (scrollLeft + a.x) / prev;
      const contentY = (scrollTop + a.y) / prev;
      zoomRef.current = clamped;
      setZoomState(clamped);
      // 等新尺寸上屏后再校正滚动，保证锚点内容不位移
      requestAnimationFrame(() => {
        const node = containerRef.current;
        if (!node) return;
        node.scrollLeft = contentX * clamped - a.x;
        node.scrollTop = contentY * clamped - a.y;
      });
    },
    [containerRef, min, max],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const factor = Math.exp(-e.deltaY * 0.0015);
      setZoomAt(zoomRef.current * factor, anchor);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [containerRef, setZoomAt, sizeW, sizeH]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let active = false;
    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;

    const stopPan = (e?: PointerEvent) => {
      if (!active) return;
      active = false;
      setPanning(false);
      el.classList.remove("is-panning");
      if (e) {
        try {
          el.releasePointerCapture(e.pointerId);
        } catch {
          /* already released */
        }
      }
    };

    const startPan = (e: PointerEvent) => {
      active = true;
      startX = e.clientX;
      startY = e.clientY;
      originLeft = el.scrollLeft;
      originTop = el.scrollTop;
      setPanning(true);
      el.classList.add("is-panning");
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 1) {
        e.preventDefault();
        startPan(e);
        return;
      }
      if (e.button !== 0) return;
      const target = e.target;
      if (target instanceof Element && target.closest(NO_PAN_SELECTOR)) return;
      startPan(e);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!active) return;
      el.scrollLeft = originLeft - (e.clientX - startX);
      el.scrollTop = originTop - (e.clientY - startY);
    };

    const onPointerUp = (e: PointerEvent) => stopPan(e);
    const onLostCapture = () => stopPan();

    // 禁止中键默认自动滚动图标
    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("pointercancel", onPointerUp);
    el.addEventListener("lostpointercapture", onLostCapture);
    el.addEventListener("auxclick", onAuxClick);
    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("pointercancel", onPointerUp);
      el.removeEventListener("lostpointercapture", onLostCapture);
      el.removeEventListener("auxclick", onAuxClick);
      el.classList.remove("is-panning");
    };
  }, [containerRef, sizeW, sizeH]);

  const zoomIn = useCallback(() => setZoomAt(zoomRef.current * STEP), [setZoomAt]);
  const zoomOut = useCallback(() => setZoomAt(zoomRef.current / STEP), [setZoomAt]);
  const reset = useCallback(() => setZoomAt(1), [setZoomAt]);
  const fit = useCallback(() => {
    const el = containerRef.current;
    if (!el || sizeW <= 0 || sizeH <= 0) return;
    const pad = 24;
    const z = Math.min((el.clientWidth - pad) / sizeW, (el.clientHeight - pad) / sizeH);
    const clamped = Math.min(max, Math.max(min, z));
    zoomRef.current = clamped;
    setZoomState(clamped);
    requestAnimationFrame(() => {
      const node = containerRef.current;
      if (!node) return;
      node.scrollLeft = 0;
      node.scrollTop = 0;
    });
  }, [containerRef, sizeW, sizeH, min, max]);

  const ensureVisible = useCallback(
    (
      rect: { x: number; y: number; w: number; h: number },
      opts?: { pad?: number; padLeft?: number; padRight?: number; padBottom?: number },
    ) => {
      const el = containerRef.current;
      if (!el) return;
      const z = zoomRef.current;
      const pad = opts?.pad ?? 24;
      const padLeft = opts?.padLeft ?? pad;
      const padRight = opts?.padRight ?? pad;
      const padBottom = opts?.padBottom ?? pad;
      const viewW = Math.max(0, el.clientWidth - padLeft - padRight);
      const viewH = Math.max(0, el.clientHeight - pad - padBottom);
      if (viewW <= 0 || viewH <= 0) return;

      const left = rect.x * z;
      const top = rect.y * z;
      const right = (rect.x + rect.w) * z;
      const bottom = (rect.y + rect.h) * z;

      let nextLeft = el.scrollLeft;
      let nextTop = el.scrollTop;
      const visibleLeft = el.scrollLeft + padLeft;
      const visibleTop = el.scrollTop + pad;
      const visibleRight = el.scrollLeft + padLeft + viewW;
      const visibleBottom = el.scrollTop + pad + viewH;

      if (left < visibleLeft) nextLeft = left - padLeft;
      else if (right > visibleRight) nextLeft = right - padLeft - viewW;
      if (top < visibleTop) nextTop = top - pad;
      else if (bottom > visibleBottom) nextTop = bottom - pad - viewH;

      nextLeft = Math.max(0, nextLeft);
      nextTop = Math.max(0, nextTop);
      if (Math.abs(nextLeft - el.scrollLeft) < 1 && Math.abs(nextTop - el.scrollTop) < 1) return;
      el.scrollLeft = nextLeft;
      el.scrollTop = nextTop;
    },
    [containerRef],
  );

  return { zoom, setZoom: setZoomAt, zoomIn, zoomOut, reset, fit, ensureVisible, panning };
}

export interface GraphZoomPos {
  left: number;
  top: number;
}

function readStoredZoomPos(key: string): GraphZoomPos | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GraphZoomPos>;
    if (typeof parsed.left !== "number" || typeof parsed.top !== "number") return null;
    if (!Number.isFinite(parsed.left) || !Number.isFinite(parsed.top)) return null;
    return { left: parsed.left, top: parsed.top };
  } catch {
    return null;
  }
}

function writeStoredZoomPos(key: string, pos: GraphZoomPos): void {
  try {
    localStorage.setItem(key, JSON.stringify(pos));
  } catch {
    /* quota / private mode */
  }
}

function clampZoomPos(
  left: number,
  top: number,
  bar: DOMRect,
  parent: DOMRect,
): GraphZoomPos {
  const maxL = Math.max(0, parent.width - bar.width);
  const maxT = Math.max(0, parent.height - bar.height);
  return {
    left: Math.min(maxL, Math.max(0, left)),
    top: Math.min(maxT, Math.max(0, top)),
  };
}

/** 图缩放工具条（放大/百分比复位/缩小/适应）；左侧手柄可拖到自定义位置并持久化。 */
export function GraphZoomControls({
  zoom,
  zoomIn,
  zoomOut,
  reset,
  fit,
  /** localStorage key；不同宿主用不同 key 以免互相覆盖 */
  storageKey = "vas.graph-zoom-controls.pos",
}: Pick<WheelZoom, "zoom" | "zoomIn" | "zoomOut" | "reset" | "fit"> & {
  storageKey?: string;
}): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<GraphZoomPos | null>(() => readStoredZoomPos(storageKey));
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
  } | null>(null);

  const style: CSSProperties | undefined = pos
    ? { left: pos.left, top: pos.top, right: "auto" }
    : undefined;

  const onHandlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const root = rootRef.current;
    const parent = root?.offsetParent as HTMLElement | null;
    if (!root || !parent) return;
    e.preventDefault();
    e.stopPropagation();
    const parentRect = parent.getBoundingClientRect();
    const barRect = root.getBoundingClientRect();
    const originLeft = pos?.left ?? barRect.left - parentRect.left;
    const originTop = pos?.top ?? barRect.top - parentRect.top;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originLeft,
      originTop,
    };
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onHandlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    const root = rootRef.current;
    const parent = root?.offsetParent as HTMLElement | null;
    if (!drag || drag.pointerId !== e.pointerId || !root || !parent) return;
    e.preventDefault();
    const parentRect = parent.getBoundingClientRect();
    const barRect = root.getBoundingClientRect();
    const next = clampZoomPos(
      drag.originLeft + (e.clientX - drag.startX),
      drag.originTop + (e.clientY - drag.startY),
      barRect,
      parentRect,
    );
    setPos(next);
  };

  const endDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const root = rootRef.current;
    const parent = root?.offsetParent as HTMLElement | null;
    if (root && parent) {
      const parentRect = parent.getBoundingClientRect();
      const barRect = root.getBoundingClientRect();
      const placed = clampZoomPos(
        barRect.left - parentRect.left,
        barRect.top - parentRect.top,
        barRect,
        parentRect,
      );
      setPos(placed);
      writeStoredZoomPos(storageKey, placed);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`graph-zoom-controls${pos ? " is-placed" : ""}${dragging ? " is-dragging" : ""}`}
      role="group"
      aria-label="Zoom"
      data-graph-no-pan
      data-testid="graph-zoom-controls"
      style={style}
    >
      <button
        type="button"
        className="btn btn-ghost btn-icon graph-zoom-drag"
        title="Drag toolbar"
        aria-label="Drag zoom toolbar"
        data-testid="graph-zoom-drag"
        onPointerDown={onHandlePointerDown}
        onPointerMove={onHandlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <GripVertical size={13} />
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        title="Zoom out"
        aria-label="Zoom out"
        data-testid="graph-zoom-out"
        onClick={zoomOut}
      >
        <ZoomOut size={13} />
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-icon graph-zoom-value"
        title="Reset zoom"
        data-testid="graph-zoom-reset"
        onClick={reset}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        title="Zoom in"
        aria-label="Zoom in"
        data-testid="graph-zoom-in"
        onClick={zoomIn}
      >
        <ZoomIn size={13} />
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        title="Fit to view"
        aria-label="Fit to view"
        data-testid="graph-zoom-fit"
        onClick={fit}
      >
        <Maximize2 size={13} />
      </button>
    </div>
  );
}
