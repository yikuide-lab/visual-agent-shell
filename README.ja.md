<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>カーネルを切り替えられる汎用のビジュアルコーディングエージェントデスクトップです。</strong><br>
  <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b> を実行カーネルとして使用します。<br>
  複数ステップのタスクを構成する <b>VAS ワークフロー</b>と、論文や文書のための<b>ビジュアル精読</b>を備えています。
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> · <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <strong>日本語</strong> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-informational" alt="platform">
  <a href="https://github.com/the-shop/mitnc/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <img src="https://img.shields.io/badge/kernels-4%2B%20switchable-4D6BFE" alt="kernels">
</p>

## 概要

コーディングエージェントの CLI をビジュアルなデスクトップアプリケーションにする Electron デスクトップシェルです。

- **切り替え可能なカーネル**：同じ画面から pi / dsh / Kimi CLI / OpenCode CLI、および内蔵の Mock デモカーネルを自由に切り替えられます。各カーネルはプロジェクトディレクトリで独立した子プロセスとして動作し、デスクトップシェルがそのライフサイクル全体を管理します。
- **統一プロトコル**：すべてのカーネルのイベントを 1 つのモデル（`src/shared/protocol.ts`）に正規化します。ストリーミングメッセージ、思考過程、ツール呼び出しカード、計画（Plan）、権限リクエストが含まれます。レンダラーは統一プロトコルだけを扱い、カーネルごとの違いを意識しません。
- **可視化**：会話の流れ、diff 表示付きのツールカード、計画の進捗、権限ダイアログ、カーネルの生ログパネルを提供します。
- **VAS ワークフロー**：複数ステップのタスクをワークフロー図として構成し、ビジュアル設計、並行実行、承認ゲート、レポートのエクスポートに対応します。[VAS ワークフロー](#vas-ワークフロー)を参照してください。
- **ビジュアル精読**：三分割のリーダーで論文や文書を読み、注釈を付け、読解の質問をし、全文、選択した段落、数式、図、表の視覚的な解説を生成できます。[ビジュアル精読](#ビジュアル精読)を参照してください。
- **セキュリティ境界**：レンダラーは全体がサンドボックス内で動作します（`contextIsolation` + `sandbox:true`、Node の機能なし）。カーネルのプログラム名はランチャーで固定され、設定では引数と環境変数だけを追加できます。ACP クライアントのファイル操作はセッションディレクトリ内に制限されます。Web サービスは外部インターフェースで待ち受けません。

<p align="center">
  <img src="docs/images/vas-session.png" alt="VAS のコーディングセッション" width="960">
  <br>
  <sub>コーディングセッション：エージェントが在庫モジュールを読み込み、在庫の利用可否チェックを追加し、変更を差分ビューで表示します。</sub>
</p>

## 対応カーネル

| カーネル | 接続プロトコル | 起動コマンド | 状態の検出 |
| --- | --- | --- | --- |
| [pi](https://github.com/badlogic/pi-mono) | pi RPC（stdio 上の JSONL） | `pi --mode rpc` | PATH から自動検出 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | ACP v1 | `dsh --profile acp` | PATH から自動検出 |
| [Kimi CLI](https://moonshotai.github.io/kimi-code/) | ACP v1 | `kimi acp` | PATH から自動検出 |
| [OpenCode](https://opencode.ai) | ACP v1 | `opencode acp --cwd <dir>` | PATH から自動検出 |
| [Google Antigravity (agy)](https://antigravity.google) | ACP v1 | `agy-acp` または `agy acp` | PATH から自動検出 |
| Workflow（VAS エンジン） | ACP + ワークフロー拡張 | `node resources/workflow-agent.mjs` | 常に利用可能（組み込みエンジン、dsh 不要） |
| 直接接続モデル（llm） | Host LLM | （CLI を起動しない） | 利用可能なプランがある場合に利用可能 |
| カスタム ACP | ACP v1 | 設定で登録（許可リストの program + args） | program ごとに検出 |

カーネルが未インストールの場合、サイドバーに「未インストール」とインストール案内が表示されます。インストール済みのカーネルでは、すぐに新しいセッションを作成できます。接続方法は [docs/kernel-integration.md](docs/kernel-integration.md)、ワークフロー専用カーネルの仕様は [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md) を参照してください。これらの文書は中国語で書かれています。

## クイックスタート

### インストールパッケージ

1 つのコマンドでパッケージを作成できます。成果物は `release/` に出力されます。可能な場合は**対象プラットフォームのマシン**でビルドしてください。

```bash
# Linux（デフォルトは deb + rpm）
npm run dist:linux
npm run dist:linux:deb
npm run dist:linux:rpm             # rpmbuild が必要。Debian: apt install rpm

# macOS（デフォルトは dmg）
npm run dist:mac
npm run dist:mac:zip

# Windows（デフォルトは NSIS .exe。Git Bash または PowerShell）
npm run dist:win
npm run dist:win:portable
.\scripts\dist-win-release.ps1     # ネイティブ PowerShell

USE_MIRROR=1 npm run dist:linux    # 中国国内の Electron ミラー（macOS/Windows のスクリプトも対応）
SKIP_BUILD=1 npm run dist:mac      # ビルド済みの場合はコンパイルを省略
```

同等の手動コマンド：`npm run build && npx electron-builder --linux deb rpm`（または `--mac dmg` / `--win nsis`）。

インストール例：Linux では `sudo apt install ./release/*.deb` を実行します。macOS では `.dmg` を開き、アプリを Applications にドラッグします。Windows では `*Setup*.exe` を実行します。インストール後はアプリケーションメニューから起動するか、`visual-agent-shell` を実行します。

> 中国国内のネットワーク：`ELECTRON_MIRROR` と `ELECTRON_BUILDER_BINARIES_MIRROR` を npmmirror に向けるか、`USE_MIRROR=1` を使用してください。
> macOS で配布する場合は、自分で codesign と notarize を行うことを推奨します。署名のないパッケージはローカルでの試用にのみ適しています。

### ソースから実行

```bash
pnpm install
npm run build          # メインプロセスとレンダラーをコンパイル
npm start              # デスクトップアプリケーションを起動
```

開発モード（レンダラーのホットリロード）：

```bash
npm run dev
```

検証とテスト：

```bash
npm test               # 単体テスト + カーネルアダプターのエンドツーエンドテスト
npm run typecheck      # 2 つの tsconfig の型チェック
npm run smoke:acp      # 実際のカーネルに対する ACP スモークテスト（opencode / kimi）
npm run smoke:pi       # 実際の pi に対する RPC スモークテスト
npm run dist:dir       # インストーラーにせずディレクトリ形式でパッケージ化
```

> 中国国内のネットワークでは、`ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" pnpm rebuild electron` で Electron をインストールできます。

## アーキテクチャ概要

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

図中の表記：

- Unified event stream：統一イベントストリーム
- allowlisted API：許可リスト API
- the only spawn point: fixed program name + argument array + shell:false：唯一の spawn 地点：固定プログラム名 + 引数配列 + shell:false

詳細な設計は [docs/architecture.md](docs/architecture.md) を参照してください。この文書は中国語で書かれています。

## VAS ワークフロー

ワークフローは VAS の特色ある機能です。ワークフローは、複数のステップからなるタスクを有向グラフとして記述します。各ステップは依存するステップを列挙し、依存先が終了したステップは、設定された同時実行数の範囲で並行して実行できます。Workflow カーネルは VAS に組み込まれています。エンジンは `resources/workflow-engine/` に含まれ、`resources/workflow-agent.mjs` によって実行されます。常に利用でき、エージェント CLI を別途インストールする必要はありません。

ワークフロー定義は `apiVersion: workflow-wise/v1` の YAML を使用します。

### 設計、ライブラリ、テンプレート

コマンドパレットから「ワークフロー」を開くと、ワークフロースタジオに入ります。各ページの用途は次のとおりです。

- **プロジェクトライブラリ**：プロジェクトで使えるワークフローを管理します。ワークフロー名をクリックして設計を開くか、テンプレートからプロジェクトに追加します。
- **設計**：ビジュアルキャンバス上でワークフローを編集します。ステップを配置し、依存関係をつなぎ、各ノードを設定します。設計アシスタントは、自然言語の説明からワークフロー YAML を生成または修正できます。
- **実行**：現在の実行のトポロジーと各ステップの状態を確認します。
- **マーケット**：AWF マーケットで公開テンプレートと共有ワークフローを閲覧し、ローカルへ取り込めます。公開されている項目は、ログインせずに閲覧および取り込みができます。
- **ノード設定**：モデルの割り当て、失敗時の方針、スクリプト実行方針を設定します。
- **コラボレーション**：メンバーを招待し、共同で行うワークフロー作業を調整します。

プロジェクトのワークフローは、プロジェクトの `.vca/workflows/` に保存されます。このマシンのグローバルライブラリにあるワークフローは `userData/workflow-global/` に保存され、プロジェクトをまたいで再利用できます。組み込みテンプレートは `resources/workflow-templates/` に同梱されています。テンプレートを適用すると、その YAML がプロジェクトの `.vca/workflows/` にコピーされます。

組み込みテンプレートには、自動コードレビュー、デプロイパイプライン、複数モデルによるコードレビュー、複数モデルによるコーディング、文書のレビューと修正、問題の分析、金融問題の分析、水産養殖の専門家による質疑応答、リソース利用の例、監督者付きの自己フィードバックがあります。

### ステップの種類

| ステップの種類 | 用途 |
| --- | --- |
| `script` | シェルコマンドを実行します。 |
| `task` | エージェントに、独立したセッションでタスクを実行させます。 |
| `llm` | 言語モデルにプロンプトを送ります。 |
| `approval` | 実行を一時停止し、人による判断を待ちます。 |
| `sub_workflow` | 別のワークフローを一つのステップとして実行します。 |
| `use` | ワークフローで宣言されたツールまたは MCP 操作を呼び出します。 |
| `doc_edit` | 修正案に従って文書を修正します。 |
| `collab_peer` | コラボレーションの参加者と作業内容をやり取りします。 |
| `knowledge` | ナレッジベースから情報を検索します。検索は読み取り専用です。 |

デザイナーでは、能力ツールのパレットにあるツールをキャンバスに置き、`use`、`knowledge`、またはスキルの `task` ノードを作成できます。モデルを LLM ノードにドロップすると、そのモデルはこのステップがこのマシンで使用するモデルとして保存されます。

### 実行と共有結果

- **依存関係と同時実行**：ステップの依存先がすべて完了またはスキップされると、そのステップが実行対象になります。実際の同時実行数は、ワークフロー、コーディネーター、利用可能なリソースによって制限されます。
- **共有ビジョン（Shared vision）**：各ステップは、その実行の共有ビジョンを通じて共有状態を交換します。ステップは共有状態にフィールドを統合したり、テキストを追記したりできます。後続のステップは、前のステップの出力も受け取ります。
- **承認ゲート**：`approval` ステップは、判断が提出されるまでゲートで停止します。実行はその判断に従って続きます。
- **失敗時の処理**：ステップは再試行できます。`on_failure` の方針により、実行を失敗させる、そのステップをスキップする、または補償処理を実行できます。
- **途中からの再開**：実行が失敗した後、失敗したステップから再開できます。すでに成功したステップはスキップされ、共有状態は復元されます。
- **監督者と動的グラフ**：監督者は進行状況を確認し、まだ完了していないステップを調整できます。通常モードでは、定義済みのステップから開始します。シードなしの動的モードでは空のグラフから開始し、監督者が実行中にステップを作成します。
- **モデルのルーティング**：LLM ステップは、分野、難易度、役割を宣言できます。ワークフロー設定でこれらの宣言をモデルに割り当てるため、ステップごとに作業に適したモデルを使用できます。
- **ワークスペースの分離**：`llm` または `task` ステップは、独立したワークスペースを要求できます。Git プロジェクトでは、そのステップに専用の Git worktree が割り当てられます。
- **レポートのエクスポート**：ワークフローの成果物は、Markdown、HTML、PDF、PNG としてエクスポートできます。HTML、PDF、PNG は、白い紙面に青緑色のアクセントを用いたレポートのレイアウトを使用します。

### スクリプト実行方針

スクリプトステップは、現在のユーザーの権限でシェルコマンドを実行します。スクリプト実行方針には三つの設定があります。

| 設定 | 動作 |
| --- | --- |
| `deny` | スクリプトステップを拒否します。信頼できない提供元から取り込んだワークフローでは、この設定を使用してください。 |
| `workspace-only` | スクリプトステップを許可し、作業ディレクトリをワークスペース内に制限します。これが既定値です。 |
| `allow` | スクリプトステップを許可し、作業ディレクトリを制限しません。 |

`workspace-only` が制限するのは作業ディレクトリです。プロセスを分離するものではなく、コマンドが実行できるすべてのファイル操作やネットワーク操作を制限するものでもありません。

ワークフローカーネルの仕様は [docs/workflow-kernel-spec.md](docs/workflow-kernel-spec.md)、レポートのレイアウトは [docs/workflow-report-document.md](docs/workflow-report-document.md) に記載されています。これらの文書は中国語で書かれています。

<p align="center">
  <img src="docs/images/vas-workflow-design.png" alt="VAS ワークフローの設計" width="960">
  <br>
  <sub>ワークフロー設計：マルチモデルのコードレビューが変更を収集し、セキュリティ、品質、設計のレビューを並行して実行し、結果をまとめて承認に回します。</sub>
</p>

## ビジュアル精読

ビジュアル精読は、原文を表示したまま論文や文書を理解するための機能です。ウェルカムページの「精読」またはナレッジベースの「論文を精読」から開けます。ローカルファイルや、DOI または arXiv で指定した論文を精読キューに追加できます。

### リーダー

リーダーは三つの領域に分かれています。

- **目次**：章や節の間を移動するための文書の目次。
- **本文**：PDF または Markdown の本文。
- **右サイドパネル**：読後カード、注釈、読解支援、図解。

PDF リーダーは、二言語のリフロー、注釈付き PDF のエクスポート、ダークテーマと目に優しいテーマに対応しています。処理の進捗は上部バーに表示されるため、文書の準備中も読み続けられます。

### 注釈と読解支援

- テキストを選択すると、注釈、読解支援、翻訳、コピーのツールバーが表示されます。
- 段落と節の選択範囲では、説明、要約、翻訳を利用できます。
- 読解支援パネルでは、文書全体に関するよく使う質問を利用できます。
- 読解支援の回答に含まれる `[p12]` や `p12-b4` などの参照をクリックすると、原文の対応する位置に戻れます。
- 文書から読後カードの下書きが作成されます。確認するとナレッジベースに保存されます。

### 図解

図解は、文書内で選んだ対象を図にし、原文の横に表示します。図解はリーダー内に表示されます。

| 対象 | 既定の図 | その他の図 |
| --- | --- | --- |
| 文書全体 | 論証の流れ | 章の構成、概念の関係 |
| 節 | 節内の論証のつながり | 要点の階層 |
| 選択した段落または選択したテキスト | 論証の手順。原文に明確な比較表現がある場合は対照 | 概念の分解、対照 |
| 連続する複数の段落 | 段落間の関係 | 論証の手順 |
| 数式 | 記号の分解 | 導出の手順 |
| 図 | 図の読み方 | — |
| 表 | 対照 | — |

- **文書全体**：上部バーまたは読解支援パネルの「全文図解」を使用します。
- **選択したテキスト、段落、節、複数段落の範囲**：選択範囲のツールバーにある「図解」を使用します。
- **数式、図、表**：対象の領域をクリックして開くメニューの「図解」を使用します。

図解は右サイドパネルの「図解」タブに表示されます。図の要点は原文に基づきます。原文に直接書かれていない内容には「推論」と表示されます。ノード、記号、手順、出典の印から原文に戻れます。クリックすると、本文が該当箇所へ移動し、その箇所が短時間強調表示されます。

プロンプトのテンプレートは、対象と図の種類に応じて自動的に選ばれます。結果は文書ごとにローカルに保存されます。同じ対象と同じ種類の図を再度要求したとき、原文が変わっていなければ保存済みの結果が表示されます。図解はテキストとしてコピーしたり、その文書のノートに保存したりできます。

ビジュアル精読の設計は [docs/study-visual-reading.md](docs/study-visual-reading.md)、学習機能は [docs/learning.md](docs/learning.md) に記載されています。これらの文書は中国語で書かれています。

<p align="center">
  <img src="docs/images/vas-study-reading.png" alt="VAS のビジュアル精読" width="960">
  <br>
  <sub>ビジュアル精読：目次、本文、数式、表をまとめて表示し、サイドパネルで読解を支援します。</sub>
</p>

## プラグイン

VAS プラグインは `vca-plugin.json` を含む**静的リソースパッケージ**で、Skills、MCP 設定、commands のメタデータを格納します。メインプロセスはパッケージ内の JavaScript を**実行しません**。インストール先はアプリケーションの `userData/plugins/<name>/` です。

- 仕様：[docs/plugin-spec.md](docs/plugin-spec.md)
- JSON Schema：[schemas/vca-plugin.schema.json](schemas/vca-plugin.schema.json)
- 最小限の例：[examples/demo-plugin/](examples/demo-plugin/)
- LayerFS の静的な例（Skill + slash、実行可能なペイロードなし）：[examples/layerfs-plugin/](examples/layerfs-plugin/)

## プロジェクトの独立性

本プロジェクトは独立したコミュニティ実装です。DeepSeek、Moonshot AI、OpenCode、pi の各上流プロジェクトとの所属関係や推奨関係はありません。

## ライセンス

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)。詳細は [the-shop/mitnc](https://github.com/the-shop/mitnc) を参照してください。

サードパーティの依存関係と、同梱されたサードパーティのファイルは、それぞれのライセンスに従います。
