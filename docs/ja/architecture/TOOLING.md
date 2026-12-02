> 言語: [English](../../architecture/TOOLING.md) | **日本語**

# アーキテクチャ設計・構成図作成ツール導入ガイド

このドキュメントでは、本リポジトリの **Google Cloud（`gcp/`）**・**AWS（`aws/`）**・**Microsoft Azure（`azure/`）**・**ローカル完結デスクトップ（`desktop-local/`）** のアーキテクチャ設計・検証・構成図（`.drawio` / `.drawio.svg`）更新に使用している **MCP サーバー**、**エージェントプラグイン / スキル**、**構成図 CLI ツール** の導入手順をまとめています。

同じツールセットを揃えることで、他のコントリビューターやコーディングエージェントがアーキテクチャを更新する際にも、最新のクラウド公式ドキュメントに基づいた設計と一貫した編集可能な構成図を維持できます。

## 全体構成マトリクス

| 対象 | コンポーネント | 種別 | 主な役割 |
| :--- | :--- | :--- | :--- |
| **共通（構成図）** | **draw.io Desktop CLI**（`drawio`） | ローカル CLI | `.drawio` → 編集可能 `.drawio.svg` 書き出し（`-e`）、ELK 自動レイアウト（`--layout`）、Mermaid 変換 |
| **共通（構成図）** | **`drawio` スキル**（`jgraph/drawio-mcp`） | エージェントスキル / プラグイン | 公式アイコン検索（`find-shapes.js` で `gcp2` / `aws4` / `azure2`）、XML 生成・修復ワークフロー |
| **共通（構成図）** | **Node.js 18+ または Bun** | ランタイム | `find-shapes.js`、XML 修復スクリプト、ブラウザ URL 生成の実行 |
| **Google Cloud（`gcp/`）** | **`google-cloud-developer`**（`google/skills`） | エージェントプラグイン + MCP | `developer-knowledge` MCP（`search_documents`, `get_documents`, `answer_query`）および GCP スキル群（`finding-google-skills`, `gcloud`, 認証/オンボーディング）を同梱 |
| **AWS（`aws/`）** | **AWS MCP Server**（`mcp-proxy-for-aws`） | リモート MCP（`uvx` 経由） | AWS 公式ドキュメント検索、リージョン対応確認、AWS スキル取得、SigV4 認証による AWS CLI 実行 |
| **Microsoft Azure（`azure/`）** | **`microsoft-learn`** | リモート HTTP MCP | Microsoft Learn 公式ドキュメント・コードサンプル検索（ローカル導入不要） |
| **Microsoft Azure（`azure/`）** | **`bicep-mcp`**（`Azure.Bicep.McpServer`） | ローカル MCP（`dnx` 経由） | Azure リソーススキーマ確認、Bicep ベストプラクティス、AVM メタデータ、Bicep ビルド/フォーマット |
| **Microsoft Azure（`azure/`）** | **`azure-mcp`**（`@azure/mcp`） | ローカル MCP（`npx` 経由） | Azure Cloud Architect ガイダンス（`cloudarchitect`）およびベストプラクティス（`get_azure_bestpractices`） |
| **ローカル完結デスクトップ（`desktop-local/`）** | 共通 **`draw.io` CLI** + **`drawio` スキル** のみ | ローカル CLI + スキル | クラウド非依存・単一バイナリ Tauri v2 構成のためクラウド MCP サーバー不要 |

---

## 1. 共通の構成図作成ツール群（`draw.io`）

