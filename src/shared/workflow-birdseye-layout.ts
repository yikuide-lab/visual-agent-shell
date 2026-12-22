/**
 * 鸟瞰 DAG 排布：横向（秩从左到右）或纵向（秩从上到下），供右边栏竖长栏使用。
 */
import type { ConceptualStep } from "./workflow-cdm";
import { layerOf } from "./workflow-cdm";

export type BirdseyeFlow = "horizontal" | "vertical";
export type BirdseyeLayoutMode = "auto" | BirdseyeFlow;

export interface BirdseyeViewport {
  width: number;
  height: number;
}

export interface BirdseyeLayout {
  flow: BirdseyeFlow;
  w: number;
  h: number;
  NODE_W: number;
  NODE_H: number;
  positions: Map<string, { x: number; y: number }>;
  visibleSteps: ConceptualStep[];
}

const GAP_X = 28;
const GAP_Y = 22;

export function resolveBirdseyeFlow(
  mode: BirdseyeLayoutMode,
  viewport: BirdseyeViewport,
): BirdseyeFlow {
  if (mode !== "auto") return mode;
  if (viewport.width <= 0 || viewport.height <= 0) return "vertical";
  return viewport.height >= viewport.width * 1.05 ? "vertical" : "horizontal";
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function ranksOf(steps: ConceptualStep[]): Map<number, ConceptualStep[]> {
  const layers = layerOf(steps);
  const ranks = new Map<number, ConceptualStep[]>();
  for (const s of steps) {
    const d = layers.get(s.id) ?? 0;
    (ranks.get(d) ?? ranks.set(d, []).get(d)!).push(s);
  }
  return ranks;
}

export function layoutBirdseyeGraph(
  steps: ConceptualStep[],
  flow: BirdseyeFlow,
  viewport: BirdseyeViewport = { width: 0, height: 0 },
): BirdseyeLayout | null {
  if (steps.length === 0) return null;
  const ranks = ranksOf(steps);
  const maxRank = Math.max(...ranks.keys());
  const maxFan = Math.max(...[...ranks.values()].map((c) => c.length));

  const NODE_H = 56;
  const NODE_W =
    flow === "vertical" && viewport.width > 80
      ? clamp(Math.floor((viewport.width - GAP_X * 2 - Math.max(0, maxFan - 1) * 12) / Math.max(1, Math.min(maxFan, 3))), 120, 200)
      : 168;

  let w: number;
  let h: number;
  if (flow === "vertical") {
    w = Math.max(viewport.width > 0 ? viewport.width : 0, GAP_X * 2 + maxFan * NODE_W + Math.max(0, maxFan - 1) * 12);
    h = GAP_Y + (maxRank + 1) * (NODE_H + GAP_Y);
  } else {
    w = GAP_X + (maxRank + 1) * (NODE_W + GAP_X);
    h = Math.max(viewport.height > 0 ? Math.min(viewport.height, GAP_Y * 2 + maxFan * (NODE_H + GAP_Y)) : 0, GAP_Y + maxFan * (NODE_H + GAP_Y));
  }

  const positions = new Map<string, { x: number; y: number }>();
  for (const [rank, list] of ranks) {
    if (flow === "vertical") {
      const rowW = list.length * NODE_W + Math.max(0, list.length - 1) * 12;
      const startX = Math.max(GAP_X, (w - rowW) / 2);
      list.forEach((s, i) => {
        positions.set(s.id, {
          x: startX + i * (NODE_W + 12),
          y: GAP_Y + rank * (NODE_H + GAP_Y),
        });
      });
    } else {
      const colH = list.length * NODE_H + Math.max(0, list.length - 1) * GAP_Y;
      const startY = Math.max(GAP_Y, (h - colH) / 2);
      list.forEach((s, i) => {
        positions.set(s.id, {
          x: GAP_X + rank * (NODE_W + GAP_X),
          y: startY + i * (NODE_H + GAP_Y),
        });
      });
    }
  }

  return { flow, w, h, NODE_W, NODE_H, positions, visibleSteps: steps };
}

export function edgeAnchors(
  flow: BirdseyeFlow,
  from: { x: number; y: number },
  to: { x: number; y: number },
  nodeW: number,
  nodeH: number,
): { x1: number; y1: number; x2: number; y2: number } {
  if (flow === "vertical") {
    return {
      x1: from.x + nodeW / 2,
      y1: from.y + nodeH,
      x2: to.x + nodeW / 2,
      y2: to.y,
    };
  }
  return {
    x1: from.x + nodeW,
    y1: from.y + nodeH / 2,
    x2: to.x,
    y2: to.y + nodeH / 2,
  };
}

/** 把节点滚进鸟瞰视口（居中）；已可见则保持当前滚动。 */
export function scrollViewportToNode(input: {
  nodeX: number;
  nodeY: number;
  nodeW: number;
  nodeH: number;
  zoom: number;
  viewportW: number;
  viewportH: number;
  scrollLeft: number;
  scrollTop: number;
  contentW: number;
  contentH: number;
}): { left: number; top: number } {
  const slack = 8;
  const x = input.nodeX * input.zoom;
  const y = input.nodeY * input.zoom;
  const w = input.nodeW * input.zoom;
  const h = input.nodeH * input.zoom;
  const maxL = Math.max(0, input.contentW - input.viewportW);
  const maxT = Math.max(0, input.contentH - input.viewportH);
  const visX = x >= input.scrollLeft - slack && x + w <= input.scrollLeft + input.viewportW + slack;
  const visY = y >= input.scrollTop - slack && y + h <= input.scrollTop + input.viewportH + slack;
  const left = visX
    ? Math.min(maxL, Math.max(0, input.scrollLeft))
    : Math.min(maxL, Math.max(0, Math.round(x + w / 2 - input.viewportW / 2)));
  const top = visY
    ? Math.min(maxT, Math.max(0, input.scrollTop))
    : Math.min(maxT, Math.max(0, Math.round(y + h / 2 - input.viewportH / 2)));
  return { left, top };
}

export const BIRDSEYE_LAYOUT_STORAGE_KEY = "vas.birdseye.layoutMode";

export function readStoredBirdseyeLayoutMode(): BirdseyeLayoutMode {
  try {
    const raw = localStorage.getItem(BIRDSEYE_LAYOUT_STORAGE_KEY);
    if (raw === "horizontal" || raw === "vertical" || raw === "auto") return raw;
  } catch {
    /* ignore */
  }
  return "auto";
}

export function writeStoredBirdseyeLayoutMode(mode: BirdseyeLayoutMode): void {
  try {
    localStorage.setItem(BIRDSEYE_LAYOUT_STORAGE_KEY, mode);
  } catch {
    /* ignore */
  }
}
