> 言語: [English](../../adr/0005-azure-light-architecture.md) | **日本語**

# ADR-0005: Light 構成アーキテクチャ設計（Azure / 月額 $10 未満 / Scale-to-Zero）

- **構成図:** [azure/light-architecture.drawio.svg](../../architecture/azure/light-architecture.drawio.svg)（編集用原本: [azure/light-architecture.drawio](../../architecture/azure/light-architecture.drawio)）
- **関連 ADR:** [ADR-0001: Light 構成アーキテクチャ設計（GCP）](./0001-light-architecture.md) | [ADR-0003: Light 構成アーキテクチャ設計（AWS）](./0003-aws-light-architecture.md) | [ADR-0006: Standard 構成アーキテクチャ設計（Azure）](./0006-azure-standard-architecture.md)
- **ロードマップ & 実装:** [Issue #55](https://github.com/theta-mynd/agent-ready-app-template/issues/55) | [infra/azure/](../../../infra/azure/) | [compose.yaml](../../../compose.yaml)

---

## 1. 背景と制約条件

[ADR-0001](./0001-light-architecture.md)（GCP）および [ADR-0003](./0003-aws-light-architecture.md)（AWS）で定義した月額 `$10` 未満・完全 Scale-to-Zero の **Light 構成**と同等の開発体験を Microsoft Azure 上で実現するため、[Issue #55](https://github.com/theta-mynd/agent-ready-app-template/issues/55) として Azure Well-Architected および Azure Verified Modules (AVM) に準拠した Azure ネイティブ Light 構成を定義します。

1. **コスト上限:** 低〜通常トラフィック時の月額 Azure 費用を **`$10` 未満**（ACR Basic 込みでアイドル時 `~$5.00/月`、低トラフィック時 `~$5.10–$7.00/月`）に抑えること。
2. **完全 Scale-to-Zero & 固定ネットワーク費の排除:** VNet 注入、NAT Gateway、Application Gateway、Azure Front Door（Standard 基本料 `$35/月`・Premium 基本料 `$330/月`）、Container Apps Dedicated プロファイル、および Container Apps Environment Private Endpoint（Consumption のみでも Dedicated 環境管理費が発生）を一切持たないこと。
3. **Managed Identity による完全キーレス接続:** Cosmos DB のローカルキー認証を無効化（`disableLocalAuth: true`）し、ACR からのイメージ取得も管理者アカウントや PAT を使わず User-Assigned Managed Identity（`AcrPull`）で行うこと。
4. **Azure 標準認証とマルチプロバイダ対応:** Better Auth（`apps/web`）に組み込みの `microsoft` プロバイダを追加し、**Microsoft Entra ID（Workforce）** と **Google OAuth 2.0**（および既存の Cognito）を環境変数で動的に切り替えられるようにすること。なお **Microsoft Entra External ID（CIAM）** は本テンプレートでは検証対象外とする。
5. **公開テンプレート安全性と対称な IaC:** Git・コンテナイメージに秘密情報を置かず、GitHub Actions は User-Assigned Managed Identity の OIDC フェデレーション資格情報でキーレス認証。Bicep + AVM は `infra/gcp/light/`・`infra/aws/light/` と対称な `infra/azure/light/` に配置し、`bun run init --cloud=azure --variant=light` で昇格可能にすること。

---

## 2. 決定事項

| レイヤー | 採用技術・サービス | 選定理由 |
| :--- | :--- | :--- |
| **リージョン** | **`japaneast`（東日本・東京）** 既定 | GCP `asia-northeast1` / AWS `ap-northeast-1` と地理的に統一。Container Apps Workload Profiles v2・Cosmos DB Serverless・Key Vault・ACR Basic がすべて利用可能。 |
| **Ingress / TLS** | **Azure Container Apps 組み込みマネージド HTTPS Ingress**（Managed Network、`allowInsecure: false`、TLS 1.2/1.3） | 固定費 `$0`（GCP Cloud Run 直接 HTTPS Ingress の [ADR-0001](./0001-light-architecture.md) と対称）。`*.azurecontainerapps.io`・カスタムドメイン用 **無料マネージド TLS 証明書**・IP 制限に加え、`X-Forwarded-Proto` 上書きと右端 `X-Forwarded-For` を提供。Front Door の `$35–$330/月` 固定費を回避。 |
| **コンピュート（`apps/web`）** | **Azure Container Apps**（Workload Profiles v2 / **Consumption プロファイルのみ**、`minReplicas: 0`、`linux/amd64`、`oven/bun:distroless`） | 完全 **Scale-to-Zero**（アイドル `$0`）＋月間無料枠（サブスクリプションあたり **180,000 vCPU 秒・360,000 GiB 秒・200 万 HTTP リクエスト**）。Container Apps は **`linux/amd64`** コンテナ必須。ACA Express は Key Vault 参照・カスタムドメイン非対応のため標準 Workload Profiles v2（Consumption）を採用。 |
| **Web アプリ / BFF & UI** | **Svelte 5 + SvelteKit 3**（`@sveltejs/adapter-bun`、`oven/bun:distroless`、`PORT=8080`）+ **shadcn-svelte**（`sidebar-07` / `login-03`）+ `mode-watcher` | [ADR-0001](./0001-light-architecture.md) の `apps/web/Dockerfile` と SvelteKit `load()` / フォーム `actions` BFF 構造をそのまま再利用。 |
| **認証** | **Better Auth（Stateless JWE Cookie モード）** + **Microsoft Entra ID（Workforce）**（`microsoft` プロバイダ）and/or **Google OAuth 2.0**（環境変数トグル） | 暗号化 HttpOnly ステートレス Cookie によりセッション検証の DB 読み取り **0 回** を維持。`MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` / `MICROSOFT_TENANT_ID` / 任意 `MICROSOFT_AUTHORITY`（既定 `https://login.microsoftonline.com`）で動的登録。Entra External ID（CIAM）は本テンプレートでは検証しない。 |
| **データストア（アプリデータ専用）** | **Azure Cosmos DB for NoSQL（Serverless）**（`disableLocalAuth: true`、Entra ID データプレーン RBAC `Cosmos DB Built-in Data Contributor`、パーティションキー `/userId`） | 最低課金なし・アイドル **`$0`**（`$0.25/100 万 RU` + `$0.25/GB-月`）。Firestore と同じドキュメントモデルで自動インデックス・ソート検索に対応し（Table Storage より拡張性が高い）、完全キーレス RBAC と公式 Linux Docker エミュレータ（`vnext-latest`）を提供。 |
| **シークレット & ID** | **Azure Key Vault（Standard・Azure RBAC・Purge Protection 有効）** + **User-Assigned Managed Identity（`id-web`）** + ACA Key Vault シークレット参照 | Key Vault Standard は `$0.03 / 1 万回` で実質 `$0/月`。`id-web` に `Key Vault Secrets User`・`AcrPull`・Cosmos DB `Built-in Data Contributor` の最小権限を付与し、キーやパスワードを一切保持しない。 |
| **コンテナレジストリ** | **Azure Container Registry（Basic SKU）**（`anonymousPullEnabled: false`、`adminUserEnabled: false`、UAMI `AcrPull`） | `~$5.00/月`（10 GiB 込み・Entra RBAC 対応）。GHCR ではなく ACR Basic を既定とすることで、レジストリ PAT 不要の 100% Azure ネイティブ構成を維持しつつ月額 `$10` 未満を達成。 |
| **可観測性 & 予算** | **Log Analytics Workspace**（月 5 GB 無料枠・30 日保持）+ **Azure Consumption Budget**（`$5` / `$8` / `$10` アラート） | 無料枠内でコンテナログを収集し、予算超過を早期検知。 |
| **デスクトップ** | **Tauri**（`apps/desktop/` で `apps/web` をラップ） | Microsoft Entra ID および Google OAuth を OS ブラウザ + Deep Link コールバックへ委譲し、OS 間で一貫した認証・パスキー動作を保証。 |
| **CI/CD & IaC** | **Azure Bicep + AVM（`br/public:avm/res/*`）**（`infra/azure/light/`、`.bicepparam`、`bicepconfig.json`）+ **GitHub Actions OIDC**（`azure/login@v2`） | `infra/gcp/light/`・`infra/aws/light/` と対称で、`bun run init --cloud=azure --variant=light` に対応。UAMI Federated Identity Credential によるキーレスデプロイ。 |

---

## 3. 月額コスト見積もりと超過リスク

### 月額コスト見積もり（`japaneast`、既定構成）

| サービス | 無料枠 / 課金モデル概要 | アイドル時 | 低トラフィック時 |
| :--- | :--- | :--- | :--- |
| **Azure Container Apps（Consumption）** | 月間無料枠: 180k vCPU 秒・360k GiB 秒・200 万 HTTP req、Scale-to-Zero（`minReplicas: 0`） | `$0` | `$0–$1.50` |
| **Azure Cosmos DB for NoSQL（Serverless）** | 最低課金なし、`$0.25 / 100 万 RU` + `$0.25 / GB-月` | `$0` | `$0.05–$0.50` |
| **Azure Container Registry（Basic）** | `~$0.167/日` 固定（`~$5.00/月`）、10 GiB ストレージ込み | `~$5.00` | `~$5.00` |
| **Azure Key Vault（Standard）** | `$0.03 / 10,000` シークレット操作 | `$0` | `~$0.01` |
| **Log Analytics Workspace** | 月 5 GB 取込まで無料、30 日間保持 | `$0` | `$0` |
| **Managed Identities & Consumption Budget** | 無料 | `$0` | `$0` |
| **合計** | — | **`~$5.00 / 月`** | **`~$5.10–$7.00 / 月`** |

### 主な超過リスクと対策

- **Container Apps Environment の Private Endpoint / Dedicated プロファイル誤有効化:** Environment に Private Endpoint や Dedicated プロファイルを付けると Consumption 利用時でも月額 `~$65–$75` の管理費が発生し `$10` 上限を超過します。Light 環境は必ず **Consumption のみ・Managed Network（VNet/PE なし）** を維持します。
- **Azure Front Door / Application Gateway の誤追加:** Front Door Standard は基本料 `$35/月`（Premium `$330/月`）のため、Light では Container Apps 組み込み HTTPS Ingress を使用します。
- **Cosmos DB の RU 消費増大:** Stateless Cookie によりセッション検証の RU 消費は **0** です。全 Todo を `/userId` でパーティショニングして単一パーティションクエリに限定し、`maxItemCount` 制限および Container Apps の `maxReplicas` 上限（dev: `2`、prod: `5`）を設定します。
- **ACR Basic の 10 GiB 超過:** 古いイメージタグを定期整理し、付属の 10 GiB 枠内に収めます。
- **Azure Consumption Budget:** `avm/res/consumption/budget/rg-scope` で月額 `$10` 上限（50% / 80% / 100%）のアラートを設定します。

---

## 4. セキュリティ設計とトレードオフ

1. **完全キーレスな Azure データプレーン接続**
   - Cosmos DB で `disableLocalAuthentication: true` および `disableKeyBasedMetadataWriteAccess: true` を設定し、マスターキー接続を完全に遮断します。
   - `id-web`（UAMI）に Cosmos DB データプレーン組み込みロール `Cosmos DB Built-in Data Contributor`（`00000000-0000-0000-0000-000000000002`）を付与し、`@azure/identity`（`ManagedIdentityCredential` + `AZURE_CLIENT_ID`）で認証します。
2. **Key Vault RBAC と Purge Protection**
   - レガシー Access Policy ではなく Azure RBAC（`enableRbacAuthorization: true`）を使用し、`enablePurgeProtection: true` と `enableSoftDelete: true` を維持します。
   - シークレット（`better-auth-secret`・`microsoft-client-secret`・任意の `google-client-secret`）は Container Apps の `keyVaultUrl` + `identity: idWeb.id` で参照し、Bicep やイメージに埋め込みません。
3. **堅牢なコンテナ・サプライチェーン**
   - `apps/web` は `oven/bun:distroless` の `nonroot`（`linux/amd64`）として実行し、ACR Basic（`anonymousPullEnabled: false` / `adminUserEnabled: false`）から `id-web` の `AcrPull` 権限で取得します。
   - GitHub Actions は専用 UAMI（`id-deploy`）の OIDC Federated Identity Credential で認証します。
4. **Better Auth Stateless JWE Cookie のトレードオフ**
   - [ADR-0001](./0001-light-architecture.md)・[ADR-0003](./0003-aws-light-architecture.md) と同様、毎リクエストの DB 読み取りが **0 回** である一方、`BETTER_AUTH_SECRET` をローテーションしない限りデバイス単位の即時失効はできません。即時失効やマルチテナント RLS が必要な場合は Azure Standard（[ADR-0006](./0006-azure-standard-architecture.md)）を選択します。
5. **本番認証ガードレール**
   - 本番 `.bicepparam` と CI で `ENABLE_E2E_PASSWORD_AUTH="false"` を強制し、`AUTH_ACCESS_MODE` は既定で `"allowlist"` とします。

---

## 5. アクセス制御・マルチプロバイダログイン・E2E 認証・ローカル開発

### 5.1 マルチプロバイダログイン（`/login`）と Microsoft Entra ID

- **動的プロバイダ登録（`apps/web/src/lib/server/auth.ts`）:**
  - `MICROSOFT_CLIENT_ID`・`MICROSOFT_CLIENT_SECRET`・`MICROSOFT_TENANT_ID`（任意で `MICROSOFT_AUTHORITY`、既定 `https://login.microsoftonline.com`）が設定されていれば `/login` に **Microsoft Entra ID（Workforce）** ボタンを表示。
  - `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` が設定されていれば **Google OAuth 2.0** ボタンを表示（Cognito トグルも継続維持）。
- **Entra External ID（CIAM）の扱い:** Entra External ID テナント自体は ARM/Bicep で作成できず、**本テンプレートでは検証対象外**とします。下流プロジェクトで別途 External ID テナントを用意した場合に限り、`MICROSOFT_AUTHORITY` に `https://<subdomain>.ciamlogin.com` を指定して再利用できる設計としています。
- **アプリ登録手順:** 対象 Entra ID テナントでアプリ登録（リダイレクト URI: `https://<aca-fqdn>/api/auth/callback/microsoft`）を行い、Client Secret を Key Vault に格納します。

### 5.2 アクセス制限（Allowlist）と E2E パスワードログイン

- `AUTH_ACCESS_MODE`（既定 `allowlist` / `open`）・`ALLOWED_EMAILS`・`ALLOWED_DOMAINS` は Microsoft Entra ID・Google OAuth・Cognito すべてに共通適用（DB 読み取り 0 回）。
- `ENABLE_E2E_PASSWORD_AUTH="true"` はローカル/CI の Playwright テスト専用（インメモリ SQLite）で、本番では常に `"false"` とします。

### 5.3 ローカル開発（Cosmos DB Linux vNext エミュレータ）

ルートの [compose.yaml](../../../compose.yaml) に `azure-light` プロファイルを追加し、公式のクロスプラットフォーム Linux Docker エミュレータ（`mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator:vnext-latest`）を起動します（macOS/Linux: `docker compose --profile azure-light up -d`、Windows: `wslc run`）。

- `AZURE_COSMOS_EMULATOR_ENDPOINT=http://localhost:8081` 設定時はローカルエミュレータへ接続し、Azure 上で `AZURE_COSMOS_ENDPOINT` が設定されている場合は自動的にキーレス `ManagedIdentityCredential` へ切り替わります。

---

## 6. Azure Bicep + AVM 構成（`infra/azure/light/`）

[infra/gcp/light/](../../../infra/gcp/light/) および [infra/aws/light/](../../../infra/aws/light/) と対称な構成とし、`bun run init --cloud=azure --variant=light` で `infra/` へそのまま昇格できます。

- `bicepconfig.json` — Bicep Linter 厳格ルールおよび `br/public` MCR 設定。
- `main.bicep` — リソースグループスコープのルートテンプレート（User-Defined Types・`@secure()`・実在確認済み AVM モジュール使用、`module` の冗長な `name` 省略）:
  - `br/public:avm/res/operational-insights/workspace:0.16.2`（Log Analytics Workspace）
  - `br/public:avm/res/managed-identity/user-assigned-identity:0.6.0`（`id-web` および GitHub Actions OIDC 用 `id-deploy`）
  - `br/public:avm/res/container-registry/registry:0.13.3`（ACR Basic、`AcrPull` 割当）
  - `br/public:avm/res/key-vault/vault:0.15.0`（Key Vault Standard、RBAC + Purge Protection、`Key Vault Secrets User` 割当）
  - `br/public:avm/res/document-db/database-account:0.21.2`（Cosmos DB for NoSQL Serverless、`disableLocalAuthentication: true`、`/userId` パーティション、SQL データプレーン RBAC 割当）
  - `br/public:avm/res/app/managed-environment:0.17.1`（Workload Profiles v2 / Consumption のみ・Managed Network）
  - `br/public:avm/res/app/container-app:0.23.1`（`apps/web`、`minReplicas: 0`、`allowInsecure: false`、Key Vault 参照、`/api/health` プローブ）
  - `br/public:avm/res/consumption/budget/rg-scope:0.1.0`（`$10` 月次予算アラート）
- `main.dev.bicepparam` / `main.prod.bicepparam` — 環境別 `.bicepparam`（`prod` で `enableE2ePasswordAuth = false` 強制）。
- `README.md` — デプロイ・シークレット投入・Entra ID アプリ登録・`what-if` 検証・リソースグループ削除手順。

---

## 7. 実環境検証記録

- **ステータス:** `2026-11-30` に `japaneast` 実環境で **検証完了・承認済み**（[Issue #117](https://github.com/theta-mynd/agent-ready-app-template/issues/117) / 親 Issue [#55](https://github.com/theta-mynd/agent-ready-app-template/issues/55)）。
- **検証済み項目:**
  - 2 段階 Key Vault ブートストラップ（`enableKeyVaultSecretRefs = false` → シークレット投入 → `true`）で新規リソースグループへエラーなくデプロイ完了。
  - ACR Tasks（`az acr build --platform linux/amd64`）で `apps/web`（`linux/amd64` distroless）をビルド・プッシュし、`id-web`（`AcrPull`、ACR Basic `adminUserEnabled: false` / `anonymousPullEnabled: false`）によるパスワードレス取得を確認。
  - `GET /api/health`（`{"status":"ok","architecture":"light","firestore":"cloud"}`）、セキュリティヘッダー（`HSTS` / `CSP` / `X-Frame-Options: DENY` / `X-Content-Type-Options: nosniff` / `Referrer-Policy`）、未認証 `/` → `302 /login`、`minReplicas: 0` / `allowInsecure: false` を確認。
  - ブラウザから **Microsoft Entra ID（Workforce）** で Allowlist ログインし、Stateless JWE Cookie セッションおよび **Azure Cosmos DB for NoSQL（Serverless）**（`disableLocalAuth: true`・`EnableServerless`・鍵なし Entra ID RBAC `Cosmos DB Built-in Data Contributor`）での Todo CRUD を実機確認。
  - リソースグループおよび一時 Entra ID アプリ登録を削除し、課金残存リソースゼロを確認。
- **実機検証で反映した知見:**
  - **Entra ID `optionalClaims.idToken`:** 既定のアプリ登録では ID トークンに `xms_edov` / `verified_primary_email` が含まれず `isMicrosoftEmailVerified()` が拒否するため、`infra/azure/light/README.md` に `az ad app update --optional-claims`（`email`, `xms_edov`, `verified_primary_email`, `verified_secondary_email`）手順を追記。
  - **Apple Silicon での `linux/amd64` ビルド:** ローカル QEMU エミュレーションは `oven/bun:1` が要求する AVX2 を欠く場合があるため、`az acr build --platform linux/amd64`（ACR Tasks）を推奨手順として追記。
  - **Key Vault RBAC 反映待ち:** `Key Vault Secrets Officer` 付与後、初回 `az keyvault secret set` まで約 30〜60 秒の反映待ちが発生する旨を反映。
