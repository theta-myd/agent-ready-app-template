> 言語: [English](../../README.md) | **日本語**

# agent-ready-app-template

**AI コーディングエージェントがそのまま開発を始められる** Web & デスクトップアプリテンプレートです（**Svelte 5 + SvelteKit 3 + Tauri** ベース、**Light** 月額 $10 未満 / **Standard** Rust Connect RPC + PostgreSQL 18 RLS の 2 構成に対応）。毎回のアーキテクチャ設計や試行錯誤によるトークン消費を抑え、ビジネスロジックとカスタマイズに集中できます。

> **ステータス:** **Light 構成**（Cloud Run v2 + Cloud Firestore）および **Standard 構成**（Cloud Run v2 BFF + 内部専用 Rust Connect RPC API + Cloud SQL PostgreSQL 18 + Direct VPC Egress + Private Cloud DNS + RLS）の両方が実装済み・Google Cloud 実機にて E2E 検証済みです。既存リポジトリへの `bunx` 配置と、新規リポジトリ向けの `bun run init` の両方に対応しています。変更履歴は [CHANGELOG.md](../../CHANGELOG.md) を参照してください。

---

## コンセプト：なぜこのテンプレートを使うのか

AI コーディングエージェントにゼロからアプリを作らせると、**アーキテクチャ設計 → プロトタイプ作成 → 認証/セキュリティ修正 → IaC デバッグ** の手戻りループで大量のトークンと時間を消費しがちです。

**agent-ready-app-template** はこのムダをなくすために設計されています：

1. **ボイラープレートを省き、機能開発にトークンを集中:** Google OAuth、Allowlist 認可、セキュリティヘッダー（CSP/HSTS）、PostgreSQL RLS、distroless コンテナ、Terraform IaC、鍵なし WIF CI/CD まで実機検証済みの土台から開発を開始できます。
2. **AI エージェント前提のガードレール設計:** `AGENTS.md` / `GEMINI.md`、OKF v0.3 準拠の ADR（`docs/adr/`）、バンドル済み Svelte 5 / `shadcn-svelte` スキル（`apps/web/.agents/skills/`）、3 層分離された BFF（`src/lib/server/`）により、エージェントが設計を崩さず安全に拡張・カスタマイズできます。
3. **Light / Standard を選んで、そのまま使う＆自由に改造:** まずは `bunx` または `bun run init` で **Light（月額 $10 未満・Scale-to-Zero）** または **Standard（Rust API + PostgreSQL 18 RLS）** を選び、要件に合うならそのまま利用しつつ、必要に応じて自由にカスタマイズできます。

---

## クイックスタート

### 方法 A：既存リポジトリへ配置する（`bunx`・クローン不要）

既存（または空）のリポジトリルートから直接実行することで、`web` のみ・`desktop` のみ・両方を既存ファイルを壊さずに配置できます：

```bash
# 対話モード（配置対象・構成・アプリ名スラッグ・CI/ドキュメント有無を順に入力）
bunx github:theta-mynd/agent-ready-app-template

# ファイルを変更せずに追加内容と既存ファイルとの衝突を確認（ドライラン）
bunx github:theta-mynd/agent-ready-app-template --target=web --variant=light --name=my-app --dry-run

# カレントリポジトリに web（Light 構成: apps/web + infra/ + compose.yaml）のみ配置
bunx github:theta-mynd/agent-ready-app-template --target=web --variant=light --name=my-app --yes

# Tauri デスクトップラッパー（apps/desktop/）のみ配置
bunx github:theta-mynd/agent-ready-app-template --target=desktop --name=my-app --yes

# web（Standard 構成: apps/web + apps/api + infra/ + proto/ + docker/）＋ desktop を配置し、対応する CI/デプロイワークフローも追加
bunx github:theta-mynd/agent-ready-app-template --target=both --variant=standard --name=my-saas --with-ci --yes
```

既存リポジトリ向けの主な挙動：
- **`infra/` 直下へ必要構成のみ展開:** 選択したクラウド・構成（例: `gcp/light`）だけが `infra/` 直下に配置され、不要な `aws/`・`azure/`・`gcp/` ディレクトリは展開されません。
- **安全な衝突ハンドリング:** `compose.yaml` などの既存ファイルがある場合はデフォルトで上書きせずスキップし一覧表示します（上書きしたい場合のみ `--force` を指定）。
- **上流フィードバック用スキルを必須配置:** `arat-feedback` Agent Skill（`.agents/skills/arat-feedback/SKILL.md`）を配置し、`AGENTS.md` にマネージドエリアを追記・更新します（既存の `AGENTS.md` 内容は保持）。テンプレート由来の不具合・表記ミス発見時に、ユーザー承認のもと機密除外して上流 Issue を報告できます。
- **ルート周辺ファイルはオプトイン:** `.github/workflows/*`・`.gitleaks.toml`（`--with-ci`）やフル版の `AGENTS.md` / `GEMINI.md` / `docs/`（`--with-docs`）は明示指定したときだけコピーされます。
- **タグ / ブランチ固定:** `github:theta-mynd/agent-ready-app-template#vX.Y.Z`（または `#<branch>`）のようにバージョン指定も可能です。

