<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>Un bureau visuel polyvalent pour les agents de codage, avec des noyaux interchangeables.</strong><br>
  Il utilise <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b> comme noyaux d’exécution.
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> · <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a> · <strong>Français</strong> · <a href="README.de.md">Deutsch</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-informational" alt="platform">
  <a href="https://github.com/the-shop/mitnc/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <img src="https://img.shields.io/badge/kernels-4%2B%20switchable-4D6BFE" alt="kernels">
</p>

## Présentation

Une interface de bureau Electron qui transforme un CLI d’agent de codage en application de bureau visuelle :

- **Noyaux interchangeables** : la même interface permet de passer librement entre pi / dsh / Kimi CLI / OpenCode CLI, ainsi que le noyau de démonstration Mock intégré. Chaque noyau s’exécute dans un sous-processus indépendant dans le répertoire du projet, et l’interface de bureau gère l’ensemble de son cycle de vie.
- **Protocole unifié** : les événements de tous les noyaux sont normalisés dans un modèle unique (`src/shared/protocol.ts`) : messages en flux, processus de réflexion, cartes d’appels d’outils, plans et demandes d’autorisation. Le moteur de rendu utilise uniquement le protocole unifié et ne dépend pas des différences entre les noyaux.
- **Visualisation** : flux de conversation, cartes d’outils avec vue des différences, progression du plan, fenêtres d’autorisation et panneau des journaux bruts du noyau.
- **Limites de sécurité** : le moteur de rendu fonctionne entièrement dans un bac à sable (`contextIsolation` + `sandbox:true`, sans capacités Node). Les noms des programmes des noyaux sont fixés dans le lanceur, et les paramètres ne peuvent qu’ajouter des arguments ou des variables d’environnement. L’accès aux fichiers du client ACP est limité au répertoire de la session. Le service web n’écoute pas sur les interfaces externes.

## Noyaux pris en charge

