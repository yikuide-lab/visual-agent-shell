# 内核接入指南

本桌面壳支持两类内核接入路径。目标：**为一个新内核接入只需实现一个适配器文件，
并在注册表登记一行，UI 零改动。**

## 四协议 CLI 内核与模型套餐

除 ACP / pi 外，壳内置四种常见 CLI 协议内核（适配器在
`src/main/kernels/claude|codex|geminicli/`）：

| 内核 | 协议 | 形态 | 能力 |
|------|------|------|------|
| claude | `claude-stream`（`--print --input/output-format stream-json`） | 长驻进程 | 全功能：多轮、工具卡（tool_use/tool_result）、权限（control_request）、`--resume` 会话恢复 |
| codex | `codex-json`（`codex exec --json`） | 每回合一次性进程 | 单轮执行 + `exec resume <thread_id>` 续会话；工具卡（command/file_change item） |
| gemini / qwen | `gemini-cli`（`-p/--prompt --output-format json`） | 每回合一次性进程 | 单轮问答（这两个 CLI 暂无多轮机器协议；无工具卡/权限流） |

**模型套餐路由**（设置 → 模型与套餐；`src/shared/providers.ts`）：Provider 模板（内置添加起点，含 apiKeyManagementUrl 与默认模型）与
注册表条目同表共存——`ProviderEntry = {id, name, kind, options{baseURL,
apiKey}, models{}}`，内置条目 id 为 `builtin:<templateId>`、可编辑（打
builtinModified）可禁用，自定义条目任意增删。**kind 一条一端点**：
`anthropic`（→ claude 内核 `ANTHROPIC_BASE_URL/AUTH_TOKEN`）或
`openai-compatible`（→ codex/qwen/gemini `OPENAI_BASE_URL/API_KEY`）；同一
服务商双协议 = 两条模板（如 `opencode-go-messages` / `opencode-go-chat`、
`commandcode-messages` / `commandcode-chat`）。
内置模板：GLM Coding Plan / BigModel API / Z.ai Coding Plan / Kimi for
Coding / DeepSeek（anthropic+openai 两条）/ MiMo Token Plan（两条）/
OpenCode Go（两条）/ Command Code（两条）。绑定内核时 kind 不匹配或条目禁用/无 key 不注入；用户
显式 env 优先级最高；未显式配模型时用条目默认模型。旧 preset schema
在设置加载时自动迁移，已填 key 不丢。

**双端点网关纠偏**（`src/shared/gateway-route-coerce.ts`，引擎侧
`resources/gateway-route-coerce.mjs`）：OpenCode Go / Command Code 按
**model id** 纠正 `kind` + `baseURL`（Claude → Anthropic `/messages`；
Gemini/OSS/OpenAI 族 → `/chat/completions`）。覆盖路径：Host LLM
`completeWorkflowLlm` / 工作流 `completeWithRoute`、路由表组装
`buildWorkflowLlmRoutes`、`pickWorkflowLlmRoute` / `pickRoute`、以及
CLI 套餐 env 注入（纠偏后 kind 仍须匹配内核）。`typesafe/jev` 等独立
endpoint 不纠偏。非上述网关（如 DeepSeek anthropic）原样透传。

**测试**：`resources/mock-claude|codex|gemini-agent.mjs` 三套 mock 覆盖三
种协议形态（`tests/providers-kernels.test.ts`：套餐注入矩阵 + 适配器端到端）。

## 前置概念

渲染端只消费 `src/shared/protocol.ts` 定义的统一事件流（`AgentEvent`）。一个
内核适配器（实现 `KernelAdapter` 接口）要做的事只有两件：

1. **下行**（内核 → 桌面）：把内核的线协议事件翻译成 `AgentEvent` 并 `emit`；
2. **上行**（桌面 → 内核）：实现 `prompt / cancel / setModel / setMode /
   respondPermission` 等方法。

## 接入一个 ACP 内核（推荐路径）

