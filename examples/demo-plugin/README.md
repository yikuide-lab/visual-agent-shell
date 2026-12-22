# demo-plugin

VAS 最小合法插件示例（静态资源包）。

- Manifest：`vca-plugin.json`（`schemaVersion: 1`）
- 携带一个 skill：`skills/hello/SKILL.md`
- **不含** MCP / commands；可选 MCP 见规范「MCP 资源」节（stdio 与用户 MCP 同级信任）
- 包内 JS **不会被执行**

安装：设置 → 插件 → 选择本目录（或复制到 `userData/plugins/demo-plugin/`）。

规范：[docs/plugin-spec.md](../../docs/plugin-spec.md) · Schema：[schemas/vca-plugin.schema.json](../../schemas/vca-plugin.schema.json)
