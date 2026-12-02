---
type: ADR
title: "ADR-0007: Standalone Local Desktop Architecture (Tauri v2 + SvelteKit Static SPA + Bundled SQLite)"
description: "Defines a cloud-free, single-binary standalone local desktop architecture under apps/desktop-local/ (preserved as apps/desktop-local/ on scaffold and init) using Tauri v2, Svelte 5 + SvelteKit 3 (@sveltejs/adapter-static), independent shadcn-svelte UI components, a single mockable IPC client boundary, bundled rusqlite in app_local_data_dir() behind swappable Repository traits, Argon2id local user authentication with compile-time debug-only test seeding and release First-Time Setup, and async Rust-encapsulated native file dialog JSON export/import."
tags:
  - architecture
  - desktop
  - desktop-local
  - tauri
  - sveltekit
  - adapter-static
  - rust
  - sqlite
  - rusqlite
  - argon2
  - offline
status: draft
x-adr-id: "ADR-0007"
x-adr-status: "proposed"
x-adr-deciders:
  - "human:theta"
generated:
  by: "antigravity/gemini-4"
  at: "2026-12-02T13:05:00+09:00"
stale_after: "2027-06-02T00:00:00Z"
sources:
  - id: tauri-v2-security
    resource: https://v2.tauri.app/security/
    title: "Tauri v2 Security Overview (Capabilities, CSP, and Trust Boundaries)"
    author: "team:tauri"
  - id: tauri-v2-state
    resource: https://v2.tauri.app/develop/state-management/
    title: "Tauri v2 State Management"
    author: "team:tauri"
  - id: tauri-v2-calling-rust
    resource: https://v2.tauri.app/develop/calling-rust/
    title: "Tauri v2 Calling Rust from the Frontend (Async Commands & Threading)"
    author: "team:tauri"
  - id: tauri-v2-dialog
    resource: https://v2.tauri.app/plugin/dialog/
    title: "Tauri v2 Dialog Plugin"
    author: "team:tauri"
  - id: sqlite-wal
    resource: https://www.sqlite.org/wal.html
    title: "SQLite Write-Ahead Logging (WAL Constraints on Network Filesystems)"
    author: "team:sqlite"
  - id: sveltekit-adapter-static
    resource: https://svelte.dev/docs/kit/adapter-static
    title: "SvelteKit Static Site Generation & SPA Mode (@sveltejs/adapter-static)"
    author: "team:svelte"
  - id: rusqlite-crate
    resource: https://docs.rs/rusqlite/latest/rusqlite/
    title: "rusqlite Crate Documentation (bundled SQLite feature)"
    author: "community:rusqlite"
  - id: owasp-password-storage
    resource: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
    title: "OWASP Password Storage Cheat Sheet (Argon2id)"
    author: "team:owasp"
  - id: issue-226
    resource: https://github.com/theta-mynd/agent-ready-app-template/issues/226
    title: "Issue #226: docs(adr): author ADR-0007 for standalone local desktop architecture (desktop-local)"
    author: "human:theta"
  - id: issue-231
    resource: https://github.com/theta-mynd/agent-ready-app-template/issues/231
    title: "Issue #231: feat(desktop-local): add external REST API CRUD sample (Swagger Petstore v3 via Rust reqwest)"
    author: "human:theta"
  - id: okf-spec-v03
    resource: https://github.com/open-knowledge-format/open-knowledge-format
    title: "Open Knowledge Format (OKF) v0.3 Specification"
    author: "team:open-knowledge-format"
---

> Language: **English** | [日本語](../ja/adr/0007-desktop-local-architecture.md)

# ADR-0007: Standalone Local Desktop Architecture (Tauri v2 + SvelteKit Static SPA + Bundled SQLite)

