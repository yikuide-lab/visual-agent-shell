import { UI_CONTROL_IDS, type UiTuneSettings } from "../shared/ui-tune";

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** 将 tune 应用到 documentElement（CSS 变量 + data-*）。 */
export function applyUiTuneToDocument(
  tune: UiTuneSettings | undefined,
  root: HTMLElement = document.documentElement,
): void {
  const font = tune?.fontScale ?? 1;
  const density = tune?.density ?? 1;
  const radius = tune?.radiusScale ?? 1;
  const dur = tune?.durScale ?? 1;
  root.style.setProperty("--ui-font-scale", String(font));
  root.style.setProperty("--ui-density", String(density));
  root.style.setProperty("--ui-radius-scale", String(radius));
  root.style.setProperty("--ui-dur-scale", String(dur));

  for (const id of UI_CONTROL_IDS) {
    const props = tune?.controls?.[id];
    root.style.setProperty(`--ui-${id}-font`, String(props?.fontScale ?? 1));
    root.style.setProperty(`--ui-${id}-density`, String(props?.density ?? 1));
    root.style.setProperty(`--ui-${id}-opacity`, String(props?.opacity ?? 1));
    if (props?.hidden) root.dataset[`uiHide${capitalize(id)}`] = "1";
    else delete root.dataset[`uiHide${capitalize(id)}`];
  }
}
