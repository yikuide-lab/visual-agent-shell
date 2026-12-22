<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>通用可视化编码智能体桌面 —— 内核可切换。</strong><br>
  以 <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b> 为执行内核。<br>
  内置 <b>VAS 工作流</b>，用于编排多步骤任务；并提供面向论文和文档的<b>可视化研读</b>。
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-informational" alt="platform">
  <a href="https://github.com/the-shop/mitnc/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <img src="https://img.shields.io/badge/kernels-4%2B%20switchable-4D6BFE" alt="kernels">
</p>

## 这是什么

一个 Electron 桌面壳，把任意一个编码智能体 CLI 变成可视化桌面应用：

- **可切换内核** —— 同一套界面，可以在 pi / dsh / Kimi CLI / OpenCode CLI（以及内置 Mock 演示内核）之间自由切换。每个内核以独立子进程运行在项目目录中，桌面壳拥有完整生命周期管理。
- **统一协议** —— 所有内核的事件归一到一套统一模型（`src/shared/protocol.ts`）：流式消息、思考过程、工具调用卡片、计划（Plan）、权限请求。渲染端只认统一协议，不感知内核差异。
- **可视化** —— 对话流 + 工具卡片（含 diff 视图）+ 计划进度 + 权限弹窗 + 内核原始日志面板。
- **VAS 工作流** —— 把多步骤任务组织为工作流图，支持可视化设计、并行执行、审批门和报告导出。见 [VAS 工作流](#vas-工作流)。
- **可视化研读** —— 在三栏阅读器中阅读论文和文档，添加批注、提出助读问题，并为全文、选中段落、公式、插图和表格生成可视化解读。见 [可视化研读](#可视化研读)。
- **安全边界** —— 渲染端全程沙箱（`contextIsolation` + `sandbox:true`，无 Node 能力）；内核程序名固定在启动器中（设置只能追加参数/环境变量）；ACP 客户端文件能力限制在会话目录内；Web 服务不对外监听。

<p align="center">
  <img src="docs/images/vas-session.png" alt="VAS 编码会话" width="960">
  <br>
  <sub>编码会话：智能体读取库存模块，加入库存可用性检查，并在差异视图中显示修改。</sub>
</p>

## 支持的内核

| 内核 | 接入协议 | 启动命令 | 状态探测 |
| --- | --- | --- | --- |
| [pi](https://github.com/badlogic/pi-mono) | pi RPC（JSONL over stdio） | `pi --mode rpc` | 自动探测 PATH |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | ACP v1 | `dsh --profile acp` | 自动探测 PATH |
| [Kimi CLI](https://moonshotai.github.io/kimi-code/) | ACP v1 | `kimi acp` | 自动探测 PATH |
| [OpenCode](https://opencode.ai) | ACP v1 | `opencode acp --cwd <dir>` | 自动探测 PATH |
| [Google Antigravity (agy)](https://antigravity.google) | ACP v1 | `agy-acp` 或 `agy acp` | 自动探测 PATH |
| Workflow（VAS 引擎） | ACP + 工作流扩展 | `node resources/workflow-agent.mjs` | 始终可用（内嵌引擎，无需 dsh） |
| 直连模型（llm） | Host LLM | （不 spawn CLI） | 有可用套餐时可用 |
| 自定义 ACP | ACP v1 | 设置登记（白名单 program + args） | 按 program 探测 |

内核未安装时在侧边栏显示"未安装"并给出安装提示；已安装即可直接新建会话。接入说明见 [docs/kernel-integration.md](docs/kernel-integration.md)；工作流专用内核规范见 [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md)。

## 快速开始

### 安装包（Linux）

一键打包（产物在 `release/`；建议在**对应平台本机**构建）：

```bash
# Linux（默认 deb + rpm）
npm run dist:linux
npm run dist:linux:deb
npm run dist:linux:rpm             # 需 rpmbuild，Debian: apt install rpm

# macOS（默认 dmg）
npm run dist:mac
npm run dist:mac:zip

# Windows（默认 NSIS .exe；Git Bash 或 PowerShell）
npm run dist:win
npm run dist:win:portable
.\scripts\dist-win-release.ps1     # 原生 PowerShell

USE_MIRROR=1 npm run dist:linux    # 国内 Electron 镜像（mac/win 脚本同样支持）
SKIP_BUILD=1 npm run dist:mac      # 已 build 时跳过编译
```

等价手动：`npm run build && npx electron-builder --linux deb rpm`（或 `--mac dmg` / `--win nsis`）。

安装示例：Linux `sudo apt install ./release/*.deb`；macOS 打开 `.dmg` 拖入 Applications；
Windows 运行 `*Setup*.exe`。安装后应用菜单启动，或运行 `visual-agent-shell`。

> 国内网络：`ELECTRON_MIRROR` + `ELECTRON_BUILDER_BINARIES_MIRROR` 指向 npmmirror，或 `USE_MIRROR=1`。
> mac 分发建议自行 codesign / notarize；未签名包仅适合本机试用。

### 从源码运行

```bash
pnpm install
npm run build          # 编译主进程 + 渲染端
npm start              # 启动桌面应用
```

开发模式（渲染端热更新）：

```bash
npm run dev
```

验证与测试：

```bash
npm test               # 单元测试 + 内核适配器端到端测试
npm run typecheck      # 双 tsconfig 类型检查
npm run smoke:acp      # 对真实内核做 ACP 冒烟（opencode / kimi）
npm run smoke:pi       # 对真实 pi 做 RPC 冒烟
npm run dist:dir       # 打包（未打包成安装器的目录形态）
```

> 提示：国内网络安装 Electron 可用 `ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm rebuild electron`。

## 架构（一分钟版）

```
+-------------------------------------------------- Electron --------------------------------------------------+
|  Renderer (React, sandboxed)                                                                                 |
|    Unified event stream <-- ipcRenderer.on(agent:event) --------------+                                      |
|  Preload (contextBridge: allowlisted API)                             |                                      |
|  Main                                                                 |                                      |
|    SessionManager --> KernelAdapter ----------------------------------+                                      |
|        |                  +-- AcpKernelAdapter (kimi/dsh/opencode/mock)                                      |
|        |                  +-- PiKernelAdapter   (pi)                                                         |
|    launch-kernel.ts (the only spawn point: fixed program name + argument array + shell:false)                |
+--------------------------------------------------------------------------------------------------------------+
```

图中文字对照：

- Unified event stream：统一事件流
- allowlisted API：白名单 API
- the only spawn point: fixed program name + argument array + shell:false：唯一 spawn 点：固定程序名 + 参数数组 + shell:false

详细设计见 [docs/architecture.md](docs/architecture.md)。

## VAS 工作流

工作流是 VAS 的特色功能。工作流把一项多步骤任务描述为有向图：每个步骤列出它所依赖的步骤，依赖已经结束的步骤可以在并发上限内同时运行。Workflow 内核内置在 VAS 中，引擎位于 `resources/workflow-engine/`，由 `resources/workflow-agent.mjs` 运行。它始终可用，不需要另外安装智能体 CLI。

工作流定义使用 YAML，格式为 `apiVersion: workflow-wise/v1`。

### 设计、工作流库与模板

从命令面板打开「工作流」，进入工作流工作室。各页面的用途如下：

- **项目库**：管理项目可用的工作流。点击工作流名称进入设计，也可以从模板把工作流加入本项目。
- **设计**：在可视化画布上编辑工作流，排列步骤、连接依赖，并配置各个节点。设计助手可以根据自然语言描述生成或改写工作流 YAML。
- **运行**：查看当前运行的流程拓扑和各步骤的状态。
- **市场**：在 AWF 市场浏览公开模板和共享工作流，并导入到本地。公开内容无需登录即可浏览和导入。
- **节点配置**：配置模型绑定、失败策略和脚本执行策略。
- **协作**：邀请成员，协调协作式的工作流任务。

项目工作流保存在项目的 `.vca/workflows/` 中。本机全局库中的工作流保存在 `userData/workflow-global/`，可以跨项目复用。内置模板随软件放在 `resources/workflow-templates/`。应用模板时，模板的 YAML 会复制到项目的 `.vca/workflows/`。

内置模板包括自动代码审查、部署流水线、多模型代码审查、多模型编码、文档审查与修订、问题分析、金融问题分析、水产养殖专家问答、资源使用示例，以及带监督者的自反馈流程。

### 步骤类型

| 步骤类型 | 用途 |
| --- | --- |
| `script` | 执行 shell 命令。 |
| `task` | 让智能体在独立会话中完成一项任务。 |
| `llm` | 向语言模型发送提示词。 |
| `approval` | 暂停运行，等待人工决定。 |
| `sub_workflow` | 把另一个工作流作为一个步骤运行。 |
| `use` | 调用工作流所声明的工具或 MCP 操作。 |
| `doc_edit` | 根据修改意见修订文档。 |
| `collab_peer` | 与协作参与者交换工作内容。 |
| `knowledge` | 从知识库检索信息。检索是只读的。 |

在设计器中，可以把能力工具面板中的工具放到画布上，生成 `use`、`knowledge` 或技能 `task` 节点。把模型拖到 LLM 节点上，会把该模型保存为这个步骤在本机使用的模型。

### 执行与共享结果

- **依赖与并发**：一个步骤的全部依赖都已完成或跳过后，该步骤才会被派发。实际并发数受工作流、协调器和可用资源的限制。
- **共享视图（Shared vision）**：各步骤通过本次运行的共享视图交换共享状态。步骤可以向其中合并字段，也可以追加文本。后续步骤还会收到前面步骤的输出。
- **审批门**：`approval` 步骤会停在审批门，直到提交决定。运行随后按该决定继续。
- **失败处理**：步骤可以重试。`on_failure` 策略可以让运行失败、跳过该步骤，或执行补偿。
- **断点续跑**：运行失败后，可以从失败的步骤继续。已经成功的步骤会跳过，共享状态会恢复。
- **监督者与动态图**：监督者可以检查运行进展，并调整尚未完成的步骤。常规模式从已经定义好的步骤开始。无种子动态模式从空图开始，由监督者在运行过程中生成步骤。
- **模型路由**：LLM 步骤可以声明领域、难度和角色。工作流设置把这些声明绑定到模型，使不同步骤可以使用适合其工作的模型。
- **工作区隔离**：`llm` 或 `task` 步骤可以请求独立工作区。在 Git 项目中，该步骤会获得自己的 Git worktree。
- **报告导出**：工作流产出可以导出为 Markdown、HTML、PDF 或 PNG。HTML、PDF 和 PNG 使用白底、青绿色强调的报告版式。

### 脚本执行策略

脚本步骤以当前用户的权限执行 shell 命令。脚本执行策略有三档：

| 档位 | 行为 |
| --- | --- |
| `deny` | 拒绝脚本步骤。从不可信来源导入的工作流应使用这一档。 |
| `workspace-only` | 允许脚本步骤，并把工作目录限制在工作区内。这是默认档。 |
| `allow` | 允许脚本步骤，不限制工作目录。 |

`workspace-only` 限制的是工作目录。它不隔离进程，也不限制命令能够进行的全部文件和网络操作。

工作流内核规范见 [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md)，报告版式见 [docs/workflow-report-document.md](docs/workflow-report-document.md)。

<p align="center">
  <img src="docs/images/vas-workflow-design.png" alt="VAS 工作流设计" width="960">
  <br>
  <sub>工作流设计：多模型代码审查先收集变更，再并行进行安全、质量和设计审查，最后汇总结果并等待审批。</sub>
</p>

## 可视化研读

可视化研读帮助读者在保留原文的同时理解论文和文档。可以从欢迎页的「研读」入口或知识库中的「研读论文」打开。本地文件，以及通过 DOI 或 arXiv 指定的论文，都可以加入研读队列。

### 阅读器

阅读器分为三栏：

- **目录**：文档目录，用于在章节之间跳转。
- **正文**：PDF 或 Markdown 正文。
- **右栏**：读后卡、批注、助读和图解。

PDF 阅读器支持双语重排、导出带批注的 PDF，以及暗黑和护眼主题。处理进度显示在顶栏，准备文档期间仍可继续阅读。

### 批注与助读

- 选中文字后，浮条提供批注、助读、翻译和复制。
- 段落和章节的选区提供解释、总结和翻译。
- 助读面板提供针对全文的常用提问。
- 助读回答中的 `[p12]`、`p12-b4` 等引用可以点击，回到原文的对应位置。
- 系统根据文档生成读后卡草稿，经用户确认后写入知识库。

### 图解

图解把文档中选定的对象转成图，显示在原文旁边。图解留在阅读器内。

| 对象 | 默认图型 | 其他图型 |
| --- | --- | --- |
| 文章整体 | 论证脉络 | 章节结构、概念关系 |
| 章节 | 节内论证链 | 要点层级 |
| 选中段落或划词 | 论证步骤；原文含明显对比用语时为对照 | 概念拆解、对照 |
| 连续多段 | 段落关系 | 论证步骤 |
| 公式 | 符号拆解 | 推导步骤 |
| 插图 | 读图 | — |
| 表格 | 对照 | — |

- **全文**：使用顶栏或助读面板中的「全文图解」。
- **划词、段落、章节和多段范围**：使用选区浮条上的「图解」。
- **公式、插图和表格**：点击相应区域后，在菜单中使用「图解」。

图解显示在右栏的「图解」页。图中的要点以原文为依据。原文没有直接写出的内容会标为「推断」。节点、符号、步骤和来源标记可以回到原文：点击后，正文跳到对应位置并短暂高亮。

提示词模板按对象和图型自动选择。结果按文档保存在本地。再次请求同一对象和同一图型时，如果原文没有变化，直接显示已保存的结果。图解可以复制为文字，也可以存入本篇笔记。

可视化研读的设计见 [docs/study-visual-reading.md](docs/study-visual-reading.md)，学习功能见 [docs/learning.md](docs/learning.md)。

<p align="center">
  <img src="docs/images/vas-study-reading.png" alt="VAS 可视化研读" width="960">
  <br>
  <sub>可视化研读：同时显示目录、正文、公式和表格，侧栏提供助读。</sub>
</p>

## 插件

VAS 插件是含 `vca-plugin.json` 的**静态资源包**（Skills / MCP 配置 / commands 元数据），主进程**不执行**包内 JS。安装根为应用 `userData/plugins/<name>/`。

- 规范：[docs/plugin-spec.md](docs/plugin-spec.md)
- JSON Schema：[schemas/vca-plugin.schema.json](schemas/vca-plugin.schema.json)
- 最小示例：[examples/demo-plugin/](examples/demo-plugin/)
- LayerFS 静态示例（Skill + slash，不含可执行载荷）：[examples/layerfs-plugin/](examples/layerfs-plugin/)

## 项目独立性

本项目是独立的社区实现，与 DeepSeek、Moonshot AI、OpenCode、pi 各上游不存在隶属或背书关系。

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)，详见 [the-shop/mitnc](https://github.com/the-shop/mitnc)。

第三方依赖和随附的第三方文件仍遵循其各自的许可证。