- **Diagram:** [desktop-local/desktop-local-architecture.drawio.svg](../architecture/desktop-local/desktop-local-architecture.drawio.svg) (editable source: [desktop-local/desktop-local-architecture.drawio](../architecture/desktop-local/desktop-local-architecture.drawio))
- **Related ADRs:** [ADR-0001: Light (GCP)](./0001-light-architecture.md) | [ADR-0002: Standard (GCP)](./0002-standard-architecture.md) | [ADR-0003: Light (AWS)](./0003-aws-light-architecture.md) | [ADR-0004: Standard (AWS)](./0004-aws-standard-architecture.md) | [ADR-0005: Light (Azure)](./0005-azure-light-architecture.md) | [ADR-0006: Standard (Azure)](./0006-azure-standard-architecture.md)
- **Implementation Tracking:** [Issue #226](https://github.com/theta-mynd/agent-ready-app-template/issues/226) (ADR) | [Issue #227](https://github.com/theta-mynd/agent-ready-app-template/issues/227) (`apps/desktop-local/` & CI) | [Issue #228](https://github.com/theta-mynd/agent-ready-app-template/issues/228) (`scaffold` / `init` & Docs) | [Issue #231](https://github.com/theta-mynd/agent-ready-app-template/issues/231) (External REST API CRUD Sample) | [Issue #233](https://github.com/theta-mynd/agent-ready-app-template/issues/233) (Architecture Diagram)

---

## 1. Context and Constraints

In [ADR-0001](./0001-light-architecture.md) through [ADR-0006](./0006-azure-standard-architecture.md), `apps/desktop/` is designed strictly as a **remote WebView wrapper** around a cloud-deployed `apps/web/` service (`APP_URL=https://...`), delegating OAuth sign-ins to the OS browser + Deep Link callbacks and denying all Tauri IPC from loaded pages.

However, many desktop and enterprise workloads require a **cloud-free, single-binary desktop application** that runs completely offline or inside an air-gapped / intranet environment:

1. **Zero cloud dependency & true single-binary distribution:** Must run with `$0` cloud cost, no external server, no sidecar runtime process, and no ephemeral localhost HTTP port management.
2. **Clean separation from `apps/web/` and `apps/desktop/`:**
   - `apps/web/` is built around SvelteKit SSR (`load()` + form `actions`, `hooks.server.ts`, Better Auth, cloud datastores). Making `apps/web/` dual-mode (SSR vs. Tauri IPC) would scatter branching across every route and erode agent readability.
   - `apps/desktop/` (remote wrapper) and a local standalone app have **opposite WebView trust boundaries** (remote URL with zero IPC vs. bundled local SPA with scoped Rust IPC). Mixing them in one Tauri crate would complicate security review and risk accidental IPC exposure to remote origins.
3. **Co-located inside this monorepo:** Splitting into a separate template repository risks toolchain, Dependabot, security-policy, and UI maintenance drift. Keeping the standalone variant inside this monorepo under `apps/desktop-local/` — and pruning unused targets via `scripts/scaffold.ts` and `scripts/init.ts` while preserving the `apps/desktop-local/` path — keeps maintenance unified and avoids fragile path-renaming logic.[^issue-226]
4. **Enterprise-ready local login & future RDB swap:** Enterprise desktop apps frequently require user login even without cloud OAuth, and downstream projects may later replace embedded SQLite with a local or intranet RDB (e.g., PostgreSQL, SQL Server, MySQL). At the same time, **release builds must never ship hardcoded default credentials**.
5. **Native desktop capability baseline & agent-ready testability:** In addition to CRUD, theming, i18n, and third-party license notices, the starter must demonstrate safe native file dialogs (JSON export/import) without exposing unrestricted filesystem access to the WebView, while still allowing headless browser UI verification and parallel worktree development without colliding on shared local data or dev ports.

---

## 2. Decisions

| Layer | Technology / Choice | Rationale |
| :--- | :--- | :--- |
| **Monorepo & Scaffold Path** | **`apps/desktop-local/`** (preserved as **`apps/desktop-local/`** on `scaffold --target=desktop-local` / `init --target=desktop-local`) | Keeps the remote wrapper (`apps/desktop/`) and standalone app (`apps/desktop-local/`) cleanly isolated in the monorepo and unambiguous in generated repositories, without path/CI rewriting on scaffold. Generated standalone repositories contain zero cloud files (`infra/`, `compose.yaml`, `apps/web/`, `apps/api/`, `apps/desktop/`). For cloud targets, `scaffold` (`web`, `desktop`, `both`) omits `apps/desktop-local/` (never deleting an existing one), while `init` (`--target=cloud` or omitted) deletes `apps/desktop-local/`. |
| **Desktop Runtime** | **Tauri v2** (single native binary, `WebviewUrl::App("index.html".into())`, `tauri-plugin-single-instance` enforced in release) | Embeds static frontend assets directly into the binary via Tauri's custom asset protocol — no sidecar binary, no local TCP port, small bundle size, fast startup.[^tauri-v2-security] Enforces single-instance in release builds (and debug builds without `DESKTOP_LOCAL_DATA_DIR`) so two instances never share one DB with separate in-memory sessions; skips single-instance in debug builds when `DESKTOP_LOCAL_DATA_DIR` is set so parallel worktrees can run concurrently. |
| **Frontend Framework** | **Svelte 5 + SvelteKit 3** (`@sveltejs/adapter-static`, `ssr = false`, `fallback: 'index.html'`) + **Tailwind v4** + **shadcn-svelte** (`sidebar-07`, `login-03`) + `mode-watcher` + **Paraglide** (EN/JA) + **Biome** | Preserves the exact routing (`src/routes/`), styling, i18n, linting, and local Svelte agent skills mental model of `apps/web/` while outputting pure static assets for Tauri.[^sveltekit-adapter-static] |
| **UI Component Packaging** | **Independent copy inside `apps/desktop-local/`** (no shared `packages/ui` workspace) | Avoids monorepo workspace indirection after `scaffold --target=desktop-local` extracts a standalone repository, keeping the generated project self-contained and easy for coding agents to edit. |
| **IPC Client Boundary & Mock Mode** | **Single IPC module (`src/lib/ipc/client.ts` + `types.ts`)** with dev/test in-memory mock fallback + shared JSON contract fixtures | Keeps `@tauri-apps/api/core` (`invoke`) behind one module so routes never call Rust directly, allowing headless browser UI verification and Vitest suites without launching the native shell, while JSON round-trip tests keep Rust and TypeScript DTOs strictly in sync. |
| **Embedded Datastore & Location** | **`rusqlite`** (`bundled` feature) stored under **`app.path().app_local_data_dir()/app.db`** (debug-only override via `DESKTOP_LOCAL_DATA_DIR`) | Compiles SQLite directly into the Rust binary with zero OS `libsqlite3` version drift and WAL mode + foreign keys.[^rusqlite-crate] Uses `app_local_data_dir()` (`%LOCALAPPDATA%` on Windows) rather than roaming `app_data_dir()` because SQLite WAL is unsupported on network-backed / redirected roaming profiles.[^sqlite-wal] |
| **Storage Abstraction & Migrations** | **Rust Repository traits** (`UserRepository`, `TodoRepository`) with default `SqliteStore` + `src-tauri/migrations/YYYYMMDDNNNN_*.sql` | Decouples commands, auth, and UI from SQLite so enterprise derivatives can swap in a local/intranet RDB. Matches `apps/api/migrations/` timestamp numbering to prevent parallel-branch collisions, applies every unrecorded migration in ascending order, and refuses startup if `schema_migrations` contains any version unknown to the binary. |
| **Local Authentication & Sessions** | **`users` table + Argon2id (`argon2` crate, OWASP default params, PHC format)** + **Rust in-memory `tauri::State<AuthState>`** + per-process failure throttling | Uses OWASP-recommended Argon2id salted password hashing.[^owasp-password-storage] Holds the active session exclusively in Rust memory (`tauri::State`), never trusting WebView storage or client-supplied `user_id` parameters.[^tauri-v2-state] Starter scope covers single-account local auth (`setup_initial_user`, `login`, `logout`, `change_password`). |
| **Debug vs. Release Auth Bootstrap** | **Conditional compilation (`#[cfg(debug_assertions)]`)** for dev test-user seeding; **Release builds** compile out the seed module completely and show **First-Time Setup** when `users` is empty | Guarantees seed code and credential literals are absent from release binaries (verified in CI) rather than relying on optimizer dead-code elimination. Debug bundles (`tauri build --debug`) are non-distributable. |
| **Command Threading** | **`async` Tauri commands** for auth (Argon2id) and native file dialogs (`export_todos_json`, `import_todos_json`); `Mutex<Connection>` guards never held across `.await` | Prevents main-thread UI stalls during Argon2id hashing and avoids deadlocks from blocking `tauri-plugin-dialog` calls on the main thread.[^tauri-v2-calling-rust][^tauri-v2-dialog] |
| **Native File Dialog (Export/Import)** | **`tauri-plugin-dialog`** invoked exclusively inside async Rust commands (`export_todos_json`, `import_todos_json`) with bounded streaming reads (`1 MiB`) | Keeps file I/O, bounded read limits (`File::take`), JSON schema validation, and transactional DB writes inside Rust — **no `tauri-plugin-fs` capability is granted to the WebView**.[^tauri-v2-dialog] |
| **External REST API Sample (`/pets`)** | **Async Rust `reqwest` (`rustls-tls-native-roots`)** behind a swappable **`PetApiClient`** trait (`src-tauri/src/petstore.rs`), routed through `src/lib/ipc/client.ts` | Gives enterprise derivatives a concrete pattern for calling external or intranet REST APIs (defaulting to a local Swagger Petstore v3 container from `apps/desktop-local/compose.yaml` so the sample contacts no third-party host unless configured to; overridable via `DESKTOP_LOCAL_PETSTORE_API_URL`, for example to the public sandbox, with `https://` / loopback `http://` enforcement in release, no redirects, `10s` timeout, and `1 MiB` response cap) while keeping WebView CSP `connect-src` free of external origins and all automated tests 100% offline.[^issue-231] |
| **WebView Trust Boundary & Identity** | Bundled-asset-only navigation (`tauri-plugin-opener` for external `http(s)` links, rate-limited), restrictive SPA CSP (verified in built bundles with `mode-watcher`), minimal capabilities, and compile-time + runtime `com.example.*` release bundle-identifier guard | Retains the security discipline of `apps/desktop/` tailored to bundled local assets. Deep Link OAuth bridging and `APP_URL` handling are omitted because no remote OAuth flow exists. |
| **Licenses & CI** | Rust notices via **`cargo-about`** (`resources/licenses.html`) + build-time frontend npm licenses (`/licenses` page) + dedicated **`.github/workflows/desktop-local-ci.yml`** | Matches the repository's license compliance and automated drift-checking bar across both Rust and JavaScript dependencies. |

---

## 3. Alternatives Considered

### 3.1 Bun SSR Sidecar (`bun build --compile` + Tauri `externalBin`)
- **Idea:** Compile `apps/web/` (`adapter-bun`) into a standalone Bun executable, bundle it as a Tauri sidecar, start it on `127.0.0.1:<ephemeral-port>`, and add a `bun:sqlite` backend adapter.
- **Why rejected:** Ships two binaries (+50–100 MB bundle bloat from the Bun runtime), introduces child-process lifecycle and zombie-process cleanup complexity, requires protecting a local HTTP port from other processes on the same host (startup bearer token / cookie), and adds Bun runtime redistribution licensing obligations.

### 3.2 Dual-Mode `apps/web/` (Conditional SSR vs. Static SPA + Tauri IPC)
- **Idea:** Share a single `apps/web/` codebase that switches between SvelteKit `+*.server.ts` Form Actions in cloud deployments and Tauri `invoke()` calls in local desktop builds.
- **Why rejected:** Forces data-access and auth-mode branching into every route and layout, breaks the simple SvelteKit Routing Policy in `AGENTS.md`, and makes both cloud and local codebases harder for humans and AI agents to reason about.

### 3.3 Separate Template Repository
- **Idea:** Publish the local standalone desktop template in a second GitHub repository.
- **Why rejected:** High risk of bit-rot and divergence across Rust/Bun toolchains, Svelte/Tailwind upgrades, Dependabot configuration, license checking, and release guardrails. Keeping `apps/desktop-local/` in this monorepo ensures every CI and maintenance improvement benefits all targets.

### 3.4 Direct JS Access via `tauri-plugin-sql` and `tauri-plugin-fs`
- **Idea:** Let the Svelte frontend execute SQL queries via `tauri-plugin-sql` and read/write files via `tauri-plugin-fs`.
- **Why rejected:** Enlarges the WebView attack surface (any XSS would gain raw SQL and broad filesystem access), moves authorization (`user_id` scoping) and validation into untrusted client code, and couples the frontend directly to SQLite syntax instead of swappable Rust Repository traits.

### 3.5 `sqlx` vs. `rusqlite` (`bundled`) for the Default Store
- **Idea:** Use `sqlx` (already used in `apps/api/` for PostgreSQL) for embedded SQLite as well.
- **Why rejected as default:** For a single-user/local embedded SQLite file, `rusqlite` (`bundled`) provides faster compile times, smaller dependency footprint, zero OS SQLite dependency, and simpler synchronous transactions. Because storage is hidden behind Repository traits, derived projects that migrate to an enterprise networked RDB can plug in `sqlx` cleanly without touching the rest of the app.

### 3.6 Normalizing `apps/desktop-local/` to `apps/desktop/` on Scaffold
- **Idea:** Rename `apps/desktop-local/` to `apps/desktop/` when running `scaffold --target=desktop-local` or `init --target=desktop-local`.
- **Why rejected:** Because `scaffold` skips existing files by default, placing both the remote wrapper (`--target=desktop`) and the standalone local app (`--target=desktop-local`) at the same path `apps/desktop/` risks silently mixing two incompatible Tauri crates when a user runs `scaffold` in a tree that already contains one of them. Keeping `apps/desktop-local/` in place eliminates path collisions, removes fragile CI/manifest path-rewriting logic, and makes the architecture self-evident from the directory path alone.

---

## 4. Data Model, Repository Abstraction, Threading, and Auth Flows

### 4.1 SQLite Location, Migrations, and Schema (`SqliteStore`)

- **Database location:** Stored at **`app.path().app_local_data_dir()/app.db`** (Windows: `%LOCALAPPDATA%\<identifier>\app.db`, macOS: `~/Library/Application Support/<identifier>/app.db`, Linux: `$XDG_DATA_HOME/<identifier>/app.db`). Using `app_local_data_dir()` keeps WAL-mode SQLite files off Windows roaming profiles / network-redirected folders, where SQLite WAL is unsupported and risks corruption or lock failures.[^sqlite-wal]
- **Parallel worktree & test isolation:** Under `#[cfg(debug_assertions)]` only, setting `DESKTOP_LOCAL_DATA_DIR=<dir>` overrides the database directory (and unit tests use in-memory SQLite `:memory:` or per-test temporary directories). When `DESKTOP_LOCAL_DATA_DIR` is set in a debug build, `tauri-plugin-single-instance` registration is skipped so multiple worktrees can run side by side without the second instance handing off to the first and exiting. Release builds compile out `DESKTOP_LOCAL_DATA_DIR` and always register `tauri-plugin-single-instance` so two release instances never share one database with divergent in-memory sessions or failed-login counters.
- **Connection PRAGMAs:** `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;` applied on connection open.
- **Migration layout, numbering & unknown-version guard:**
  - Migration SQL files live under **`apps/desktop-local/src-tauri/migrations/`** using the same timestamp convention as `apps/api/migrations/`: **`YYYYMMDDNNNN_<slug>.sql`** (e.g., `202612020001_create_initial_tables.sql`), embedded at compile time via `include_str!` in a statically ordered registry.
  - Applied versions are recorded in `schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)` using the numeric `YYYYMMDDNNNN` value so parallel branches do not collide on small sequential integers.
  - **Set-difference execution (not `> MAX(version)`):** Pending migrations are computed as the binary's known registry minus the versions already recorded in `schema_migrations`, applied in ascending `YYYYMMDDNNNN` order inside transactions. This ensures an older-timestamp migration merged from a parallel branch after a newer release is still applied rather than silently skipped.
  - **Unknown recorded-version refusal:** Before applying migrations on startup, verify that every version recorded in `schema_migrations` exists in the binary's known registry (`recorded ⊆ known`). If any recorded version is unknown (including newer schemas from a future release), startup **fails closed** with an actionable error instead of running against an incompatible schema.

Initial migration (`202612020001_create_initial_tables.sql`):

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

### 4.2 Repository Trait Boundary

All persistence operations go through Rust traits in `src-tauri/src/repo/`:

- **`UserRepository`**: `count_users`, `find_by_email`, `find_by_id`, `create_user`, `update_password_hash`
- **`TodoRepository`**: `list_by_user`, `create`, `toggle`, `update_title`, `delete`, `import_batch`

`SqliteStore` implements both traits using a `Mutex<rusqlite::Connection>` (with `bundled` SQLite). Downstream enterprise applications connecting to a local or intranet RDB replace only the `AppStore` wiring in `lib.rs` with an RDB-backed implementation.

### 4.3 Authentication Scope, Parameters, State Machine, and Release Safety

- **Starter scope:** Single local account (`setup_initial_user` once, `login`, `logout`, and authenticated `change_password`). The `role` column, `user_id` foreign key, and `UserRepository::create_user` remain in place so derived enterprise apps can add multi-user admin management or connect to an existing RDB without schema churn.
- **Forgotten password recovery:** Because the standalone starter has no cloud email or IdP reset flow — and JSON export requires an active login — a forgotten local password cannot be recovered without losing existing local SQLite data (unless the user already exported a JSON backup while signed in). Resetting requires deleting the local database files (`app.db`, `app.db-wal`, `app.db-shm`) under `app_local_data_dir()` and re-running First-Time Setup. Enterprise derivatives swapping in an intranet RDB or IdP delegate resets to their administrator workflow.
- **Argon2id parameters:** Uses the `argon2` crate with `Algorithm::Argon2id`, `Version::V0x13`, and `Params::DEFAULT` (`19 MiB` memory, `2` iterations, `1` lane — matching the OWASP Password Storage Cheat Sheet minimum recommendation),[^owasp-password-storage] generating a fresh 16-byte CSPRNG salt per hash and storing the standard PHC string (`$argon2id$v=19$...`).
- **Failed-login throttling:** `AuthState` maintains an in-memory per-process failure tracker (e.g., 5 consecutive failures trigger a cooldown window) to deter automated password guessing within a running process, while keeping error messages uniform across unknown email vs. wrong password.
- **Compile-time debug vs. release bootstrap:**
  - **Debug builds (`#[cfg(debug_assertions)]`):** The seed module and its default credential constants are conditionally compiled under `#[cfg(debug_assertions)]`. When `count_users() == 0`, startup seeds a development test account (default email/password overridable via dev-only environment variables `DESKTOP_LOCAL_DEV_EMAIL` / `DESKTOP_LOCAL_DEV_PASSWORD`, and surfaced via a debug-only hint banner on `/login`).
  - **Release builds (`#[cfg(not(debug_assertions))]`):** The seed module is **completely excluded from compilation** — zero default credential literals exist in the release binary (enforced by a CI binary-scan check in #227). When `count_users() == 0`, `auth_status` returns `{ state: "setup_required" }` and `/login` renders the **First-Time Setup** form (`email`, `displayName`, `password` with minimum length validation) calling `setup_initial_user` (which atomically rejects calls once `count_users() > 0`).
  - **Non-distributable debug bundles:** `tauri build --debug` uses the debug profile (`debug_assertions = true`) and must **never** be distributed as a release installer (matching the existing `apps/desktop/` policy).
- **Session lifecycle:**
  - `login(email, password)` verifies credentials with Argon2id, stores `AuthenticatedUser { id, email, display_name, role }` in `tauri::State<AuthState>`, and returns the public user profile (never `password_hash`).
  - `change_password(current_password, new_password)` requires an active session, re-verifies `current_password`, validates minimum length, and updates `password_hash`.
  - `logout()` clears `AuthState`.
  - Every Todo and Export/Import command extracts `AuthenticatedUser` from `AuthState`, rejects unauthenticated callers with `Unauthorized`, and passes `user.id` directly to `TodoRepository` so the WebView cannot forge another user's ID.

### 4.4 Command Surface, Threading Rules, and JSON Export/Import Contract

All commands are explicitly declared in `build.rs` / `generate_handler!`:

- **Auth:** `auth_status`, `setup_initial_user` (`async`), `login` (`async`), `change_password` (`async`), `logout`
- **Todos:** `list_todos`, `create_todo`, `toggle_todo`, `update_todo_title`, `delete_todo`
- **Native File Dialog:** `export_todos_json` (`async`), `import_todos_json` (`async`)
- **External REST API Sample:** `list_pets` (`async`), `create_pet` (`async`), `update_pet` (`async`), `delete_pet` (`async`) — authenticated via `AuthState`, routed through `PetApiClient` (`reqwest`), with offline stub/mock coverage[^issue-231]
- **App Info:** `get_app_info` (version, build mode, active database directory/status — never secrets)

**Threading & locking rules:**
- Tauri executes plain synchronous commands on the main thread, and `tauri-plugin-dialog` blocking calls must not run on the main thread.[^tauri-v2-calling-rust][^tauri-v2-dialog]
- Therefore, all Argon2id auth commands (`setup_initial_user`, `login`, `change_password`) and all native file dialog commands (`export_todos_json`, `import_todos_json`) MUST be **`async` commands**, offloading Argon2id hashing and file I/O via `tauri::async_runtime::spawn_blocking` and invoking `tauri-plugin-dialog` asynchronously (non-blocking callback bridged via `oneshot` channel).
- Any `Mutex<rusqlite::Connection>` guard MUST be acquired for the shortest possible DB operation and **dropped before any `.await` point, Argon2id computation, or dialog prompt**.

**JSON Export/Import contract:**

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-12-02T00:00:00Z",
  "todos": [
    { "title": "Review ADR-0007", "completed": false }
  ]
}
```

`import_todos_json` enforces strict guardrails inside Rust before writing inside a single SQLite transaction:
- **Bounded streaming read (`1 MiB`):** Reads at most `MAX_IMPORT_BYTES + 1` bytes via `std::io::Read::take(1_048_576 + 1)` (not relying solely on `fs::metadata().len()`), rejecting any file exceeding `1 MiB` without buffering unbounded data.
- Rejects unsupported `schemaVersion` values.
- Enforces max item count (`1,000` per import) and per-item title validation (trimmed, non-empty, `<= 200` characters).
- **Append-only semantics:** Generates fresh UUIDs scoped to the currently authenticated `user_id`. Re-importing the same JSON file appends new todo entries rather than deduplicating or overwriting existing records.

---

## 5. Security Design, Frontend Testability, and Trust Boundary Comparison

### 5.1 Trust Boundary Comparison

| Dimension | `apps/desktop/` (Remote WebView Wrapper) | `apps/desktop-local/` (Standalone Local App) |
| :--- | :--- | :--- |
| **WebView Origin** | External `APP_URL` (`https://...`) | Bundled static assets only (`WebviewUrl::App("index.html".into())`) |
| **Tauri IPC Access** | **Denied** (zero commands, no `remote` capabilities) | **Scoped** to bundled local origin only (`main` window, explicit app commands + `core:window` / `core:event` minimum) |
| **Navigation Policy** | Allow `APP_URL` origin; external links & IdP OAuth to OS browser; Deep Link callbacks | Allow bundled app origin only; external `http(s)` links handed off to OS browser via `tauri-plugin-opener` (rate-limited); no Deep Link scheme required |
| **CSP** | `default-src 'none'; style-src 'self'; ...` (static setup page only) | Restrictive SPA CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'` only if required by runtime/UI, zero `'unsafe-eval'`, zero `*`, zero remote origins)[^tauri-v2-security] |
| **Filesystem Access** | None | None in WebView; file I/O strictly inside async Rust `export_todos_json` / `import_todos_json` via `tauri-plugin-dialog` |
| **Authentication** | Cloud OAuth (Google / Cognito / Entra ID) via Better Auth | Local `users` table (Argon2id) + Rust `AuthState` + failure throttling; compile-time debug-only test seed, release First-Time Setup |
| **Single Instance** | Enforced via `tauri-plugin-single-instance` | Enforced via `tauri-plugin-single-instance` in release (and debug without `DESKTOP_LOCAL_DATA_DIR`); skipped in debug when `DESKTOP_LOCAL_DATA_DIR` is set for parallel worktree runs |
| **Release Identity Guard** | Rejects `com.example.*` identifier and placeholder deep-link scheme | Rejects `com.example.*` bundle identifier at compile time (`build.rs`) and runtime startup (`lib.rs`) |

### 5.2 CSP & Inline Script Verification Gate (`mode-watcher` & SvelteKit)

SvelteKit's `@sveltejs/adapter-static` fallback `index.html` includes an inline bootstrap script (which Tauri hashes automatically into the CSP at build time), whereas `mode-watcher`'s `<ModeWatcher />` injects an inline `<script>` into `<head>` at runtime (which Tauri's build-time hashing does **not** cover).[^tauri-v2-security] Because this failure only manifests in built bundles (`vite build` + Tauri asset protocol) and not during `vite dev`, **Issue #227 includes an explicit verification gate**:

- Configure theme initialization without runtime-injected inline scripts (e.g., via a bundled static/module script or `mode-watcher`'s static-script-compatible mode) so `script-src 'self'` remains strict without `'unsafe-inline'`.
- Verify dark/light/system theme persistence, zero theme flash, and zero CSP errors in a built desktop bundle before closing #227.

### 5.3 Local-Disk Confidentiality & Integrity Threat Model

On a single-user workstation, local authentication provides **application-level user separation**, not a cryptographic boundary against the local OS account that already owns read/write access to `app_local_data_dir()/app.db`. That OS account can inspect or directly modify SQLite tables outside the application. Confidentiality and integrity at rest therefore rely on OS user isolation and full-disk encryption (FileVault / BitLocker). Enterprise derivatives requiring stronger local tamper-resistance or database-level encryption can swap `rusqlite` to `bundled-sqlcipher` with OS keychain key management — or replace `SqliteStore` behind the Repository traits with a remote/intranet RDB enforcing server-side authentication and authorization.

### 5.4 Agent-Ready Frontend Testability, Dev Port Isolation, and CI Layers

To preserve the fast agent-feedback loop of `apps/web/` without requiring a full Rust/Tauri build for every UI check:

- **Single IPC client boundary (`apps/desktop-local/src/lib/ipc/client.ts` + `types.ts`):** The only module allowed to import `@tauri-apps/api/core` (`invoke`), mechanically enforced via Biome's `noRestrictedImports` lint rule (with an override scoped solely to `src/lib/ipc/client.ts`). All Svelte routes and components call typed helpers in `client.ts`.
- **Browser / mock transport (`DEV` & test only):** When running outside Tauri (`window.__TAURI_INTERNALS__` absent, e.g. `bun run dev:web` or Vitest / Playwright), `client.ts` falls back to an explicit in-memory mock transport gated behind `import.meta.env.DEV || import.meta.env.MODE === 'test'` (tree-shaken out of production builds). This lets agents and headless CI test login, First-Time Setup, Todo CRUD, theming, and i18n in a plain browser or Vitest.
- **Rust <-> TypeScript contract sync:** Hand-written TypeScript DTOs in `src/lib/ipc/types.ts` are pinned to Rust `serde` structs (`#[serde(rename_all = "camelCase")]`) via shared JSON contract fixture round-trip tests executed in both `cargo test` and `vitest` (zero extra codegen toolchain dependency, immediate CI failure on schema drift).
- **Parallel dev port isolation:** `apps/desktop-local` uses default Vite dev port **`5174`** (avoiding collision with `apps/web`'s `5173`), overridable via `DESKTOP_LOCAL_DEV_PORT` (documented in `apps/desktop-local/.env.example`). Vite runs with `strictPort: true` (failing fast if taken instead of drifting), and the `bun run dev` launcher passes the same resolved port to **both** Vite and Tauri (`tauri dev --config '{"build":{"devUrl":"http://localhost:<port>"}}'`), paired with the debug-only `DESKTOP_LOCAL_DATA_DIR` override so multiple worktrees and `apps/web` can run side by side cleanly.
- **CI layers (`.github/workflows/desktop-local-ci.yml`):**
  1. **Frontend:** `bun run lint` (Biome, including `noRestrictedImports` IPC boundary check), `bun run check` (`svelte-check`), `bun run test:unit` (Vitest against mocked IPC boundary + DTO contract fixtures), `bun run build` (`vite build` via `adapter-static`), `bun run test:e2e` (lightweight headless Playwright smoke suite exercising login/setup, Todo CRUD, theming, and i18n against the mocked IPC transport), and frontend npm license drift check.
  2. **Rust:** `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --all-targets` (in-memory SQLite repositories, set-difference migrations & unknown-version refusal, Argon2id auth/throttling/bootstrap, bounded JSON export/import, DTO fixtures, navigation/CSP/capability/identity guards), `cargo-about` license drift check, and release-build verification confirming the dev seed identifier is absent from the compiled release binary.

---

## 6. Monorepo, Scaffold, and Init Integration

In accordance with OKF v0.3 governance[^okf-spec-v03] and the repository's existing `scaffold` / `init` contract:

- **Template repository layout:** `apps/desktop-local/` lives alongside `apps/web/`, `apps/api/`, and `apps/desktop/`, with its own CI workflow `.github/workflows/desktop-local-ci.yml` and Dependabot entries (Bun + Cargo).
- **New `--target` flag for `scripts/init.ts`:**
  - `scripts/init.ts` currently accepts `--variant`, `--cloud`, `--name`, `--keep-api`, `--dry-run`, and `--yes`, with no `--target` flag. Issue #228 introduces **`--target <cloud|desktop-local>`** (defaulting to `cloud` when omitted; any other value fails fast with a CLI usage error).
  - `--target=cloud` (or omitted): runs the existing cloud initialization flow requiring `--variant` and `--cloud`, and **deletes** `apps/desktop-local/` and `.github/workflows/desktop-local-ci.yml` from the cloned template.
  - `--target=desktop-local`: **deletes** cloud-only directories and workflows (`infra/`, `compose.yaml`, `apps/web/`, `apps/api/`, `apps/desktop/`, cloud CI workflows) and keeps `apps/desktop-local/` and `.github/workflows/desktop-local-ci.yml`.
- **Flag interaction rules for `--target=desktop-local` (both `scaffold` and `init`):**
  - Passing `--cloud`, `--variant`, or `--keep-api` together with `--target=desktop-local` is **rejected with an explicit CLI error** (fail-fast rather than silently ignoring).
  - On `scaffold`: `--with-ci` (copies `.gitleaks.toml`, `.github/workflows/secret-scan.yml`, `.github/workflows/desktop-local-ci.yml`, and creates/merges `.github/dependabot.yml` with `apps/desktop-local` Bun + Cargo entries), `--with-docs` (copies `AGENTS.md`, `GEMINI.md`, `CLAUDE.md`, `docs/`), `--name <slug>`, `--dir`, `--force`, `--dry-run`, and `--yes` are all supported.
- **Files written by `scaffold --target=desktop-local` and distinct `--name` derivation:**
  - Always written: `apps/desktop-local/**` (preserved at `apps/desktop-local/`), `.bun-version`, `.agents/skills/arat-feedback/SKILL.md` (+ `.claude/skills/arat-feedback` symlink), and the managed feedback section in root `AGENTS.md` (preserving any existing `AGENTS.md` content).
  - Never written: root `package.json`, root `.gitignore`, `compose.yaml`, `infra/`, `proto/`, `apps/web/`, `apps/api/`, `apps/desktop/`.
  - Optional: CI files with `--with-ci`, full docs with `--with-docs`.
  - **Non-colliding `--name <slug>` identities:** To keep a co-existing `apps/desktop/` (remote wrapper) and `apps/desktop-local/` from sharing one bundle identifier, data directory, single-instance lock, or installer name when scaffolded with the same `--name <slug>`, `apps/desktop-local/` derives distinct `-local` names: bundle identifier `com.example.<slug>-local` (vs. `com.example.<slug>`), package/crate name `<slug>-desktop-local` / `<slug_underscored>_desktop_local_lib`, and `productName` `<Display Name> Local` (while still enforcing the `com.example.*` release-build safety guard until the user sets their own domain).
- **Additive co-existence, Dependabot merge & idempotency guarantees:**
  - Carries over existing `scaffold` guarantees: a second run with the same flags changes nothing (existing files are skipped unless `--force` is passed), and `--dry-run` previews all planned additions, Dependabot merges, and conflicts without writing to disk.
  - Because `apps/desktop-local/` and `.github/workflows/desktop-local-ci.yml` do not collide with `apps/web/`, `apps/desktop/`, or `apps/api/`, running `scaffold --target=desktop-local` in a repository that already contains `web` / `desktop` / `both` (or vice versa) is **supported as additive co-existence**.
  - When `--with-ci` runs against a tree that already has `.github/dependabot.yml`, `scaffold` reuses its existing lossless `planDependabotMerge` logic to **append missing ecosystem/directory entries** (`bun` `/apps/desktop-local` and `cargo` `/apps/desktop-local/src-tauri`) automatically, falling back to skipping (and reporting the missing entries) only when the existing file cannot be parsed safely. Other colliding root CI files (such as `.gitleaks.toml` or `.github/workflows/secret-scan.yml`) are skipped unless `--force` is passed.
- **Cloud targets behavior (`scaffold` vs. `init`):** For cloud targets (`web`, `desktop`, `both`), `scaffold` **omits (does not copy)** `apps/desktop-local/` and `.github/workflows/desktop-local-ci.yml` (preserving any existing `apps/desktop-local/` already present in an additive tree), whereas `init` (`--target=cloud` or omitted) **deletes** them from the cloned template repository.
- **Lockstep manifest versions:** `apps/desktop-local/package.json`, `apps/desktop-local/src-tauri/Cargo.toml`, and `apps/desktop-local/src-tauri/tauri.conf.json` are added to the repository's lockstep release checklist in `AGENTS.md`.

---

## 7. Implementation & Promotion Plan

1. **ADR Review ([Issue #226](https://github.com/theta-mynd/agent-ready-app-template/issues/226)):** Review and merge this `draft` / `proposed` ADR.
2. **Core Implementation ([Issue #227](https://github.com/theta-mynd/agent-ready-app-template/issues/227)):** Implement `apps/desktop-local/` and `.github/workflows/desktop-local-ci.yml`, verifying:
   - Async auth (`setup_initial_user`, `login`, `change_password`, `logout`, Argon2id + failure throttling) and compile-time `#[cfg(debug_assertions)]` dev seeding (plus release binary seed-absence CI check).
   - `app_local_data_dir()` SQLite store with `migrations/YYYYMMDDNNNN_*.sql` (set-difference runner + unknown recorded-version startup refusal), single-instance enforcement (skipped in debug when `DESKTOP_LOCAL_DATA_DIR` is set), and `DESKTOP_LOCAL_DEV_PORT` wired to both Vite (`strictPort: true`) and Tauri `devUrl`.
   - Single IPC client boundary (`src/lib/ipc/client.ts`, enforced by Biome `noRestrictedImports`) with mock mode + Rust/TS DTO contract fixture tests + headless Playwright smoke suite.
   - Async native file dialog JSON export/import (`1 MiB` bounded read, append-only validation) with zero `tauri-plugin-fs` exposure.
   - Built-bundle CSP + `mode-watcher` verification (zero CSP errors, zero theme flash), release identity guard, and Rust/frontend license drift checks.
3. **CLI & Docs Integration ([Issue #228](https://github.com/theta-mynd/agent-ready-app-template/issues/228)):** Integrate `--target=desktop-local` into `scripts/scaffold.ts` and `--target <cloud|desktop-local>` into `scripts/init.ts` (including fail-fast flag validation, distinct `-local` `--name` identities, `planDependabotMerge` integration, idempotency, `--dry-run`, and additive co-existence tests), update Dependabot, lockstep versions, and `README.md` / `docs/ja/README.md`.
4. **Promotion to `stable` / `accepted`:** Once #227 and #228 are implemented, CI is green, and a human verifies debug login, release First-Time Setup, password change, Todo CRUD, JSON export/import, and built-bundle dark mode on a desktop build, promote ADR-0007 to `status: stable` / `x-adr-status: accepted` with a `human:` verification record.

[^tauri-v2-security]: Tauri v2 Security Overview (Capabilities, CSP, and Trust Boundaries)
[^tauri-v2-state]: Tauri v2 State Management
[^tauri-v2-calling-rust]: Tauri v2 Calling Rust from the Frontend (Async Commands & Threading)
[^tauri-v2-dialog]: Tauri v2 Dialog Plugin
[^sqlite-wal]: SQLite Write-Ahead Logging (WAL Constraints on Network Filesystems)
[^sveltekit-adapter-static]: SvelteKit Static Site Generation & SPA Mode (`@sveltejs/adapter-static`)
[^rusqlite-crate]: `rusqlite` Crate Documentation (`bundled` SQLite feature)
[^owasp-password-storage]: OWASP Password Storage Cheat Sheet (Argon2id)
[^issue-226]: Issue #226: `docs(adr): author ADR-0007 for standalone local desktop architecture (desktop-local)`
[^issue-231]: Issue #231: `feat(desktop-local): add external REST API CRUD sample (Swagger Petstore v3 via Rust reqwest)`
[^okf-spec-v03]: Open Knowledge Format (OKF) v0.3 Specification
