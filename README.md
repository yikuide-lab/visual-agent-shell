<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>A general-purpose visual desktop for coding agents, with switchable kernels.</strong><br>
  It uses <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b> as execution kernels.
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> · <strong>English</strong> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-informational" alt="platform">
  <a href="https://github.com/the-shop/mitnc/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <img src="https://img.shields.io/badge/kernels-4%2B%20switchable-4D6BFE" alt="kernels">
</p>

## What it is

An Electron desktop shell that turns a coding-agent CLI into a visual desktop application:

- **Switchable kernels**: one interface can switch freely among pi / dsh / Kimi CLI / OpenCode CLI, as well as the built-in Mock demo kernel. Each kernel runs as a separate child process in the project directory, and the desktop shell manages its full lifecycle.
- **Unified protocol**: events from every kernel are normalized into one model (`src/shared/protocol.ts`): streaming messages, reasoning, tool-call cards, plans, and permission requests. The renderer only uses the unified protocol and does not depend on kernel differences.
- **Visualization**: conversation stream, tool cards with a diff view, plan progress, permission dialogs, and a panel for raw kernel logs.
- **Security boundaries**: the renderer is fully sandboxed (`contextIsolation` + `sandbox:true`, with no Node capabilities). Kernel program names are fixed in the launcher, and settings can only add arguments or environment variables. File access for the ACP client is limited to the session directory. The web service does not listen on external interfaces.

## Supported kernels

| Kernel | Protocol | Launch command | Status detection |
| --- | --- | --- | --- |
| [pi](https://github.com/badlogic/pi-mono) | pi RPC (JSONL over stdio) | `pi --mode rpc` | Detected automatically on PATH |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | ACP v1 | `dsh --profile acp` | Detected automatically on PATH |
| [Kimi CLI](https://moonshotai.github.io/kimi-code/) | ACP v1 | `kimi acp` | Detected automatically on PATH |
| [OpenCode](https://opencode.ai) | ACP v1 | `opencode acp --cwd <dir>` | Detected automatically on PATH |
| [Google Antigravity (agy)](https://antigravity.google) | ACP v1 | `agy-acp` or `agy acp` | Detected automatically on PATH |
| Workflow (VAS engine) | ACP + workflow extensions | `node resources/workflow-agent.mjs` | Always available (embedded engine, no dsh required) |
| Direct model (llm) | Host LLM | (does not spawn a CLI) | Available when a usable plan is configured |
| Custom ACP | ACP v1 | Registered in settings (allowlisted program + args) | Detected by program |

If a kernel is not installed, the sidebar shows “Not installed” and installation guidance. An installed kernel can be used to start a new session directly. See [docs/kernel-integration.md](docs/kernel-integration.md) for integration instructions and [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md) for the workflow kernel specification. These documents are written in Chinese.

## Quick start

### Installation packages

Build packages with one command. Output goes to `release/`. Build on the target platform when possible.

```bash
# Linux (deb + rpm by default)
npm run dist:linux
npm run dist:linux:deb
npm run dist:linux:rpm             # requires rpmbuild; on Debian: apt install rpm

# macOS (dmg by default)
npm run dist:mac
npm run dist:mac:zip

# Windows (NSIS .exe by default; Git Bash or PowerShell)
npm run dist:win
npm run dist:win:portable
.\scripts\dist-win-release.ps1     # native PowerShell

USE_MIRROR=1 npm run dist:linux    # Electron mirror in China (also supported by the macOS/Windows scripts)
SKIP_BUILD=1 npm run dist:mac      # skip compilation if already built
```

Equivalent manual command: `npm run build && npx electron-builder --linux deb rpm` (or `--mac dmg` / `--win nsis`).

Installation examples: on Linux, run `sudo apt install ./release/*.deb`; on macOS, open the `.dmg` and drag the app into Applications; on Windows, run `*Setup*.exe`. After installation, start the app from the application menu or run `visual-agent-shell`.

> Networks in China: point `ELECTRON_MIRROR` and `ELECTRON_BUILDER_BINARIES_MIRROR` to npmmirror, or set `USE_MIRROR=1`.
> For macOS distribution, sign and notarize the package yourself. Unsigned packages are suitable only for local trials.

### Run from source

```bash
pnpm install
npm run build          # compile the main process and renderer
npm start              # start the desktop application
```

Development mode, with hot reload for the renderer:

```bash
npm run dev
```

Verification and tests:

```bash
npm test               # unit tests and end-to-end tests for kernel adapters
npm run typecheck      # type checking for both tsconfig files
npm run smoke:acp      # ACP smoke test against real kernels (opencode / kimi)
npm run smoke:pi       # RPC smoke test against real pi
npm run dist:dir       # package as a directory, without building an installer
```

> On networks in China, Electron can be installed with `ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm rebuild electron`.

## Architecture overview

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

See [docs/architecture.md](docs/architecture.md) for the detailed design. This document is written in Chinese.

## Plugins

A VAS plugin is a **static resource package** containing `vca-plugin.json`, with Skills, MCP configuration, and command metadata. The main process **does not execute** JavaScript inside the package. Plugins are installed under the application's `userData/plugins/<name>/`.

- Specification: [docs/plugin-spec.md](docs/plugin-spec.md)
- JSON Schema: [schemas/vca-plugin.schema.json](schemas/vca-plugin.schema.json)
- Minimal example: [examples/demo-plugin/](examples/demo-plugin/)
- Static LayerFS example (Skill + slash command, without an executable payload): [examples/layerfs-plugin/](examples/layerfs-plugin/)

## Project independence

This project is an independent community implementation. It is not affiliated with or endorsed by the upstream projects of DeepSeek, Moonshot AI, OpenCode, or pi.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). See [the-shop/mitnc](https://github.com/the-shop/mitnc) for details.

Third-party dependencies and bundled third-party files remain under their own licenses.
