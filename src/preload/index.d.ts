import type { DesktopBridge } from "../shared/bridge";

declare global {
  interface Window {
    vca: DesktopBridge;
  }
}

export type { DesktopBridge };