[Agent Client Protocol](https://agentclientprotocol.com)（ACP v1，JSON-RPC 2.0
over stdio，ndjson 分帧）是当前编码智能体的通用自动化协议，Kimi CLI、OpenCode、
DeepSeek Harness、Google Antigravity（agy）都支持。**如果你的内核支持 ACP，几乎不用写代码**：

1. 在 `src/shared/kernels.ts` 的 `KERNEL_DESCRIPTORS` 登记描述符：

```ts
{
  kernel: "myagent",            // KernelId 联合类型中同步添加
  label: "My Agent",
  protocol: "acp",
  program: "myagent",           // PATH 中的可执行名（必须是固定名）
  defaultArgs: () => ["acp"],   // 启动参数；需要 cwd 的可参考 opencode
  hint: "安装提示，未检测到时展示给用户",
  homepage: "https://…",
}
```

2. 在 `KernelId` 类型（`shared/protocol.ts`）与
   `main/kernels/launch-kernel.ts` 的 `spawn` switch 中各加一行（程序字面量）。
3. 完成。`AcpKernelAdapter` 会自动完成 initialize 握手、session/new、
   事件映射、权限弹窗、文件请求的 cwd 限制。

### ACP 能力差异的处理约定

- `session/set_model` 不存在时适配器自动降级尝试 dsh 的
  `session/set_config_option`，仍失败则以 notify 提示；
- `session/load` 取决于 initialize 返回的 `loadSession` 能力；
- 内核返回的 `models`/`modes`/`configOptions` 会被尽量归一到顶栏选择器。

## 接入一个私有协议内核（pi 路径）

参考 `src/main/kernels/pi/`：`client.ts`（协议客户端）+ `adapter.ts`（映射）。
stdio 子进程生命周期、pending 超时与 stderr 收集已抽到
`src/main/kernels/json-rpc-client.ts`（`StdioJsonLineClient`），ACP/pi 客户端
共用；新客户端只需实现 `handleMessage`（帧解析）与自己的请求编码。
要点：

- 使用 `JsonlProcess`（严格 LF 分帧，非 readline）；
- 带 id 的请求/响应关联、无 id 的事件流分开处理；
- 把内核事件映射到 `AgentEvent`，缺失的能力优雅降级并 `notify`。

## 测试你的接入

1. **协议冒烟**：仿照 `scripts/smoke-acp.mjs` 写一个独立脚本，验证 initialize
   → session/new → prompt 全链路；
2. **适配器测试**：仿照 `tests/acp.test.ts`，用 `resources/mock-agent.mjs` 的
   方式给你的内核写一个 mock（`resources/` 下），断言统一事件序列；
3. **界面检查**：`xvfb-run npx electron . --demo --auto-allow
   --screenshot=shots/x.png --shot-delay=…`（Mock 内核走 ACP，验证的是壳而非内核）。

## 安全约束（不可绕过）

- 内核**程序名固定**：`launch-kernel.ts` 的 spawn 程序位是字面量，设置与
  会话参数都不能替换可执行文件（Mimosa 门禁 + 桌面壳安全模型的共同要求）；
- ACP 客户端文件请求只允许会话 cwd 内路径（`assertInsideCwd`）；
- 渲染端不得接触内核进程对象与原始协议行；调试走 `session:raw-log` 通道。

## 自定义 ACP 内核（设置登记）

无需改代码即可增加「类似 kimi」的 ACP 别名：

1. 打开设置 → 内核 →「自定义 ACP 内核」
2. 填写 slug / 显示名 / **白名单程序**（`pi`/`dsh`/`kimi`/`opencode`/`node`）/ 启动参数 JSON
3. 保存后侧栏出现 `custom:<slug>`，探测与启动走同一套 `AcpKernelAdapter`

程序位仍由 `launch-kernel.ts` 的 AllowedProgram 字面量 switch 决定，**禁止任意路径**。

## 文件检查点与回滚（跨内核安全网）

## Hooks 事件系统

壳层生命周期钩子，在会话/回合/工具/权限事件上执行用户配置命令。

- **配置**：`settings.json` 的 `hooks` 段（`HookConfig[]`：event / program /
  args 模板 / kernelFilter / enabled）。占位符：`$SESSION_ID` `$KERNEL`
  `$CWD` `$TOOL_TITLE` `$STOP_REASON`。
- **事件**：`turn.started` `turn.completed` `tool.started` `tool.completed`
  `permission.requested` `permission.resolved` `session.created` `session.closed`。
- **执行链**：broadcast() 事件映射（`src/main/index.ts`）→ `fireHooks()`
  （`src/main/hooks-exec.ts`，经 launchKernelProcess node 分支）→ runner
  脚本（`resources/hook-runner.mjs`，stdin JSON → 白名单 `execFile`）。
- **安全**：程序白名单 11 个字面量；execFile 不走 shell；fail-open + 5s 超时。
- **测试**：`tests/hooks.test.ts`（sanitize + runner 端到端）。

## 驾驶舱扩展

- **用量成本看板**：`context.usage` 事件 → Composer 工具行用量色条
  + 驾驶舱 UsageBoard（按内核聚合 tokens/会话/峰值%）。
- **AI 管家常驻**：`startStewardTimer`（10 分钟）→ `autoStewardScan`
  （busy 跳过 → 发 steward prompt → 结论写 `.vca/notes/steward/` → 历史
  时间线在驾驶舱）。
- **多内核 A/B**：`runAbComparison(prompt, kernelA, kernelB)` —
  同 prompt 双内核同时创建会话+发送；驾驶舱 AbComparisonButton 弹层。
- **Composer 工具行**：📎 上下文（文件浏览弹层+附件 chips+多块发送）；
  🛡 权限三档（含主进程只读写闸门）；🤖 模型 chip；⚙ 工作流+参数直启。

壳层实现，**所有 ACP 内核自动受益**（`src/main/checkpoints.ts`）：

- **写前快照（copy-on-write）**：内核经 `fs/write_text_file` 写文件时（唯一经壳
  写入路径），回合内首次触碰的文件先快照写前内容到
  `<cwd>/.vca/checkpoints/<sessionId>/<turnNo>/<relPath>` + `manifest.json`。
  新建文件记 `created`（回滚即删），超大（>2MB）/越界文件记 `touched`（不可恢复）。
- **回滚**：渲染端 user 气泡 hover 出现 ↩ 按钮 → IPC `session:rewind` →
  恢复快照文件、删除新建文件、报告不可恢复文件 → 本地转写截断到该回合前 →
  `restartSession({ fresh: true })` 全新重启内核会话（不带 session/load 恢复）。
- **回合号对齐**：渲染端按 user 消息序数（1 基）经 `sessionPrompt.turnNo` 传入，
  保证检查点、转写截断、UI 标记三者对齐。
- **约束**：单回合 ≤200 文件、每会话保留最近 50 回合、总量 ≤200MB（超限从最旧
  淘汰）；路径经 `assertInsideCwd`（realpath 防 symlink 逃逸）。
- **对话级回滚的诚实边界**：回滚退掉的是
  **文件 + 本地转写（含 thought 条目）+ 计划**；但 `restartSession({fresh:true})`
  不带 `resumeKernelSession`，**内核上下文从零重建** —— 保留的前 N-1 个回合对模型
  而言完全不存在。回滚后 UI 会明确提示这一点。
  Claude Code 的 `/rewind` 能把对话一并退回内核，因为它能改自己的会话状态；
  我们做不到 —— ACP 协议没有「回退到历史某个点」的能力（`session/load` 只能恢复
  到最新状态）。要做等价物只能做**上下文重建**（把保留的回合当合成消息重放进新会话），
  但会丢失工具调用与推理链、并可能误导模型，属需要单独评估的工程，未实现。
- **诚实边界**：内核自写文件不经壳写通道
  （pi / claude / codex 等，或 ACP 内核绕过 `fs/write_text_file` 直接落盘），
  无写前内容可快照。壳从**工具事件**得知「某文件将被改写」，登记为 `touched`，
  回滚时进入 `unrestorable` 并提示「无法恢复」，**不再静默假装成功**。

  > **确定性恢复（回合起始基线）**：`beginTurn` 扫一遍工作区，只记每个文件的
  > `(mtimeMs, size)`（不拷内容）。工具事件到达时比对基线：
  > - **一致** → 证明内核尚未落盘，此刻拷贝拿到的**就是写前内容**，可给出与
  >   ACP 通道同等的确定性恢复（这正是 Claude Code 逐次拦截 Edit/Write 的等价物）；
  > - **不一致** → 可能已被改写，拷贝只会拷到新内容，此时**诚实降级**为
  >   `touched`，报「无法恢复」。
  >
  > 之所以要比对而不是直接快照：工具事件与内核实际落盘之间**没有跨进程屏障**，
  > 无脑快照若晚一步，回滚会「看起来成功」却没真退回 —— 比明说恢复不了危险得多。
  >
  > 基线成本与边界：仅在内存（重启后丢失 → 降级为 touched）；跳过
  > node_modules/.git/dist 等重目录与 .vca 自身；文件数上限 2 万、扫描墙钟上限
  > 300ms，超限即本回合放弃基线。

  > **已登记的内核**：`pi`（`tool_execution_start.args.path`）、
  > `claude`（`tool_use.input.file_path` / `notebook_path`）—— 均为
  > write/edit 类工具登记为 `touched`。
  >
  > **仍未覆盖（已知残留，如实列出）**：
  > - `bash` 工具里的 `>` / `sed -i` / `tee` 重定向写入不带文件路径参数，
  >   壳无从得知，各内核均仍是静默残留；
  > - `codex` 的 `file_change` 事件只暴露不透明的 `changes` 值，取不到结构化
  >   路径，暂无法登记；
  > - `geminicli` / `llm` 适配器不上报带路径的工具事件。
  >
  > 要**确定性**可回滚（而非诚实报不可恢复），需要内核侧写通道配合，或回合
  > 起始基线（对工作区做基线快照）—— 属架构级改动，未实现。

## 跨内核项目记忆（Repo Wiki-lite）

壳层实现，所有内核共享（`src/main/project-context.ts` / `src/main/notes.ts`）：

- **`.vca/project/context.md`**：会话创建时缺失则脚手架生成模板（可自由编辑）。
  **首条 prompt 前缀注入**（≤4KB 截断；未编辑的模板不注入；设置 → 界面 →
  「注入项目上下文」可关）——内核无关，任何 ACP 内核的第一回合都能拿到项目
  背景。回滚后 `restartSession({fresh})` 的首条消息会重新注入 ——
  判据是「本会话是否已注水过」而非 `turnNo === 1`。
  旧写法在回滚场景失效：回滚后 `turnNo = N ≠ 1` 永不满足，而回滚恰是内核上下文
  被清空、最需要项目背景的时刻。
- **`.vca/project/index.json`**：轻量索引——文件树（封顶 2000 条/6 层，跳过
  node_modules 等）+ 最近提交摘要（读 `.git/logs/HEAD` reflog，纯 fs，不
  spawn git）。当前供人工查阅与后续功能使用。
- **项目笔记**（`<cwd>/.vca/notes/*.md`）：TopBar「笔记」面板读写，跨会话/
  跨内核共享；文件名白名单 + notes 目录 jail（`src/main/notes.ts`）。

## 工作流专用内核

工作流内核须实现 DAG 并发、shared vision、Gate 等能力，事件经 `agent/event`
通知推送。完整功能与协议要求见 **[workflow-kernel-spec.md](./workflow-kernel-spec.md)**。

内置演示：侧栏选择 **Mock Workflow**，发送任意 prompt 即可看到并行步骤与
shared vision 事件——会话右侧**流程拓扑鸟瞰**（`WorkflowPanel` dock，Run 启动时自动打开）与聊天内执行解释可视化拓扑 / 改图 / Shared Vision，
approval gate 经弹窗决议（IPC `session:resolve-gate`）。

界面检查：`xvfb-run npx electron . --demo-workflow --screenshot=shots/wf.png
--shot-delay=5000`（门禁等待态；`--auto-allow` 加 13s 延时截完成态）。

真内核：侧栏选择 **Workflow（VAS 引擎）**——`resources/workflow-agent.mjs` +
随包 `resources/workflow-engine/`（VAS 内嵌；无需 dsh CLI），执行真实
`workflow-wise/v1` YAML（`session/prompt` 提交 YAML，或经 `workflow/start` 方法）。
llm/task 步骤为 Host hook：`inputs.result` 脚本结果、`WORKFLOW_LLM_CMD` 外部命令，
或确定性本地执行器。transcript JSONL 落在 `<cwd>/.vca/workflow-state`（`--state-dir`
可改），`sub_workflow` 的 `ref` 解析 `<cwd>/.vca/workflows/<ref>.yaml` 或
`params.workflows` 内嵌映射。
