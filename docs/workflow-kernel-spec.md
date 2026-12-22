# 工作流专用内核规范（Workflow Kernel Spec）

本文档定义 Visual Agent Shell 上「工作流专用内核」须实现的功能与协议约定。
DSL 为 `workflow-wise/v1`；执行面为
**VAS 内嵌引擎**（随包 `resources/workflow-engine/`，运行时不依赖 dsh CLI）。

相关实现：

- 统一事件：[`src/shared/protocol.ts`](../src/shared/protocol.ts)（`workflow.*` AgentEvent）
- ACP 扩展方法名：`WORKFLOW_ACP_METHODS`
- 测试夹具（非产品内核）：[`resources/mock-workflow-agent.mjs`](../resources/mock-workflow-agent.mjs)
- 真内核：[`resources/workflow-agent.mjs`](../resources/workflow-agent.mjs)（VAS 内嵌引擎见
  [`resources/workflow-engine/`](../resources/workflow-engine/README.md)）
- 接入总览：[`kernel-integration.md`](./kernel-integration.md)

## script 执行策略（三档）

| 档位 | 语义 | 行为 |
|---|---|---|
| `deny` | 禁止 script 步骤 | 直接拒绝。**不可信来源工作流（他人社区导入）的唯一可靠选择** |
| `workspace-only` | 脚本可用，cwd 锁在工作区内 | 词法包含性 + realpath 双层校验（**默认档**） |
| `allow` | 脚本可用且**不设工作区限制** | 仅规范化路径，不做 jail |

- 三档各有可观测、可测试的差别。
- 默认档是 `workspace-only`（`shared/workflow-settings.ts`）。`allow` 只影响显式选择 allow 的用户。
- jail 校验已对齐壳侧 `fs-guard.ts` 的三层标准（词法 → realpath 根 → realpath
  目标，缺失时回溯最近存在祖先），以避免通过 symlink 逃出工作区。
- 未知策略值 fail-closed 当 `workspace-only`。

> **限制**：`workspace-only` 只约束 **cwd**，不约束脚本能访问什么。
> script 步骤本质是 `bash -c <工作流正文>`，**任意代码执行**，拥有当前用户的
> 完整文件与网络权限。凭据类环境变量已剥离（见 `engine/script-env.js`），但那只是
> 纵深防御。当前不提供进程级隔离（landlock / seccomp / bwrap），不要把本节当作沙箱。

## 1. 定位

工作流内核**不是**又一个聊天 CLI，而是实现 **workflow-wise/v1 执行面** 的后端：

| 角色 | 职责 |
|------|------|
| 桌面壳 | Run / Gate / Shared Vision 可视化；把 ACP/`agent/event` 映射为统一事件；**引擎英文 diagnostic 在 VAS 层本地化**（`workflow-engine-messages` → `messageParts`，不改内嵌的 `resources/workflow-engine`） |
| 工作流内核 | DSL 校验、DAG tick、步骤执行、共享黑板、能力协商、可观测 transcript（校验 message 保持英文，供 CLI/跨仓） |

聊天内核（pi / kimi 等）可作为内核内部的 `task`/`llm` Host hook，但：

- **会话不跨步骤复用**（每 `task` 独立 ephemeral session）
- **共享状态只走 `run.shared`（shared vision blackboard）**，不走用户对话历史

## 2. 必选能力矩阵