### 方法 B：このテンプレートから新規リポジトリを作成する（`bun run init`）

このテンプレートからリポジトリを作成した後、リポジトリルートで `bun run init` を実行すると **Light** または **Standard** にプロジェクトを特化できます：

```bash
# 対話モード（構成・アプリ名スラッグ・オプションを順に入力）
bun run init

# ファイルを変更せずに変更計画のみ確認（ドライラン）
bun run init -- --variant=standard --name=my-saas-app --dry-run

# Standard 構成で初期化（Light の Firestore BFF コードを削除し infra/gcp/standard/ -> infra/ へ昇格）
bun run init -- --variant=standard --name=my-saas-app --yes

# Light 構成で初期化（Standard BFF・pg/ConnectRPC 依存・apps/api/・proto/ を削除）
bun run init -- --variant=light --name=my-lean-app --yes

# Light 構成で初期化しつつ、参考例として apps/api/ と proto/ を残す
bun run init -- --variant=light --keep-api --yes
```

`bun run init` による各構成の変換内容：

| 領域 | `--variant=light`（GCP） | `--variant=standard`（GCP） |
| --- | --- | --- |
| **BFF (`apps/web/src/lib/server/`)** | `light/gcp/firestore.ts` を維持し `standard/` と `src/lib/gen/` を削除。`backend.ts` を Light 専用に固定 | `standard/`（Better Auth `auth` スキーマ接続＋Connect RPC クライアント）を維持し `light/` を削除（BFF からの直接データストア CRUD を完全除去）。`backend.ts` を Standard 専用に固定 |
| **依存パッケージ (`apps/web/package.json`)** | `pg`, `@types/pg`, `@connectrpc/*`, `@bufbuild/*` を削除 | `@google-cloud/firestore` を削除 |
| **Rust API & Proto** | `apps/api/`, `proto/`, `buf*.yaml`, `rust-api-ci.yml` を削除（`--keep-api` 指定時は残存） | 維持 |
| **ローカル Compose (`compose.yaml`)** | Firestore Emulator のみ | PostgreSQL 18 をデフォルト化（`docker compose up -d` で起動） |
| **Terraform (`infra/`)** | `gcp/light/` を `infra/` 直下へ昇格（`aws/`・`azure/`・`gcp/` は削除） | `gcp/standard/` を `infra/` 直下へ昇格（`aws/`・`azure/`・`gcp/` は削除） |
| **CI/CD (`.github/workflows/`)** | `deploy-gcp-standard.yml` を削除し `terraform-validate.yml` を `infra` 単一化 | `deploy-gcp.yml` を削除し `terraform-validate.yml` を `infra` 単一化 |
| **上流フィードバックスキル** | `.agents/skills/arat-feedback/SKILL.md` を配置し `AGENTS.md` へマネージドエリア追記 | 同上 |
| **リネーム (`--name=<slug>`)** | パッケージ名、Tauri の `productName` / `identifier` / Deep Link スキーム、Terraform `service_name`、デプロイ既定値を一括更新 | 左記に加え `apps/api/Cargo.toml` のクレート名も更新 |

> **マルチクラウド拡張性:** Standard 構成では `apps/web -> BFF -> Rust API -> PostgreSQL` の構造は GCP / AWS / Azure いずれでも共通です（クラウド固有なのは `standard/gcp-id-token.ts` などのサービス間 IAM トークン取得のみ）。一方、Light 構成はクラウドごとの最適なマネージド構成に合わせて差し替えられます（GCP は `light/gcp/firestore.ts` の Stateless JWE Cookie + Firestore、将来の AWS では `light/aws/` として PostgreSQL DB セッション + Aurora DSQL を同じ `BackendAdapter` インターフェース配下に追加可能）。

---

## アーキテクチャ構成

### 1. Light 構成（標準デフォルト — 月額 $10 未満・Scale-to-Zero）

![Light Architecture](../architecture/gcp/light-architecture.drawio.svg)

