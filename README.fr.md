<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>Un bureau visuel polyvalent pour les agents de codage, avec des noyaux interchangeables.</strong><br>
  Il utilise <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b> comme noyaux d’exécution.<br>
  Il comprend les <b>workflows VAS</b> pour les tâches en plusieurs étapes et la <b>lecture d’étude visuelle</b> pour les articles et les documents.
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
- **Workflows VAS** : organiser les tâches en plusieurs étapes sous forme de graphe de workflow, avec conception visuelle, exécution parallèle, points d’approbation et export de rapports. Voir [Workflows VAS](#workflows-vas).
- **Lecture d’étude visuelle** : lire des articles et des documents dans un lecteur à trois volets, ajouter des annotations, poser des questions de lecture et générer des interprétations visuelles du texte entier, des passages sélectionnés, des formules, des figures et des tableaux. Voir [Lecture d’étude visuelle](#lecture-détude-visuelle).
- **Limites de sécurité** : le moteur de rendu fonctionne entièrement dans un bac à sable (`contextIsolation` + `sandbox:true`, sans capacités Node). Les noms des programmes des noyaux sont fixés dans le lanceur, et les paramètres ne peuvent qu’ajouter des arguments ou des variables d’environnement. L’accès aux fichiers du client ACP est limité au répertoire de la session. Le service web n’écoute pas sur les interfaces externes.

<p align="center">
  <img src="docs/images/vas-session.png" alt="Session de programmation dans VAS" width="960">
  <br>
  <sub>Session de programmation : l’agent lit le module d’inventaire, ajoute une vérification de disponibilité et affiche la modification dans une vue des différences.</sub>
</p>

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

## Workflows VAS

Les workflows sont une fonctionnalité distinctive de VAS. Un workflow décrit une tâche en plusieurs étapes sous la forme d’un graphe orienté. Chaque étape indique les étapes dont elle dépend, et les étapes dont les dépendances sont terminées peuvent s’exécuter en parallèle, dans la limite de concurrence configurée. Le noyau Workflow est intégré à VAS : le moteur se trouve dans `resources/workflow-engine/` et s’exécute via `resources/workflow-agent.mjs`. Il est toujours disponible et ne nécessite pas l’installation séparée d’un agent en ligne de commande.

Les définitions de workflow utilisent du YAML avec `apiVersion: workflow-wise/v1`.

### Conception, bibliothèque et modèles

Ouvrez **Workflow** depuis la palette de commandes pour accéder à l’atelier de workflows. Ses pages servent aux tâches suivantes :

- **Bibliothèque du projet** : gérer les workflows disponibles pour le projet. Cliquez sur le nom d’un workflow pour ouvrir sa conception, ou ajoutez un workflow à partir d’un modèle.
- **Conception** : modifier le workflow sur un canevas visuel. Disposez les étapes, reliez les dépendances et configurez chaque nœud. L’assistant de conception peut générer ou réviser le YAML du workflow à partir d’une description en langage naturel.
- **Exécution** : consulter la structure de l’exécution en cours et l’état de chaque étape.
- **Place de marché** : parcourir les modèles publics et les workflows partagés de la place de marché AWF, puis les importer localement. Les éléments publics peuvent être consultés et importés sans connexion.
- **Configuration des nœuds** : configurer les associations de modèles, la politique en cas d’échec et la politique d’exécution des scripts.
- **Collaboration** : inviter des membres et coordonner le travail collaboratif sur les workflows.

Les workflows du projet sont enregistrés dans `.vca/workflows/` du projet. Les workflows de la bibliothèque globale locale sont enregistrés dans `userData/workflow-global/`, ce qui permet de les réutiliser dans plusieurs projets. Les modèles intégrés sont fournis dans `resources/workflow-templates/`. L’application d’un modèle copie son YAML dans `.vca/workflows/` du projet.

Les modèles intégrés comprennent la revue de code automatisée, un pipeline de déploiement, la revue de code par plusieurs modèles, le développement par plusieurs modèles, la revue et la révision de documents, l’analyse de problèmes, l’analyse de questions financières, les questions-réponses d’experts en aquaculture, un exemple d’utilisation des ressources et un processus d’auto-évaluation supervisé.

### Types d’étapes

| Type d’étape | Fonction |
| --- | --- |
| `script` | Exécuter une commande shell. |
| `task` | Demander à un agent d’accomplir une tâche dans sa propre session. |
| `llm` | Envoyer une instruction à un modèle de langage. |
| `approval` | Suspendre l’exécution et attendre une décision humaine. |
| `sub_workflow` | Exécuter un autre workflow comme une étape. |
| `use` | Appeler un outil ou une opération MCP déclarés pour le workflow. |
| `doc_edit` | Réviser un document à partir de suggestions de modification. |
| `collab_peer` | Échanger du travail avec les participants à la collaboration. |
| `knowledge` | Rechercher des informations dans la base de connaissances. La recherche est en lecture seule. |

Dans le concepteur, les outils de la palette des capacités peuvent être placés sur le canevas sous forme de nœuds `use`, `knowledge` ou `task` de compétence. Un modèle déposé sur un nœud LLM est enregistré comme modèle local attribué à cette étape.

### Exécution et résultats partagés

- **Dépendances et concurrence** : une étape est lancée lorsque toutes ses dépendances sont terminées ou ignorées. La concurrence effective est limitée par le workflow, le coordinateur et les ressources disponibles.
- **Vision partagée (Shared vision)** : les étapes échangent un état partagé par l’intermédiaire de la vision partagée de l’exécution. Une étape peut y fusionner des champs ou y ajouter du texte. Les étapes suivantes reçoivent aussi les sorties des étapes précédentes.
- **Points d’approbation** : une étape `approval` s’arrête à un point d’approbation jusqu’à ce qu’une décision soit soumise. L’exécution se poursuit selon cette décision.
- **Gestion des échecs** : une étape peut être réessayée. Sa politique `on_failure` peut faire échouer l’exécution, ignorer l’étape ou lancer une compensation.
- **Reprise** : après un échec, l’exécution peut reprendre à partir de l’étape en échec. Les étapes déjà réussies sont ignorées et l’état partagé est restauré.
- **Superviseur et graphes dynamiques** : un superviseur peut examiner la progression et ajuster les étapes qui ne sont pas terminées. En mode conventionnel, le workflow commence avec des étapes définies. En mode dynamique sans graine, il commence avec un graphe vide et le superviseur construit les étapes pendant l’exécution.
- **Routage des modèles** : les étapes LLM peuvent déclarer un domaine, une difficulté et un rôle. Les paramètres du workflow associent ces déclarations à des modèles, afin que les différentes étapes utilisent des modèles adaptés à leur travail.
- **Isolation de l’espace de travail** : une étape `llm` ou `task` peut demander un espace de travail isolé. Dans un projet Git, cette étape reçoit son propre worktree Git.
- **Export du rapport** : le résultat du workflow peut être exporté en Markdown, HTML, PDF ou PNG. Les formats HTML, PDF et PNG utilisent une mise en page de rapport sur fond blanc avec des accents bleu-vert.

### Politique d’exécution des scripts

Les étapes de script exécutent des commandes shell avec les droits de l’utilisateur actuel. La politique d’exécution des scripts comporte trois réglages :

| Réglage | Comportement |
| --- | --- |
| `deny` | Refuser les étapes de script. Utilisez ce réglage pour les workflows importés depuis une source non fiable. |
| `workspace-only` | Autoriser les étapes de script et limiter leur répertoire de travail à l’espace de travail. C’est le réglage par défaut. |
| `allow` | Autoriser les étapes de script sans limiter le répertoire de travail. |

`workspace-only` limite le répertoire de travail. Ce réglage n’isole pas le processus et ne limite pas toutes les opérations sur les fichiers et le réseau que la commande peut effectuer.

La spécification du noyau de workflow se trouve dans [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md), et la mise en page des rapports est décrite dans [docs/workflow-report-document.md](docs/workflow-report-document.md). Ces documents sont rédigés en chinois.

<p align="center">
  <img src="docs/images/vas-workflow-design.png" alt="Conception d’un workflow VAS" width="960">
  <br>
  <sub>Conception de workflow : la revue de code multi-modèle collecte les modifications, exécute en parallèle les revues de sécurité, de qualité et de conception, puis synthétise les résultats pour approbation.</sub>
</p>

## Lecture d’étude visuelle

La lecture d’étude visuelle aide à comprendre des articles et des documents tout en gardant le texte original sous les yeux. Elle s’ouvre depuis l’entrée **Lecture d’étude** de la page d’accueil ou depuis **Étudier un article** dans la base de connaissances. Un fichier local, ou un article identifié par un DOI ou par arXiv, peut être ajouté à la file de lecture.

### Lecteur

Le lecteur comporte trois volets :

- **Plan** : la table des matières, pour passer d’une section à l’autre.
- **Document** : le texte au format PDF ou Markdown.
- **Volet latéral** : la fiche de lecture, les annotations, l’aide à la lecture et les interprétations visuelles.

Le lecteur PDF prend en charge la remise en page bilingue, l’export d’un PDF annoté, ainsi que les thèmes sombre et confort visuel. La progression du traitement apparaît dans la barre supérieure, ce qui permet de continuer la lecture pendant la préparation du document.

### Annotations et aide à la lecture

- La sélection de texte ouvre une barre d’outils pour les annotations, l’aide à la lecture, la traduction et la copie.
- Les sélections de paragraphes et de sections proposent l’explication, le résumé et la traduction.
- Le volet d’aide à la lecture propose des questions courantes sur l’ensemble du document.
- Les références des réponses de l’aide à la lecture, telles que `[p12]` et `p12-b4`, peuvent être cliquées pour revenir à l’endroit correspondant du texte.
- Une fiche de lecture est préparée à partir du document. Elle est enregistrée dans la base de connaissances après votre confirmation.

### Interprétation visuelle

L’interprétation visuelle transforme une partie choisie du document en schéma, affiché à côté du texte original. Le schéma reste dans le lecteur.

| Objet | Schéma par défaut | Autres schémas |
| --- | --- | --- |
| Document entier | Carte de l’argumentation | Structure des sections, relations entre les concepts |
| Section | Chaîne d’argumentation de la section | Hiérarchie des points clés |
| Paragraphe sélectionné ou texte sélectionné | Étapes du raisonnement ; comparaison lorsque le texte compare clairement des éléments | Décomposition des concepts, comparaison |
| Plusieurs paragraphes consécutifs | Relations entre les paragraphes | Étapes du raisonnement |
| Formule | Décomposition des symboles | Étapes de la démonstration |
| Figure | Guide de lecture de la figure | — |
| Tableau | Comparaison | — |

- **Document entier** : utilisez **Schéma du document entier** dans la barre supérieure ou dans le volet d’aide à la lecture.
- **Texte sélectionné, paragraphes, sections et suites de paragraphes** : utilisez **Schéma** dans la barre d’outils de la sélection.
- **Formules, figures et tableaux** : utilisez **Schéma** dans le menu qui s’ouvre lorsque la zone est cliquée.

Le schéma s’ouvre dans l’onglet **Schéma** du volet latéral. Ses éléments reposent sur le texte original. Un contenu que le texte original n’énonce pas directement est signalé comme une inférence. Les nœuds, les symboles, les étapes et les repères de source renvoient au texte : un clic déplace le document vers cet endroit et le met brièvement en évidence.

Le modèle d’instruction est choisi automatiquement selon l’objet et le type de schéma. Les résultats sont enregistrés localement pour chaque document. Si le même objet et le même type de schéma sont redemandés alors que le texte source n’a pas changé, le résultat enregistré est affiché. Le schéma peut être copié sous forme de texte ou enregistré dans les notes du document.

La conception de la lecture d’étude visuelle est décrite dans [docs/study-visual-reading.md](docs/study-visual-reading.md), et les fonctions d’apprentissage dans [docs/learning.md](docs/learning.md). Ces documents sont rédigés en chinois.

<p align="center">
  <img src="docs/images/vas-study-reading.png" alt="Lecture d’étude visuelle dans VAS" width="960">
  <br>
  <sub>Lecture d’étude visuelle : le sommaire, le texte, la formule et le tableau sont affichés ensemble, avec l’aide à la lecture dans le panneau latéral.</sub>
</p>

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
