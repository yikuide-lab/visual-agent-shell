# workflow-engine（VAS 内嵌）

`workflow-wise/v1` 工作流执行引擎，随 VAS 打包，供 `resources/workflow-agent.mjs`
（真工作流内核）在系统 node 下直接执行——asar 外的资源无法引用宿主 node_modules，
故随包携带。**运行时不依赖 dsh CLI。**

## 布局

- `engine/` — 引擎模块（Coordinator / executor / models / transcript 等）
- `js-yaml@4.3.1`（引擎唯一运行时依赖）→ `node_modules/js-yaml/js-yaml.mjs`
  （rollup ESM bundle 单文件，内含 argparse，无外部依赖）

引擎经 `engine/index.js`（及子模块）引入；`models.js`/`rsi-review.js` 内
`await import('js-yaml')` 由 `node_modules/js-yaml/package.json` 垫片解析到 ESM bundle。

> 引擎含 `collab_peer` 步骤类型与更完整的 coordinator 导出
> （`transitionWorkflow`、`resolveCollabJoinGate`、`applyStepHeal` 等）。
> Host（`workflow-agent.mjs`）注入 `runCollabPeer` + `WORKFLOW_COLLAB_DIR` 后可本机闭环；
> 未注入时仍会报「需要 Host-bound hook」。

## 活图 / 无种子动态图

- **产品 UI**：设计器「动态模式」=`conventional`（常规）\| `seedless`（无种子动态图）。
  无种子会自动启用监督者，并写齐 `labels.vas-dynamic=seedless`、`spec.dynamic.mode=seedless`、
  `spec.supervisor.seedless=true`（`applyDynamicMode` / `WorkflowSupervisorPanel`）。
  启动事件带 `dynamicMode` 快照；鸟瞰 `DynamicModeChip` 展示。详见
  `docs/workflow-kernel-spec.md`「产品动态模式」。
- `patchLiveWorkflow(run, workflow, patch, opts)` — 活图改图；`opts.pendingOnly` 时退化为旧
  `patchPendingWorkflow` 行为。
- `TaskStatus.Superseded` — 成功步骤不可物理删除时标记退役，输出保留，deps 可被下游替换。
- 空图：仅显式 knobs——`metadata.labels.vas-dynamic=seedless` 或
  `spec.dynamic.mode=seedless` 或 `spec.supervisor.seedless=true`——允许解析/校验通过；
  监督者启用本身不等于无种子（产品「常规」可拒绝空图）。
  `isRunComplete` 对空任务集返回 false；监督者在首 tick 前以 `__seed__` 强制生长。
  常规模式空 steps → 解析/校验错误（非仅 warning）。启动时壳侧
  `ensureSeedlessLaunchYaml` 会对已标 seedless 的 YAML 强制启用监督者并写齐 knobs。
- **迁移（有意破坏）**：旧 YAML「仅 `vas-supervisor=on` + 空 `steps`」不再隐含无种子。
  请在设计器把「动态模式」切到「无种子动态图」，或手写上述 knobs；仅开监督者会解析失败并提示迁移。
- 护栏：`spec.supervisor` / `spec.dynamic` 上的 `maxSteps`、`maxPatchesPerRun`、`maxAddsPerPatch`
  （见 `readLiveGuards` / `DEFAULT_LIVE_GUARDS`）。
- Coordinator：`applyLivePatch`（Running remove/rewrite/supersede 先 `abortStep`）、
  `applySupervisorPatch`（pending-only 兼容）、`growthHold` / `isAwaitingGrowth` 防止空图或
  监督者窗口内过早 completed。

## 工作流 hook 链

- 配置：YAML `spec.hooks`（`event/program/args/enabled/onError/tier`）或环境变量
  `WORKFLOW_HOOKS`（JSON，环境层前置先决策）；capabilities `features` 含 `hooks`。
- 事件：`step.check`（派发前；deny = 步骤判失败并跳过下游，patch = 仅本次派发改写）、
  `step.settle`（结算前；deny = 翻转失败，patch 白名单 `success/output/error/cost`）、
  `gate.resolve`（仅 approval 门；deny = 自动拒绝，`patch.decision` = 自动决议）、
  `shared.merge`（合并前；deny = 丢弃 patch，patch = 改写字段）。
- 执行：Host 侧 `resources/workflow-hooks.mjs` 注入 `Coordinator.options.hookGate`，
  spawn `resources/hook-runner.mjs`（与壳层 hooks 同一白名单/哨兵/失败策略协议）；
  引擎裸跑（无 host）时 `hookGate` 缺省 = 全部放行。
- 事件外显：`task:hook` → transcript `hook.deny`/`hook.apply`；`step.check` deny 另有
  `workflow.step.blocked`（protocol/store 已接）。