`docs/architecture/{gcp,aws,azure,desktop-local}/` 配下の `.drawio` / `.drawio.svg` ファイルは、**draw.io Desktop CLI** と [`jgraph/drawio-mcp`](https://github.com/jgraph/drawio-mcp) 由来の **`drawio` スキル** を組み合わせて作成・書き出ししています。

### 1.1 draw.io Desktop（CLI）のインストール

`.drawio` XML から再編集可能な XML 埋め込み付き SVG/PNG/PDF を書き出す（`-e` / `--embed-diagram`）処理や、ELK 自動レイアウト（`--layout`）に必要です。

- **macOS（Homebrew）:**

  ```bash
  brew install --cask drawio
  drawio --version
  ```

  > **注意:** macOS では Homebrew の `drawio` ラッパーまたは `/Applications/draw.io.app/Contents/MacOS/draw.io` を直接呼び出してください。`.app` バンドル内のバイナリを別場所へコピーまたはシンボリックリンクすると `Unable to find helper app` で失敗します。

- **Windows:**
  - [draw.io Desktop Releases](https://github.com/jgraph/drawio-desktop/releases) から `.exe` インストーラーを導入します。
  - 既定の実行パスは `C:\Program Files\draw.io\draw.io.exe` です（必要に応じてフォルダを `PATH` に追加）。
  - WSL2 からは `"/mnt/c/Program Files/draw.io/draw.io.exe"` を呼び出します。

- **Linux:**
  - [draw.io Desktop Releases](https://github.com/jgraph/drawio-desktop/releases) の `.deb` / `.rpm` パッケージ、または Snap（例: `sudo snap install drawio`）から導入します。

### 1.2 `drawio` スキル（`jgraph/drawio-mcp`）のインストール

`mxgraph.*` スタイル名を推測せず公式クラウドアイコンを検索する `scripts/find-shapes.js` と、XML 生成・修復・書き出し手順を提供します。

- **Antigravity:**

  ```bash
  agy plugin install https://github.com/jgraph/drawio-mcp/tree/main/plugins/antigravity
  ```

  *（スキル単体として配置する場合は、`SKILL.md` と `scripts/` を `~/.gemini/config/skills/drawio/` に配置します。）*

- **Claude Code:**

  ```bash
  /plugin marketplace add jgraph/drawio-mcp
  /plugin install drawio@drawio
  ```

- **Codex CLI / GitHub Copilot CLI:**

  ```bash
  # Codex CLI
  codex plugin marketplace add jgraph/drawio-mcp
  codex plugin add drawio@drawio

  # GitHub Copilot CLI
  copilot plugin marketplace add jgraph/drawio-mcp
  copilot plugin install drawio@drawio
  ```

- **手動配置（汎用 `.agents/skills/` 構成向け）:**

  ```bash
  SKILL_DIR=~/.agents/skills/drawio
  curl -fsSL --create-dirs \
    -o "$SKILL_DIR/SKILL.md" \
    https://raw.githubusercontent.com/jgraph/drawio-mcp/main/plugins/claude-code/skills/drawio/SKILL.md \
    -o "$SKILL_DIR/scripts/find-shapes.js" \
    https://raw.githubusercontent.com/jgraph/drawio-mcp/main/plugins/claude-code/skills/drawio/scripts/find-shapes.js \
    -o "$SKILL_DIR/scripts/mermaid-to-drawio.js" \
    https://raw.githubusercontent.com/jgraph/drawio-mcp/main/plugins/claude-code/skills/drawio/scripts/mermaid-to-drawio.js
  ```

### 1.3 補助ランタイム・任意ツール

- **Node.js 18+ または Bun（必須）:** `scripts/find-shapes.js` や XML 修復パスの実行に使用します。
- **VS Code 拡張 `hediet.vscode-drawio`（任意・推奨）:** VS Code / Cursor 上で `.drawio` / `.drawio.svg` をそのままプレビュー・微調整できます。
- **`@drawio/mcp` MCP サーバー（任意）:** チャット内インライン表示対応クライアント（VS Code / Cursor / Claude Desktop 等）では `npx -y @drawio/mcp` も利用できます。本リポジトリに `.drawio` / `.drawio.svg` を生成・コミットする用途では、以下の **スキル + Desktop CLI** フローを使用します。

### 1.4 標準の構成図作成・書き出しフロー

`docs/architecture/` 配下の構成図を新規作成・更新するときは以下の手順に従います。

1. **公式クラウドアイコンを検索（`mxgraph.*` 名は推測しない）:**

   ```bash
   # GCP (gcp2), AWS (aws4), Azure (azure2)
   bun <skill-dir>/scripts/find-shapes.js "gcp2 cloud run" "gcp2 firestore"
   bun <skill-dir>/scripts/find-shapes.js "aws4 cloudfront" "aws4 lambda" "aws4 cognito"
   bun <skill-dir>/scripts/find-shapes.js "azure2 container apps" "azure2 cosmos db"
   ```

2. **`.drawio` XML の作成と修復パスの実行:**
   - 図中のラベルは英語で記述します（[AGENTS.md](../../../AGENTS.md) に準拠）。
   - `.drawio` ファイル内に XML コメント（`<!-- ... -->`）を含めないでください。
   - 外部 SVG アイコンを参照する場合は、GitHub 上で CSP にブロックされずオフライン描画できるよう `data:image/svg+xml` データ URI としてインライン埋め込みします。
   - `drawio` スキルの `SKILL.md` にある Node.js / Bun 修復パスを実行し、属性内の未エスケープ文字（`<` / `&`）や親セル不整合を補正します。

3. **XML 埋め込み済みの `.drawio.svg` として書き出し:**

   ```bash
   drawio -x -f svg -e -b 10 \
     -o docs/architecture/<target>/<diagram>.drawio.svg \
     docs/architecture/<target>/<diagram>.drawio
   ```

4. **レンダリング結果を視覚確認**し、ラベルの重なり・文字切れ・コントラスト不足・コネクタ交差がないことを確認します。

---

## 2. Google Cloud（`gcp/`）向けツール

GCP のアーキテクチャ設計と Terraform 構成の裏取りには、Google 公式の **`google-cloud-developer`** プラグイン（[`google/skills`](https://github.com/google/skills/tree/main/plugins/cloud/google-cloud-developer)）を使用しています。GCP 向けスキル群と **Developer Knowledge MCP サーバー**（`https://developerknowledge.googleapis.com/mcp`）が同梱されています。

### 2.1 提供される機能

- **Developer Knowledge MCP サーバー:** `search_documents` / `get_documents` / `answer_query` により、Google Cloud・Firebase・Android・Chrome・Web の公式ドキュメントを参照。
- **同梱スキル・ルーティングルール:**
  - `finding-google-skills`: `google/skills` カタログから製品別スキル（`google-cloud-waf-*`, `<product>-basics`, `cloud-logging-*` 等）をオンデマンド取得。
  - `retrieving-developer-knowledge`: 公式ドキュメント検索ワークフロー。
  - `gcloud`: `gcloud` CLI コマンドの安全性検証とガードレール。
  - `google-cloud-recipe-auth` / `google-cloud-recipe-onboarding`: IAM・ADC・プロジェクト初期設定のガイダンス。

### 2.2 インストール方法

- **Antigravity:**
  Plugins Marketplace UI（`Customizations > Marketplace`）または CLI から導入します。

  ```bash
  agy plugin install google-cloud-developer
  ```

  Antigravity のプラグインマニフェストにより、`https://developerknowledge.googleapis.com/mcp` が組み込みの `google_credentials` 認証で自動構成されます。

- **Claude Code:**

  ```bash
  claude plugin marketplace add google/skills
  claude plugin install google-cloud-developer@google-plugins
  ```

- **Codex CLI:**

  ```bash
  codex plugin marketplace add google/skills
  codex plugin add google-cloud-developer@google-plugins
  ```

- **Developer Knowledge MCP を単体設定する場合（組み込み Google 認証を使わないクライアント）:**
  1. Google Cloud プロジェクトで API を有効化:

     ```bash
     gcloud services enable developerknowledge.googleapis.com --project=YOUR_PROJECT_ID
     ```

  2. Google Cloud Console で `developerknowledge.googleapis.com` に制限した API キーを作成し、`DEVELOPERKNOWLEDGE_API_KEY` に設定します。
  3. MCP クライアントから `https://developerknowledge.googleapis.com/mcp` へ、ヘッダー `X-Goog-Api-Key: $DEVELOPERKNOWLEDGE_API_KEY` 付きで接続します。

### 2.3 併用 CLI（`infra/gcp/`）

- **`gcloud` CLI**（`gcloud auth login` / `gcloud auth application-default login`）
- **Terraform**（`terraform fmt`, `terraform validate`）

---

## 3. AWS（`aws/`）向けツール

AWS のアーキテクチャ設計・リージョン対応確認（例: `ap-northeast-1`）・実機検証には、AWS 公式のマネージド **AWS MCP Server**（`https://aws-mcp.us-east-1.api.aws/mcp`）へ SigV4 認証プロキシ **`mcp-proxy-for-aws`**（`uvx`）経由で接続します。

### 3.1 前提条件

1. **`uv`（`uvx` を含む）をインストール:**

   ```bash
   # macOS
   brew install uv

   # Linux / macOS 公式インストーラー
   curl -LsSf https://astral.sh/uv/install.sh | sh
   ```

2. **AWS CLI v2 を導入し、認証プロファイルを確認:**

   ```bash
   aws sts get-caller-identity --profile <your-profile>
   ```

> **IAM 権限についての注意:** プレビュー期に存在した `aws-mcp:InvokeMcp` / `aws-mcp:CallReadOnlyTool` / `aws-mcp:CallReadWriteTool` アクションは廃止されており不要です。対象 AWS サービスの通常権限で動作します。MCP 経由の呼び出しのみ許可・制限したい場合は、IAM ポリシーや SCP のグローバル条件キー `aws:ViaAWSMCPService` または `aws:CalledViaAWSMCP` を使用します。

### 3.2 MCP クライアント設定

お使いの MCP クライアント設定（例: `~/.gemini/antigravity/mcp_config.json` / `~/.gemini/config/mcp_config.json`、Claude Desktop、Cursor 等）に `aws-mcp` を追加します。

```json
{
  "mcpServers": {
    "aws-mcp": {
      "command": "/opt/homebrew/bin/uvx",
      "args": [
        "mcp-proxy-for-aws@latest",
        "https://aws-mcp.us-east-1.api.aws/mcp",
        "--profile",
        "<your-profile>",
        "--metadata",
        "AWS_REGION=ap-northeast-1"
      ]
    }
  }
}
```

- **GUI クライアントの `PATH` 対策:** GUI から起動するエージェントでは `PATH` が引き継がれない場合があるため、`command` には `which uvx` で確認した絶対パス（Apple Silicon Mac なら `/opt/homebrew/bin/uvx`）を指定すると安定します。
- **複数 AWS プロファイルの切替:** `--profile <your-profile>` の代わりに `"env": { "AWS_MCP_PROXY_PROFILES": "dev staging prod-readonly" }` を設定すると、`~/.aws/config` に定義された複数プロファイルを切り替えられます。

### 3.3 設計時に使用する主なツール

- `search_documentation` / `read_documentation`: AWS サービス仕様・CDK パターン・Well-Architected ガイドラインの裏取り。
- `get_regional_availability` / `list_regions`: `ap-northeast-1` での提供状況確認（Aurora DSQL、CloudFront VPC Origin、Lambda Web Functions 等）。
- `retrieve_skill`: AWS 公式の領域別スキル・ガイダンス取得。
- `run_script` / `get_tasks` / `get_presigned_url`: AWS リソース調査やコマンド実行。

### 3.4 併用 CLI（`infra/aws/`）

- **AWS CLI v2** + **Bun**（`infra/aws/{light,standard}/` での `bunx cdk synth`, `bunx cdk diff`, `bun run test`）

---

## 4. Microsoft Azure（`azure/`）向けツール

Azure のアーキテクチャ設計・Well-Architected Framework（WAF）検証・Azure Verified Modules（AVM）調査・Bicep 実装には、**Microsoft 公式の 3 つの MCP サーバー** を併用しています。

### 4.1 前提条件

- **`microsoft-learn`:** 不要（公開リモート Streamable HTTP エンドポイント）。
- **`bicep-mcp`（`Azure.Bicep.McpServer`）:** **.NET 10 SDK**（`dnx` を提供）。
- **`azure-mcp`（`@azure/mcp`）:** **Node.js LTS**（`npx` を提供）。
- **併用 CLI（`infra/azure/`）:** **Azure CLI**（`az login`, `az bicep build`, `az bicep lint`, `az bicep build-params`）。

### 4.2 MCP クライアント設定

3 つのサーバーを MCP クライアント設定に追加します（`dnx` / `npx` に直接 `PATH` が通っていれば以下のように記述できます）。

```json
{
  "mcpServers": {
    "microsoft-learn": {
      "url": "https://learn.microsoft.com/api/mcp"
    },
    "bicep-mcp": {
      "command": "dnx",
      "args": [
        "-y",
        "Azure.Bicep.McpServer"
      ]
    },
    "azure-mcp": {
      "command": "npx",
      "args": [
        "-y",
        "@azure/mcp@latest",
        "server",
        "start",
        "--namespace",
        "cloudarchitect",
        "--namespace",
        "get_azure_bestpractices"
      ],
      "env": {
        "AZURE_MCP_COLLECT_TELEMETRY": "false"
      }
    }
  }
}
```

> **`mise` を利用する場合（複数ランタイムを管理する macOS / Linux 環境向け）:** `"command": "/opt/homebrew/bin/mise"` として `"args": ["exec", "dotnet@10", "--", "dnx", "-y", "Azure.Bicep.McpServer"]` や `"args": ["exec", "node@lts", "--", "npx", "-y", "@azure/mcp@latest", ...]` と指定すると、GUI 起動のエージェントでも確実に固定バージョンのランタイムを参照できます。

### 4.3 各 Azure MCP サーバーの役割

1. **`microsoft-learn`（`https://learn.microsoft.com/api/mcp`）**
   - 主なツール: `microsoft_docs_search`, `microsoft_docs_fetch`, `microsoft_code_sample_search`。
   - Azure Container Apps・Cosmos DB・PostgreSQL Flexible Server・Entra ID・Key Vault 等の最新仕様を Microsoft Learn から直接確認します。
2. **`bicep-mcp`（`Azure.Bicep.McpServer`）**
   - 主なツール: `list_azure_resource_types`, `get_azure_resource_type_schema`, `get_bicep_best_practices`, `list_avm_metadata`, `build_bicep`, `build_bicepparam`, `format_bicep_file`。
   - リソースの正確な API バージョン、AVM モジュール（`br/public:avm/...`）のパラメータ、Bicep のビルド/リント整合性を検証します。
3. **`azure-mcp`（`@azure/mcp`）**
   - 有効化している namespace: `cloudarchitect`, `get_azure_bestpractices`（設計・ベストプラクティス用途に絞り込んでロード。MCP 経由でライブ Azure リソースを参照したい場合のみ追加 namespace を指定します）。

---

## 5. トラブルシューティング

| 症状 | 原因 | 対処 |
| :--- | :--- | :--- |
| MCP サーバーが起動しない（`ENOENT: uvx` / `dnx` / `npx`） | GUI クライアントにシェルの `PATH` が引き継がれていない | `command` を絶対パス（例: `/opt/homebrew/bin/uvx` や `/opt/homebrew/bin/mise`）に変更する |
| `aws-mcp` で認証エラーになる | AWS SSO セッション期限切れ、またはプロファイル指定の不一致 | `aws sso login --profile <your-profile>` を実行し、`--profile` と `~/.aws/config` を確認する |
| `https://learn.microsoft.com/api/mcp` をブラウザで開くと `405 Method Not Allowed` になる | Streamable HTTP MCP エンドポイントの正常な仕様 | ブラウザではなく MCP クライアント設定から接続する |
| `drawio` CLI が `GPU process isn't usable` で終了する | VM・リモートデスクトップ・ヘッドレス CI 環境での Electron GPU 初期化失敗 | コマンドに `--disable-gpu`（または `--disable-acceleration`）を追加して実行する |
| macOS で `drawio` が `Unable to find helper app` で失敗する | `draw.io.app` 内のバイナリをバンドル外へコピー・シンボリックリンクしている | Homebrew の `drawio` または `/Applications/draw.io.app/Contents/MacOS/draw.io` を直接使用する |
| GitHub 上で `.drawio.svg` の一部アイコンが表示されない | 外部画像 URL が GitHub の CSP（Content Security Policy）でブロックされている | 外部 SVG アイコンを `.drawio` 内に `data:image/svg+xml` データ URI として埋め込み、`-x -f svg -e` で再書き出しする |