| 能力域 | 要求 |
|--------|------|
| DSL | 解析/校验 `apiVersion: workflow-wise/v1`；步骤：`script` / `task` / `llm` / `approval` / `sub_workflow` / `use` / `doc_edit` / `collab_peer` / `knowledge`（只读检索） |
| 跨机器执行 | `dispatch: local \| awf-executor`（仅 llm/task，缺省 local）；`dispatch_options: { labels?, deadline_sec? 30–86400, permission_policy? }`；Host `host/awf/task` → AWF `/api/executor-tasks`；external_ref = `vas:run:<runId>:step:<stepId>:dispatch:<dispatchId>`（缺 dispatchId 时省略 dispatch 段）；本地中止经 `host/awf/cancel` DELETE queued 任务；transcript `awf.dispatch` / `awf.settle` |
| 工作区隔离 | `workspace: shared \| isolated`（仅 llm/task；缺省 shared）。`isolated` 的 task 步经 `host/run_ephemeral_task` 请求壳为该步分配独立 git worktree（非 git 项目降级并明示）；能力表 `workspaceIsolated`。`dispatch: awf-executor` 的远端步骤由远端执行环境负责，忽略该字段 |
| 设计器资源节点 | 调色板「能力工具」可拖出 `use` / `knowledge` / 技能 `task`；MCP 操作由 `mcp:tools-list` 选择；资源节点写 `spec.grants`（声明≠授权）。模型拖放 = 本机 step pin，不写 YAML。 |
| DAG 并发 | `deps` 全部完成/跳过即可派发；有效并发 `min(coordinator.maxConcurrency, spec.max_concurrency, resources.concurrency)`；tick **串行化**防双派发 |
| 跨 Run | `maxActiveRuns`；`sub_workflow` 计入预算；停父 abort 子 |
| Executor | `submit(dispatchId, step, context)` / `poll` / `abort`；尊重 timeout / AbortSignal |
| Shared vision | 消费 `ExecutionContext.shared`；产出 `{ shared }` 或 `{ vision_append }`；浅合并；`vision_append` 用 `\n\n` 拼接；可 resume |
| 上游输出 | 注入 `stepOutputs`；prompt 分区 `## Shared vision` / `## Upstream step outputs` |
| Gate | `approval`；`resolveGate`；离线 resolve 可再挂接 |
| 失败策略 | retries；`on_failure`: fail \| skip \| compensate |
| 能力协商 | `engineCapabilities()` ↔ `metadata.requires[]`；缺失 → `capability_missing`；含 `livePatch` / `seedlessDynamic` |
| 活图 / 无种子 | `patchLiveWorkflow`：Pending 自由改；Succeeded/Skipped 可挂新 deps；Running 先 abort；Succeeded 不可物理删除用 `supersede`；护栏 `maxSteps` / `maxPatchesPerRun` / `maxAddsPerPatch`；空图仅显式 knobs（`vas-dynamic=seedless` / `spec.dynamic.mode=seedless` / `spec.supervisor.seedless`）由监督者首包生长；监督者启用≠无种子 |
| 产品动态模式 | 设计器「动态模式」：`conventional`（常规，需有 steps）\| `seedless`（无种子动态图，空 steps + 自动启用监督者）。UI 经 `applyDynamicMode` 写回 `labels.vas-dynamic` + `spec.dynamic` + `supervisor.seedless`；启动路径 `ensureSeedlessLaunchYaml` 对齐 knobs；Run 启动快照 `workflow.run.started.dynamicMode`，鸟瞰 chip + 叙事 `run-start` 展示模式标签。中途改模式不改写进行中 Run（需重跑/续跑）。**迁移**：旧「仅监督者 on + 空 steps」≠无种子，须显式切模式或写 knobs。见 `src/shared/workflow-supervisor-config.ts`、`WorkflowSupervisorPanel` |
| 监督模式 | `spec.supervisor.mode`：`inline` \| `workflow` \| `auto`（默认）；可选钉死 `provider`+`model`；`routing.tiers.{easy,standard,hard}` 按规则难度换档；`ref` 预置子工作流作监督者（输出 `shared.supervisor_patch`）。路由优先级：钉死 > 档位 > `capability` > 全局 `WORKFLOW_LLM_ROUTES`。难度：空图/`__seed__`/失败 → hard；高 patch/pending → hard/standard；否则 easy。transcript：`supervisor.route` |
| 步骤路由（领域×难度×角色） | **步骤** LLM 按 `domain@difficulty@role` 解析，回落：`general@difficulty@role` → `domain@standard@role` → 过渡键 `role@difficulty` / 裸 `role` → `__default__`。宿主路由表由 `buildWorkflowLlmRoutes` 从 `routeBindings` 展开（旧 `capabilityBindings` 读入迁入）。YAML 步骤声明 `domain` / `role` / `difficulty`；旧 `capability` 读入视作 `role`。能力标签在模型属性 `ProviderModelInfo.capabilities[]`，不进主键。运行档基线 `standard`，由监督调用点 `maybeRunSupervisor` 统一刷新。transcript：`llm.request.data.tier`。见 `resources/workflow-llm-client.mjs` `pickRoute` |
| 步骤难度档·边界 | ① 刷新是**升档敏感**的：步骤失败或补丁/pending 多会让 `scoreSuperviseDifficulty` 给 hard，后续步骤因此走深档模型（属有意的「出错加重算力」策略）；② 只绑定 standard 的配置完全不受影响（任何档都回落 standard）；③ 步骤声明了某 capability 但该能力无绑定时**刻意不回落默认能力**（留空交 preflight 报「未绑定模型路由」），否则用户永远发现不了漏配 |
| 两套档位分轨 | `spec.supervisor.routing.tiers` = **监督者自身**模型换档；`routeBindings[].difficulty` = **步骤**路由换档。目录难度可扩展；历史三档 easy/standard/hard 仍为种子。互不写回，避免双轨互相覆盖 |
| 可观测 | transcript JSONL；dispatch / settle / run complete\|fail；`supervisor.route` / `supervisor.patch` |
| 安全 | `script` cwd jail（`workspace-only`）；禁止任意远程代码加载 |
| AWF（建议） | register / heartbeat / claim / result；`capabilities.task` |

