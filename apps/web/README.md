# apps/web

Frontend and BFF application supporting both **Light** and **Standard** architectures:

- **Framework:** Svelte 5 + SvelteKit 3 (`@sveltejs/adapter-bun`)
- **UI & Theme:** `shadcn-svelte` (`sidebar-07` Home layout, `login-03` Login layout) with `mode-watcher` (`light` / `dark` / `system`), plus local agent skills in `.agents/skills/` (`shadcn-svelte`, `svelte-code-writer`, `svelte-core-bestpractices`)
- **i18n:** Paraglide JS (`@inlang/paraglide-js`, `en` / `ja`) with cookie-first strategy (`['cookie', 'preferredLanguage', 'baseLocale']`), SSR-safe `paraglideMiddleware` in `src/hooks.server.ts`, message catalogs in `messages/{en,ja}.json`, and language switchers on `/login`, `/unauthorized`, and the user menu
- **Data Loading & Mutations:** Prefer SvelteKit `load()` and form `actions` in `+page.server.ts`; reserve `+server.ts` API routes for health checks (`/api/health`), auth handlers (`/api/auth/*`), async jobs, or external webhooks
- **Auth:** `better-auth` + Google OAuth 2.0 (Stateless encrypted JWE Cookie in Light GCP mode; PostgreSQL `auth` schema DB sessions in Standard mode; env-gated `bun:sqlite :memory:` email/password mode for local/E2E testing)
- **Access Control:** `AUTH_ACCESS_MODE` (`allowlist` | `open`), `ALLOWED_EMAILS`, `ALLOWED_DOMAINS`
- **Container:** Multi-stage `Dockerfile` targeting `oven/bun:distroless` (`USER nonroot`, `PORT=8080`)

## BFF Server Layout (`src/lib/server/`)

Variant-specific server code is cleanly isolated behind `src/lib/server/backend.ts` so routes never import datastore or RPC modules directly, and `bun run init` can remove the unused variant without leaving dead code:

```text
src/lib/server/
├── allowlist.ts           # Core: email/domain allowlist authorization
├── auth.ts                # Core: Better Auth setup (delegates session store to backend.ts)
├── backend.ts             # Core: SINGLE variant entry point (locked to one adapter by bun run init)
├── env.ts                 # Core: typed environment config & production guardrails
├── security-headers.ts    # Core: CSP & HTTP security headers
├── todos-repo.ts          # Core: thin domain facade delegating to backend.ts
├── types.ts               # Core: shared BackendAdapter & domain types
├── light/                 # Removed by `bun run init --variant=standard`
│   ├── index.ts           # Light BackendAdapter (cloud-pluggable; GCP today, future AWS Aurora DSQL)
│   └── gcp/
│       └── firestore.ts   # Direct BFF -> Cloud Firestore CRUD
└── standard/              # Removed by `bun run init --variant=light` (along with src/lib/gen/)
    ├── index.ts           # Standard BackendAdapter (cloud-agnostic BFF -> Rust API)
    ├── auth-db.ts         # Dedicated PostgreSQL `auth` schema pool for Better Auth only
    ├── api-client.ts      # Connect RPC client (TenantService, TodoService)
    ├── internal-jwt.ts    # Short-lived HS256 `x-app-user-token` signer/verifier
    └── gcp-id-token.ts    # GCP Cloud Run OIDC ID token helper (cloud-specific IAM plug-in)
```

## Local Development

### Light Mode (Default)

```bash
# 1. Start the local Firestore Emulator from repo root
docker compose up -d

# 2. Configure environment variables
cp .env.example .env

# 3. Install dependencies and run the dev server
bun install
bun run --bun dev
```

### Standard Mode

```bash
# 1. Start local PostgreSQL 18 (from repo root)
docker compose --profile standard up -d postgres

# 2. Run migrations & start the Rust API in apps/api/
# (See apps/api/README.md)

# 3. Set ARCHITECTURE_VARIANT=standard, AUTH_DATABASE_URL, API_BASE_URL, and
#    INTERNAL_API_JWT_SECRET in apps/web/.env, then run:
bun install
bun run --bun dev
```

### Running Several Checkouts Side by Side

The default ports collide when two checkouts (for example two Git worktrees) run at the same time. Every port can be changed without editing tracked files:

| What                                    | Default         | How to change                                                                                                                                                     |
| :-------------------------------------- | :-------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Firestore Emulator (host port)          | `8080`          | `FIRESTORE_EMULATOR_PORT` for `docker compose`, and `FIRESTORE_EMULATOR_HOST` in `apps/web/.env`                                                                  |
| Cosmos DB Emulator (Gateway / Explorer) | `8081` / `1234` | `COSMOS_EMULATOR_PORT` / `COSMOS_EXPLORER_PORT` for `docker compose`, and `AZURE_COSMOS_EMULATOR_ENDPOINT` in `apps/web/.env`                                     |
| PostgreSQL (host port)                  | `5432`          | `POSTGRES_PORT` for `docker compose` and for `cargo test` in `apps/api`, and the port in `AUTH_DATABASE_URL` (`apps/web/.env`) / `DATABASE_URL` (`apps/api/.env`) |
| Rust API                                | `8080`          | `PORT` in `apps/api/.env`, and `API_BASE_URL` in `apps/web/.env`                                                                                                  |
| Dev server                              | `5173`          | `bun run --bun dev -- --port <port>`, and `PUBLIC_APP_URL` / `BETTER_AUTH_URL` in `apps/web/.env`                                                                 |
| E2E server (`bun run test:e2e`)         | `4173`          | `E2E_PORT` (shell, or `apps/web/.env`)                                                                                                                            |

`docker compose` reads the host-port variables from the shell or from a root `.env` file, and names the project after the repository directory, so each checkout gets its own containers and volumes (set `COMPOSE_PROJECT_NAME` when two checkouts share a directory name). Set `E2E_PORT` whenever another checkout may be running the E2E suite: outside CI, Playwright reuses a server that is already listening on the port, which would be the other checkout's build.

For quick local UI preview without setting up Google OAuth credentials, set `ENABLE_E2E_PASSWORD_AUTH=true`, `E2E_TEST_EMAIL`, and `E2E_TEST_PASSWORD` in `.env` (keep `ENABLE_E2E_PASSWORD_AUTH=false` in production).

## Typecheck, Unit Tests & Production Build

```bash
bun run --bun check
bun run --bun test:unit
bun run --bun build
```

Test runs also write machine-readable reports under `test-reports/` (git-ignored), so coding agents and CI can read results without parsing console output: `test:unit` writes the Vitest JSON report to `test-reports/unit.json`, and `test:e2e` writes the Playwright JSON report to `test-reports/e2e.json`.
