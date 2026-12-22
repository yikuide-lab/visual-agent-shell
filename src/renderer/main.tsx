import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useStore } from "./store";
import { startPulsePhase } from "./pulse";
import type { DesktopBridge } from "../shared/bridge";
import "./styles.css";
// KaTeX fonts/CSS from npm (offline; no CDN). Engine JS is lazy-loaded via ensureKatex().
import "katex/dist/katex.min.css";

const root = createRoot(document.getElementById("root")!);

// 启动全局脉冲相位：替代所有"无限 CSS 动画"（后者会引发持续 60fps+ 帧循环，见 pulse.ts）
startPulsePhase();

// Electron 注入的桥接；纯浏览器开发时为 undefined → 显示引导页
const bridge = (window as { vca?: DesktopBridge }).vca;
void useStore.getState().bootstrap(bridge ?? null);

root.render(
  <React.StrictMode>
    {/* 根级兜底：任何未被区域边界捕获的渲染错误也不整窗空白 */}
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
