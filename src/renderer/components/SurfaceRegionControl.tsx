import { Maximize2, PanelLeft, PanelRight, Square, type LucideIcon } from "lucide-react";
import { useTranslation } from "../i18n";
import { useStore } from "../store";
import {
  SHELL_SURFACE_REGIONS,
  type ShellSurfaceKind,
  type ShellSurfaceRegion,
} from "../surface-region";

const REGION_ICONS: Record<ShellSurfaceRegion, LucideIcon> = {
  full: Maximize2,
  left: PanelLeft,
  center: Square,
  right: PanelRight,
};

const REGION_LABELS: Record<ShellSurfaceRegion, string> = {
  full: "全屏",
  left: "左侧停靠",
  center: "居中浮层",
  right: "右侧停靠",
};

export function SurfaceRegionControl({ surface }: { surface: ShellSurfaceKind }) {
  const t = useTranslation();
  const region = useStore((s) => s.surfaceRegion);
  const setRegion = useStore((s) => s.setSurfaceRegion);

  return (
    <div
      className="surface-region-control"
      role="group"
      aria-label={t("展示区域")}
      data-testid={`surface-regions-${surface}`}
    >
      {SHELL_SURFACE_REGIONS.map((id) => {
        const Icon = REGION_ICONS[id];
        const label = t(REGION_LABELS[id]);
        return (
          <button
            key={id}
            type="button"
            className={`surface-region-button${region === id ? " active" : ""}`}
            data-testid={`surface-region-${id}`}
            title={label}
            aria-label={label}
            aria-pressed={region === id}
            onClick={() => setRegion(id)}
          >
            <Icon size={13} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}
