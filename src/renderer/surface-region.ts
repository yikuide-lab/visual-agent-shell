export const SHELL_SURFACE_REGIONS = ["full", "left", "center", "right"] as const;

export type ShellSurfaceRegion = (typeof SHELL_SURFACE_REGIONS)[number];
export type ShellSurfaceKind = "workflow" | "dashboard" | "kernelHub" | "settings";

export const SHELL_SURFACE_REGION_KEY = "vas.shellSurfaceRegion";

export function normalizeShellSurfaceRegion(value: unknown): ShellSurfaceRegion {
  return SHELL_SURFACE_REGIONS.includes(value as ShellSurfaceRegion)
    ? (value as ShellSurfaceRegion)
    : "full";
}

export function readStoredShellSurfaceRegion(): ShellSurfaceRegion {
  if (typeof localStorage === "undefined") return "full";
  try {
    const normalized = normalizeShellSurfaceRegion(localStorage.getItem(SHELL_SURFACE_REGION_KEY));
    // 两列布局下历史遗留的 left/right 停靠缓存回落为 full，避免启动即挤出三列
    return normalized === "left" || normalized === "right" ? "full" : normalized;
  } catch {
    return "full";
  }
}

export function writeStoredShellSurfaceRegion(region: ShellSurfaceRegion): void {
  try {
    localStorage.setItem(SHELL_SURFACE_REGION_KEY, region);
  } catch {
    // localStorage 不可用时仅保留当前会话内状态
  }
}
