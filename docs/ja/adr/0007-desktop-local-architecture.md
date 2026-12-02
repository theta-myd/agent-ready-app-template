> 言語: [English](../../adr/0007-desktop-local-architecture.md) | **日本語**

# ADR-0007: ローカル完結デスクトップ構成アーキテクチャ設計（Tauri v2 + SvelteKit 静的 SPA + 同梱 SQLite）

- **構成図:** [desktop-local/desktop-local-architecture.drawio.svg](../../architecture/desktop-local/desktop-local-architecture.drawio.svg)（編集用原本: [desktop-local/desktop-local-architecture.drawio](../../architecture/desktop-local/desktop-local-architecture.drawio)）
- **関連 ADR:** [ADR-0001: Light（GCP）](./0001-light-architecture.md) | [ADR-0002: Standard（GCP）](./0002-standard-architecture.md) | [ADR-0003: Light（AWS）](./0003-aws-light-architecture.md) | [ADR-0004: Standard（AWS）](./0004-aws-standard-architecture.md) | [ADR-0005: Light（Azure）](./0005-azure-light-architecture.md) | [ADR-0006: Standard（Azure）](./0006-azure-standard-architecture.md)
- **実装トラッキング:** [Issue #226](https://github.com/theta-mynd/agent-ready-app-template/issues/226)（ADR） | [Issue #227](https://github.com/theta-mynd/agent-ready-app-template/issues/227)（`apps/desktop-local/` & CI） | [Issue #228](https://github.com/theta-mynd/agent-ready-app-template/issues/228)（`scaffold` / `init` & ドキュメント） | [Issue #231](https://github.com/theta-mynd/agent-ready-app-template/issues/231)（外部 REST API CRUD サンプル） | [Issue #233](https://github.com/theta-mynd/agent-ready-app-template/issues/233)（アーキテクチャ図）

---

## 1. 背景と制約条件

[ADR-0001](./0001-light-architecture.md)〜[ADR-0006](./0006-azure-standard-architecture.md) における `apps/desktop/` は、クラウドにデプロイされた `apps/web/`（`APP_URL=https://...`）を開く **リモート WebView ラッパー**として設計されており、OAuth 認証は OS ブラウザ＋Deep Link コールバックへ委譲し、読み込んだページからの Tauri IPC を一切許可していません。

一方で、企業向け業務アプリやオフライン・閉域（イントラネット）環境向けデスクトップアプリでは、クラウドに依存しない **単一バイナリのローカル完結デスクトップ構成** が求められる場面が多く存在します。

1. **クラウド非依存・真の単一バイナリ配布:** クラウド費用 `$0`、外部サーバー不要、Sidecar ランタイムプロセス不要、ローカル HTTP ポート管理不要で動作すること。
2. **`apps/web/` および `apps/desktop/` からの明確な分離:**
   - `apps/web/` は SvelteKit SSR（`load()` / フォーム `actions`、`hooks.server.ts`、Better Auth、クラウド DB）を前提としている。これを SSR / Tauri IPC の両対応にすると全ルートに分岐が入り込み、AI エージェントにとっての可読性と単純さが損なわれる。
   - リモートラッパー（`apps/desktop/`）とローカル完結アプリでは **WebView の信頼境界（Trust Boundary）が真逆**（外部 URL・IPC 禁止 vs 同梱 SPA・スコープ付き IPC 許可）であるため、同一 Tauri クレートに混在させるとセキュリティレビューが複雑化し、リモートページへの意図しない IPC 露出リスクが高まる。
3. **モノレポ内での一元管理:** 別テンプレートリポジトリに分離すると、ツールチェーン・Dependabot・セキュリティポリシー・UI 更新の追従が止まりやすい。本モノレポ内に `apps/desktop-local/` として配置し、`scripts/scaffold.ts` / `scripts/init.ts` で不要部分を刈り取りつつ `apps/desktop-local/` パスをそのまま維持することで、保守を一元化しパス書き換えの複雑さを避ける。
4. **企業向けローカルログインと将来の RDB 差し替え:** クラウド OAuth を使わない企業向けアプリでもユーザー認証は必要となることが多く、将来的には組み込み SQLite ではなくローカル／社内 RDB（PostgreSQL・SQL Server・MySQL 等）へ接続を差し替える可能性がある。同時に、**リリースビルドには固定の既定認証情報（ハードコード認証情報）を絶対に含めない**こと。
5. **ネイティブデスクトップ機能の基準とエージェント向け検証容易性:** CRUD・テーマ・i18n・サードパーティライセンス表示に加え、WebView に広範なファイルシステム権限を渡さずに安全なネイティブファイルダイアログ（JSON エクスポート／インポート）の実装例を備えること。さらに、ヘッドレスブラウザでの UI 検証や並列 worktree 開発でローカル DB・開発ポートが衝突しないこと。

---

## 2. 決定事項

| レイヤー | 採用技術・方針 | 選定理由 |
| :--- | :--- | :--- |
| **モノレポ・Scaffold 配置パス** | **`apps/desktop-local/`**（`scaffold --target=desktop-local` / `init --target=desktop-local` 実行後も **`apps/desktop-local/` のまま維持**） | テンプレート内および生成後リポジトリの双方でリモートラッパー（`apps/desktop/`）との区別を明確に保ち、ディレクトリリネームや CI パス書き換えを不要にする。生成後リポジトリにはクラウド関連ファイル（`infra/`・`compose.yaml`・`apps/web/`・`apps/api/`・`apps/desktop/`）を含めない。クラウド系ターゲット実行時は、`scaffold`（`web`・`desktop`・`both`）は `apps/desktop-local/` をコピー対象から除外し（既存を削除しない）、`init`（`--target=cloud` または省略時）は `apps/desktop-local/` を削除する。 |
| **デスクトップランタイム** | **Tauri v2**（単一ネイティブバイナリ、`WebviewUrl::App("index.html".into())`、リリース時は `tauri-plugin-single-instance` 強制） | 静的フロントエンド資産を Tauri のカスタムプロトコル経由で単一バイナリに埋め込む。Sidecar プロセスもローカル TCP ポートも不要で、配布サイズが小さく起動が高速。リリースビルド（および `DESKTOP_LOCAL_DATA_DIR` 未指定の Debug ビルド）では単一インスタンスを強制して同一 DB に対するセッション／失敗回数カウンタの分散を防ぎ、`DESKTOP_LOCAL_DATA_DIR` 指定時の Debug ビルドのみ単一インスタンスをスキップして並列 worktree 同時起動を可能にする。 |
| **フロントエンド** | **Svelte 5 + SvelteKit 3**（`@sveltejs/adapter-static`、`ssr = false`、`fallback: 'index.html'`）+ **Tailwind v4** + **shadcn-svelte**（`sidebar-07` / `login-03`）+ `mode-watcher` + **Paraglide**（EN/JA）+ **Biome** | `apps/web/` と同じルーティング（`src/routes/`）・UI・i18n・リンタ・Svelte ローカルスキルのメンタルモデルを維持したまま、Tauri 埋め込み用の純粋な静的資産を出力できる。 |
| **UI コンポーネント配置** | **`apps/desktop-local/` 内に独立して保持**（共有 `packages/ui` ワークスペースは作らない） | `scaffold --target=desktop-local` で単体リポジトリを切り出した際にワークスペース参照の複雑さを持ち込まず、自己完結した構成を保つため。 |
| **IPC クライアント境界とモックモード** | **単一 IPC モジュール（`src/lib/ipc/client.ts` + `types.ts`）** ＋ dev/test 用インメモリモックフォールバック ＋ 共通 JSON 契約フィクスチャ | `@tauri-apps/api/core`（`invoke`）の呼び出しを 1 モジュールに閉じ込めることで、ネイティブシェルを起動せずに通常ブラウザや Vitest で UI を検証可能にする。あわせて JSON ラウンドトリップテストで Rust / TypeScript 間の DTO 乖離を CI で即検知する。 |
| **組み込みデータストアと配置先** | **`rusqlite`（`bundled` feature）**、DB ファイルは **`app.path().app_local_data_dir()/app.db`**（Debug 限定で `DESKTOP_LOCAL_DATA_DIR` 上書き可） | SQLite を Rust バイナリへ静的に組み込み OS の `libsqlite3` に依存しない。Windows のローミングプロファイル／ネットワークリダイレクト先（`app_data_dir()`）では WAL モードが非推奨かつ破損・ロック障害のリスクがあるため、`app_local_data_dir()`（Windows では `%LOCALAPPDATA%`）を使用する。 |
| **ストレージ抽象化とマイグレーション** | **Rust の Repository trait**（`UserRepository` / `TodoRepository`）＋ 既定実装 `SqliteStore` ＋ `src-tauri/migrations/YYYYMMDDNNNN_*.sql` | コマンド・認証・UI を SQLite から疎結合にし、企業向け派生アプリでローカル／社内 RDB へ差し替え可能にする。マイグレーション命名は `apps/api/migrations/` と揃えて並列ブランチ衝突を防ぎ、未記録マイグレーションを昇順適用し、`schema_migrations` にバイナリ未知のバージョンが存在すれば起動を拒否する。 |
| **ローカル認証とセッション** | **`users` テーブル ＋ Argon2id（`argon2` クレート・OWASP 既定パラメータ・PHC 形式）** ＋ **Rust インメモリ `tauri::State<AuthState>`** ＋ プロセス内失敗回数制限 | OWASP 推奨の Argon2id でソルト付きパスワードハッシュを保存。セッションは WebView ストレージを信頼せず Rust メモリ（`tauri::State`）のみで保持し、`user_id` 偽装を防止する。スターター範囲はローカル単一アカウント（`setup_initial_user`・`login`・`logout`・`change_password`）。 |
| **Debug / Release 認証ブートストラップ** | 開発用テストユーザーのシードは **条件コンパイル（`#[cfg(debug_assertions)]`）** で隔離。**Release ビルド**ではシードコード自体をコンパイルから除外し、`users` が空なら **初回セットアップ画面** を表示 | 最適化によるデッドコード削除に頼らず、リリースバイナリに既定認証情報リテラルが一切含まれないことをビルドレベル（＋CI 検査）で保証する。`tauri build --debug` のバンドルは配布不可とする。 |
| **コマンドのスレッド実行方針** | 認証（Argon2id）とネイティブファイルダイアログ（`export_todos_json` / `import_todos_json`）は **`async` Tauri コマンド**とし、`Mutex<Connection>` ガードを `.await` 跨ぎで保持しない | Argon2id ハッシュ計算中の UI フリーズや、`tauri-plugin-dialog` ブロッキング API をメインスレッドで呼ぶことによるデッドロックを防止する。 |
| **ネイティブファイルダイアログ（入出力）** | **`tauri-plugin-dialog`** を非同期 Rust コマンド（`export_todos_json` / `import_todos_json`）内でのみ呼び出し、読み込みストリーム自体を `1 MiB` 上限で制限 | ファイル読み書き・ストリーム読み込み上限（`File::take`）・JSON スキーマ検証・トランザクション保存をすべて Rust 側に閉じ、**WebView には `tauri-plugin-fs` 権限を一切付与しない**。 |
| **外部 REST API サンプル（`/pets`）** | 差し替え可能な **`PetApiClient`** trait（`src-tauri/src/petstore.rs`）＋ **非同期 Rust `reqwest`（`rustls-tls-native-roots`）** を `src/lib/ipc/client.ts` 経由で呼び出し | 企業向け派生アプリで外部／社内 REST API を呼ぶ際の具体例を提供する（既定は `apps/desktop-local/compose.yaml` のローカル Swagger Petstore v3 コンテナで、設定しない限り第三者のホストへ接続しない。`DESKTOP_LOCAL_PETSTORE_API_URL` で公開サンドボックスなどへ上書き可能、リリース時は `https://` またはループバック `http://` のみ許可・リダイレクト禁止・タイムアウト `10s`・応答上限 `1 MiB`）。WebView の CSP `connect-src` へ外部オリジンを一切追加せず、すべての自動テストを完全オフラインで実行する。 |
| **WebView 信頼境界と ID ガード** | 同梱アセットのみロード（外部 `http(s)` リンクは `tauri-plugin-opener` でレート制限付き OS ブラウザ起動）、厳格な SPA CSP（ビルド済みバンドルで `mode-watcher` 込み検証）、最小限の Capability、リリース時の `com.example.*` バンドル ID 拒否ガード | `apps/desktop/` と同等のセキュリティ規律をローカル完結構成向けに適用。リモート OAuth が存在しないため Deep Link OAuth ブリッジと `APP_URL` 検証は持たない。 |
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

### 3.6 `scaffold` 実行時に `apps/desktop-local/` を `apps/desktop/` へ正規化（リネーム）する案
- **概要:** `scaffold --target=desktop-local` / `init --target=desktop-local` 実行時に `apps/desktop-local/` を `apps/desktop/` へリネームする方式。
- **不採用理由:** `scaffold` は既存ファイルを既定でスキップする動作のため、リモートラッパー（`--target=desktop`）とローカル完結版（`--target=desktop-local`）が同じ `apps/desktop/` パスを使うと、既存ツリーへの追加実行時に 2 つの非互換な Tauri クレートが混ざるリスクがある。`apps/desktop-local/` をそのまま維持すればパス衝突や CI／マニフェスト書き換えを無くせ、ディレクトリ名だけで構成が明確になる。

---

## 4. データモデル・Repository 抽象化・スレッド設計・認証フロー

### 4.1 SQLite 配置先・マイグレーション・スキーマ（`SqliteStore`）

- **データベース配置先:** **`app.path().app_local_data_dir()/app.db`**（Windows: `%LOCALAPPDATA%\<identifier>\app.db`、macOS: `~/Library/Application Support/<identifier>/app.db`、Linux: `$XDG_DATA_HOME/<identifier>/app.db`）。Windows 企業環境でローミングプロファイルやフォルダーリダイレクトが有効な場合でも、ネットワークストレージ上に WAL モード SQLite が配置されないよう `app_local_data_dir()` を採用します。
- **並列 worktree・テスト分離:** `#[cfg(debug_assertions)]` のみで環境変数 `DESKTOP_LOCAL_DATA_DIR=<dir>` による DB ディレクトリ上書きを許可します（ユニットテストでは `:memory:` またはテストごとの一時ディレクトリを使用）。Debug ビルドで `DESKTOP_LOCAL_DATA_DIR` が指定されている場合は `tauri-plugin-single-instance` の登録をスキップし、2 つ目の worktree インスタンスが 1 つ目へフォーカス委譲して終了することなく並列起動できるようにします。リリースビルドでは `DESKTOP_LOCAL_DATA_DIR` 上書きをコンパイルから除外し、常に `tauri-plugin-single-instance` を有効化して同一 DB に対する複数インスタンスのセッション／失敗回数カウンタの分散を防ぎます。
- **接続時 PRAGMA:** `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;` を適用します。
- **マイグレーション配置・採番・未知バージョン拒否:**
  - マイグレーション SQL は **`apps/desktop-local/src-tauri/migrations/`** に配置し、`apps/api/migrations/` と同じ **`YYYYMMDDNNNN_<slug>.sql`** 命名規則（例: `202612020001_create_initial_tables.sql`）を採用して `include_str!` でコンパイル時に順序付き登録します。
  - 適用済みバージョンは `schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)` に数値の `YYYYMMDDNNNN` として記録し、並列ブランチ間での連番衝突を防ぎます。
  - **差集合ベース適用（`> MAX(version)` ではない）:** 未適用マイグレーションは「バイナリの既知レジストリから `schema_migrations` 記録済みバージョンを除いた集合」として算出し、`YYYYMMDDNNNN` 昇順でトランザクション適用します。これにより、新しいリリース後に別ブランチから古いタイムスタンプのマイグレーションがマージされた場合でも、暗黙にスキップせず確実に適用します。
  - **未知の記録済みバージョン拒否:** 起動時のマイグレーション適用前に、`schema_migrations` に記録された全バージョンがバイナリの既知レジストリに含まれること（`recorded ⊆ known`）を検証します。未知バージョン（将来の新リリースによるスキーマを含む）が 1 件でも存在する場合は、非互換スキーマとして**起動をフェイルクローズで拒否**し、対処可能なエラーを表示します。

初期マイグレーション（`202612020001_create_initial_tables.sql`）:

```sql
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

- **`UserRepository`**: `count_users`, `find_by_email`, `find_by_id`, `create_user`, `update_password_hash`
- **`TodoRepository`**: `list_by_user`, `create`, `toggle`, `update_title`, `delete`, `import_batch`

既定実装 `SqliteStore` は `Mutex<rusqlite::Connection>`（`bundled` SQLite）で両 trait を実装します。社内 RDB 等へ移行する派生プロジェクトは、`lib.rs` のストア組み立て部分のみを RDB 実装へ差し替えます。

### 4.3 認証スコープ・パラメータ・状態遷移・リリース安全性

- **スターターの認証スコープ:** ローカル単一アカウント認証（初回のみの `setup_initial_user`・`login`・`logout`・認証済みユーザーによる `change_password`）。複数ユーザー管理 UI や管理者画面は派生プロジェクトに委ねつつ、拡張しやすいよう `role` カラム・`user_id` 外部キー・`UserRepository::create_user` を最初から備えます。
- **パスワード紛失時の復旧方針:** クラウドメールや IdP によるリセット経路がなく、JSON エクスポートにもログインが必要であるため、ローカルパスワードを紛失した場合は既存のローカル SQLite データを失わずに復旧することはできません（ログイン中に事前エクスポートしていたバックアップを除く）。リセットするには `app_local_data_dir()` 配下のローカル DB ファイル（`app.db`・`app.db-wal`・`app.db-shm`）を削除して初回セットアップをやり直します。社内 RDB や IdP へ差し替える企業向け派生アプリでは管理者側のパスワードリセットフローに委譲します。
- **Argon2id パラメータ:** `argon2` クレートの `Algorithm::Argon2id`・`Version::V0x13`・`Params::DEFAULT`（メモリ `19 MiB`・反復 `2` 回・並列度 `1`、OWASP 推奨下限に合致）を使用し、ハッシュごとに 16 バイトの CSPRNG ソルトを生成して標準 PHC 文字列（`$argon2id$v=19$...`）で保存します。
- **ログイン失敗のレート制限:** `AuthState` にプロセス内メモリで失敗回数トラッカーを持ち（例: 連続 5 回失敗でクールダウン）、エラーメッセージはメール未登録／パスワード不一致で統一します。
- **コンパイル時の Debug / Release 分離:**
  - **Debug ビルド（`#[cfg(debug_assertions)]`）:** シードモジュールおよび開発用既定認証情報定数を `#[cfg(debug_assertions)]` で条件コンパイルします。`count_users() == 0` の場合、開発用テストアカウント（開発専用環境変数 `DESKTOP_LOCAL_DEV_EMAIL` / `DESKTOP_LOCAL_DEV_PASSWORD` で上書き可能、`/login` に debug 限定ヒント表示）を自動シードします。
  - **Release ビルド（`#[cfg(not(debug_assertions))]`）:** シードモジュール自体を**コンパイルから完全に除外**し、リリースバイナリに既定認証情報リテラルが含まれないことを保証します（#227 の CI バイナリ検査で検証）。`count_users() == 0` のときは `auth_status` が `{ state: "setup_required" }` を返し、`/login` に**初回セットアップ画面**（メール・表示名・最小文字数要件を満たすパスワード）を表示して `setup_initial_user` を実行します（`count_users() > 0` 後の再実行は原子的に拒否）。
  - **Debug バンドルの配布禁止:** `tauri build --debug` は `debug_assertions = true` でビルドされるため、リリース配布物として配布してはなりません（既存の `apps/desktop/` 方針と同一）。
- **セッション管理:**
  - `login(email, password)` は Argon2id で検証し、`AuthenticatedUser { id, email, display_name, role }` を `tauri::State<AuthState>` に格納して公開プロフィールのみ返却します（`password_hash` は決して返さない）。
  - `change_password(current_password, new_password)` はログイン済みセッションを要求し、現在のパスワードを再検証したうえでハッシュを更新します。
  - `logout()` で `AuthState` をクリアします。
  - すべての Todo 操作・エクスポート／インポートコマンドは `AuthState` から `AuthenticatedUser` を取得し、未認証なら `Unauthorized` を返却し、`TodoRepository` へ必ず Rust 側の `user.id` を渡します。

### 4.4 Tauri コマンド一覧・スレッド方針・JSON エクスポート／インポート仕様

すべてのコマンドは `build.rs` / `generate_handler!` で明示登録します。

- **認証:** `auth_status`, `setup_initial_user`（`async`）, `login`（`async`）, `change_password`（`async`）, `logout`
- **Todo:** `list_todos`, `create_todo`, `toggle_todo`, `update_todo_title`, `delete_todo`
- **ネイティブファイルダイアログ:** `export_todos_json`（`async`）, `import_todos_json`（`async`）
- **外部 REST API サンプル:** `list_pets`（`async`）, `create_pet`（`async`）, `update_pet`（`async`）, `delete_pet`（`async`） — `AuthState` による認証を必須とし、`PetApiClient`（`reqwest`）経由で実行、自動テストはオフラインのスタブ／モックで検証
- **アプリ情報:** `get_app_info`（バージョン・ビルドモード・DB ディレクトリ状態など。秘密情報は含めない）

**スレッド・ロック方針:**
- Tauri の同期コマンドはメインスレッドで実行され、`tauri-plugin-dialog` のブロッキング API はメインスレッドでの呼び出しが禁止されています。
- そのため、Argon2id を伴う認証コマンド（`setup_initial_user`・`login`・`change_password`）およびファイルダイアログコマンド（`export_todos_json`・`import_todos_json`）は必ず **`async` コマンド**とし、Argon2id 計算やファイル I/O は `tauri::async_runtime::spawn_blocking` に逃がし、`tauri-plugin-dialog` は非同期コールバック（`oneshot` チャネル橋渡し）で呼び出します。
- `Mutex<rusqlite::Connection>` のロックガードは最小限の DB 操作のみに留め、**`.await`・Argon2id 計算・ダイアログ待機を跨いで絶対に保持しません**。

**JSON エクスポート／インポート仕様:**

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
- **ストリーム読み込み上限（`1 MiB`）:** `fs::metadata().len()` だけに依存せず、`std::io::Read::take(1_048_576 + 1)` で読み込みバイト数自体を上限付きに制限し、`1 MiB` を超えるファイルは即座に拒否します。
- 未対応の `schemaVersion` は拒否。
- 1 回あたり最大 `1,000` 件、各タイトルは前後空白トリム後に空文字不可・`200` 文字以内を検証。
- **追記（Append-only）仕様:** 取り込み時は現在ログイン中の `user_id` に紐づく新規 UUID を採番するため、同じ JSON ファイルを再インポートすると重複排除や上書きは行わず新規レコードとして追記されます。

---

## 5. セキュリティ設計・フロントエンド検証性・信頼境界の比較

### 5.1 信頼境界の比較

| 観点 | `apps/desktop/`（リモート WebView ラッパー） | `apps/desktop-local/`（ローカル完結アプリ） |
| :--- | :--- | :--- |
| **WebView の読み込み先** | 外部 `APP_URL`（`https://...`） | 同梱静的アセットのみ（`WebviewUrl::App("index.html".into())`） |
| **Tauri IPC 権限** | **全面禁止**（コマンド 0 件、`remote` 権限なし） | 同梱ローカルオリジン（`main` ウィンドウ）のみに**最小限スコープ付与**（明示コマンド ＋ `core:window` / `core:event` 最小権限） |
| **ナビゲーション制御** | `APP_URL` オリジンのみ許可、外部リンク・IdP OAuth は OS ブラウザへ委譲、Deep Link 受信 | 同梱アセットオリジンのみ許可、外部 `http(s)` リンクは `tauri-plugin-opener` でレート制限付き OS ブラウザ起動、Deep Link 不要 |
| **CSP** | `default-src 'none'; style-src 'self'; ...`（静的セットアップ画面専用） | 厳格な SPA 用 CSP（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'` はランタイム／UI 要件時のみ、`'unsafe-eval'`・`*`・外部オリジン禁止） |
| **ファイルシステムアクセス** | なし | WebView 権限なし。ファイル読み書きは非同期 Rust コマンド `export_todos_json` / `import_todos_json` 内で `tauri-plugin-dialog` 経由のみ |
| **認証** | クラウド OAuth（Google / Cognito / Entra ID）＋ Better Auth | ローカル `users` テーブル（Argon2id）＋ Rust `AuthState` ＋ 失敗レート制限（条件コンパイルによる Debug 限定シード、Release は初回セットアップ） |
| **単一インスタンス** | `tauri-plugin-single-instance` で強制 | リリース時（および `DESKTOP_LOCAL_DATA_DIR` 未指定の Debug 時）は `tauri-plugin-single-instance` で強制。並列 worktree 用に `DESKTOP_LOCAL_DATA_DIR` を指定した Debug 時のみスキップ |
| **リリース ID ガード** | `com.example.*` ID とプレースホルダ Deep Link スキームを拒否 | `com.example.*` バンドル ID をコンパイル時（`build.rs`）および起動時（`lib.rs`）に拒否 |

### 5.2 CSP とインラインスクリプトの検証ゲート（`mode-watcher` & SvelteKit）

SvelteKit の `@sveltejs/adapter-static` が生成する `index.html` のインラインブートストラップスクリプトは Tauri がビルド時に CSP ハッシュを自動付与する一方、`mode-watcher` の `<ModeWatcher />` が実行時に `<head>` へ動的挿入する `<script>` はビルド時ハッシュの対象外になります。この問題は `vite dev` では顕在化せずビルド済みバンドルでのみ発生するため、**Issue #227 の明示的な検証ゲート**とします。

- 実行時の動的インラインスクリプト挿入に依存しないテーマ初期化（バンドル済みスクリプト等）を採用し、`script-src 'self'` に `'unsafe-inline'` を足さずに動作させること。
- #227 の完了前に、ビルド済みデスクトップバンドル上でダーク／ライト／システムテーマの永続化、テーマフラッシュ無し、CSP エラーゼロを確認すること。

### 5.3 ローカルディスク上の機密性・完全性の脅威モデル

単一ワークステーション環境において、ローカル認証は**アプリケーションレベルのユーザー分離**を提供するものであり、`app_local_data_dir()/app.db` への読み書き権限を持つローカル OS アカウントに対する暗号学的境界ではありません（当該 OS ユーザーはアプリ外から SQLite ファイルを閲覧・改ざん可能です）。したがって保存時の機密性・完全性は OS ユーザー分離およびフルディスク暗号化（FileVault / BitLocker）に依存します。より強いローカル改ざん耐性や DB 単位の暗号化が必要な企業向け派生アプリでは、`rusqlite` の `bundled-sqlcipher` と OS キーチェーン鍵管理を組み合わせるか、Repository trait の裏側をサーバー側認証・認可を持つ社内 RDB へ差し替えます。

### 5.4 エージェント向け UI 検証性・開発ポート分離・CI レイヤー

UI 確認のたびに Rust / Tauri ビルドを要求せず、`apps/web/` と同等の高速なフィードバックループを維持するため、以下を標準とします。

- **単一 IPC クライアント境界（`apps/desktop-local/src/lib/ipc/client.ts` + `types.ts`）:** `@tauri-apps/api/core`（`invoke`）の import をこの 1 モジュールに限定し、Biome の `noRestrictedImports` ルール（`src/lib/ipc/client.ts` のみ例外許可）で機械的に強制します。すべてのルート・コンポーネントは `client.ts` の型付きヘルパー経由で呼び出します。
- **ブラウザ／モックトランスポート（`DEV`・テスト限定）:** Tauri 外（`window.__TAURI_INTERNALS__` が無い環境、`bun run dev:web`・Vitest・Playwright）では `import.meta.env.DEV || import.meta.env.MODE === 'test'` 配下でのみインメモリモックトランスポートへフォールバックします（本番ビルドからはツリーシェイクで除外）。これによりエージェントやヘッドレス CI が通常ブラウザ／Vitest でログイン・初回セットアップ・Todo CRUD・テーマ・i18n を検証できます。
- **Rust / TypeScript 型契約の同期:** `src/lib/ipc/types.ts` の手書き DTO と Rust の `serde` 構造体（`#[serde(rename_all = "camelCase")]`）を、共通 JSON 契約フィクスチャのラウンドトリップテスト（`cargo test`・`vitest` 両方で実行）によって同期保証します（追加コード生成ツールチェーン不要でドリフトを CI で即検知）。
- **並列 worktree 向け開発ポート分離:** `apps/desktop-local` の既定 Vite 開発ポートは **`5174`**（`apps/web` の `5173` と分離）とし、`DESKTOP_LOCAL_DEV_PORT`（`apps/desktop-local/.env.example` に記載）で上書き可能にします。Vite は `strictPort: true` で起動してポート競合時の暗黙シフトを防ぎ、`bun run dev` ランチャーは解決済みポートを **Vite と Tauri（`tauri dev --config '{"build":{"devUrl":"http://localhost:<port>"}}'`）の双方へ渡します**。Debug 限定の `DESKTOP_LOCAL_DATA_DIR` と組み合わせることで、`apps/web` や複数の `apps/desktop-local` worktree を衝突なく並列起動できます。
- **CI レイヤー（`.github/workflows/desktop-local-ci.yml`）:**
  1. **フロントエンド:** `bun run lint`（Biome、`noRestrictedImports` による IPC 境界検証含む）、`bun run check`（`svelte-check`）、`bun run test:unit`（モック IPC 境界 ＋ DTO 契約フィクスチャに対する Vitest）、`bun run build`（`adapter-static` による `vite build`）、`bun run test:e2e`（モック IPC トランスポートに対してログイン／初回セットアップ・Todo CRUD・テーマ・i18n を検証する軽量ヘッドレス Playwright スモークテスト）、フロントエンド npm ライセンス差分検査。
  2. **Rust:** `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test --all-targets`（インメモリ SQLite リポジトリ、差集合マイグレーションおよび未知バージョン拒否、Argon2id 認証・レート制限・ブートストラップ、上限付き JSON 入出力、DTO フィクスチャ、ナビゲーション／CSP／Capability／ID ガード）、`cargo-about` ライセンス差分検査、およびリリースバイナリに開発シード識別子が含まれないことの検査。

---

## 6. モノレポ・Scaffold・Init 統合方針

OKF v0.3 ガバナンスおよび本リポジトリの既存 `scaffold` / `init` 契約に従い、以下の統合方針をとります。

- **テンプレートリポジトリ構成:** `apps/desktop-local/` を `apps/web/`・`apps/api/`・`apps/desktop/` と並置し、専用 CI `.github/workflows/desktop-local-ci.yml` および Dependabot 設定（Bun / Cargo）を追加します。
- **`scripts/init.ts` への `--target` フラグ新設:**
  - 現行の `scripts/init.ts` は `--variant`・`--cloud`・`--name`・`--keep-api`・`--dry-run`・`--yes` を受け取り、`--target` フラグを持っていません。Issue #228 で **`--target <cloud|desktop-local>`** を新設します（省略時は `cloud` 扱い。それ以外の値は CLI エラーで即拒否）。
  - `--target=cloud`（または省略時）: 既存のクラウド初期化フロー（`--variant` / `--cloud` 必須）を実行し、クローン元テンプレートから `apps/desktop-local/` と `.github/workflows/desktop-local-ci.yml` を**削除**します。
  - `--target=desktop-local`: クラウド専用ディレクトリ・ワークフロー（`infra/`・`compose.yaml`・`apps/web/`・`apps/api/`・`apps/desktop/`・クラウド CI ワークフロー）を**削除**し、`apps/desktop-local/` と `.github/workflows/desktop-local-ci.yml` を残します。
- **`--target=desktop-local` 時のフラグ組み合わせルール（`scaffold` / `init` 共通）:**
  - `--cloud`・`--variant`・`--keep-api` を `--target=desktop-local` と同時に指定した場合は、暗黙に無視せず**明示的な CLI エラーで拒否（フェイルファスト）**します。
  - `scaffold` では `--with-ci`（`.gitleaks.toml`・`.github/workflows/secret-scan.yml`・`.github/workflows/desktop-local-ci.yml` を配置し、`apps/desktop-local` の Bun / Cargo エントリを `.github/dependabot.yml` に新規作成または既存ファイルへ追記マージ）、`--with-docs`（`AGENTS.md`・`GEMINI.md`・`CLAUDE.md`・`docs/` を配置）、`--name <slug>`・`--dir`・`--force`・`--dry-run`・`--yes` をすべてサポートします。
- **`scaffold --target=desktop-local` が書き込むファイル一覧と衝突しない `--name` 導出:**
  - 必須出力: `apps/desktop-local/**`（`apps/desktop-local/` パスのまま維持）、`.bun-version`、`.agents/skills/arat-feedback/SKILL.md`（＋`.claude/skills/arat-feedback` シンボリックリンク）、ルート `AGENTS.md` 内の管理セクション（既存の `AGENTS.md` 内容は保持）。
  - 出力しないファイル: ルート `package.json`・ルート `.gitignore`・`compose.yaml`・`infra/`・`proto/`・`apps/web/`・`apps/api/`・`apps/desktop/`。
  - 任意出力: `--with-ci` 指定時の CI ファイル群、`--with-docs` 指定時のドキュメント群。
  - **衝突しない `--name <slug>` の識別子導出:** 同一ツリーで `apps/desktop/`（リモートラッパー）と `apps/desktop-local/` を同じ `--name <slug>` で共存させた際にバンドル ID・データディレクトリ・単一インスタンスロック・インストーラー表示名が衝突しないよう、`apps/desktop-local/` では `-local` 付きの個別名称を導出します（バンドル ID: `com.example.<slug>-local`、パッケージ／クレート名: `<slug>-desktop-local` / `<slug_underscored>_desktop_local_lib`、`productName`: `<Display Name> Local`。リリースビルド時の `com.example.*` 拒否ガードは維持）。
- **追加共存・Dependabot マージ・冪等性の保証:**
  - 既存の `scaffold` 保証を引き継ぎ、同一条件での 2 回目実行では何も変更せず（`--force` 無しで既存ファイルをスキップ）、`--dry-run` は書き込みを行わずに予定ファイル・Dependabot マージ・競合を一覧報告します。
  - `apps/desktop-local/` と `.github/workflows/desktop-local-ci.yml` は `apps/web/`・`apps/desktop/`・`apps/api/` とパスが衝突しないため、既に `web` / `desktop` / `both` を含むツリーへ `scaffold --target=desktop-local` を追加実行する（または逆順に実行する）**追加共存をサポート**します。
  - 既存の `.github/dependabot.yml` があるツリーで `--with-ci` を実行した場合、`scaffold` は既存の可逆マージ処理（`planDependabotMerge`）を再利用して不足しているエコシステム／ディレクトリエントリ（`bun` `/apps/desktop-local`・`cargo` `/apps/desktop-local/src-tauri`）を自動追記し、安全にパースできない場合のみスキップして不足分を案内します。その他の競合するルート CI ファイル（`.gitleaks.toml`・`.github/workflows/secret-scan.yml` など）は `--force` 無しでスキップされます。
- **クラウド系ターゲットの挙動（`scaffold` vs `init`）:** クラウド系ターゲット（`web`・`desktop`・`both`）では、`scaffold` は `apps/desktop-local/` と `.github/workflows/desktop-local-ci.yml` を**コピー対象から除外（既存ツリーにあっても削除しない）**するのに対し、`init`（`--target=cloud` または省略時）はクローン元テンプレートから**削除**します。
- **Lockstep バージョン同期:** `AGENTS.md` のリリースチェックリストに `apps/desktop-local/package.json`・`apps/desktop-local/src-tauri/Cargo.toml`・`apps/desktop-local/src-tauri/tauri.conf.json` を追加します。

---

## 7. 実装および昇格計画

1. **ADR レビュー（[Issue #226](https://github.com/theta-mynd/agent-ready-app-template/issues/226)）:** 本 ADR（`draft` / `proposed`）をレビュー・マージする。
2. **本体実装（[Issue #227](https://github.com/theta-mynd/agent-ready-app-template/issues/227)）:** `apps/desktop-local/` および `.github/workflows/desktop-local-ci.yml` を実装し、以下を検証する。
   - 非同期認証（`setup_initial_user`・`login`・`change_password`・`logout`、Argon2id ＋ 失敗レート制限）と `#[cfg(debug_assertions)]` による条件コンパイル隔離（＋リリースバイナリのシード不在 CI 検査）。
   - `app_local_data_dir()` SQLite ストア、`migrations/YYYYMMDDNNNN_*.sql`（差集合適用 ＋ 未知記録済みバージョン起動拒否）、単一インスタンス強制（Debug で `DESKTOP_LOCAL_DATA_DIR` 指定時のみスキップ）、および Vite（`strictPort: true`）と Tauri `devUrl` 双方へ伝播する `DESKTOP_LOCAL_DEV_PORT`。
   - 単一 IPC クライアント境界（`src/lib/ipc/client.ts`、Biome `noRestrictedImports` で強制）＋ モックモード ＋ Rust / TS DTO 契約フィクスチャテスト ＋ ヘッドレス Playwright スモークテスト。
   - 非同期ネイティブファイルダイアログ JSON 入出力（`1 MiB` ストリーム読み込み上限・追記仕様検証）と `tauri-plugin-fs` 非露出。
   - ビルド済みバンドルでの CSP ＋ `mode-watcher` 検証（CSP エラーゼロ・テーマフラッシュ無し）、リリース ID ガード、Rust／フロントエンドのライセンス差分検査。
3. **CLI・ドキュメント統合（[Issue #228](https://github.com/theta-mynd/agent-ready-app-template/issues/228)）:** `scripts/scaffold.ts` へ `--target=desktop-local`、`scripts/init.ts` へ `--target <cloud|desktop-local>` を統合し（フェイルファストなフラグ検証・衝突しない `-local` 付き `--name` 導出・`planDependabotMerge` 統合・冪等性・`--dry-run`・追加共存テストを含む）、Dependabot・Lockstep バージョン管理・`README.md` / `docs/ja/README.md` を更新する。
4. **`stable` / `accepted` への昇格:** #227・#228 の実装および CI 通過後、デスクトップ実機で Debug ログイン・Release 初回セットアップ・パスワード変更・Todo CRUD・JSON 入出力・ビルド済みバンドルのダークモード動作を人間が検証したうえで `status: stable` / `x-adr-status: accepted` へ昇格する。
