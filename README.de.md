<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>Eine universelle visuelle Desktop-Anwendung für Coding-Agenten mit umschaltbaren Kernels.</strong><br>
  Als Ausführungskernels dienen <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b>.
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> · <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a> · <a href="README.fr.md">Français</a> · <strong>Deutsch</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-informational" alt="platform">
  <a href="https://github.com/the-shop/mitnc/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <img src="https://img.shields.io/badge/kernels-4%2B%20switchable-4D6BFE" alt="kernels">
</p>

## Überblick

Eine Electron-Desktop-Oberfläche, die eine Coding-Agent-CLI in eine visuelle Desktop-Anwendung verwandelt:

- **Umschaltbare Kernels**: Dieselbe Oberfläche kann frei zwischen pi / dsh / Kimi CLI / OpenCode CLI und dem integrierten Mock-Demokernel wechseln. Jeder Kernel läuft als eigener Unterprozess im Projektverzeichnis, und die Desktop-Oberfläche verwaltet seinen gesamten Lebenszyklus.
- **Einheitliches Protokoll**: Die Ereignisse aller Kernels werden in einem gemeinsamen Modell zusammengeführt (`src/shared/protocol.ts`): Streaming-Nachrichten, Denkprozesse, Karten für Tool-Aufrufe, Pläne und Berechtigungsanfragen. Der Renderer verwendet nur das einheitliche Protokoll und berücksichtigt keine Unterschiede zwischen den Kernels.
- **Visualisierung**: Gesprächsverlauf, Tool-Karten mit Diff-Ansicht, Planfortschritt, Berechtigungsdialoge und ein Bereich für die unverarbeiteten Kernel-Protokolle.
- **Sicherheitsgrenzen**: Der Renderer läuft vollständig in einer Sandbox (`contextIsolation` + `sandbox:true`, ohne Node-Funktionen). Die Programmnamen der Kernels sind im Starter festgelegt, und in den Einstellungen lassen sich nur Argumente oder Umgebungsvariablen ergänzen. Der Dateizugriff des ACP-Clients ist auf das Sitzungsverzeichnis beschränkt. Der Webdienst lauscht nicht auf externen Schnittstellen.

## Unterstützte Kernels

