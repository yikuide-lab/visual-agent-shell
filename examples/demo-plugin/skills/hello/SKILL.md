---
name: hello
description: >-
  Minimal demo skill for VAS plugin packs. Explains the static-aggregator
  model; no executable logic.
---

# Hello（demo-plugin）

本技能属于示例静态包 `examples/demo-plugin`，仅供发现与文档演示。

## 要点

- 插件是含 `vca-plugin.json` 的**静态资源包**（Skills / MCP 配置 / commands 元数据）
- 主进程**不** `require` / `import` / `eval` 插件目录内的 JS
- 安装根为应用 `userData/plugins/<name>/`（不是 `.vas/plugins`）
- MCP 是 manifest 内资源，也可独立存在于 `settings.mcpServers`；用户条目覆盖同名插件 MCP

完整规范见仓库 [`docs/plugin-spec.md`](../../../../docs/plugin-spec.md)。
