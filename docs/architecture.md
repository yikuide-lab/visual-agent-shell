# 架构

## 总览

Visual Agent Shell (VAS) 是一个"内核无关"的薄 Electron 壳。本项目把壳与内核之间的边界定义为**统一事件协议
（Unified Kernel Protocol）**，每个内核通过一个适配器双向映射到该协议。

```mermaid
flowchart TB
  R[Renderer React 沙箱] <-- 类型化 IPC / contextBridge --> P[Preload]
  P --> M[Main: SessionManager]
  M --> A1[AcpKernelAdapter]
  M --> A2[PiKernelAdapter]
  A1 --> K1[kimi acp]
  A1 --> K2[opencode acp]
  A1 --> K3[dsh --profile acp]
  A1 --> K4[mock-agent.mjs]
  A2 --> K5[pi --mode rpc]
```

## 目录结构

```
src/
  shared/            主进程与渲染端共享的纯类型与常量
    protocol.ts      统一事件模型 / 适配器接口 / 会话类型
    kernels.ts       内核注册表描述符（默认参数、提示）
    ipc.ts           IPC 频道名与负载类型
    bridge.ts        preload 暴露给渲染端的 API 类型
    settings.ts      设置类型
  main/              Electron 主进程
    index.ts         窗口、IPC 注册、演示/截图自动化
    http-security.ts 统一 HTTP 请求体上限、令牌比较与错误状态
    shell-ipc.ts     外部终端 / URL / 目录 / 文件打开的按域 IPC 注册
    settings.ts      JSON 设置存储（userData/settings.json）
    session-manager.ts 会话生命周期 + 事件扇出
    workspace-backend.ts 会话级工作区后端（passthrough / git-worktree / layerfs）
    session-archive.ts 历史会话归档（跨应用重启恢复）
    kernels/
      launch-kernel.ts   全应用唯一 spawn 点（固定程序名 + 参数数组 + shell:false）
      jsonl-process.ts   严格 JSONL 子进程（LF 分帧、缓冲上限、stdin EPIPE 防护）
      json-rpc-client.ts stdio JSON-Line 客户端基类（ACP/pi 共享 pending/生命周期）
      registry.ts        可用性探测 / 构造启动参数（唯一参数来源）/ 创建适配器
      acp/               ACP v1 客户端 + 通用适配器
        client.ts          JSON-RPC 会话（prompt 无常规超时，长回合友好）
        fs-guard.ts        内核文件请求的 cwd 包含性校验（词法 + realpath 双层）
        adapter.ts         ACP → 统一事件映射
      pi/                pi RPC 客户端 + 适配器
  preload/index.ts   沙箱桥接（频道名内联字面量，见下）
  renderer/          React UI
    store.ts         zustand 编排器：AgentEvent reducer + 会话/工作流/设置/弹窗副作用
    timeline.ts      消息/工具卡片时间线合并（纯函数，可单测）
    components/      Sidebar / TopBar / ChatView / ToolCard / PlanCard /
                     Composer / PermissionModal / SettingsModal / WorkflowStudio /
                     FreeFlowLaunchModal / VasAgentPanel / …
resources/
  mock-agent.mjs     内置 Mock ACP 内核（演示/测试）
  mock-pi-rpc.mjs    Mock pi RPC 内核（测试）
tests/               vitest：映射纯函数 / 端到端协议 / 渲染端 reducer / fs 安全边界 / 契约
scripts/             dev / 冒烟 / 调试
```

## 关键设计决策

### 1. 统一事件协议

`src/shared/protocol.ts` 定义了 `AgentEvent`（session.started / assistant.chunk /
tool.started / plan.updated / permission.requested / turn.completed …）。
适配器把 ACP 的 `session/update` 通知或 pi 的 `message_update` /
`tool_execution_*` 事件映射过来；渲染端 store 是这些事件的**纯 reducer**
（`applyEvent`），可独立单测。新增内核 = 新增一个适配器，UI 零改动。

### 2. 会话工作区后端

`SessionManager.create` 在启动内核前经 `WorkspaceManager.prepare(sessionId, cwd)`
拿到本会话实际 cwd：默认 `passthrough`（项目目录原样），可选 `git-worktree`
（`userData/worktrees/<repoHash>/<sessionId>`，分支 `vas/<sessionId>`）或实验性
`layerfs`。`meta.cwd` 与 `startOptions.cwd` 都改写为该值，因此 `fs-guard`、
检查点、Files/Changes、git status 自动跟随隔离树；侧栏仍按原始项目目录分组
（`workspaceProjectPath`）。不可用时降级 passthrough 并在 `meta.workspace.degraded`
写结构化原因，UI 显示「已降级」而非假成功。

### 3. 进程模型

每个会话一个内核子进程（会话即进程）。`JsonlProcess` 实现严格 LF 分帧
（不使用 readline：U+2028/U+2029 是合法 JSON 字符，pi RPC 规范明确要求）。
`SessionManager` 持有会话表，把适配器事件扇出到所有窗口；`close()` 先
dispose（会发出 session.closed）再退订，保证关闭事件可达。每个会话另存
环形回放缓冲，`session:list` 返回 `SessionListItem`（meta + events），供
渲染端窗口重载后经 `rehydrateFromList` 重建转写。

### 4. 安全边界

