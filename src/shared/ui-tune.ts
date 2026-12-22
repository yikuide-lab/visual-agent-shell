/**
 * XFCE 风格控件级微调：全局 token + 具名控件属性树（可经设置页 / VAS Agent 写回）。
 * 仅允许白名单键与有界数值，拒绝任意 CSS。
 */

export const UI_CONTROL_IDS = [
  "topbar",
  "statusbar",
  "sidebar",
  "composer",
  "chat",
  "vasAgent",
  "buttons",
] as const;

export type UiControlId = (typeof UI_CONTROL_IDS)[number];

export type UiControlProps = {
  /** 相对字号 0.85–1.35 */
  fontScale?: number;
  /** 疏密（影响内边距/高度）0.8–1.3 */
  density?: number;
  /** 不透明度 0.4–1 */
  opacity?: number;
  /** 隐藏该控件区域 */
  hidden?: boolean;
};

export type UiTuneSettings = {
  fontScale?: number;
  density?: number;
  radiusScale?: number;
  /** 动效时长缩放 0.5–2（接入 --dur-1/2/3） */
  durScale?: number;
  controls?: Partial<Record<UiControlId, UiControlProps>>;
};

export type UiControlMeta = {
  id: UiControlId;
  /** 中文源文案 key（经 t()） */
  labelKey: string;
  descKey: string;
};

/** 控件目录（仿 xfconf 通道列表）。 */
export const UI_CONTROL_CATALOG: readonly UiControlMeta[] = [
  { id: "topbar", labelKey: "顶栏", descKey: "窗口顶栏与窗口按钮区域" },
  { id: "statusbar", labelKey: "状态栏", descKey: "底部状态栏与 VAS Agent 入口" },
  { id: "sidebar", labelKey: "侧栏", descKey: "会话/项目侧栏" },
  { id: "composer", labelKey: "输入区", descKey: "主会话提示词输入与发送区" },
  { id: "chat", labelKey: "对话区", descKey: "消息列表与对话列" },
  { id: "vasAgent", labelKey: "VAS Agent 侧栏", descKey: "壳层助手面板" },
  { id: "buttons", labelKey: "按钮", descKey: "全局按钮高度与圆角手感" },
];

const SCALE = { font: [0.85, 1.35], density: [0.8, 1.3], radius: [0.7, 1.4], opacity: [0.4, 1], dur: [0.5, 2] } as const;

function clampNum(v: unknown, min: number, max: number, digits = 3): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  const n = Math.min(max, Math.max(min, v));
  return Math.round(n * 10 ** digits) / 10 ** digits;
}

export function sanitizeUiControlProps(v: unknown): UiControlProps | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const out: UiControlProps = {};
  const fontScale = clampNum(raw.fontScale, SCALE.font[0], SCALE.font[1]);
  const density = clampNum(raw.density, SCALE.density[0], SCALE.density[1]);
  const opacity = clampNum(raw.opacity, SCALE.opacity[0], SCALE.opacity[1]);
  if (fontScale !== undefined) out.fontScale = fontScale;
  if (density !== undefined) out.density = density;
  if (opacity !== undefined) out.opacity = opacity;
  if (typeof raw.hidden === "boolean") out.hidden = raw.hidden;
  return Object.keys(out).length ? out : undefined;
}

/** 裁剪 tune 块；空对象视为未设置。 */
export function sanitizeUiTune(v: unknown): UiTuneSettings | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const out: UiTuneSettings = {};
  const fontScale = clampNum(raw.fontScale, SCALE.font[0], SCALE.font[1]);
  const density = clampNum(raw.density, SCALE.density[0], SCALE.density[1]);
  const radiusScale = clampNum(raw.radiusScale, SCALE.radius[0], SCALE.radius[1]);
  const durScale = clampNum(raw.durScale, SCALE.dur[0], SCALE.dur[1]);
  if (fontScale !== undefined) out.fontScale = fontScale;
  if (density !== undefined) out.density = density;
  if (radiusScale !== undefined) out.radiusScale = radiusScale;
  if (durScale !== undefined) out.durScale = durScale;
  if (raw.controls && typeof raw.controls === "object" && !Array.isArray(raw.controls)) {
    const controls: Partial<Record<UiControlId, UiControlProps>> = {};
    for (const id of UI_CONTROL_IDS) {
      const props = sanitizeUiControlProps((raw.controls as Record<string, unknown>)[id]);
      if (props) controls[id] = props;
    }
    if (Object.keys(controls).length) out.controls = controls;
  }
  return Object.keys(out).length ? out : undefined;
}

/** 合并提案到现有 tune（提案字段覆盖）。 */
export function mergeUiTune(base: UiTuneSettings | undefined, patch: UiTuneSettings): UiTuneSettings {
  const next: UiTuneSettings = { ...(base ?? {}) };
  if (patch.fontScale !== undefined) next.fontScale = patch.fontScale;
  if (patch.density !== undefined) next.density = patch.density;
  if (patch.radiusScale !== undefined) next.radiusScale = patch.radiusScale;
  if (patch.durScale !== undefined) next.durScale = patch.durScale;
  if (patch.controls) {
    const controls: Partial<Record<UiControlId, UiControlProps>> = { ...(next.controls ?? {}) };
    for (const [id, props] of Object.entries(patch.controls) as Array<[UiControlId, UiControlProps]>) {
      if (!UI_CONTROL_IDS.includes(id)) continue;
      controls[id] = { ...(controls[id] ?? {}), ...props };
    }
    next.controls = controls;
  }
  return sanitizeUiTune(next) ?? {};
}

/** 供 VAS Agent / 设置页展示的事实摘要。 */
export function formatUiTuneContext(tune: UiTuneSettings | undefined): string {
  const lines = ["【界面微调（ui.tune）】", "控件白名单: " + UI_CONTROL_IDS.join(", ")];
  lines.push(`global fontScale=${tune?.fontScale ?? 1} density=${tune?.density ?? 1} radiusScale=${tune?.radiusScale ?? 1} durScale=${tune?.durScale ?? 1}`);
  for (const id of UI_CONTROL_IDS) {
    const c = tune?.controls?.[id];
    if (!c) continue;
    lines.push(
      `- ${id}: font=${c.fontScale ?? "-"} density=${c.density ?? "-"} opacity=${c.opacity ?? "-"} hidden=${c.hidden ?? false}`,
    );
  }
  lines.push(
    "可写回 JSON 形状: {\"tune\":{\"fontScale\":1,\"density\":1,\"radiusScale\":1,\"durScale\":1,\"controls\":{\"statusbar\":{\"fontScale\":0.95}}}}",
  );
  return lines.join("\n");
}

/** 从助手回复提取 tune 提案。 */
export function extractUiTuneProposalJson(reply: string): UiTuneSettings | null {
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced?.[1]?.trim() ?? "";
  const candidate = raw || reply;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const row = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const obj = row as Record<string, unknown>;
    const tuneRaw = obj.tune !== undefined ? obj.tune : obj;
    return sanitizeUiTune(tuneRaw) ?? null;
  } catch {
    return null;
  }
}