- **コスト目標:** **月額 $10 未満**（小規模運用で **$0〜$5/月**、アイドル時は **$0/月**）。`min_instance_count = 0` とし、常時課金リソースを排除
- **Compute (`apps/web`):** Cloud Run v2 単一コンテナ（`asia-northeast1`、`min_instance_count = 0`、1 vCPU / 512 MiB、`*.run.app`）上で Svelte 5 + SvelteKit 3（`adapter-bun`）＋ **distroless** イメージを稼働
- **UI:** `shadcn-svelte`（Home: `sidebar-07` / Login: `login-03`）＋ `mode-watcher`（`light` / `dark` / `system`）＋ `apps/web/.agents/skills/` 配下に `shadcn-svelte` と公式 Svelte スキルを配置済み
- **認証:** `better-auth`（**Stateless Cookie モード**）＋ **Google OAuth 2.0 のみ**（`openid`, `email`, `profile`、$0）。環境変数ベースの Allowlist 認可と、E2E テスト専用のパスワードログイン切替（本番は `ENABLE_E2E_PASSWORD_AUTH=false` 固定）に対応
- **データストア:** **Cloud Firestore（Standard Edition, Native Mode）** を永年無料枠内で利用。Cloud Run ランタイム SA 経由のサーバーサイド専用アクセスとし、ローカル開発では `compose.yaml` で公式 Firestore Emulator を使用
- **Desktop (`apps/desktop`):** `apps/web` をラップする Tauri アプリ（Google OAuth は OS 標準ブラウザへ委譲し Deep Link で復帰）
- **Infra & 安全装置 (`infra/gcp/light`):** Terraform により Cloud Run v2、Firestore、Artifact Registry（Cleanup Policy 付き）、Secret Manager、Workload Identity Federation（OIDC）、Cloud Logging、Cloud Billing Budget アラート（`$5` / `$8` / `$10`）を構築
- **設計ドキュメント:** [gcp/light-architecture.drawio](../architecture/gcp/light-architecture.drawio) | [構成図 README](./architecture/README.md) | [ADR 一覧 (OKF v0.3 正本)](../adr/index.md) | [ADR-0001 (日本語)](./adr/0001-light-architecture.md)

### 2. Standard 構成（専用バックエンド API + PostgreSQL 18 RLS）

![Standard Architecture](../architecture/gcp/standard-architecture.drawio.svg)

専用のバックエンド API や PostgreSQL の Row-Level Security（RLS）が必要な案件向けの構成：