## 3. Shared vision 语义

Shared vision 的合并规则：

1. 步骤结果可含 `{ shared: object }` 或 `{ vision_append: string }`
2. 亦可从 LLM `{ text }` 中解析 JSON，取 `shared` 或 router 形状（`match`/`plan`/`rationale`）
3. `mergeSharedVision(current, patch)`：浅合并键；`vision_append` 拼接
4. 成功 settle 后写入 `run.shared`，resume 时恢复；`workflow/start.resume` 可把上次成功步骤标成 completed 并从失败步骤续跑

## 4. 与统一协议 / ACP 的约定

### 4.1 AgentEvent

- `workflow.run.started|updated|completed|failed`
- `workflow.step.dispatched|settled`
- `workflow.shared.updated`
- `workflow.gate.requested|resolved`
- `workflow.capabilities`

### 4.2 ACP 扩展方法（固定命名）

| 方法 | 方向 | 说明 |
|------|------|------|
| `workflow/start` | 壳→内核 | 启动 Run；返回 `{ runId }`。可选 `resume`：`{ fromRunId, retryStepId, completed[], shared? }`，跳过已成功步骤从失败步骤续跑 |
| `workflow/abort` | 壳→内核 | 中止 Run |
| `workflow/resolve_gate` | 壳→内核 | `{ runId, gateId, decision, token? }` |
| `workflow/capabilities` | 壳→内核 | 返回 stepTypes / features（含 `livePatch` / `seedlessDynamic`） |
| `workflow/patch` | 壳→内核 | 显式活图注入：`{ runId, patch }`，走 `applyLivePatch`（Running 先 abort） |

### 4.3 事件推送

内核以 JSON-RPC **通知**推送统一事件：

```text
method: agent/event
params: <AgentEvent>   // 必须含 type 字段
```

桌面 `AcpClient` 将 `agent/event` 转发为 `KernelAdapter` 的 `emit`。

标准 ACP `session/update` 仍用于助手文本/工具卡片；工作流结构化状态优先走 `agent/event`。

### 4.4 KernelAdapter 可选方法

```ts
startWorkflow?(args): Promise<{ runId: string }>
resolveGate?(args): Promise<void>
abortRun?(runId: string): Promise<void>
```

适配器可透传上述 ACP 方法；UI 消费事件即可。

## 5. 登记方式

产品内核：`workflow`（`resources/workflow-agent.mjs`，program=`node`）。  
`resources/mock-workflow-agent.mjs` 仅作测试 ACP 夹具，不再注册为 KernelId。

优先 ACP + 本规范扩展；在 [`kernels.ts`](../src/shared/kernels.ts) 增加描述符，或由用户在设置中登记自定义 ACP（program 白名单）。

## 6. 非目标

- 在 Visual Agent Shell 内重写完整画布设计器（市场 / AWF 外链即可）
- 跨步骤共享用户聊天历史
- 用户自定义任意二进制路径（仅 AllowedProgram 白名单）
