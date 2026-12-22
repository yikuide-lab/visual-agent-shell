/**
 * 全局脉冲相位（性能修复）。
 *
 * 实测（Linux X11 / Electron 33）：只要页面上存在**任意**无限 CSS 动画，
 * 合成器就会以刷新率持续产帧（本机无 vsync 时高达 ~208fps；常规 60Hz 机器
 * 同理），每帧成本 ~0.24% 单核 → 空闲 0%、一旦有动画即 50%+ GPU 进程占用。
 * 单停某个动画无效（其它动画继续产帧），全部停掉才归零——因此必须消灭
 * "常驻无限动画"这一类别。
 *
 * 方案：低频（700ms）硬切换 <html data-pulse="a|b">，CSS 用属性选择器做
 * 两态闪烁（硬切、无 transition），单次切换只重绘元素小区域，彻底消除
 * 持续帧循环。动画期间的应用（caret/忙碌点/呼吸态等）视觉保真由 CSS 两态实现。
 * prefers-reduced-motion 时保持静态（不启动计时器）。
 */
const PULSE_MS = 700;

export function startPulsePhase(): void {
  const root = document.documentElement;
  if (root.dataset.pulse) return;
  root.dataset.pulse = "a";
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  window.setInterval(() => {
    root.dataset.pulse = root.dataset.pulse === "a" ? "b" : "a";
  }, PULSE_MS);
}
