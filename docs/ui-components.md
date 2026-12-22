# VAS 共享 UI 组件与样式规范

本清单作为渲染层新增界面时的**复用索引**，避免在业务组件中重复造轮子或引入裸色/裸 `z-index`/原生弹窗。

## 1. 基础交互原语（`src/renderer/components/ui/`）

| 组件 / 工具 | 路径 | 用途与约束 |
| --- | --- | --- |
| `<Dialog>` | `src/renderer/components/ui/Dialog.tsx` | 唯一推荐模态框基座，自带 `role="dialog"`、`aria-modal="true"`、`aria-labelledby`、焦点陷阱与 Escape 关闭。 |
| `<ConfirmHost>` + `requestConfirm()` | `src/renderer/components/ui/ConfirmHost.tsx` | 主题一致的异步确认框，全面替代 `window.confirm`（棘轮 `MAX_WINDOW_CONFIRM = 0`）。危险操作传 `danger: true`。 |
| `<PanelResizer>` + `useResizableWidth` | `src/renderer/components/Resizable.tsx` | 侧栏/右侧抽屉统一拖拽调宽器，支持双击恢复默认宽度并持久化。 |

## 2. 信任与控制面组件

| 组件 | 路径 | 用途 |
| --- | --- | --- |
| `<PermissionModal>` | `src/renderer/components/PermissionModal.tsx` | 风险分级（`只读` / `写入 / 执行`）、完整命令与路径展示、完整参数展开、拒绝原因记录与持久化「始终允许」规则。 |
| `<FilePanel>` | `src/renderer/components/FilePanel.tsx` | 工作区文件树 + **变更审阅**（增删行汇总、全部接受、单文件接受标记、单文件拒绝并经 `git:revert-file` 恢复、着色 diff 预览）。 |
| `<RewindPreviewModal>` | `src/renderer/components/RewindPreviewModal.tsx` | 检查点回合级回滚 diff 预览与确认。 |
| `<ShortcutCenter>` | `src/renderer/components/ShortcutCenter.tsx` | 基于 `SHORTCUT_REGISTRY` 的快捷键展示、自定义录制、冲突检测与恢复默认。 |

## 3. 对话与流式渲染子组件（`src/renderer/components/chat/`）

| 组件 | 路径 | 性能约定 |
| --- | --- | --- |
| `<ChatTimelineRow>` | `src/renderer/components/chat/ChatTimelineRow.tsx` | `React.memo` 记忆化单行，配合 `ChatView` 的 `WeakMap` O(1) 索引隔离流式更新。 |
| `<MarkdownBubble>` | `src/renderer/components/chat/MarkdownBubble.tsx` | 三级防护：视口懒解析（`IntersectionObserver`）、150ms 流式节流、块级增量 DOM 追加。 |
| `<ToolCard>` | `src/renderer/components/ToolCard.tsx` | `React.memo` 记忆化工具调用卡（含行级 diff 与文件跳转）。 |

## 4. 设计 Token 与门禁硬约束

- **颜色 / 圆角 / 字号 / 阴影**：一律使用 `src/renderer/styles/tokens.css` 变量，禁止裸十六进制色与未定义变量。
- **层级 (`z-index`)**：**禁止裸数字**（`MAX_RAW_Z_INDEX = 0`），仅允许 `var(--z-base)`、`var(--z-rail)`、`var(--z-sticky)`、`var(--z-dropdown)`、`var(--z-drawer)`、`var(--z-modal)`、`var(--z-toast)`。
- **内联样式**：仅允许动态计算值（如拖拽宽度、动态 `flexGrow`、`--notice-ttl`），静态布局样式必须进入 CSS 类。
- **可访问性**：支持 `prefers-reduced-motion: reduce`、`prefers-contrast: more`、`forced-colors: active` 与 `F6` / `Shift+F6` 主区域焦点循环。
- **验证命令**：`npm run check:ui-tokens -- --stats`、`npx vitest run tests/a11y/ui-a11y.test.tsx`。