| Noyau | Protocole | Commande de lancement | Détection de l’état |
| --- | --- | --- | --- |
| [pi](https://github.com/badlogic/pi-mono) | pi RPC (JSONL via stdio) | `pi --mode rpc` | Détection automatique dans PATH |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | ACP v1 | `dsh --profile acp` | Détection automatique dans PATH |
| [Kimi CLI](https://moonshotai.github.io/kimi-code/) | ACP v1 | `kimi acp` | Détection automatique dans PATH |
| [OpenCode](https://opencode.ai) | ACP v1 | `opencode acp --cwd <dir>` | Détection automatique dans PATH |
| [Google Antigravity (agy)](https://antigravity.google) | ACP v1 | `agy-acp` ou `agy acp` | Détection automatique dans PATH |
| Workflow (moteur VAS) | ACP + extensions de workflow | `node resources/workflow-agent.mjs` | Toujours disponible (moteur intégré, sans dsh) |
| Modèle en connexion directe (llm) | Host LLM | (ne lance pas de CLI) | Disponible lorsqu’un forfait utilisable est configuré |
| ACP personnalisé | ACP v1 | Enregistré dans les paramètres (program autorisé + args) | Détection selon le program |

Si un noyau n’est pas installé, la barre latérale affiche « Non installé » et des indications d’installation. Un noyau installé permet de créer directement une nouvelle session. Consultez [docs/kernel-integration.md](docs/kernel-integration.md) pour les instructions d’intégration et [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md) pour la spécification du noyau de workflow. Ces documents sont rédigés en chinois.

## Démarrage rapide

### Paquets d’installation

Créez les paquets avec une seule commande. Les fichiers sont produits dans `release/`. Dans la mesure du possible, compilez sur la **machine de la plateforme cible**.

```bash
# Linux (deb + rpm par défaut)
npm run dist:linux
npm run dist:linux:deb
npm run dist:linux:rpm             # nécessite rpmbuild ; sous Debian : apt install rpm

# macOS (dmg par défaut)
npm run dist:mac
npm run dist:mac:zip

# Windows (NSIS .exe par défaut ; Git Bash ou PowerShell)
npm run dist:win
npm run dist:win:portable
.\scripts\dist-win-release.ps1     # PowerShell natif

USE_MIRROR=1 npm run dist:linux    # miroir Electron en Chine (également pris en charge par les scripts macOS/Windows)
SKIP_BUILD=1 npm run dist:mac      # ignorer la compilation si elle a déjà été effectuée
```

Commande manuelle équivalente : `npm run build && npx electron-builder --linux deb rpm` (ou `--mac dmg` / `--win nsis`).

Exemples d’installation : sous Linux, exécutez `sudo apt install ./release/*.deb` ; sous macOS, ouvrez le `.dmg` et faites glisser l’application dans Applications ; sous Windows, exécutez `*Setup*.exe`. Après l’installation, lancez l’application depuis le menu des applications ou exécutez `visual-agent-shell`.

> Réseaux en Chine : faites pointer `ELECTRON_MIRROR` et `ELECTRON_BUILDER_BINARIES_MIRROR` vers npmmirror, ou utilisez `USE_MIRROR=1`.
> Pour une distribution sous macOS, il est recommandé de signer et de notariser le paquet vous-même. Les paquets non signés conviennent uniquement aux essais locaux.

### Exécution depuis les sources

```bash
pnpm install
npm run build          # compiler le processus principal et le moteur de rendu
npm start              # démarrer l’application de bureau
```

Mode développement, avec rechargement à chaud du moteur de rendu :

```bash
npm run dev
```

Vérification et tests :

```bash
npm test               # tests unitaires et tests de bout en bout des adaptateurs de noyau
npm run typecheck      # vérification des types pour les deux fichiers tsconfig
npm run smoke:acp      # test de fumée ACP avec de vrais noyaux (opencode / kimi)
npm run smoke:pi       # test de fumée RPC avec le vrai pi
npm run dist:dir       # empaqueter sous forme de répertoire, sans créer d’installateur
```

> Sur les réseaux en Chine, Electron peut être installé avec `ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm rebuild electron`.

## Aperçu de l’architecture

```
+-------------------------------------------------- Electron --------------------------------------------------+
|  Renderer (React, sandboxed)                                                                                 |
|    Flux d’événements unifié <-- ipcRenderer.on(agent:event) ----------+                                      |
|  Preload (contextBridge : API autorisée)                              |                                      |
|  Main                                                                 |                                      |
|    SessionManager --> KernelAdapter ----------------------------------+                                      |
|        |                  +-- AcpKernelAdapter (kimi/dsh/opencode/mock)                                      |
|        |                  +-- PiKernelAdapter   (pi)                                                         |
|    launch-kernel.ts (unique point de spawn : nom de programme fixe + tableau d’arguments + shell:false)      |
+--------------------------------------------------------------------------------------------------------------+
```

Consultez [docs/architecture.md](docs/architecture.md) pour la conception détaillée. Ce document est rédigé en chinois.

## Extensions

Une extension VAS est un **paquet de ressources statiques** contenant `vca-plugin.json`, avec des Skills, une configuration MCP et des métadonnées de commandes. Le processus principal **n’exécute pas** le JavaScript contenu dans le paquet. Les extensions sont installées dans `userData/plugins/<name>/` de l’application.

- Spécification : [docs/plugin-spec.md](docs/plugin-spec.md)
- JSON Schema : [schemas/vca-plugin.schema.json](schemas/vca-plugin.schema.json)
- Exemple minimal : [examples/demo-plugin/](examples/demo-plugin/)
- Exemple statique LayerFS (Skill + commande slash, sans charge exécutable) : [examples/layerfs-plugin/](examples/layerfs-plugin/)

## Indépendance du projet

Ce projet est une implémentation communautaire indépendante. Il n’est ni affilié aux projets amont de DeepSeek, Moonshot AI, OpenCode et pi, ni approuvé par eux.

## Licence

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). Voir [the-shop/mitnc](https://github.com/the-shop/mitnc) pour plus de détails.

Les dépendances tierces et les fichiers tiers inclus restent soumis à leurs propres licences.
