<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>Eine universelle visuelle Desktop-Anwendung für Coding-Agenten mit umschaltbaren Kernels.</strong><br>
  Als Ausführungskernels dienen <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b>.<br>
  Enthalten sind <b>VAS-Workflows</b> für mehrstufige Aufgaben und das <b>visuelle Studienlesen</b> für Fachartikel und Dokumente.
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
- **VAS-Workflows**: mehrstufige Aufgaben als Workflow-Graph organisieren, mit visuellem Entwurf, paralleler Ausführung, Freigabepunkten und Berichtsexport. Siehe [VAS-Workflows](#vas-workflows).
- **Visuelles Studienlesen**: Fachartikel und Dokumente in einem dreispaltigen Lesebereich lesen, Anmerkungen hinzufügen, Lesefragen stellen und visuelle Interpretationen des gesamten Textes, ausgewählter Absätze, Formeln, Abbildungen und Tabellen erzeugen. Siehe [Visuelles Studienlesen](#visuelles-studienlesen).
- **Sicherheitsgrenzen**: Der Renderer läuft vollständig in einer Sandbox (`contextIsolation` + `sandbox:true`, ohne Node-Funktionen). Die Programmnamen der Kernels sind im Starter festgelegt, und in den Einstellungen lassen sich nur Argumente oder Umgebungsvariablen ergänzen. Der Dateizugriff des ACP-Clients ist auf das Sitzungsverzeichnis beschränkt. Der Webdienst lauscht nicht auf externen Schnittstellen.

<p align="center">
  <img src="docs/images/vas-session.png" alt="Programmiersitzung in VAS" width="960">
  <br>
  <sub>Programmiersitzung: Der Agent liest das Bestandsmodul, ergänzt eine Prüfung der Verfügbarkeit und zeigt die Änderung in einer Differenzansicht.</sub>
</p>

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

## VAS-Workflows

Workflows sind eine besondere Funktion von VAS. Ein Workflow beschreibt eine mehrstufige Aufgabe als gerichteten Graphen. Jeder Schritt nennt die Schritte, von denen er abhängt. Schritte, deren Abhängigkeiten abgeschlossen sind, können innerhalb der eingestellten Nebenläufigkeitsgrenze parallel ausgeführt werden. Der Workflow-Kernel ist in VAS integriert: Die Engine liegt in `resources/workflow-engine/` und wird über `resources/workflow-agent.mjs` ausgeführt. Sie ist immer verfügbar und erfordert keine separat installierte Agent-CLI.

Workflow-Definitionen verwenden YAML mit `apiVersion: workflow-wise/v1`.

### Entwurf, Bibliothek und Vorlagen

Öffnen Sie **Workflow** über die Befehlspalette, um das Workflow-Studio aufzurufen. Die Seiten dienen folgenden Aufgaben:

- **Projektbibliothek**: die für das Projekt verfügbaren Workflows verwalten. Klicken Sie auf den Namen eines Workflows, um seinen Entwurf zu öffnen, oder fügen Sie einen Workflow aus einer Vorlage hinzu.
- **Entwurf**: den Workflow auf einer visuellen Arbeitsfläche bearbeiten. Ordnen Sie Schritte an, verbinden Sie Abhängigkeiten und konfigurieren Sie jeden Knoten. Der Entwurfsassistent kann das Workflow-YAML anhand einer Beschreibung in natürlicher Sprache erzeugen oder überarbeiten.
- **Ausführung**: die Struktur der aktuellen Ausführung und den Status jedes Schritts anzeigen.
- **Marktplatz**: öffentliche Vorlagen und geteilte Workflows auf dem AWF-Marktplatz ansehen und lokal importieren. Öffentliche Inhalte lassen sich ohne Anmeldung ansehen und importieren.
- **Knotenkonfiguration**: Modellzuordnungen, die Fehlerbehandlung und die Richtlinie für die Skriptausführung konfigurieren.
- **Zusammenarbeit**: Mitglieder einladen und die gemeinsame Arbeit an Workflows koordinieren.

Projekt-Workflows werden in `.vca/workflows/` des Projekts gespeichert. Workflows in der lokalen globalen Bibliothek werden in `userData/workflow-global/` gespeichert und können projektübergreifend wiederverwendet werden. Integrierte Vorlagen liegen in `resources/workflow-templates/`. Beim Anwenden einer Vorlage wird ihr YAML nach `.vca/workflows/` des Projekts kopiert.

Zu den integrierten Vorlagen gehören automatisierte Codeprüfung, eine Deployment-Pipeline, Codeprüfung mit mehreren Modellen, Programmierung mit mehreren Modellen, Dokumentprüfung und -überarbeitung, Problemanalyse, Analyse finanzieller Fragen, Fragen und Antworten von Fachleuten für Aquakultur, ein Beispiel zur Ressourcennutzung und ein überwachter Selbstfeedback-Ablauf.

### Schritttypen

| Schritttyp | Zweck |
| --- | --- |
| `script` | Einen Shell-Befehl ausführen. |
| `task` | Einen Agenten eine Aufgabe in einer eigenen Sitzung erledigen lassen. |
| `llm` | Eine Eingabe an ein Sprachmodell senden. |
| `approval` | Die Ausführung anhalten und auf eine menschliche Entscheidung warten. |
| `sub_workflow` | Einen anderen Workflow als Schritt ausführen. |
| `use` | Ein für den Workflow deklariertes Werkzeug oder eine MCP-Operation aufrufen. |
| `doc_edit` | Ein Dokument anhand von Änderungsvorschlägen überarbeiten. |
| `collab_peer` | Arbeitsinhalte mit Teilnehmern der Zusammenarbeit austauschen. |
| `knowledge` | Informationen aus der Wissensdatenbank abrufen. Der Abruf ist schreibgeschützt. |

Im Designer können Werkzeuge aus der Palette der Fähigkeiten als `use`-, `knowledge`- oder Skill-`task`-Knoten auf der Arbeitsfläche abgelegt werden. Ein Modell, das auf einen LLM-Knoten gezogen wird, wird als lokale Modellzuweisung für diesen Schritt gespeichert.

### Ausführung und gemeinsame Ergebnisse

- **Abhängigkeiten und Nebenläufigkeit**: Ein Schritt wird ausgeführt, sobald alle seine Abhängigkeiten abgeschlossen oder übersprungen sind. Die tatsächliche Nebenläufigkeit wird durch den Workflow, den Koordinator und die verfügbaren Ressourcen begrenzt.
- **Gemeinsame Sicht (Shared vision)**: Die Schritte tauschen über die gemeinsame Sicht der Ausführung einen gemeinsamen Zustand aus. Ein Schritt kann Felder in diesen Zustand übernehmen oder Text anhängen. Nachfolgende Schritte erhalten außerdem die Ausgaben früherer Schritte.
- **Freigabepunkte**: Ein `approval`-Schritt hält an einem Freigabepunkt an, bis eine Entscheidung übermittelt wird. Die Ausführung wird entsprechend dieser Entscheidung fortgesetzt.
- **Fehlerbehandlung**: Ein Schritt kann wiederholt werden. Seine Richtlinie `on_failure` kann die Ausführung fehlschlagen lassen, den Schritt überspringen oder eine Kompensation ausführen.
- **Fortsetzen**: Nach einem Fehler kann die Ausführung beim fehlgeschlagenen Schritt fortgesetzt werden. Bereits erfolgreiche Schritte werden übersprungen, und der gemeinsame Zustand wird wiederhergestellt.
- **Supervisor und dynamische Graphen**: Ein Supervisor kann den Fortschritt prüfen und noch nicht abgeschlossene Schritte anpassen. Im konventionellen Modus beginnt der Workflow mit festgelegten Schritten. Im dynamischen Modus ohne Ausgangsgraph beginnt er mit einem leeren Graphen, und der Supervisor erstellt die Schritte während der Ausführung.
- **Modellrouting**: LLM-Schritte können einen Fachbereich, einen Schwierigkeitsgrad und eine Rolle angeben. Die Workflow-Einstellungen ordnen diese Angaben Modellen zu, sodass verschiedene Schritte Modelle verwenden können, die zu ihrer Aufgabe passen.
- **Isolation des Arbeitsbereichs**: Ein `llm`- oder `task`-Schritt kann einen isolierten Arbeitsbereich anfordern. In einem Git-Projekt erhält dieser Schritt einen eigenen Git-Worktree.
- **Berichtsexport**: Die Ergebnisse eines Workflows können als Markdown, HTML, PDF oder PNG exportiert werden. HTML, PDF und PNG verwenden ein Berichtslayout mit weißem Seitenhintergrund und blaugrünen Akzenten.

### Richtlinie für die Skriptausführung

Skriptschritte führen Shell-Befehle mit den Rechten des aktuellen Benutzers aus. Die Richtlinie für die Skriptausführung hat drei Einstellungen:

| Einstellung | Verhalten |
| --- | --- |
| `deny` | Skriptschritte ablehnen. Verwenden Sie diese Einstellung für Workflows, die aus einer nicht vertrauenswürdigen Quelle importiert wurden. |
| `workspace-only` | Skriptschritte zulassen und ihr Arbeitsverzeichnis auf den Arbeitsbereich beschränken. Dies ist die Standardeinstellung. |
| `allow` | Skriptschritte zulassen, ohne das Arbeitsverzeichnis zu beschränken. |

`workspace-only` beschränkt das Arbeitsverzeichnis. Die Einstellung isoliert den Prozess nicht und begrenzt nicht alle Datei- und Netzwerkoperationen, die der Befehl ausführen kann.

Die Spezifikation des Workflow-Kernels steht in [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md), das Berichtslayout in [docs/workflow-report-document.md](docs/workflow-report-document.md). Diese Dokumente sind auf Chinesisch verfasst.

<p align="center">
  <img src="docs/images/vas-workflow-design.png" alt="Entwurf eines VAS-Workflows" width="960">
  <br>
  <sub>Workflow-Entwurf: Die Codeprüfung mit mehreren Modellen sammelt die Änderungen, führt Sicherheits-, Qualitäts- und Entwurfsprüfungen parallel aus und fasst die Ergebnisse zur Freigabe zusammen.</sub>
</p>

## Visuelles Studienlesen

Das visuelle Studienlesen hilft dabei, Fachartikel und Dokumente zu verstehen, während der Originaltext sichtbar bleibt. Es lässt sich über den Eintrag **Studienlesen** auf der Startseite oder über **Artikel studieren** in der Wissensdatenbank öffnen. Eine lokale Datei oder ein über DOI oder arXiv angegebener Artikel kann in die Lesewarteschlange aufgenommen werden.

### Lesebereich

Der Lesebereich besteht aus drei Spalten:

- **Gliederung**: das Inhaltsverzeichnis, um zwischen Abschnitten zu wechseln.
- **Dokument**: der Text als PDF oder Markdown.
- **Seitenleiste**: die Lesekarte, Anmerkungen, Lesehilfe und visuelle Interpretationen.

Der PDF-Lesebereich unterstützt zweisprachigen Textumbruch, den Export einer PDF-Datei mit Anmerkungen sowie ein dunkles Design und ein augenschonendes Design. Der Fortschritt der Verarbeitung wird in der oberen Leiste angezeigt, sodass während der Vorbereitung des Dokuments weitergelesen werden kann.

### Anmerkungen und Lesehilfe

- Beim Markieren von Text erscheint eine Werkzeugleiste für Anmerkungen, Lesehilfe, Übersetzung und Kopieren.
- Für markierte Absätze und Abschnitte stehen Erklärung, Zusammenfassung und Übersetzung zur Verfügung.
- Der Bereich für die Lesehilfe bietet häufig verwendete Fragen zum gesamten Dokument.
- Verweise in den Antworten der Lesehilfe, etwa `[p12]` und `p12-b4`, lassen sich anklicken, um zur entsprechenden Stelle im Text zurückzukehren.
- Aus dem Dokument wird ein Entwurf einer Lesekarte erstellt. Nach der Bestätigung wird sie in der Wissensdatenbank gespeichert.

### Visuelle Interpretation

Die visuelle Interpretation setzt einen ausgewählten Teil des Dokuments in ein Diagramm um und zeigt es neben dem Originaltext an. Das Diagramm bleibt im Lesebereich.

| Objekt | Standarddiagramm | Weitere Diagramme |
| --- | --- | --- |
| Gesamtes Dokument | Argumentationsverlauf | Abschnittsstruktur, Beziehungen zwischen Begriffen |
| Abschnitt | Argumentationskette innerhalb des Abschnitts | Hierarchie der Kernaussagen |
| Ausgewählter Absatz oder ausgewählter Text | Argumentationsschritte; Vergleich, wenn der Text Elemente deutlich vergleicht | Aufschlüsselung von Begriffen, Vergleich |
| Mehrere aufeinanderfolgende Absätze | Beziehungen zwischen den Absätzen | Argumentationsschritte |
| Formel | Aufschlüsselung der Symbole | Herleitungsschritte |
| Abbildung | Anleitung zum Lesen der Abbildung | — |
| Tabelle | Vergleich | — |

- **Gesamtes Dokument**: **Diagramm des gesamten Dokuments** in der oberen Leiste oder im Bereich der Lesehilfe verwenden.
- **Ausgewählter Text, Absätze, Abschnitte und Bereiche aus mehreren Absätzen**: **Diagramm** in der Werkzeugleiste der Auswahl verwenden.
- **Formeln, Abbildungen und Tabellen**: **Diagramm** im Menü verwenden, das sich beim Anklicken des Bereichs öffnet.

Das Diagramm wird auf der Registerkarte **Diagramm** in der Seitenleiste geöffnet. Seine Aussagen beruhen auf dem Originaltext. Inhalte, die der Originaltext nicht unmittelbar nennt, werden als Schlussfolgerung gekennzeichnet. Knoten, Symbole, Schritte und Quellenmarkierungen führen zum Text zurück: Ein Klick verschiebt das Dokument an diese Stelle und hebt sie kurz hervor.

Die Prompt-Vorlage wird anhand des Objekts und des Diagrammtyps automatisch ausgewählt. Die Ergebnisse werden für jedes Dokument lokal gespeichert. Wird dasselbe Objekt mit demselben Diagrammtyp erneut angefordert und hat sich der Ausgangstext nicht geändert, wird das gespeicherte Ergebnis angezeigt. Das Diagramm kann als Text kopiert oder in den Notizen zum Dokument gespeichert werden.

Der Entwurf des visuellen Studienlesens steht in [docs/study-visual-reading.md](docs/study-visual-reading.md), die Lernfunktionen in [docs/learning.md](docs/learning.md). Diese Dokumente sind auf Chinesisch verfasst.

<p align="center">
  <img src="docs/images/vas-study-reading.png" alt="Visuelles Studienlesen in VAS" width="960">
  <br>
  <sub>Visuelles Studienlesen: Gliederung, Text, Formel und Tabelle werden gemeinsam angezeigt, und die Seitenleiste bietet Lesehilfe.</sub>
</p>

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
