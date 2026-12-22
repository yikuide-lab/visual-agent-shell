import { useEffect, useState } from "react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { Palette, RotateCcw, Shapes, SlidersHorizontal } from "lucide-react";
import {
  mergeUiTune,
  UI_CONTROL_CATALOG,
  type UiControlId,
  type UiControlProps,
  type UiTuneSettings,
} from "../../shared/ui-tune";
import { applyUiTuneToDocument } from "../ui-tune-apply";

/** 主题系统：6 种色调 + 2 种图标风格。 */

/** breeze 等主题可覆盖的表面 token；离开时 removeProperty，回到 :root。 */
export const THEME_SURFACE_VARS = [
  "--bg-0",
  "--bg-1",
  "--bg-2",
  "--bg-3",
  "--border",
  "--border-card",
  "--text-0",
  "--text-1",
  "--text-2",
] as const;

const SURFACE_VARS = THEME_SURFACE_VARS;

export type ThemeSurfaceVar = (typeof SURFACE_VARS)[number];

export interface ThemeDef {
  id: string;
  label: string;
  accent: string;
  accentSoft: string;
  primaryHover: string;
  iconStyle: "outline" | "filled";
  /** 可选表面柔化；仅 breeze 使用，切换离开时清除。 */
  surfaces?: Partial<Record<ThemeSurfaceVar, string>>;
}

export const THEME_LIST: ThemeDef[] = [
  {
    id: "ocean",
    label: "港湾（默认）",
    accent: "#3ecfc4",
    accentSoft: "rgba(62, 207, 196, 0.10)",
    primaryHover: "#2fbfb4",
    iconStyle: "outline",
  },
  {
    id: "breeze",
    label: "清新",
    /** 低饱和鼠尾草绿，比港湾 #3ecfc4 更克制 */
    accent: "#6ea89c",
    accentSoft: "rgba(110, 168, 156, 0.10)",
    primaryHover: "#5f978c",
    iconStyle: "outline",
    surfaces: {
      "--bg-0": "#0a0f14",
      "--bg-1": "#18202a",
      "--bg-2": "#1e2733",
      "--bg-3": "#252f3c",
      "--border": "#2c3848",
      "--border-card": "#3a4759",
      "--text-0": "#e4ecf2",
      "--text-1": "#a3b1c1",
      "--text-2": "#8597af",
    },
  },
  {
    id: "forest",
    label: "森林",
    accent: "#45d18a",
    accentSoft: "rgba(69, 209, 138, 0.10)",
    primaryHover: "#35c07a",
    iconStyle: "outline",
  },
  {
    id: "sunset",
    label: "日落",
    accent: "#f0a05a",
    accentSoft: "rgba(240, 160, 90, 0.10)",
    primaryHover: "#e08f48",
    iconStyle: "filled",
  },
  {
    id: "rose",
    label: "玫瑰",
    accent: "#e87aa8",
    accentSoft: "rgba(232, 122, 168, 0.10)",
    primaryHover: "#d96898",
    iconStyle: "outline",
  },
  {
    id: "midnight",
    label: "午夜",
    accent: "#7aa2f7",
    accentSoft: "rgba(122, 162, 247, 0.10)",
    primaryHover: "#6894ef",
    iconStyle: "filled",
  },
];

/** 实心主按钮上的墨色字，保证各 accent 下对比度。 */
function accentInk(accent: string): string {
  switch (accent) {
    case "#f0a05a":
    case "#e87aa8":
    case "#7aa2f7":
      return "#0b1220";
    case "#6ea89c":
      return "#0a1814";
    default:
      return "#06201c";
  }
}

export function applyTheme(t: ThemeDef): void {
  const root = document.documentElement;
  root.style.setProperty("--accent", t.accent);
  root.style.setProperty("--accent-soft", t.accentSoft);
  root.style.setProperty("--accent-ink", accentInk(t.accent));
  for (const key of SURFACE_VARS) {
    const v = t.surfaces?.[key];
    if (v) root.style.setProperty(key, v);
    else root.style.removeProperty(key);
  }
  root.dataset.iconStyle = t.iconStyle;
  root.dataset.theme = t.id;
}

