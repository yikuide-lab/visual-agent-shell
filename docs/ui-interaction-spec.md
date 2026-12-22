# VAS 平台无关核心交互规格（Electron/React ↔ Rust/GPUI）

本规格定义 Visual Agent Shell 五大核心控制面的**状态机、快捷键契约与安全边界**，不绑定 React/DOM 或 GPUI 具体实现，确保双端保持一致的交互体验。

## 1. 对话时间线与流式输出（Chat Timeline）

- **尾窗口化**：长会话仅挂载末尾 `WINDOW_CHUNK = 60` 条可见项，顶部提供占位展开入口；用户上滚或按 `PageUp` 时向上扩窗并做滚动位置锚定（视口内容不跳动）。
- **回底收缩**：用户点击「跳到会话尾部」回到底部时，自动重置扩展窗口回 `WINDOW_CHUNK`，避免长会话回溯后常驻节点膨胀。
- **自动吸底与上滚暂停**：距离底部 `< 120px` 时进入自动吸底（节流 `120ms`）；用户向上滚动离开底部后暂停自动吸底，不与用户抢滚动条。
- **流式渲染隔离**：流式输出期间仅更新当前活动尾项，历史消息与工具卡保持不可变短路跳过；流式 Markdown 节流 `150ms` 并在流结束瞬间强制冲刷最终文本。

## 2. 权限审批与持久化规则（Permission & Trust Plane）

- **风险分级**：根据 `toolCall.kind` 或操作动词保守判定 `read`（只读）与 `write`（写入/执行），未知类型一律按 `write` 处理。
- **策略优先级（不可颠倒）**：
  1. 会话显式 `auto-accept` → 自动允许；
  2. 会话显式 `readonly` → 自动拒绝（**最高拦截权，优先于已保存的始终允许规则**）；
  3. 持久化 `permissionAllowRules` 命中（`command` 前缀或 `tool` 精确/前缀）→ 自动允许并记入审计；
  4. 默认模式按模型延迟类别分叉（`realtime` 仅只读自动放行，`deliberative` / `balanced` 逐条弹窗）。
- **弹窗信息密度**：必须呈现风险标签、操作对象、操作类型、完整命令/路径、可展开完整原始参数、可选「记住规则（自动生成 `command` 或 `tool` 规则）」复选框、可选「拒绝原因」输入框。
- **规则治理**：设置 → 安全与数据 展示全部已保存规则，支持单条撤销与二次确认后的全部清空。

## 3. 文件级变更审阅（File Changes Review）

- **单入口收敛**：复用右侧文件面板的「变更」视图，不另起平行面板。
- **汇总与单文件操作**：顶部显示变更文件总数与 `+增/−删` 汇总及「全部接受」；每行支持点击查看着色 diff（`+` 绿 / `−` 红 / `@@` 强调）、单文件「接受」标记与「拒绝并恢复」。
- **拒绝恢复安全边界**：恢复前必须经主题一致的异步确认框（禁止原生 `window.confirm`）；后端 `git:revert-file` 校验路径不得越出工作区（含符号链接逃逸检查），已跟踪文件执行 `git checkout HEAD -- <path>`，未跟踪普通文件安全删除，拒绝直接删除未跟踪目录。

## 4. 键盘优先与全局快捷键（Keyboard-First）

- **单一注册表**：全局快捷键以 `SHORTCUT_REGISTRY` 为唯一事实源：
  - `mod+N` 新建会话、`mod+K` 命令面板、`mod+,` 设置、`mod+B` 文件与变更面板、`mod+I` 会话能力面板、`mod+D` 驾驶舱、`mod+J` 原始日志、`mod+\`` 内置终端、`F6` / `Shift+F6` 主区域焦点循环。
- **自定义与冲突检测**：允许用户在设置「键盘快捷键」中录制自定义组合键（必须含修饰键或功能键）；冲突时即时告警拒绝覆盖，支持单条与全量恢复默认。
- **区域焦点顺序**：`F6` 按 `导航轨 → 侧栏 → 主工作区 → 右侧活动抽屉` 顺序循环，`Shift+F6` 逆向循环；模态框与抽屉支持 `Escape` 关闭并归还焦点。

## 5. 可访问性与视觉护栏（Accessibility & Tokens）

- **单一设计事实源**：颜色、字号、间距、圆角、动效时长、层级全部由根级 `design-tokens.json` 驱动，CI 运行 `npm run tokens:check` 校验与 `tokens.css` 零漂移；GPUI 端可通过 `node scripts/sync-design-tokens.mjs --emit-rust <path>` 生成同源 Rust 常量。
- **系统偏好适配**：必须响应 `prefers-reduced-motion: reduce`、`prefers-contrast: more` 与 `forced-colors: active`；全局通知区使用 `aria-live="polite"`，权限弹窗使用 `role="alertdialog"`。
