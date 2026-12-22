<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>通用可视化编码智能体桌面 —— 内核可切换。</strong><br>
  以 <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b> 为执行内核。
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
- **安全边界** —— 渲染端全程沙箱（`contextIsolation` + `sandbox:true`，无 Node 能力）；内核程序名固定在启动器中（设置只能追加参数/环境变量）；ACP 客户端文件能力限制在会话目录内；Web 服务不对外监听。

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