/** 主题设置区（嵌入设置 → 外观）。 */
export function ThemeSection() {
  const tr = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const current = settings?.ui?.theme ?? "ocean";
  const currentIcon = settings?.ui?.iconStyle ?? "outline";

  const select = (id: string): void => {
    if (!settings) return;
    void updateSettings({
      ui: {
        ...settings.ui,
        theme: id,
        iconStyle: THEME_LIST.find((t) => t.id === id)?.iconStyle ?? currentIcon,
      } as typeof settings.ui,
    });
  };
  const setIcon = (style: "outline" | "filled"): void => {
    if (!settings) return;
    void updateSettings({ ui: { ...settings.ui, iconStyle: style } as typeof settings.ui });
  };

  return (
    <section className="settings-section">
      <h3 className="settings-group-title"><Palette size={14} />{tr("主题色调")}</h3>
      <div className="theme-grid">
        {THEME_LIST.map((t) => (
          <button
            key={t.id}
            className={`theme-card ${current === t.id ? "active" : ""}`}
            onClick={() => select(t.id)}
            title={tr(t.label)}
          >
            <span className="theme-swatch" style={{ background: t.accent }} />
            {tr(t.label)}
          </button>
        ))}
      </div>
      <h3 className="settings-group-title"><Shapes size={14} />{tr("图标风格")}</h3>
      <div className="theme-grid">
        {(["outline", "filled"] as const).map((s) => (
          <button
            key={s}
            className={`theme-card ${currentIcon === s ? "active" : ""}`}
            onClick={() => setIcon(s)}
          >
            <Palette
              size={16}
              style={{
                color: s === "filled" ? THEME_LIST.find((t) => t.id === current)?.accent : "var(--text-2)",
                fill: s === "filled" ? "currentColor" : "none",
              }}
            />
            {s === "outline" ? tr("线性") : tr("填充")}
          </button>
        ))}
      </div>
    </section>
  );
}

function ScaleRow({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (n: number) => void;
}) {
  return (
    <label className="ui-tune-row">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span>{value.toFixed(2)}</span>
    </label>
  );
}

/**
 * XFCE 风格控件微调：全局 token + 具名控件属性树（仿 Settings Editor）。
 */
