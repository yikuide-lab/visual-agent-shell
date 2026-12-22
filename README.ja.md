<p align="center">
  <img src="assets/logo.png" alt="logo" width="72">
</p>

<h1 align="center">Visual Agent Shell (VAS)</h1>

<p align="center">
  <strong>カーネルを切り替えられる汎用のビジュアルコーディングエージェントデスクトップです。</strong><br>
  <b>pi</b> / <b>DeepSeek Harness (dsh)</b> / <b>Kimi CLI</b> / <b>OpenCode CLI</b> を実行カーネルとして使用します。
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
- **セキュリティ境界**：レンダラーは全体がサンドボックス内で動作します（`contextIsolation` + `sandbox:true`、Node の機能なし）。カーネルのプログラム名はランチャーで固定され、設定では引数と環境変数だけを追加できます。ACP クライアントのファイル操作はセッションディレクトリ内に制限されます。Web サービスは外部インターフェースで待ち受けません。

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
