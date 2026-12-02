# apps/desktop-local

Cloud-free, single-binary **Tauri v2 + SvelteKit static SPA + bundled SQLite** standalone desktop application (see [ADR-0007](../../docs/adr/0007-desktop-local-architecture.md)).

## Overview

- **Single Native Binary:** Compiles the Svelte 5 + SvelteKit 3 (`@sveltejs/adapter-static`) frontend into `build/` and embeds it directly into the Tauri v2 binary with bundled SQLite (`rusqlite` `bundled` feature) — zero cloud infrastructure, zero sidecar processes, and zero localhost HTTP ports in production.
- **Swappable Rust Repository Layer:** Persistence is hidden behind `UserRepository` / `TodoRepository` traits (`src-tauri/src/repo.rs`), with `SqliteStore` (`src-tauri/src/db.rs`) as the default implementation storing release data at `app_local_data_dir()/app.db` (`%LOCALAPPDATA%` on Windows, keeping WAL-mode SQLite off roaming profiles) and debug data separately at `app_local_data_dir()/dev/app.db` so debug dev-seeding never writes into a release database. Downstream enterprise apps can swap SQLite for a local or intranet RDB without changing Tauri commands or UI code.
- **Local Authentication (Argon2id):** Passwords are hashed with Argon2id (`Version::V0x13`, `Params::DEFAULT`, PHC string format) and sessions live exclusively in Rust memory (`AuthState`) with per-process failed-login throttling.
  - **Debug builds (`bun run dev`):** Conditionally compiled `dev_seed` (`#[cfg(debug_assertions)]`) auto-seeds a test account (`demo@example.com` / `demo-local-password`, overridable via `DESKTOP_LOCAL_DEV_EMAIL` / `DESKTOP_LOCAL_DEV_PASSWORD`) when `users` is empty.
  - **Release builds (`bun run build`):** The `dev_seed` module is completely excluded from compilation. When `users` is empty, the app presents a **First-Time Setup** screen so the user creates their own password. Never distribute `tauri build --debug` bundles.
- **Native File Dialogs (JSON Export/Import):** `export_todos_json` and `import_todos_json` run asynchronously via `tauri-plugin-dialog` inside Rust commands with `1 MiB` bounded streaming reads (`Read::take`), schema/length validation, and append-only transactional inserts — zero `tauri-plugin-fs` permissions are granted to the WebView.
- **External REST API CRUD Sample (`/pets`):** Demonstrates calling an external or intranet REST API (default: a local Swagger Petstore v3 server, `http://127.0.0.1:18080/api/v3`) strictly from async Rust `reqwest` (`rustls-tls-native-roots`) commands behind a swappable `PetApiClient` trait (`src-tauri/src/petstore.rs`), requiring local login (`AuthState`), enforcing `10s` per-request timeout / `1 MiB` response cap / no redirects / 30-item list cap, and keeping `tauri.conf.json` CSP `connect-src` completely free of external origins. Override the base URL via `DESKTOP_LOCAL_PETSTORE_API_URL` (`https://` or loopback `http://` only in release builds). All automated Rust, Vitest, and Playwright tests run 100% offline against local loopback stubs and the in-memory mock transport.
  - **Updates keep fields the screen does not edit:** `PUT /pet` replaces the whole record, so `update_pet` reads the stored pet first (`GET /pet/{petId}`) and changes only `name` and `status`; `category`, `photoUrls`, `tags`, and any other field are sent back as received (a missing or non-array `photoUrls`, which the schema requires, becomes `[]`). An update is therefore two requests, and a change made by another client between them can be overwritten.
  - **Proxies:** `reqwest` follows `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` (and `NO_PROXY`). A loopback base URL is always contacted directly.
  - **Local API server (Docker):** `bun run petstore:up` builds and starts the Petstore server from `compose.yaml` (`docker/petstore/Dockerfile`) on `127.0.0.1:18080` (`bun run petstore:down` stops it). Only the `/pets` screen needs it; without it the screen shows an error banner with **Retry** and the rest of the app is unaffected. Both base images are pinned by digest and the container runs natively on `linux/amd64` and `linux/arm64` (including Apple Silicon) as a non-root user; data is in memory and resets on restart. Change the host port with `DESKTOP_LOCAL_PETSTORE_PORT` together with `DESKTOP_LOCAL_PETSTORE_API_URL`.
  - **Public sandbox (opt-in):** set `DESKTOP_LOCAL_PETSTORE_API_URL=https://petstore3.swagger.io/api/v3` to exercise a real HTTPS endpoint. The sandbox is shared with other users (their data appears in the list, and writes affect theirs) and is not always available, so it is not the default.
