# apps/desktop-local

Cloud-free, single-binary **Tauri v2 + SvelteKit static SPA + bundled SQLite** standalone desktop application (see [ADR-0007](../../docs/adr/0007-desktop-local-architecture.md)).

## Overview

- **Single Native Binary:** Compiles the Svelte 5 + SvelteKit 3 (`@sveltejs/adapter-static`) frontend into `build/` and embeds it directly into the Tauri v2 binary with bundled SQLite (`rusqlite` `bundled` feature) — zero cloud infrastructure, zero sidecar processes, and zero localhost HTTP ports in production.
- **Swappable Rust Repository Layer:** Persistence is hidden behind `UserRepository` / `TodoRepository` traits (`src-tauri/src/repo.rs`), with `SqliteStore` (`src-tauri/src/db.rs`) as the default implementation storing release data at `app_local_data_dir()/app.db` (`%LOCALAPPDATA%` on Windows, keeping WAL-mode SQLite off roaming profiles) and debug data separately at `app_local_data_dir()/dev/app.db` so debug dev-seeding never writes into a release database. Downstream enterprise apps can swap SQLite for a local or intranet RDB without changing Tauri commands or UI code.
- **Local Authentication (Argon2id):** Passwords are hashed with Argon2id (`Version::V0x13`, `Params::DEFAULT`, PHC string format) and sessions live exclusively in Rust memory (`AuthState`) with per-process failed-login throttling.
  - **Debug builds (`bun run dev`):** Conditionally compiled `dev_seed` (`#[cfg(debug_assertions)]`) auto-seeds a test account (`demo@example.com` / `demo-local-password`, overridable via `DESKTOP_LOCAL_DEV_EMAIL` / `DESKTOP_LOCAL_DEV_PASSWORD`) when `users` is empty.
  - **Release builds (`bun run build`):** The `dev_seed` module is completely excluded from compilation. When `users` is empty, the app presents a **First-Time Setup** screen so the user creates their own password. Never distribute `tauri build --debug` bundles.
- **Native File Dialogs (JSON Export/Import):** `export_todos_json` and `import_todos_json` run asynchronously via `tauri-plugin-dialog` inside Rust commands with `1 MiB` bounded streaming reads (`Read::take`), schema/length validation, and append-only transactional inserts — zero `tauri-plugin-fs` permissions are granted to the WebView.
- **Headless Agent & Browser Testability:** `src/lib/ipc/client.ts` is the only module permitted to import `@tauri-apps/api/core` (enforced by Biome's `noRestrictedImports` rule) and automatically falls back to an in-memory mock transport during `bun run dev:web`, Vitest, and Playwright E2E runs.

## Local Development

```bash
cd apps/desktop-local
bun install

# Launch the full Tauri desktop app (Vite + native WebView, default port 5174):
bun run dev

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
