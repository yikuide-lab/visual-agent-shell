---
name: layerfs
description: Operate a session that runs on the optional LayerFS workspace backend (LayerFS × VAS). Use when the session is mounted in a LayerFS Workspace, when the user asks about LayerFS status/branches/commits, or before rewriting files in such a session.
---

# LayerFS 会话操作

## 先确认你到底在哪种工作区

VAS 的会话级工作区后端由 `设置 → 工作区 → 会话工作区后端` 决定：

- `passthrough`：直接使用项目目录（默认）；
- `git-worktree`：会话在独立 git 工作树里；
- `layerfs`：会话 cwd 是 LayerFS Workspace 的挂载点（Linux 正式支持，macOS 实验性）。

判断方式（任一即可）：

1. 会话标题旁的徽标（`隔离` / `LF` / `已降级`）；
2. `pwd` 是否落在 LayerFS 挂载根（默认 `userData/layerfs-workspaces/<sessionId>`）；
3. `layerfs query workspaces` 是否列出当前挂载路径。

**如果徽标显示「已降级」或探测不可用，不要假装自己运行在 LayerFS 里**：直接说明未生效，并给出原因（设置页会显示原因码）。

## 标准生命周期（官方 CLI 0.1.6）

VAS 主进程负责 `prepare`（建分支 + 建 Workspace）与 `end`（会话关闭）。Agent 只做**显式**操作：

```bash
layerfs query layerstacks          # 只读：项目对应的 LayerStack
layerfs query branches             # 只读：分支
layerfs query commits              # 只读：提交历史
layerfs workspace conflicts <workspace-id>          # 查看冲突
layerfs workspace resolve <workspace-id> <conflict-id> --working-tree   # 显式选边
layerfs workspace commit <workspace-id>             # 提交当前 Workspace 到分支（id 必须带 w: 前缀）
```

VAS 默认使用 `--projection materialize`（宿主真实目录）；v0.1.6 的 Linux FUSE 投影
可能能挂载但拒绝宿主写入，只有在确认可写时才在设置里选 FUSE。

VAS 会为每个项目自动 `layerstack init` 导入整个项目目录（含 `node_modules`/`.git`
等，上游无排除参数），首次会话可能较慢且占用 Store 空间；确认项目体量后再启用。

规则：

- **提交前先停掉仍在跑的 `workspace exec`**；`workspace end` 不会隐式提交。
- 需要发布成不可变历史时，用 `layerfs layerstack add <branch-id>`；这是用户可见的显式动作。
- 冲突不要猜测：先 `workspace conflicts`，把冲突 id 与可选项报给用户，再 `resolve`。
- 不要用 `layerfs db create` 在项目目录里创建 Store；Store 必须在项目目录之外（默认 `userData/layerfs/`）。

## 诚实边界（必须转述给用户）

- LayerFS 0.1.6 是 Developer Preview：**不保证 crash / power-loss 耐久**；Workspace 后端不是项目备份。
- CLI 的 `--json` 只是 preview envelope，`result` 字段仍是文本，不是稳定机器 API；不要用正则硬解析 id 后长时间缓存。
- 项目唯一真相源仍是 git / 用户磁盘。需要长期保留的改动要 `workspace commit` + `layerstack add`，或回到 git 工作流。
- 不经工具事件、也不经壳写通道的落盘（直接子进程写文件）无法进入检查点，回滚时会被标为不可恢复。

## 出错时

| 现象 | 处理 |
|---|---|
| `layerfs: command not found` | 指引用 `LAYERFS_BIN` 或 设置 → 工作区 → LayerFS 可执行文件 |
| `context` / Store 错误 | 检查 设置 → 工作区 → LayerFS Store 路径；Store 必须在项目目录外 |
| 拿不到 workspace id | 不要猜；让用户从 `layerfs query workspaces` 复制，或重开会话让壳重新分配 |
| 分支 fork 失败 | 检查 LayerStack 是否有基线 Layer；必要时让用户显式指定 base layer |
