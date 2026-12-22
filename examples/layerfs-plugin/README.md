# layerfs-plugin（静态示例）

给运行在 **LayerFS 工作区后端**上的会话提供操作指引的 v1 静态插件：

- 一个 Skill：`skills/layerfs/SKILL.md`（如何确认后端、commit / conflicts / publish 的正确顺序）
- 三个 slash 命令：`/layerfs-status`、`/layerfs-commit`、`/layerfs-settings`
- `mcpServers` 为空

## 边界

- 本包**不带任何可执行文件**：没有 FUSE daemon、没有 layerfs binary、没有 JS handler。
- VAS 主进程从不 `require` 插件目录里的 JS（见 `docs/plugin-spec.md` §5）。
- LayerFS 运行时属于**壳层探测**（`settings.workspace.layerfs`），不是插件类型（§6）；
  壳在探测失败时会降级 `passthrough` 并在 UI 显示原因。
- 如需 MCP 化的 `layerfs_status`，由用户在自己的 `mcpServers` 中显式添加并确认信任；
  不要把 stdio command 当成「插件自动执行的载荷」。

## 安装

设置 → 插件 → 安装目录（选择本目录）或打包为 zip 后安装。
启用后，`/layerfs-status` 等命令出现在 Composer 的 slash 列表；Skill 按内核注入矩阵生效
（见 `docs/plugin-spec.md` §7，未提供 skills 加载通道的内核只做发现展示）。

## 使用前提

1. 设置 → 工作区 → 会话工作区后端 = `LayerFS Workspace（实验）`；
2. 配置 LayerFS 可执行文件（或 `LAYERFS_BIN`）与 Store 路径（必须在项目目录之外）；
3. Linux 为正式支持；macOS 仅 materialize 投影，标实验性；
4. LayerFS Store 是可抛弃缓存，**不是项目备份**。