- **BFF (`apps/web`):** Svelte 5 + SvelteKit 3。Better Auth は PostgreSQL の `auth` スキーマで DB セッション管理し、業務 CRUD はすべて `src/lib/server/standard/` 経由で短命 HS256 JWT（`x-app-user-token`）＋ GCP OIDC ID トークンを付与して内部 API へ委譲
- **Backend API (`apps/api`):** Rust（`Connect RPC + Axum + sqlx + PostgreSQL 18 RLS`）、内部専用 Cloud Run v2（`INGRESS_TRAFFIC_INTERNAL_ONLY` + Cloud Run IAM）＋ `--migrate-only` の Cloud Run Job
- **Database:** Cloud SQL for PostgreSQL 18（Private IP 専用 + Direct VPC Egress `$0`。※Cloud SQL は Scale-to-Zero 非対応で最小構成でも約 $10〜$15+/月かかるため、月額 $10 未満を重視する場合は **Light** 構成を推奨）
- **Infra (`infra/gcp/standard`):** Terraform によりカスタム VPC + Private Services Access + Private Cloud DNS（`run.app.` → `private.googleapis.com`）、Cloud SQL for PostgreSQL 18（Private IP 専用）、Cloud Run v2（`app`・内部専用 `api`・`migrate` Job、Direct VPC Egress 経由）、最小権限 SA、Secret Manager、WIF（OIDC）、Cloud Billing Budget アラート（`$10` / `$15` / `$20`）を構築
- **設計ドキュメント:** [gcp/standard-architecture.drawio](../architecture/gcp/standard-architecture.drawio) | [構成図 README](./architecture/README.md) | [ADR-0002 (日本語)](./adr/0002-standard-architecture.md)
- **マルチクラウド展開:** 将来の `infra/aws`（AWS CDK、[#54](https://github.com/theta-mynd/agent-ready-app-template/issues/54)）、`infra/azure`（Azure Bicep、[#55](https://github.com/theta-mynd/agent-ready-app-template/issues/55)）

---

## ディレクトリ構成

```text
agent-ready-app-template/
├── .github/
│   ├── ISSUE_TEMPLATE/        # Bug / Feature Issue テンプレート（Issue のみ受付）
│   ├── workflows/             # CI（Web App / Rust API / Desktop / Scripts / Terraform / Gitleaks）& GCP デプロイ
│   ├── CONTRIBUTING.md
│   ├── SECURITY.md
│   ├── dependabot.yml
│   └── release.yml
├── apps/
│   ├── web/                   # Svelte 5 + SvelteKit 3 (adapter-bun) + shadcn-svelte + better-auth
│   │   └── src/lib/server/    # 共通ファサード（backend.ts, auth.ts）+ light/gcp/ + standard/
│   ├── api/                   # Rust Connect RPC + Axum + sqlx + PostgreSQL 18 RLS API（Standard）
│   └── desktop/               # Tauri v2 デスクトップラッパー
├── infra/
│   ├── gcp/                   # Terraform（light/ と standard/ のルートモジュール）
│   │   ├── light/             # Scale-to-Zero Cloud Run v2 + Firestore（月額 $10 未満）
│   │   └── standard/          # Cloud Run v2（app/api/migrate）+ VPC + Cloud SQL PG 18
│   ├── aws/                   # 将来の AWS CDK 用プレースホルダ（#54）
│   └── azure/                 # 将来の Azure Bicep 用プレースホルダ（#55）
├── docker/
│   └── postgres/initdb.d/     # ローカル PostgreSQL 18 初期化スクリプト（`01-init.sql`: auth/app スキーマ & RLS ロール）
├── docs/
│   ├── adr/                   # OKF v0.3 準拠 ADR（英語正本）
│   ├── architecture/          # .drawio / .drawio.svg アーキテクチャ図
│   └── ja/                    # 主要人間向けドキュメントの日本語ミラー
├── proto/                     # Buf v2 Protobuf 定義（TenantService, TodoService）
├── scripts/
│   ├── init.ts                # 構成切替スクリプト（`bun run init`）
│   ├── init.test.ts           # `bun run init` の E2E 検証テスト（`bun run test:init`）
│   ├── scaffold.ts            # 既存リポジトリ向け `bunx` 配置 CLI（web / desktop / both）
│   ├── scaffold.test.ts       # `scripts/scaffold.ts` の検証テスト（`bun run test:scaffold`）
│   └── upstream-feedback.ts   # `arat-feedback` スキル（`.agents/skills/arat-feedback/SKILL.md`）& `AGENTS.md` マネージドエリア生成
├── AGENTS.md                  # AI エージェント共通リポジトリルール・リリースポリシー
├── CHANGELOG.md               # 変更履歴（Keep a Changelog）
├── GEMINI.md                  # Antigravity / Gemini 用ルール（AGENTS.md を読込）
├── compose.yaml               # ローカル開発用 Firestore Emulator（既定）& PostgreSQL 18（standard プロファイル）
├── package.json               # ルート CLI bin（`bunx`）& スクリプト（`init`, `scaffold`, `test:init`, `test:scaffold`）
├── .gitleaks.toml
├── .gitignore
├── LICENSE                    # MIT License
└── README.md
```

---

## ドキュメント言語ポリシー

- 本リポジトリの正本（Canonical）は **英語** です。
- 主要な人間向けドキュメント（`README.md`, `docs/adr/NNNN-*.md`, `docs/architecture/README.md`）のみ `docs/ja/` 配下に日本語ミラーを同期維持します。詳細は [AGENTS.md](../../AGENTS.md) および [GEMINI.md](../../GEMINI.md) を参照してください。

---

## セキュリティ & 秘密情報の取り扱い

本リポジトリは **Public テンプレート** です。実際の認証情報や環境固有のステートは絶対に含めないでください。

- コミット対象は `*.example`（`.env.example`, `terraform.tfvars.example`）のみとし、ダミー値（`CHANGE_ME` 等）を記載します。
- 実 `.env*`, `*.tfvars`, `*.tfstate*`, `*.pem`, `*.key`, サービスアカウント JSON 等は `.gitignore` で除外しています。
- CI から Google Cloud への認証は鍵ファイルを使わず **Workload Identity Federation（OIDC）** を利用します。
- `main` への全コミットは **Gitleaks**（`.github/workflows/secret-scan.yml`）でスキャンされます。

---

## Issue & ライセンス

- **フィードバック / バグ報告:** 用意された Issue テンプレートから起票してください（外部フォークからの PR は受け付けていません。詳細は [.github/CONTRIBUTING.md](../../.github/CONTRIBUTING.md)）。
- **ライセンス:** [MIT](../../LICENSE)
