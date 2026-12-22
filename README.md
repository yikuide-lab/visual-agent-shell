<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>A general-purpose visual desktop for coding agents, with switchable kernels.</strong><br>
  It uses <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b> as execution kernels.<br>
  It includes <b>VAS workflows</b> for multi-step tasks and <b>visual study reading</b> for papers and documents.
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
- **VAS workflows**: organize multi-step tasks as a workflow graph, with visual design, parallel execution, approval gates, and report export. See [VAS workflows](#vas-workflows).
- **Visual study reading**: read papers and documents in a three-pane reader, add annotations, ask reading questions, and generate visual interpretations of the whole text, selected passages, formulas, figures, and tables. See [Visual study reading](#visual-study-reading).
- **Security boundaries**: the renderer is fully sandboxed (`contextIsolation` + `sandbox:true`, with no Node capabilities). Kernel program names are fixed in the launcher, and settings can only add arguments or environment variables. File access for the ACP client is limited to the session directory. The web service does not listen on external interfaces.

<p align="center">
  <img src="docs/images/vas-session.png" alt="Coding session in VAS" width="960">
  <br>
  <sub>A coding session: the agent reads the inventory module, adds an availability check, and shows the change in a diff view.</sub>
</p>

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

## VAS workflows

Workflows are a distinctive feature of VAS. A workflow describes a multi-step task as a directed graph. Each step lists the steps it depends on, and steps whose dependencies have finished can run concurrently, within the configured concurrency limit. The Workflow kernel is built into VAS: the engine is included in `resources/workflow-engine/` and runs through `resources/workflow-agent.mjs`. It is always available and does not require a separately installed agent CLI.

Workflow definitions use YAML with `apiVersion: workflow-wise/v1`.

### Design, library, and templates

Open **Workflow** from the command palette to enter the workflow studio. Its pages cover the following tasks:

- **Project library**: manage the workflows available to the project. Click a workflow name to open its design, or add a workflow from a template.
- **Design**: edit the workflow on a visual canvas. Arrange steps, connect dependencies, and configure each node. The design assistant can generate or revise the workflow YAML from a natural-language description.
- **Run**: view the topology of the current run and the status of each step.
- **Marketplace**: browse public templates and shared workflows in the AWF marketplace and import them locally. Public items can be browsed and imported without signing in.
- **Node configuration**: configure model bindings, the failure policy, and the script execution policy.
- **Collaboration**: invite members and coordinate collaborative workflow work.

Project workflows are stored in the project's `.vca/workflows/`. Workflows in the local global library are stored in `userData/workflow-global/`, so they can be reused across projects. Built-in templates are distributed in `resources/workflow-templates/`. Applying a template copies its YAML into the project's `.vca/workflows/`.

The built-in templates include automated code review, a deployment pipeline, multi-model code review, multi-model coding, document review and revision, problem review, financial question analysis, aquaculture expert Q&A, resource usage, and supervised self-feedback.

### Step types

| Step type | Purpose |
| --- | --- |
| `script` | Run a shell command. |
| `task` | Ask an agent to carry out a task in its own session. |
| `llm` | Send a prompt to a language model. |
| `approval` | Pause the run and wait for a human decision. |
| `sub_workflow` | Run another workflow as a step. |
| `use` | Call a tool or MCP operation declared for the workflow. |
| `doc_edit` | Revise a document using edit suggestions. |
| `collab_peer` | Exchange work with collaboration participants. |
| `knowledge` | Retrieve information from the knowledge base. Retrieval is read-only. |

In the designer, tools from the capability palette can be placed on the canvas as `use`, `knowledge`, or skill `task` nodes. A model dropped onto an LLM node is saved as a local model assignment for that step.

### Execution and shared results

- **Dependencies and concurrency**: a step is dispatched after all of its dependencies have completed or been skipped. The effective concurrency is limited by the workflow, the coordinator, and the available resources.
- **Shared vision**: steps exchange shared state through the run's shared vision. A step can merge fields into that state or append text to it. Downstream steps also receive the outputs of earlier steps.
- **Approval gates**: an `approval` step stops at a gate until a decision is submitted. The run continues according to that decision.
- **Failure handling**: a step can retry. Its `on_failure` policy can fail the run, skip the step, or run compensation.
- **Resume**: after a failure, the run can resume from the failed step. Steps that already succeeded are skipped, and the shared state is restored.
- **Supervisor and dynamic graphs**: a supervisor can review progress and adjust steps that have not finished. In conventional mode, the workflow starts with defined steps. In seedless dynamic mode, it starts with an empty graph and the supervisor builds the steps during the run.
- **Model routing**: LLM steps can declare a domain, a difficulty, and a role. Workflow settings bind these declarations to models, so different steps can use models suited to their work.
- **Workspace isolation**: an `llm` or `task` step can request an isolated workspace. For a Git project, that step receives its own Git worktree.
- **Report export**: workflow output can be exported as Markdown, HTML, PDF, or PNG. HTML, PDF, and PNG use a report layout with a white page and teal accents.

### Script execution policy

Script steps run shell commands with the permissions of the current user. The script execution policy has three settings:

| Setting | Behavior |
| --- | --- |
| `deny` | Reject script steps. Use this for workflows imported from an untrusted source. |
| `workspace-only` | Allow script steps and restrict their working directory to the workspace. This is the default. |
| `allow` | Allow script steps without restricting the working directory. |

`workspace-only` restricts the working directory. It does not isolate the process or limit every file and network operation the command can perform.

The workflow kernel specification is in [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md), and the report layout is described in [docs/workflow-report-document.md](docs/workflow-report-document.md). These documents are written in Chinese.

<p align="center">
  <img src="docs/images/vas-workflow-design.png" alt="VAS workflow design" width="960">
  <br>
  <sub>Workflow design: multi-model code review collects the changes, runs security, quality, and design reviews in parallel, and summarizes them for approval.</sub>
</p>

## Visual study reading

Visual study reading helps you understand papers and documents while keeping the original text in view. You can open it from the **Study** entry on the welcome page or from **Study paper** in the knowledge base. A local file, or a paper identified by DOI or arXiv, can be added to the reading queue.

### Reader

The reader has three panes:

- **Outline**: the table of contents, for moving between sections.
- **Document**: the PDF or Markdown text.
- **Side panel**: the reading card, annotations, reading assistance, and visual interpretations.

The PDF reader supports bilingual reflow, export of an annotated PDF, and dark and eye-comfort themes. Processing progress appears in the top bar, so reading can continue while the document is prepared.

### Annotations and reading assistance

- Selecting text opens a toolbar for annotations, reading assistance, translation, and copying.
- Paragraph and section selections offer explanation, summary, and translation.
- The reading assistance panel offers common questions about the whole document.
- References in reading assistance answers, such as `[p12]` and `p12-b4`, can be clicked to return to the corresponding place in the text.
- A reading card is drafted from the document. It is saved to the knowledge base after you confirm it.

### Visual interpretation

Visual interpretation turns a chosen part of the document into a diagram beside the original text. The diagram stays in the reader.

| Object | Default diagram | Other diagrams |
| --- | --- | --- |
| Whole document | Argument map | Section structure, concept relationships |
| Section | Reasoning chain within the section | Hierarchy of key points |
| Selected paragraph or selected text | Reasoning steps; comparison when the text clearly compares items | Concept breakdown, comparison |
| Several consecutive paragraphs | Relationships between paragraphs | Reasoning steps |
| Formula | Breakdown of symbols | Derivation steps |
| Figure | Guide to reading the figure | — |
| Table | Comparison | — |

- **Whole document**: use **Whole-document diagram** in the top bar or in the reading assistance panel.
- **Selected text, paragraphs, sections, and ranges of paragraphs**: use **Diagram** on the selection toolbar.
- **Formulas, figures, and tables**: use **Diagram** in the menu that opens when the region is clicked.

The diagram opens on the **Diagram** tab in the side panel. Its points are based on the original text. Content that the original text does not state directly is marked as an inference. Nodes, symbols, steps, and source markers link back to the text: clicking one moves the document to that location and briefly highlights it.

The prompt template is selected automatically from the object and the diagram type. Results are saved locally for each document. If the same object and diagram type are requested again and the source text has not changed, the saved result is shown. You can copy the diagram as text or save it to the notes for the document.

The design of visual study reading is described in [docs/study-visual-reading.md](docs/study-visual-reading.md), and the learning features are described in [docs/learning.md](docs/learning.md). These documents are written in Chinese.

<p align="center">
  <img src="docs/images/vas-study-reading.png" alt="Visual study reading in VAS" width="960">
  <br>
  <sub>Visual study reading: the outline, document text, formula, and table are shown together, with reading assistance in the side panel.</sub>
</p>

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
