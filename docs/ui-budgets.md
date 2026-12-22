# VAS UI 性能与工程预算

本文件记录 Visual Agent Shell 渲染层可度量的质量预算与棘轮上限，所有指标均可在本地或 CI 自动复测。

## 1. 工程棘轮（`npm run check:ui-tokens`）

| 指标 | 当前基线 | 棘轮规则 |
| --- | ---: | --- |
| 样式裸 `z-index`（`src/renderer/styles/*.css`） | 0 | **已清零**，仅允许 `var(--z-*)` |
| 组件内联 `style={{`（`src/renderer/components/`） | 139 | 只降不升，静态样式进 CSS |
| 原生 `window.confirm(`（`src/renderer/`） | 0 | **已清零**，禁止回退 |
| >1000 行前端文件（不含 `i18n*`） | 13 | 只降不升 |
| token 外十六进制色 / 未定义变量 / 非网格间距 | 0 | 硬门禁，0 违规 |
| WCAG 相对亮度对比度（`root` + `breeze`） | ≥ 4.5 AA | 硬门禁 |

## 2. 渲染与包体预算

| 指标 | 目标 | 当前实测 / 回归护栏 | 验证方式 |
| --- | --- | --- | --- |
| 主入口包体 `index-*.js`（拆包后） | < 1500 kB（raw） | **1,202 kB**（gzip 354 kB，较 3,209 kB 下降 62.5%） | `npm run build` |
| 500 条消息会话首次挂载（jsdom） | < 400 ms | 回归门禁 < 2500 ms | `npx vitest run tests/perf/chat-perf-budget.test.tsx` |
| 2000 条消息挂载 DOM 行数 | ≤ 65 行（尾窗口化 + 回底收缩） | 回归门禁 ≤ 65 行，20 次流式更新 < 2000 ms | `npx vitest run tests/perf/chat-perf-budget.test.tsx` |
| 2000 条消息滚动帧率（Electron 实机） | ≥ 55 fps | `[NOT VERIFIED]` 需实机 DevTools Performance 采点 | 合成会话 + DevTools Performance |
| 输入框键入延迟（2000 条消息） | < 50 ms | `[NOT VERIFIED]` 需实机 DevTools Performance 采点 | 合成会话 + 渲染隔离 |
| 冷启动至首屏可用 | < 2000 ms | `[NOT VERIFIED]` 需 Electron 实机启动打点 | Electron 启动打点 |
| 视觉回归像素差异 | ≤ 0.5%（容差 12） | `npm run shots:diff` | `scripts/shots-diff.mjs` |

## 3. 可访问性门禁（`tests/a11y/ui-a11y.test.tsx`）

- 共享 `<Dialog>` 必须具备 `role="dialog"`、`aria-modal="true"`、`aria-labelledby` 与 Escape 关闭。
- `NavRail` 所有按钮必须具备可访问名称（`aria-label` 或可见文本）与 `aria-pressed`。
- 核心样式表（`layout.css`、`modals.css`、`chat.css`、`extras.css`）须包含 `@media (prefers-reduced-motion: reduce)` 降级规则。