- **Headless Agent & Browser Testability:** `src/lib/ipc/client.ts` is the only module permitted to import `@tauri-apps/api/core` (enforced by Biome's `noRestrictedImports` rule) and automatically falls back to an in-memory mock transport during `bun run dev:web`, Vitest, and Playwright E2E runs.

## Local Development

```bash
cd apps/desktop-local
bun install

# Launch the full Tauri desktop app (Vite + native WebView, default port 5174):
bun run dev

# Optional: start the local API server used by the `/pets` sample (needs Docker):
bun run petstore:up

# Or exercise the UI in a plain browser with the in-memory mock IPC transport:
bun run dev:web
```

### Parallel Checkouts / Worktrees

Copy `.env.example` to `.env` or pass environment variables to avoid colliding with `apps/web` (port `5173`) or another `apps/desktop-local` checkout:

```bash
DESKTOP_LOCAL_DEV_PORT=5175 DESKTOP_LOCAL_DATA_DIR=./.local-dev-data bun run dev
```

- `DESKTOP_LOCAL_DEV_PORT` is forwarded to **both** Vite (`strictPort: true`) and Tauri's `devUrl`.
- Setting `DESKTOP_LOCAL_DATA_DIR` in a debug build isolates `app.db` and skips `tauri-plugin-single-instance` so multiple worktrees can run concurrently (both overrides are compiled out of release builds).

## Adding an IPC Command

A command reaches the WebView only when it is listed in all of the following. `cargo test`
fails when the command names in steps 1–4 disagree (`ipc_command_lists_stay_in_sync` for
`generate_handler!`, `APP_COMMANDS` and `client.ts`; the capability test for `default.json`).
The types and the mock in step 4 are not covered by those tests.

1. `src-tauri/src/commands.rs` — the `#[tauri::command]` function, and its entry in `generate_handler!` in `src-tauri/src/lib.rs`.
2. `src-tauri/src/ipc_commands.rs` — the name in `APP_COMMANDS`. `build.rs` generates the `allow-<command>` permission from it (`src-tauri/permissions/autogenerated/`, not tracked).
3. `src-tauri/capabilities/default.json` — the `allow-<command>` permission for the `main` window.
4. `src/lib/ipc/client.ts` (plus `types.ts` and `mock-store.ts`) — the typed client method; it is the only place that calls `invoke`.

A command that is registered but missing from step 2 or 3 passes the mock-based browser tests and is rejected by the ACL only in the native app.

## Release Identity Checklist

Before running `bun run build`, replace the template placeholder `identifier` (`com.example.agent-ready-app-local`) in [`src-tauri/tauri.conf.json`](./src-tauri/tauri.conf.json) with a reverse-DNS identifier under a domain you own (for example `com.yourcompany.yourapp-local`). Release builds fail fast at both compile time (`src-tauri/build.rs`) and runtime startup (`src-tauri/src/lib.rs`) while `com.example.*` is configured.

## Verification

```bash
cd apps/desktop-local
bun run lint
bun run check
bun run test:unit
bun run build:web
bun run check:web-bundle
bun run test:e2e
bun run check:rust
bun run licenses:check
bun run check:release-seed
```