- **渲染端**：`contextIsolation:true` + `sandbox:true` + `nodeIntegration:false`；
  preload 只暴露白名单方法。sandbox preload 不能 require 相对模块，因此 IPC
  频道名在 preload 内联为字面量，`tests/parity.test.ts` 保证与 `shared/ipc.ts`
  不漂移。
- **进程启动**：`launch-kernel.ts` 是**内核** spawn 的唯一白名单入口（固定程序名
  + 参数数组 + `shell:false`）。另有产品特权面：`shell-entry`（集成终端）、
  `mcp.ts`（stdio MCP）、`task-query`（只读 `bd`）——详见 `docs/security.md`
  「特权 IPC」。Windows：注册表 PATH + PATHEXT；`.cmd`/`.bat` 经 `ComSpec`。
- **文件能力**：ACP fs 与文件面板走 cwd jail（`fs-guard`）；`shell:open-*` /
  导出预览另有敏感路径闸（`shell-path-policy`）。
- **凭据**：套餐 API Key 与 AWF Bearer / 节点 executor token 均经 `safeStorage` 信封落盘；
  `settings:get` 对渲染端脱敏。细节见 `docs/security.md`。
- **工作流路由真相源**：运行与 UI 以 `routeBindings`（domain×difficulty×role）
  为主；`capabilityBindings` 仅读入迁移 / 过渡双写。领域提案写回经
  `applyDomainBindProposalMerged` **merge 增量**，禁止整表覆盖手写三元组。
- **设计器能力工具**：`shared/capability-tool-catalog.ts` 统一模型 / MCP / 技能 / 工具 / 通知；
  主进程 `capability-tool-catalog.ts` 采集，渲染端只渲染快照。
  模型拖到 LLM 节点写**本机 step pin**（`userData/workflow/step-pins.json`，不写 YAML），
  启动时注入内存；工具拖到画布生成 `use` / `knowledge` / `task` 节点并声明 `spec.grants`，
项目子工作流生成 `sub_workflow`（`ref`，不走资源授权）。
  适配判定在 `shared/workflow-tool-compat.ts`，提示抑制在 `workflow-drop-prefs.ts`。

### 5. 内核差异的处理

| 能力 | ACP 内核 | pi |
| --- | --- | --- |
| 模型切换 | `session/set_model`，失败降级 dsh 的 `session/set_config_option` | `set_model`（provider+id），统一 id 形如 `provider/model` |
| 会话恢复 | 能力探测 `loadSession` 后 `session/load` | 启动参数 `--session <id>`（`get_state.sessionId`） |
| 权限 | `session/request_permission`（JSON-RPC 请求） | extension UI 子协议 `select/confirm` |
| 取消 | `session/cancel` 通知 | `abort` 命令 |
| 用户回显 | 忽略 `user_message_chunk`，由适配器本地补发 | 适配器本地补发 |

不支持的内核能力一律"优雅降级 + 明确提示"，不静默吞掉。

### 6. 设置存储

`userData/settings.json`：默认内核、providers（含套餐 Key）、每内核附加参数/环境变量、最近项目、UI 偏好；经 `sanitizeSettingsPatch` 写入。
工作流机器设置另存 `<userData>/workflow/settings.json`（`routeBindings` 等）。
桌面壳的设置与内核自身的配置（如 pi 的 settings、opencode 的 config）互不越界。

**渲染端单一写路径（L3）**：zustand `store.settings` 是 UI 真相源；持久化只经
`updateSettings` → IPC `settings:set` → 主进程 `SettingsStore.update`（含掩码还原 /
落盘信封）。`SettingsModal` 内的局部 draft（未点保存的表单态）是短暂 UI 态，不得
另开第二套「写盘」通道。读：`settings:get` → `getForRenderer()`（脱敏）。主进程
内部业务继续用 `settingsStore.get()` 明文。

`shared/` 除类型外承载大量**可测纯函数**（intent-routes、quota、model-profiles、
free-flow preflight、CDM…），主进程委托而非重写。

## 演示与截图

主进程支持三个参数（仅供测试/演示）：

- `--screenshot=<path>` 加载完成后延时截图并退出（配合 `--shot-delay=<ms>`）
- `--demo` 自动创建 Mock 会话并发起一个演示回合
- `--auto-allow` 权限弹窗出现 3 秒后自动点"允许"

`xvfb-run` 下即可无人值守截图。

## 已知限制

- Windows 解析与启动分支包含（`login-path` 注册表 PATH + `launch-kernel`
  win32 分支），但未在真机打包冒烟；打包目标本期仍以 Linux + macOS 为主
  （`electron-builder` 已含 nsis 配置）。
- dsh 内核未做真机冒烟（本机未安装 dsh CLI），接入路径与 kimi/opencode 相同
  （ACP v1），如遇 dsh 特有行为（`session/set_config_option` 等）已在适配器处理。
- 会话关闭/应用退出时转写归档到 `userData/archived-sessions/`，侧栏「历史会话」
  可打开只读转写并一键恢复内核上下文（ACP `session/load` 或 pi `--session`）；
  内核不记录 `kernelSessionId` 时仅迁移本地转写。
- 窗口重载（非应用退出）时，主进程 `session:list` 附带回放事件重建活跃会话
  （环形缓冲上限 500 条，工具 raw 已剥离）；回放 snapshot 与订阅之间的极短
  窗口可能丢事件，全量恢复仍以归档路径为准。