export function UiTuneSection() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const openVasAgent = useStore((s) => s.openVasAgent);
  const [controlId, setControlId] = useState<UiControlId>("statusbar");
  const tune = settings?.ui?.tune;

  const saveTune = (next: UiTuneSettings | undefined) => {
    if (!settings) return;
    // 恢复默认用 null（IPC 可能剥掉 undefined），主进程据此删除字段
    void updateSettings({
      ui: { ...settings.ui, tune: next ?? (null as unknown as undefined) },
    } as Parameters<typeof updateSettings>[0]);
  };

  const patchGlobal = (patch: Partial<UiTuneSettings>) => {
    saveTune(mergeUiTune(tune, patch));
  };

  const patchControl = (id: UiControlId, props: UiControlProps) => {
    saveTune(mergeUiTune(tune, { controls: { [id]: props } }));
  };

  const ctrl = tune?.controls?.[controlId] ?? {};

  return (
    <section className="settings-section" data-testid="ui-tune-section">
      <h3 className="settings-group-title">
        <SlidersHorizontal size={14} />
        {t("界面微调")}
      </h3>
      <p className="settings-hint">
        {t("可手工微调调整全局与控件级属性；也可让 VAS Agent 辅助生成提案。")}
      </p>
      <div className="setting-card ui-tune-editor">
        <div className="ui-tune-globals">
          <ScaleRow
            label={t("全局字号")}
            value={tune?.fontScale ?? 1}
            min={0.85}
            max={1.35}
            step={0.01}
            onChange={(fontScale) => patchGlobal({ fontScale })}
          />
          <ScaleRow
            label={t("全局疏密")}
            value={tune?.density ?? 1}
            min={0.8}
            max={1.3}
            step={0.01}
            onChange={(density) => patchGlobal({ density })}
          />
          <ScaleRow
            label={t("圆角缩放")}
            value={tune?.radiusScale ?? 1}
            min={0.7}
            max={1.4}
            step={0.01}
            onChange={(radiusScale) => patchGlobal({ radiusScale })}
          />
          <ScaleRow
            label={t("动效缩放")}
            value={tune?.durScale ?? 1}
            min={0.5}
            max={2}
            step={0.05}
            onChange={(durScale) => patchGlobal({ durScale })}
          />
        </div>

        <div>
          <div className="settings-hint" style={{ marginBottom: 6 }}>
            {t("控件")}
          </div>
          <div className="ui-tune-control-pick" role="tablist">
            {UI_CONTROL_CATALOG.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                className={`btn btn-ghost btn-sm${controlId === c.id ? " is-active" : ""}`}
                aria-selected={controlId === c.id}
                data-testid={`ui-tune-ctrl-${c.id}`}
                title={t(c.descKey)}
                onClick={() => setControlId(c.id)}
              >
                {t(c.labelKey)}
              </button>
            ))}
          </div>
          <div className="ui-tune-props">
            <p className="settings-hint">{t(UI_CONTROL_CATALOG.find((c) => c.id === controlId)?.descKey ?? "")}</p>
            <ScaleRow
              label={t("字号")}
              value={ctrl.fontScale ?? 1}
              min={0.85}
              max={1.35}
              step={0.01}
              onChange={(fontScale) => patchControl(controlId, { ...ctrl, fontScale })}
            />
            <ScaleRow
              label={t("疏密")}
              value={ctrl.density ?? 1}
              min={0.8}
              max={1.3}
              step={0.01}
              onChange={(density) => patchControl(controlId, { ...ctrl, density })}
            />
            <ScaleRow
              label={t("不透明度")}
              value={ctrl.opacity ?? 1}
              min={0.4}
              max={1}
              step={0.01}
              onChange={(opacity) => patchControl(controlId, { ...ctrl, opacity })}
            />
            <label className="ui-tune-check">
              <input
                type="checkbox"
                checked={ctrl.hidden === true}
                onChange={(e) => patchControl(controlId, { ...ctrl, hidden: e.target.checked })}
              />
              {t("隐藏此控件")}
            </label>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="ui-tune-reset"
            onClick={() => saveTune(undefined)}
          >
            <RotateCcw size={12} /> {t("恢复默认微调")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="ui-tune-ask-agent"
            onClick={() => {
              openVasAgent("tune");
            }}
          >
            {t("用 VAS Agent 辅助微调")}
          </button>
        </div>
      </div>
    </section>
  );
}

/** 全局主题应用（App 挂载 + 设置变更时自动生效）。 */
export function useApplyTheme(): void {
  const theme = useStore((s) => s.settings?.ui?.theme ?? "ocean");
  const iconStyle = useStore((s) => s.settings?.ui?.iconStyle ?? "outline");
  const chatWidthPct = useStore((s) => s.settings?.ui?.chatMaxWidthPct ?? 96);
  const uiTune = useStore((s) => s.settings?.ui?.tune);
  useEffect(() => {
    const t = THEME_LIST.find((x) => x.id === theme) ?? THEME_LIST[0];
    const resolved: ThemeDef = { ...t, iconStyle: iconStyle === "filled" ? "filled" : "outline" };
    applyTheme(resolved);
  }, [theme, iconStyle]);
  useEffect(() => {
    // 对话列宽度微调：50–100 百分比经 CSS 变量下发，对话列与输入区共用
    const pct = Math.max(50, Math.min(100, Math.round(chatWidthPct)));
    document.documentElement.style.setProperty("--chat-w", `${pct}%`);
  }, [chatWidthPct]);
  useEffect(() => {
    applyUiTuneToDocument(uiTune);
  }, [uiTune]);
}
