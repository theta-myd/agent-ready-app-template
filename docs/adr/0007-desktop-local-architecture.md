---
type: ADR
title: "ADR-0007: Standalone Local Desktop Architecture (Tauri v2 + SvelteKit Static SPA + Bundled SQLite)"
description: "Defines a cloud-free, single-binary standalone local desktop architecture under apps/desktop-local/ (preserved as apps/desktop-local/ on scaffold and init) using Tauri v2, Svelte 5 + SvelteKit 3 (@sveltejs/adapter-static), independent shadcn-svelte UI components, bundled rusqlite behind swappable Repository traits, Argon2id local user authentication with debug-only test seeding and release First-Time Setup, and Rust-encapsulated native file dialog JSON export/import."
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
  at: "2026-12-02T01:26:00+09:00"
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
  - id: tauri-v2-dialog
    resource: https://v2.tauri.app/plugin/dialog/
    title: "Tauri v2 Dialog Plugin"
    author: "team:tauri"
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
  - id: okf-spec-v03
    resource: https://github.com/open-knowledge-format/open-knowledge-format
    title: "Open Knowledge Format (OKF) v0.3 Specification"
    author: "team:open-knowledge-format"
---

> Language: **English** | [日本語](../ja/adr/0007-desktop-local-architecture.md)

# ADR-0007: Standalone Local Desktop Architecture (Tauri v2 + SvelteKit Static SPA + Bundled SQLite)

