# VAS Agent 人设 × 技能 × 子代理

壳层 VAS Agent 把三件事拆开：

| 维度 | 含义 | 落点 |
|------|------|------|
| **人设（个性）** | 强烈类人的说话方式 / 态度（傲娇、谄媚、狗腿、高高在上、抽象、幽默、偏执…） | `settings.vasAgent.personalities` + 内置预设 |
| **技能（功能）** | 能做什么：讨论咨询 / 绑定协助 / 项目巡检 / 界面微调 / 子代理 | 侧栏 mode；目录见 `src/shared/vas-agent-skills.ts` |
| **子代理** | 职责特化助手（文案 / 开发 / 调研 / 翻译 / 审校…）+ 偏好模型 | `settings.vasAgent.subAgents`；讨论咨询中选用，可由「子代理」技能提案 |

运行时：mode 基座 system（硬规则、JSON 提案格式）在前，当前人设的 `systemPrompt` **附加**在后，再附加当前子代理职责；不替换绑定 / 巡检 / 微调硬规则。

**讨论咨询**：侧栏可直接切换 `defaultModel`（不必进设置）；可对话创建子代理（结合套餐 `usageIntent` / `usagePriority`）；多轮记录写入 `userData/vas-agent-history.json`，重启后按 skill / 子代理线程续聊；「清空对话」会同步落盘。侧栏支持**卷起历史**与**全局搜索**（跨 mode + 子代理线程）。

## 本机数据

`settings.vasAgent`：

| 字段 | 说明 |
|------|------|
| `personalities` | 用户自定义或自 AWF 克隆的人设（不含内置） |
| `activePersonalityId` | 当前启用人设 id |
| `defaultModel` | Host LLM 路由；侧栏模型下拉与设置页共用 |
| `subAgents` | 本机子代理列表 |
| `activeSubAgentId` | 当前选中子代理；空=主讨论 |

人设条目：`{ id, name, systemPrompt, source: "builtin"\|"local"\|"awf", awfId?, description?, icon? }`。

子代理条目：`{ id, name, rolePrompt, description?, role?, preferredModel?, preferredModels?, tags?, icon? }`（提案亦可写 `systemPrompt`，sanitize 时并入 `rolePrompt`）。

内置人设（代码提供，不落盘）：温和 / 傲娇 / 谄媚 / 狗腿 / 高高在上 / 抽象 / 幽默 / 偏执。

旧版功能型内置 id（`builtin-bind` / `builtin-scan` / `builtin-tune`）若仍写在 `activePersonalityId`，解析时回落到默认「温和」；对应能力请用技能页签。

### 子代理创建（对话提案）

切换到「子代理」技能，或在「讨论咨询」中说「根据套餐意愿创建文案、开发、调研子代理」等；助手会注入本机模型、`usageIntent` / `preferFor` 与既有子代理；准备好后回复末尾附：

```json
{"subAgents":[{"id":"sub-copy-1","name":"文案子代理","rolePrompt":"…","preferredModel":"provider/model","tags":["writing"]}],"mode":"merge"}
```

确认后写入 `subAgents`。选中子代理后，对话走独立历史键 `sub:<id>`，并优先其 `preferredModel`（侧栏显式模型仍可覆盖）。

### 历史落盘

`vas-agent-history.json`：

- v1：`{ version: 1, byMode: { chat|bind|scan|tune: messages[] } }`（仍可读）
- v2：增加可选 `bySubAgent: { [subAgentId]: messages[] }`；侧栏可卷起历史并全局搜索（跨 mode + 子代理线程）

实现：`src/shared/vas-agent-personality.ts`、`src/shared/vas-agent-skills.ts`、`src/shared/vas-agent-subagents.ts`、`src/main/vas-agent.ts`。

## AWF 约定端点

经桌面 `awfProxy` 调用（鉴权与其它 AWF 功能相同）。平台未实现时 UI 显示明确错误，不阻断本机人设。

| 方法 | 路径 | 用途 |
|------|------|------|
| `GET` | `/api/vas-agent/personalities` | 列表（`items` / `personalities` / 顶层数组） |
| `GET` | `/api/vas-agent/personalities/:id` | 详情 |
| `POST` | `/api/vas-agent/personalities` | 分享；body `{ name, system_prompt, description? }`；响应含 `id` |

字段兼容：`system_prompt` / `systemPrompt` / `prompt`。
