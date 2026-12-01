> 言語: [English](../../adr/0007-desktop-local-architecture.md) | **日本語**

# ADR-0007: ローカル完結デスクトップ構成アーキテクチャ設計（Tauri v2 + SvelteKit 静的 SPA + 同梱 SQLite）

- **関連 ADR:** [ADR-0001: Light 構成アーキテクチャ設計（GCP）](./0001-light-architecture.md) | [ADR-0002: Standard 構成アーキテクチャ設計（GCP）](./0002-standard-architecture.md) | [ADR-0003: Light 構成アーキテクチャ設計（AWS）](./0003-aws-light-architecture.md) | [ADR-0005: Light 構成アーキテクチャ設計（Azure）](./0005-azure-light-architecture.md)
- **実装トラッキング:** [Issue #226](https://github.com/theta-mynd/agent-ready-app-template/issues/226)（ADR） | [Issue #227](https://github.com/theta-mynd/agent-ready-app-template/issues/227)（`apps/desktop-local/` & CI） | [Issue #228](https://github.com/theta-mynd/agent-ready-app-template/issues/228)（`scaffold` / `init` & ドキュメント）

---

## 1. 背景と制約条件

[ADR-0001](./0001-light-architecture.md)〜[ADR-0006](./0006-azure-standard-architecture.md) における `apps/desktop/` は、クラウドにデプロイされた `apps/web/`（`APP_URL=https://...`）を開く **リモート WebView ラッパー**として設計されており、OAuth 認証は OS ブラウザ＋Deep Link コールバックへ委譲し、読み込んだページからの Tauri IPC を一切許可していません。

一方で、企業向け業務アプリやオフライン・閉域（イントラネット）環境向けデスクトップアプリでは、クラウドに依存しない **単一バイナリのローカル完結デスクトップ構成** が求められる場面が多く存在します。

1. **クラウド非依存・真の単一バイナリ配布:** クラウド費用 `$0`、外部サーバー不要、Sidecar ランタイムプロセス不要、ローカル HTTP ポート管理不要で動作すること。
2. **`apps/web/` および `apps/desktop/` からの明確な分離:**
   - `apps/web/` は SvelteKit SSR（`load()` / フォーム `actions`、`hooks.server.ts`、Better Auth、クラウド DB）を前提としている。これを SSR / Tauri IPC の両対応にすると全ルートに分岐が入り込み、AI エージェントにとっての可読性と単純さが損なわれる。
   - リモートラッパー（`apps/desktop/`）とローカル完結アプリでは **WebView の信頼境界（Trust Boundary）が真逆**（外部 URL・IPC 禁止 vs 同梱 SPA・スコープ付き IPC 許可）であるため、同一 Tauri クレートに混在させるとセキュリティレビューが複雑化し、リモートページへの意図しない IPC 露出リスクが高まる。
3. **モノレポ内での一元管理:** 別テンプレートリポジトリに分離すると、ツールチェーン・Dependabot・セキュリティポリシー・UI 更新の追従が止まりやすい。本モノレポ内に `apps/desktop-local/` として配置し、`scripts/scaffold.ts` / `scripts/init.ts` で不要部分を刈り取りつつ `apps/desktop-local/` パスをそのまま維持することで、保守を一元化しパス書き換えの複雑さを避ける。
4. **企業向けローカルログインと将来の RDB 差し替え:** クラウド OAuth を使わない企業向けアプリでもユーザー認証は必要となることが多く、将来的には組み込み SQLite ではなくローカル／社内 RDB（PostgreSQL・SQL Server・MySQL 等）へ接続を差し替える可能性がある。同時に、**リリースビルドには固定テストパスワードを絶対に含めない**こと。
5. **ネイティブデスクトップ機能の基準:** CRUD・テーマ・i18n・サードパーティライセンス表示に加え、WebView に広範なファイルシステム権限を渡さずに安全なネイティブファイルダイアログ（JSON エクスポート／インポート）の実装例を備えること。

---

## 2. 決定事項

| レイヤー | 採用技術・方針 | 選定理由 |
| :--- | :--- | :--- |
| **モノレポ・Scaffold 配置パス** | **`apps/desktop-local/`**（`scaffold --target=desktop-local` / `init --target=desktop-local` 実行後も **`apps/desktop-local/` のまま維持**） | テンプレート内および生成後リポジトリの双方でリモートラッパー（`apps/desktop/`）との区別を明確に保ち、ディレクトリリネームや CI パス書き換えを不要にする。生成後リポジトリにはクラウド関連ファイル（`infra/`・`compose.yaml`・`apps/web/`・`apps/api/`・`apps/desktop/`）を含めない。既存のクラウド系ターゲット（`web`・`desktop`・`both`）選択時は `apps/desktop-local/` を除外する。 |
| **デスクトップランタイム** | **Tauri v2**（単一ネイティブバイナリ、`WebviewUrl::App("index.html")`） | 静的フロントエンド資産を Tauri のカスタムプロトコル経由で単一バイナリに埋め込む。Sidecar プロセスもローカル TCP ポートも不要で、配布サイズが小さく起動が高速。 |
| **フロントエンド** | **Svelte 5 + SvelteKit 3**（`@sveltejs/adapter-static`、`ssr = false`、`fallback: 'index.html'`）+ **Tailwind v4** + **shadcn-svelte**（`sidebar-07` / `login-03`）+ `mode-watcher` + **Paraglide**（EN/JA）+ **Biome** | `apps/web/` と同じルーティング（`src/routes/`）・UI・i18n・リンタ・Svelte ローカルスキルのメンタルモデルを維持したまま、Tauri 埋め込み用の純粋な静的資産を出力できる。 |
| **UI コンポーネント配置** | **`apps/desktop-local/` 内に独立して保持**（共有 `packages/ui` ワークスペースは作らない） | `scaffold --target=desktop-local` で単体リポジトリを切り出した際にワークスペース参照の複雑さを持ち込まず、自己完結した構成を保つため。 |
| **組み込みデータストア** | **`rusqlite`（`bundled` feature）**、DB ファイルは `app.path().app_data_dir()` 配下に配置 | SQLite を Rust バイナリへ静的に組み込むため OS の `libsqlite3` に依存しない。WAL モード・外部キー制約・シンプルな同期トランザクションで堅牢に動作する。 |
| **ストレージ抽象化** | **Rust の Repository trait**（`UserRepository` / `TodoRepository`）＋ 既定実装 `SqliteStore` | Tauri コマンド・認証ロジック・Svelte UI を SQLite から疎結合にし、派生アプリでローカル／社内 RDB（`sqlx` + PostgreSQL / SQL Server / MySQL 等）へ差し替える際の影響範囲を Repository 層のみに限定する。 |
| **ローカル認証とセッション** | **`users` テーブル ＋ Argon2id（`argon2` クレート）** ＋ **Rust インメモリ `tauri::State<AuthState>`** | OWASP 推奨の Argon2id でソルト付きパスワードハッシュを保存。セッションは WebView（`localStorage` 等）を信頼せず Rust 側メモリのみで保持し、クライアントから `user_id` を偽装できないようにする。 |
| **Debug / Release 認証ブートストラップ** | **Debug（`cfg!(debug_assertions)`）:** `users` が空なら開発用テストユーザーを自動シード<br>**Release（`cfg!(not(debug_assertions))`）:** 自動シード一切なし、`users` が空なら **初回セットアップ画面** を表示 | `bun run dev` 時は即ログインして検証できる開発体験を確保しつつ、`bun run build` された配布バイナリに固定認証情報が混入するリスクを構造的に排除する。 |
| **ネイティブファイルダイアログ（入出力）** | **`tauri-plugin-dialog`** を Rust 専用コマンド（`export_todos_json` / `import_todos_json`）内でのみ呼び出す | ファイル読み書き・サイズ上限チェック・JSON スキーマ検証・トランザクション保存をすべて Rust 側に閉じ、**WebView には `tauri-plugin-fs` 権限を一切付与しない**。 |
| **WebView 信頼境界と ID ガード** | 同梱アセットのみロード（外部 `http(s)` リンクは `tauri-plugin-opener` でレート制限付き OS ブラウザ起動）、厳格な SPA CSP、最小限の Capability、リリース時の `com.example.*` バンドル ID 拒否ガード | `apps/desktop/` と同等のセキュリティ規律をローカル完結構成向けに適用。リモート OAuth が存在しないため Deep Link OAuth ブリッジと `APP_URL` 検証は持たない。 |
| **ライセンス管理 & CI** | Rust クレート分は **`cargo-about`**（`resources/licenses.html`）、フロントエンド npm 分はビルド時生成＋アプリ内 `/licenses` 画面、専用 CI **`.github/workflows/desktop-local-ci.yml`** | 既存の `apps/web`・`apps/desktop` と同じ水準のライセンス表記と差分検知 CI を維持する。 |

---

## 3. 検討した代替案と不採用理由

### 3.1 Bun SSR サーバーの Sidecar 同梱（`bun build --compile` + Tauri `externalBin`）
- **概要:** `apps/web/`（`adapter-bun`）を `bun build --compile` で実行ファイル化し、Tauri の Sidecar として `127.0.0.1:<空きポート>` で起動、`bun:sqlite` アダプターを足す方式。
- **不採用理由:** 2 バイナリ構成となり配布サイズが `+50〜100MB` 増加するほか、子プロセスのライフサイクル／ゾンビプロセス管理、同一マシン上の他プロセスからローカル HTTP ポートを守る認証トークン設計、Bun ランタイム自体の再配布ライセンス管理が新たに発生する。

### 3.2 `apps/web/` の両用化（SSR と静的 SPA + Tauri IPC の切り替え）
- **概要:** 単一の `apps/web/` 内でクラウド時は `+*.server.ts` Form Actions、デスクトップ時は Tauri `invoke()` を使うよう抽象化する方式。
- **不採用理由:** 全ルート・レイアウトにデータ取得と認証モードの分岐が入り込み、`AGENTS.md` のシンプルな SvelteKit ルーティング方針と矛盾する。クラウド版・ローカル版双方の見通しが悪化する。

### 3.3 別テンプレートリポジトリへの分離
- **概要:** ローカル完結デスクトップ専用テンプレートを別リポジトリとして管理する方式。
- **不採用理由:** Rust / Bun のバージョン更新、Svelte / Tailwind アップグレード、Dependabot、ライセンス検査、セキュリティガードの同期が滞り放置されるリスクが高い。モノレポ内で管理する方が長期的な保守性が高い。

### 3.4 WebView から `tauri-plugin-sql` / `tauri-plugin-fs` を直接利用する方式
- **概要:** Svelte フロントエンドから直接 SQL やファイル操作プラグインを呼び出す方式。
- **不採用理由:** 万一の XSS 時に生 SQL 実行や広範なファイル操作が可能となり攻撃面が大きく広がる。また、`user_id` によるデータ分離や入力検証がクライアント側へ漏れ出し、将来の RDB 差し替えも困難になる。

### 3.5 既定ストアに `rusqlite`（`bundled`）ではなく `sqlx` を採用する案
- **概要:** `apps/api/` と同じく `sqlx` を組み込み SQLite に採用する案。
- **不採用理由:** ローカル単一 SQLite ファイル用途では `rusqlite`（`bundled`）の方がコンパイル時間・依存関係ともに軽量で、OS の `libsqlite3` にも依存しない。Repository trait で抽象化しているため、将来ネットワーク越し RDB へ移行したい派生アプリは `sqlx` 実装へ無理なく差し替えられる。

---

## 4. データモデル・Repository 抽象化・認証フロー

### 4.1 SQLite スキーマ（`SqliteStore`）

SQLite ファイルは Tauri の OS 標準アプリデータディレクトリ（`app.path().app_data_dir()/app.db`）に作成し、接続時に `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;` を適用します。スキーマ更新は `schema_migrations` テーブルで起動時に冪等適用します。

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_todos_user_created ON todos (user_id, created_at DESC);
```

### 4.2 Repository Trait 境界

永続化処理はすべて `src-tauri/src/repo/` の Rust trait 経由で行います。

- **`UserRepository`**: `count_users`, `find_by_email`, `find_by_id`, `create_user`
- **`TodoRepository`**: `list_by_user`, `create`, `toggle`, `update_title`, `delete`, `import_batch`

既定実装 `SqliteStore` は `Mutex<rusqlite::Connection>`（`bundled` SQLite）で両 trait を実装します。社内 RDB 等へ移行する派生プロジェクトは、`lib.rs` のストア組み立て部分のみを RDB 実装へ差し替えます。

### 4.3 認証状態遷移とリリース安全性

フロントエンドは起動時に `auth_status` を呼び出し、`shadcn-svelte` の `login-03` カード UI で状態に応じた画面を表示します。

1. **起動時ブートストラップ:**
   - **Debug ビルド（`cfg!(debug_assertions)`）:** `count_users() == 0` の場合、開発用テストアカウント（例: `demo@example.com`、Argon2id ハッシュ化済み。`/login` に debug 限定ヒントを表示、環境変数で上書き可能）を自動シードします。
   - **Release ビルド（`cfg!(not(debug_assertions))`）:** アカウントの自動シードや固定パスワードの埋め込みは**一切行いません**。`count_users() == 0` のときは `auth_status` が `{ state: "setup_required" }` を返し、**初回セットアップ画面**（メール・表示名・最小文字数要件を満たすパスワード）から `setup_initial_user` を実行します（`count_users() > 0` になった後の再実行は原子的に拒否）。
2. **ログイン・セッション管理:**
   - `login(email, password)` は Argon2id で検証（不一致時はアカウント列挙を防ぐ統一エラーメッセージを返却）し、`AuthenticatedUser { id, email, display_name, role }` を `tauri::State<AuthState>` に格納して公開プロフィールのみ返却します（`password_hash` は決して返さない）。
   - `logout()` で `AuthState` をクリアします。
   - すべての Todo 操作・エクスポート／インポートコマンドは `AuthState` から `AuthenticatedUser` を取得し、未認証なら `Unauthorized` を返却し、`TodoRepository` へ必ず Rust 側の `user.id` を渡します。

### 4.4 Tauri コマンド一覧と JSON エクスポート／インポート仕様

すべてのコマンドは `build.rs` / `generate_handler!` で明示登録します。

- **認証:** `auth_status`, `setup_initial_user`, `login`, `logout`
- **Todo:** `list_todos`, `create_todo`, `toggle_todo`, `update_todo_title`, `delete_todo`
- **ネイティブファイルダイアログ:** `export_todos_json`, `import_todos_json`
- **アプリ情報:** `get_app_info`（バージョン・ビルドモード・DB パス状態など。秘密情報は含めない）

JSON エクスポート／インポートはバージョン付きエンベロープを使用します。

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-12-02T00:00:00Z",
  "todos": [
    { "title": "Review ADR-0007", "completed": false }
  ]
}
```

`import_todos_json` は SQLite トランザクション書き込み前に Rust 側で厳格に検証します。
- ファイルサイズ上限 `1 MiB` を超過するファイルは読み込み前に拒否。
- 未対応の `schemaVersion` は拒否。
- 1 回あたり最大 `1,000` 件、各タイトルは前後空白トリム後に空文字不可・`200` 文字以内を検証。
- 取り込み時は現在ログイン中の `user_id` に紐づく新規 UUID を採番し、他ユーザーのデータ衝突・上書きを防止。

---

## 5. セキュリティ設計と信頼境界の比較

| 観点 | `apps/desktop/`（リモート WebView ラッパー） | `apps/desktop-local/`（ローカル完結アプリ） |
| :--- | :--- | :--- |
| **WebView の読み込み先** | 外部 `APP_URL`（`https://...`） | 同梱静的アセットのみ（`WebviewUrl::App("index.html")`） |
| **Tauri IPC 権限** | **全面禁止**（コマンド 0 件、`remote` 権限なし） | 同梱ローカルオリジン（`main` ウィンドウ）のみに**最小限スコープ付与** |
| **ナビゲーション制御** | `APP_URL` オリジンのみ許可、外部リンク・IdP OAuth は OS ブラウザへ委譲、Deep Link 受信 | 同梱アセットオリジンのみ許可、外部 `http(s)` リンクは `tauri-plugin-opener` でレート制限付き OS ブラウザ起動、Deep Link 不要 |
| **CSP** | `default-src 'none'; style-src 'self'; ...`（静的セットアップ画面専用） | 厳格な SPA 用 CSP（`default-src 'self'; script-src 'self'`、`'unsafe-eval'`・`*`・外部オリジン禁止、実装時に最小範囲へ絞り込み） |
| **ファイルシステムアクセス** | なし | WebView 権限なし。ファイル読み書きは Rust の `export_todos_json` / `import_todos_json` 内で `tauri-plugin-dialog` 経由のみ |
| **認証** | クラウド OAuth（Google / Cognito / Entra ID）＋ Better Auth | ローカル `users` テーブル（Argon2id）＋ Rust `AuthState`（Debug のみテストシード、Release は初回セットアップ） |
| **リリース ID ガード** | `com.example.*` ID とプレースホルダ Deep Link スキームを拒否 | `com.example.*` バンドル ID をコンパイル時（`build.rs`）および起動時（`lib.rs`）に拒否 |

**ローカルディスク上の脅威モデル補足:** 単一ワークステーション環境では、`app_data_dir()` 配下の SQLite ファイル保護は OS ユーザー権限およびフルディスク暗号化（FileVault / BitLocker 等）に依存します。より高い機密要件を持つ企業向け派生アプリでは、`rusqlite` の `bundled-sqlcipher` feature と OS キーチェーン鍵管理を組み合わせることで、Repository trait やフロントエンドを変えずに DB 暗号化を追加できます。

---

## 6. モノレポ・Scaffold・Init 統合方針

- **テンプレートリポジトリ構成:** `apps/desktop-local/` を `apps/web/`・`apps/api/`・`apps/desktop/` と並置し、専用 CI `.github/workflows/desktop-local-ci.yml` および Dependabot 設定（Bun / Cargo）を追加します。
- **`bun run scaffold --target=desktop-local` / `bun run init --target=desktop-local`:**
  - `--cloud`・`--variant` の指定を不要とします。
  - `infra/`・`compose.yaml`・`apps/web/`・`apps/api/`・`apps/desktop/` およびクラウド系 CI ワークフローを除外します。
  - 生成・初期化先でも **`apps/desktop-local/` のまま維持** し（ディレクトリリネームや CI パス書き換えを行わず `.github/workflows/desktop-local-ci.yml` をそのまま利用）、`--name <slug>` 指定時はパッケージ名／クレート名・`productName`・バンドル ID を更新します（リリースビルド時の `com.example.*` 拒否ガードは維持）。
- **既存のクラウド系ターゲット（`web`・`desktop`・`both`）:** `apps/desktop-local/` および `.github/workflows/desktop-local-ci.yml` を自動で除外します。
- **Lockstep バージョン同期:** `AGENTS.md` のリリースチェックリストに `apps/desktop-local/package.json`・`apps/desktop-local/src-tauri/Cargo.toml`・`apps/desktop-local/src-tauri/tauri.conf.json` を追加します。

---

## 7. 実装および昇格計画

1. **ADR レビュー（[Issue #226](https://github.com/theta-mynd/agent-ready-app-template/issues/226)）:** 本 ADR（`draft` / `proposed`）をレビュー・マージする。
2. **本体実装（[Issue #227](https://github.com/theta-mynd/agent-ready-app-template/issues/227)）:** `apps/desktop-local/` および `.github/workflows/desktop-local-ci.yml` を実装し、ログイン／初回セットアップ、SQLite Todo CRUD、ネイティブダイアログ JSON エクスポート／インポート、リリース ID ガード、Rust／フロントエンドのライセンス検証を完了させる。
3. **CLI・ドキュメント統合（[Issue #228](https://github.com/theta-mynd/agent-ready-app-template/issues/228)）:** `scripts/scaffold.ts`・`scripts/init.ts` へ `--target=desktop-local` を統合し、テスト・Dependabot・Lockstep バージョン管理・`README.md` / `docs/ja/README.md` を更新する。
4. **`stable` / `accepted` への昇格:** #227・#228 の実装および CI 通過後、デスクトップ実機で Debug ログイン・Release 初回セットアップ・Todo CRUD・JSON 入出力を人間が検証したうえで `status: stable` / `x-adr-status: accepted` へ昇格する。