- **Related ADRs:** [ADR-0001: Light Architecture Design (GCP)](./0001-light-architecture.md) | [ADR-0002: Standard Architecture Design (GCP)](./0002-standard-architecture.md) | [ADR-0003: Light Architecture Design (AWS)](./0003-aws-light-architecture.md) | [ADR-0005: Light Architecture Design (Azure)](./0005-azure-light-architecture.md)
- **Implementation Tracking:** [Issue #226](https://github.com/theta-mynd/agent-ready-app-template/issues/226) (ADR) | [Issue #227](https://github.com/theta-mynd/agent-ready-app-template/issues/227) (`apps/desktop-local/` & CI) | [Issue #228](https://github.com/theta-mynd/agent-ready-app-template/issues/228) (`scaffold` / `init` & Docs)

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
5. **Native desktop capability baseline:** In addition to CRUD, theming, i18n, and third-party license notices, the starter must demonstrate safe native file dialogs (JSON export/import) without exposing unrestricted filesystem access to the WebView.

---

## 2. Decisions

| Layer | Technology / Choice | Rationale |
| :--- | :--- | :--- |
| **Monorepo & Scaffold Path** | **`apps/desktop-local/`** (preserved as **`apps/desktop-local/`** on `scaffold --target=desktop-local` / `init --target=desktop-local`) | Keeps the remote wrapper (`apps/desktop/`) and standalone app (`apps/desktop-local/`) cleanly isolated in the monorepo and unambiguous in generated repositories, without path/CI rewriting on scaffold. Generated standalone repositories contain zero cloud files (`infra/`, `compose.yaml`, `apps/web/`, `apps/api/`, `apps/desktop/`). Cloud targets (`web`, `desktop`, `both`) prune `apps/desktop-local/`. |
| **Desktop Runtime** | **Tauri v2** (single native binary, `WebviewUrl::App("index.html")`) | Embeds static frontend assets directly into the binary via Tauri's custom asset protocol — no sidecar binary, no local TCP port, small bundle size, fast startup.[^tauri-v2-security] |
| **Frontend Framework** | **Svelte 5 + SvelteKit 3** (`@sveltejs/adapter-static`, `ssr = false`, `fallback: 'index.html'`) + **Tailwind v4** + **shadcn-svelte** (`sidebar-07`, `login-03`) + `mode-watcher` + **Paraglide** (EN/JA) + **Biome** | Preserves the exact routing (`src/routes/`), styling, i18n, linting, and local Svelte agent skills mental model of `apps/web/` while outputting pure static assets for Tauri.[^sveltekit-adapter-static] |
| **UI Component Packaging** | **Independent copy inside `apps/desktop-local/`** (no shared `packages/ui` workspace) | Avoids monorepo workspace indirection after `scaffold --target=desktop-local` extracts a standalone repository, keeping the generated project self-contained and easy for coding agents to edit. |
| **Embedded Datastore** | **`rusqlite`** (`bundled` feature) stored under `app.path().app_data_dir()` | Compiles SQLite directly into the Rust binary with zero OS `libsqlite3` version drift, small binary overhead, WAL mode + foreign keys, and deterministic synchronous transactions.[^rusqlite-crate] |
| **Storage Abstraction** | **Rust Repository traits** (`UserRepository`, `TodoRepository`) with default `SqliteStore` implementation | Decouples Tauri commands, authentication logic, and Svelte UI from SQLite so downstream enterprise projects can swap in a local/intranet RDB (e.g., `sqlx` + PostgreSQL / SQL Server / MySQL) without rewriting commands or frontend code. |
| **Local Authentication & Sessions** | **`users` table + Argon2id (`argon2` crate)** + **Rust in-memory `tauri::State<AuthState>`** | Uses OWASP-recommended Argon2id salted password hashing.[^owasp-password-storage] Holds the active session exclusively in Rust memory (`tauri::State`), never trusting WebView `localStorage` or client-supplied `user_id` parameters.[^tauri-v2-state] |
| **Debug vs. Release Auth Bootstrap** | **Debug (`cfg!(debug_assertions)`):** auto-seed dev test user when `users` is empty<br>**Release (`cfg!(not(debug_assertions))`):** zero auto-seeding; show **First-Time Setup** screen when `users` is empty | Gives developers zero-friction local startup (`bun run dev`) while upholding the template's strict zero-hardcoded-release-credentials guardrail in production installers (`bun run build`). |
| **Native File Dialog (Export/Import)** | **`tauri-plugin-dialog`** invoked exclusively inside Rust commands (`export_todos_json`, `import_todos_json`) | Keeps file I/O, byte-size limits, JSON schema validation, and transactional DB writes inside Rust — **no `tauri-plugin-fs` capability is granted to the WebView**.[^tauri-v2-dialog] |
| **WebView Trust Boundary & Identity** | Bundled-asset-only navigation (`tauri-plugin-opener` for external `http(s)` links, rate-limited), restrictive SPA CSP, minimal capabilities, and compile-time + runtime `com.example.*` release bundle-identifier guard | Retains the security discipline of `apps/desktop/` tailored to bundled local assets. Deep Link OAuth bridging and `APP_URL` handling are omitted because no remote OAuth flow exists. |
| **Licenses & CI** | Rust notices via **`cargo-about`** (`resources/licenses.html`) + frontend npm licenses (`/licenses` page) + dedicated **`.github/workflows/desktop-local-ci.yml`** | Matches the repository's license compliance and automated drift-checking bar across both Rust and JavaScript dependencies. |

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

---

## 4. Data Model, Repository Abstraction, and Auth Flows

### 4.1 SQLite Schema (`SqliteStore`)

The SQLite database file is created inside Tauri's OS-standard application data directory (`app.path().app_data_dir()/app.db`) with `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;` applied on connection open. Schema upgrades are tracked via a `schema_migrations` table executed idempotently at startup:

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

### 4.2 Repository Trait Boundary

All persistence operations go through Rust traits in `src-tauri/src/repo/`:

- **`UserRepository`**: `count_users`, `find_by_email`, `find_by_id`, `create_user`
- **`TodoRepository`**: `list_by_user`, `create`, `toggle`, `update_title`, `delete`, `import_batch`

`SqliteStore` implements both traits using a `Mutex<rusqlite::Connection>` (with `bundled` SQLite). Downstream enterprise applications connecting to a local or intranet RDB replace only the `AppStore` wiring in `lib.rs` with an RDB-backed implementation.

### 4.3 Authentication State Machine & Release Safety

The Svelte frontend queries `auth_status` on startup and renders accordingly using the `shadcn-svelte` `login-03` card layout:

1. **Startup Bootstrap:**
   - **Debug builds (`cfg!(debug_assertions)`):** When `count_users() == 0`, automatically seed a development test account (e.g., `demo@example.com` with an Argon2id-hashed dev password, surfaced via a debug-only hint banner on `/login` and configurable via dev-only environment variables).
   - **Release builds (`cfg!(not(debug_assertions))`):** **Never** auto-seed any account or compile default release passwords into the binary. When `count_users() == 0`, `auth_status` returns `{ state: "setup_required" }` and the UI presents the **First-Time Setup** form (email, display name, password with minimum length validation) calling `setup_initial_user` (which atomically rejects calls once `count_users() > 0`).
2. **Login & Session Lifecycle:**
   - `login(email, password)` verifies credentials with Argon2id (returning a uniform generic error message on mismatch to avoid email enumeration), stores `AuthenticatedUser { id, email, display_name, role }` in `tauri::State<AuthState>`, and returns the public user profile (never `password_hash`).
   - `logout()` clears `AuthState`.
   - Every Todo and Export/Import command extracts `AuthenticatedUser` from `AuthState`, rejects unauthenticated callers with `Unauthorized`, and passes `user.id` directly to `TodoRepository` so the WebView cannot forge another user's ID.

### 4.4 Tauri Command Surface & JSON Export/Import Contract

All commands are explicitly declared in `build.rs` / `generate_handler!`:

- **Auth:** `auth_status`, `setup_initial_user`, `login`, `logout`
- **Todos:** `list_todos`, `create_todo`, `toggle_todo`, `update_todo_title`, `delete_todo`
- **Native File Dialog:** `export_todos_json`, `import_todos_json`
- **App Info:** `get_app_info` (version, build mode, database path/status — never secrets)

JSON Export/Import uses an explicit versioned envelope:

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
- Rejects files larger than `1 MiB` (checked prior to reading the full payload).
- Rejects unsupported `schemaVersion` values.
- Enforces max item count (`1,000` per import) and per-item title validation (trimmed, non-empty, `<= 200` characters).
- Generates fresh UUIDs scoped to the currently authenticated `user_id` so imported files cannot collide with or overwrite another user's records.

---

## 5. Security Design and Trust Boundary Comparison

| Dimension | `apps/desktop/` (Remote WebView Wrapper) | `apps/desktop-local/` (Standalone Local App) |
| :--- | :--- | :--- |
| **WebView Origin** | External `APP_URL` (`https://...`) | Bundled static assets only (`WebviewUrl::App("index.html")`) |
| **Tauri IPC Access** | **Denied** (zero commands, no `remote` capabilities) | **Scoped** to bundled local origin only (`main` window, explicit app commands + `core:window`/`core:event` minimum) |
| **Navigation Policy** | Allow `APP_URL` origin; external links & IdP OAuth to OS browser; Deep Link callbacks | Allow bundled app origin only; external `http(s)` links handed off to OS browser via `tauri-plugin-opener` (rate-limited); no Deep Link scheme required |
| **CSP** | `default-src 'none'; style-src 'self'; ...` (static setup page only) | Restrictive SPA CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'` only if required by runtime/UI, zero `'unsafe-eval'`, zero `*`, zero remote origins; tightened further during implementation)[^tauri-v2-security] |
| **Filesystem Access** | None | None in WebView; file I/O strictly inside Rust `export_todos_json` / `import_todos_json` via `tauri-plugin-dialog` |
| **Authentication** | Cloud OAuth (Google / Cognito / Entra ID) via Better Auth | Local `users` table (Argon2id) + Rust `AuthState`; debug-only test seed, release First-Time Setup |
| **Release Identity Guard** | Rejects `com.example.*` identifier and placeholder deep-link scheme | Rejects `com.example.*` bundle identifier at compile time (`build.rs`) and runtime startup (`lib.rs`) |

**Local-disk threat model note:** On a single-user workstation, the unencrypted SQLite file in `app_data_dir()` relies on OS account file permissions (and full-disk encryption such as FileVault / BitLocker). Applications requiring database-level encryption at rest can swap `rusqlite` to its `bundled-sqlcipher` feature and source the key from the OS keychain without changing the Repository trait or frontend.

---

## 6. Monorepo, Scaffold, and Init Integration

In accordance with OKF v0.3 governance[^okf-spec-v03] and the repository's existing `scaffold` / `init` contract:

- **Template repository layout:** `apps/desktop-local/` lives alongside `apps/web/`, `apps/api/`, and `apps/desktop/`, with its own CI workflow `.github/workflows/desktop-local-ci.yml` and Dependabot entries (Bun + Cargo).
- **`bun run scaffold --target=desktop-local` & `bun run init --target=desktop-local`:**
  - Does **not** require `--cloud` or `--variant`.
  - Excludes `infra/`, `compose.yaml`, `apps/web/`, `apps/api/`, `apps/desktop/`, and cloud CI workflows.
  - **Keeps `apps/desktop-local/` in place** in the generated/initialized repository (preserving `.github/workflows/desktop-local-ci.yml` and internal paths without directory renaming, while applying `--name <slug>` to package/crate names, `productName`, and bundle identifier, and preserving the `com.example.*` release-build safety guard until the user sets their own domain).
- **Existing cloud targets (`web`, `desktop`, `both`):** Prune `apps/desktop-local/` and `.github/workflows/desktop-local-ci.yml` cleanly.
- **Lockstep manifest versions:** `apps/desktop-local/package.json`, `apps/desktop-local/src-tauri/Cargo.toml`, and `apps/desktop-local/src-tauri/tauri.conf.json` are added to the repository's lockstep release checklist in `AGENTS.md`.

---

## 7. Implementation & Promotion Plan

1. **ADR Review ([Issue #226](https://github.com/theta-mynd/agent-ready-app-template/issues/226)):** Review and merge this `draft` / `proposed` ADR.
2. **Core Implementation ([Issue #227](https://github.com/theta-mynd/agent-ready-app-template/issues/227)):** Implement `apps/desktop-local/` and `.github/workflows/desktop-local-ci.yml`, verifying login/First-Time Setup, SQLite Todo CRUD, JSON export/import via native dialog, release identity guard, and Rust/frontend license checks.
3. **CLI & Docs Integration ([Issue #228](https://github.com/theta-mynd/agent-ready-app-template/issues/228)):** Integrate `--target=desktop-local` into `scripts/scaffold.ts` and `scripts/init.ts`, add tests, update Dependabot, lockstep versions, and `README.md` / `docs/ja/README.md`.
4. **Promotion to `stable` / `accepted`:** Once #227 and #228 are implemented, CI is green, and a human verifies debug login, release First-Time Setup, Todo CRUD, and JSON export/import on a desktop build, promote ADR-0007 to `status: stable` / `x-adr-status: accepted` with a `human:` verification record.

[^tauri-v2-security]: Tauri v2 Security Overview (Capabilities, CSP, and Trust Boundaries)
[^tauri-v2-state]: Tauri v2 State Management
[^tauri-v2-dialog]: Tauri v2 Dialog Plugin
[^sveltekit-adapter-static]: SvelteKit Static Site Generation & SPA Mode (`@sveltejs/adapter-static`)
[^rusqlite-crate]: `rusqlite` Crate Documentation (`bundled` SQLite feature)
[^owasp-password-storage]: OWASP Password Storage Cheat Sheet (Argon2id)
[^issue-226]: Issue #226: `docs(adr): author ADR-0007 for standalone local desktop architecture (desktop-local)`
[^okf-spec-v03]: Open Knowledge Format (OKF) v0.3 Specification