| Kernel | Protokoll | Startbefehl | Statuserkennung |
| --- | --- | --- | --- |
| [pi](https://github.com/badlogic/pi-mono) | pi RPC (JSONL über stdio) | `pi --mode rpc` | Automatische Erkennung im PATH |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | ACP v1 | `dsh --profile acp` | Automatische Erkennung im PATH |
| [Kimi CLI](https://moonshotai.github.io/kimi-code/) | ACP v1 | `kimi acp` | Automatische Erkennung im PATH |
| [OpenCode](https://opencode.ai) | ACP v1 | `opencode acp --cwd <dir>` | Automatische Erkennung im PATH |
| [Google Antigravity (agy)](https://antigravity.google) | ACP v1 | `agy-acp` oder `agy acp` | Automatische Erkennung im PATH |
| Workflow (VAS-Engine) | ACP + Workflow-Erweiterungen | `node resources/workflow-agent.mjs` | Immer verfügbar (eingebettete Engine, ohne dsh) |
| Direkt verbundenes Modell (llm) | Host LLM | (startet keine CLI) | Verfügbar, wenn ein nutzbares Paket konfiguriert ist |
| Benutzerdefiniertes ACP | ACP v1 | In den Einstellungen registriert (zugelassenes program + args) | Erkennung anhand des program |

Ist ein Kernel nicht installiert, zeigt die Seitenleiste „Nicht installiert“ und Hinweise zur Installation. Mit einem installierten Kernel kann direkt eine neue Sitzung gestartet werden. Hinweise zur Anbindung stehen in [docs/kernel-integration.md](docs/kernel-integration.md), die Spezifikation des Workflow-Kernels in [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md). Diese Dokumente sind auf Chinesisch verfasst.

## Schnellstart

### Installationspakete

Pakete lassen sich mit einem Befehl erstellen. Die Ergebnisse liegen in `release/`. Erstellen Sie sie nach Möglichkeit auf einem **Rechner der Zielplattform**.

```bash
# Linux (standardmäßig deb + rpm)
npm run dist:linux
npm run dist:linux:deb
npm run dist:linux:rpm             # benötigt rpmbuild; unter Debian: apt install rpm

# macOS (standardmäßig dmg)
npm run dist:mac
npm run dist:mac:zip

# Windows (standardmäßig NSIS .exe; Git Bash oder PowerShell)
npm run dist:win
npm run dist:win:portable
.\scripts\dist-win-release.ps1     # natives PowerShell

USE_MIRROR=1 npm run dist:linux    # Electron-Spiegelserver in China (auch von den macOS-/Windows-Skripten unterstützt)
SKIP_BUILD=1 npm run dist:mac      # Kompilierung überspringen, wenn bereits gebaut wurde
```

Gleichwertiger manueller Befehl: `npm run build && npx electron-builder --linux deb rpm` (oder `--mac dmg` / `--win nsis`).

Installationsbeispiele: Unter Linux führen Sie `sudo apt install ./release/*.deb` aus. Unter macOS öffnen Sie die `.dmg` und ziehen die App nach Applications. Unter Windows führen Sie `*Setup*.exe` aus. Nach der Installation starten Sie die Anwendung über das Anwendungsmenü oder mit `visual-agent-shell`.

> Netzwerke in China: Verweisen Sie mit `ELECTRON_MIRROR` und `ELECTRON_BUILDER_BINARIES_MIRROR` auf npmmirror oder verwenden Sie `USE_MIRROR=1`.
> Für die Verteilung unter macOS sollten Sie das Paket selbst mit codesign signieren und notarisieren. Unsignierte Pakete eignen sich nur für lokale Tests.

### Aus dem Quellcode ausführen

```bash
pnpm install
npm run build          # Hauptprozess und Renderer kompilieren
npm start              # Desktop-Anwendung starten
```

Entwicklungsmodus mit Hot Reload für den Renderer:

```bash
npm run dev
```

Prüfung und Tests:

```bash
npm test               # Unit-Tests und End-to-End-Tests der Kernel-Adapter
npm run typecheck      # Typprüfung für beide tsconfig-Dateien
npm run smoke:acp      # ACP-Smoke-Test mit echten Kernels (opencode / kimi)
npm run smoke:pi       # RPC-Smoke-Test mit dem echten pi
npm run dist:dir       # Als Verzeichnis paketieren, ohne ein Installationsprogramm zu erstellen
```

> In Netzwerken in China kann Electron mit `ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm rebuild electron` installiert werden.

## Architektur im Überblick

```
+-------------------------------------------------- Electron --------------------------------------------------+
|  Renderer (React, sandboxed)                                                                                 |
|    Einheitlicher Ereignisstrom <-- ipcRenderer.on(agent:event) -------+                                      |
|  Preload (contextBridge: zugelassene API)                             |                                      |
|  Main                                                                 |                                      |
|    SessionManager --> KernelAdapter ----------------------------------+                                      |
|        |                  +-- AcpKernelAdapter (kimi/dsh/opencode/mock)                                      |
|        |                  +-- PiKernelAdapter   (pi)                                                         |
|    launch-kernel.ts (einzige Spawn-Stelle: fester Programmname + Argumentarray + shell:false)                |
+--------------------------------------------------------------------------------------------------------------+
```

Das ausführliche Design steht in [docs/architecture.md](docs/architecture.md). Dieses Dokument ist auf Chinesisch verfasst.

## Plugins

Ein VAS-Plugin ist ein **statisches Ressourcenpaket** mit `vca-plugin.json`, das Skills, MCP-Konfiguration und Metadaten für Befehle enthält. Der Hauptprozess **führt kein** JavaScript aus dem Paket aus. Plugins werden unter `userData/plugins/<name>/` der Anwendung installiert.

- Spezifikation: [docs/plugin-spec.md](docs/plugin-spec.md)
- JSON Schema: [schemas/vca-plugin.schema.json](schemas/vca-plugin.schema.json)
- Minimales Beispiel: [examples/demo-plugin/](examples/demo-plugin/)
- Statisches LayerFS-Beispiel (Skill + Slash-Befehl, ohne ausführbare Nutzlast): [examples/layerfs-plugin/](examples/layerfs-plugin/)

## Unabhängigkeit des Projekts

Dieses Projekt ist eine unabhängige Community-Implementierung. Es besteht keine Zugehörigkeit zu den Upstream-Projekten von DeepSeek, Moonshot AI, OpenCode und pi, und es wird von ihnen nicht unterstützt.

## Lizenz

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). Einzelheiten finden Sie unter [the-shop/mitnc](https://github.com/the-shop/mitnc).

Abhängigkeiten von Drittanbietern und mitgelieferte Dateien von Drittanbietern unterliegen weiterhin ihren eigenen Lizenzen.
