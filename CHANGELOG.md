# Changelog

All notable changes to **agent-ready-app-template** (formerly `lean-cloud-app-template`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned

- AWS Light & Standard support with AWS CDK ([#54](https://github.com/theta-mynd/agent-ready-app-template/issues/54))
- Azure Light & Standard support with Azure Bicep ([#55](https://github.com/theta-mynd/agent-ready-app-template/issues/55))

## [0.3.0] - 2026-11-29

Standardizes the public repository around a conventional flat monorepo layout (`apps/{web,api,desktop}`, `infra/`, `docs/ja/`), adds Biome linting/formatting, `.editorconfig`, root `.dockerignore`, `.github/SECURITY.md`, Dependabot coverage, and dedicated Scripts & Desktop CI workflows.

### Added

- Added `.github/SECURITY.md` for private vulnerability reporting and updated `.github/CONTRIBUTING.md` with the `bunx` workflow.
- Added `.github/workflows/scripts-ci.yml` (`bun run test:scaffold` & `bun run test:init`) and `.github/workflows/desktop-ci.yml` (`cargo fmt`, `clippy`, `test` in `apps/desktop/src-tauri`).
- Enabled Dependabot updates across `npm` (`/apps/web`, `/apps/desktop`), `cargo` (`/apps/api`, `/apps/desktop/src-tauri`), and `terraform` (`/infra/gcp/light`, `/infra/gcp/standard`).
- Added root `.editorconfig` to standardize indentation and line endings across TypeScript/Svelte, Rust, Terraform, YAML/JSON, and Protobuf.
- Added **Biome** (`@biomejs/biome`) in `apps/web/` (`biome.json`, `bun run lint`, `bun run format`) with Svelte 5 support and added `bun run lint` to `Web App CI`.
- Added root `.dockerignore` to keep root-context Docker builds (`apps/api/Dockerfile`) fast and prevent sending `node_modules/`, `target/`, `.git/`, or secret files to the Docker daemon.

### Changed

- **BREAKING:** Flattened the monorepo layout to conventional directories (`apps/web`, `apps/api`, `apps/desktop`, `infra/`) and renamed `docs/jp/` to `docs/ja/` (ISO 639-1). Updated `bunx` scaffold CLI `--target` options to `web | desktop | both` and promoted selected Terraform IaC directly under `infra/`.
- **BREAKING:** Renamed the desktop wrapper target URL environment variable from `LEAN_CLOUD_APP_URL` to `APP_URL`.
- Organized local container instructions consistently into **macOS / Linux (`docker compose`)** and **Windows (`wslc` — WSL Containers)** across `compose.yaml`, `AGENTS.md`, `scripts/init.ts`, and Light-mode Firestore emulator messages.

### Fixed

- Updated `--name` renaming in `scripts/init.ts` to also synchronize `apps/api/Dockerfile`, `apps/api/Cargo.lock`, and `apps/desktop/src-tauri/Cargo.lock` so locked Docker/Cargo builds succeed after renaming.

## [0.2.1] - 2026-11-29

Packages the upstream template feedback workflow as a standard Agent Skill (`arat-feedback`) for progressive disclosure and automatic skill discovery across coding agents.

### Changed

- Replaced `.agents/upstream-template-feedback.md` with the **`arat-feedback` Agent Skill** (`.agents/skills/arat-feedback/SKILL.md`) and updated the managed `AGENTS.md` section to instruct agents to use the `arat-feedback` skill (with a direct link to `SKILL.md`) when reporting template-originated issues.

## [0.2.0] - 2026-11-29

Rebrands the template to **`agent-ready-app-template`** and introduces a zero-dependency GitHub `bunx` scaffold CLI so users can add `web-app`, `desktop`, or `both` directly into existing repositories without cloning or npm publishing.

### Added

- **Existing-Repository Scaffold CLI (`scripts/scaffold.ts`, `bunx github:theta-mynd/agent-ready-app-template`):**
  - Zero-dependency CLI exposed via root `package.json` `bin` to place `web-app`, `desktop`, or `both` into an existing repository without npm publishing or cloning, with safe conflict skipping by default (`--force` to overwrite) and opt-in `--with-ci` / `--with-docs` flags.
- **Upstream Template Feedback Rules (`scripts/upstream-feedback.ts`):**
  - Both `bun run init` and `bunx` scaffolding now always place `.agents/upstream-template-feedback.md` and upsert a managed section in `AGENTS.md` (preserving existing `AGENTS.md` content) instructing agents to draft sanitized upstream Issues with user approval when encountering template-originated defects.

### Changed

- Rebranded repository and default identifiers from `lean-cloud-app-template` (`lean-cloud-app`) to **`agent-ready-app-template`** (`agent-ready-app`) and refreshed the concept to focus on an agent-ready Light/Standard starter that helps AI coding agents avoid repetitive architecture boilerplate.
- Promoted selected Terraform IaC directly into `web-app/infra/` (removing unused `aws/`, `azure/`, and `gcp/` provider subdirectories) in both `bun run init` and `bunx` scaffolding.
- Renamed `compose/` directory to `docker/` and moved the local PostgreSQL init script to `docker/postgres/initdb.d/01-init.sql` (mounted as a directory in `compose.yaml`) while keeping `compose.yaml` at the repository root.

### Fixed

- Updated remaining `theta-myd` organization references across docs, ADRs, and `desktop/src-tauri/Cargo.toml` to `theta-mynd`.
- Updated `--name` renaming in `scripts/init.ts` to also synchronize `desktop/src-tauri/src/main.rs`, `config.rs`, and `deep_link.rs` with the renamed crate and deep-link scheme.

## [0.1.0] - 2026-11-28

First public release establishing both **Light** (`<$10/month`, scale-to-zero) and **Standard** (multi-service Rust Connect RPC + PostgreSQL 18 RLS) architectures on Google Cloud (`asia-northeast1`), verified end-to-end on live Google Cloud infrastructure.

### Added

- **Web App & Modular BFF (`web-app/app/`):**
  - Svelte 5 + SvelteKit 3 (`@sveltejs/adapter-bun`), `shadcn-svelte` (`sidebar-07` Home / `login-03` Login), `mode-watcher` (`light` / `dark` / `system`), and hardened `oven/bun:distroless` container image (`USER nonroot`).
  - Better Auth + Google OAuth 2.0 with `AUTH_ACCESS_MODE` (`allowlist` | `open`), CSP/HSTS security headers, and env-gated local/E2E auth (`ENABLE_E2E_PASSWORD_AUTH=false` in production).
  - Clean 3-layer BFF structure under `src/lib/server/`: Core (`backend.ts`, `auth.ts`, `todos-repo.ts`, `env.ts`), Light (`light/gcp/firestore.ts` with Stateless JWE Cookies + Cloud Firestore), and Standard (`standard/` with PostgreSQL `auth` schema sessions + `pg.Pool` idle error resilience, Connect RPC client, short-lived HS256 `x-app-user-token`, and GCP OIDC ID token helper).
  - `/todos` sample CRUD page with tenant switcher in Standard mode, `/licenses` OSS notice page, and custom app/favicon icon assets.
- **Rust Backend API & Contracts (`web-app/api/`, `proto/`):**
  - Buf v2 Protobuf definitions (`TenantService`, `TodoService`) and generated TypeScript/Rust stubs.
  - Rust Connect RPC + Axum + `sqlx` service with Better Auth `auth.*` & tenant-scoped `app.*` migrations, `ENABLE` + `FORCE ROW LEVEL SECURITY`, `SECURITY DEFINER` tenant helpers, `--migrate-only` CLI mode, and distroless container image.
- **Tauri v2 Desktop Wrapper (`desktop/`):**
  - Desktop wrapper delegating Google OAuth to the OS browser with Deep Link callback and bundled app icons.
- **Google Cloud Terraform IaC (`web-app/infra/gcp/`):**
  - `light/`: Scale-to-zero Cloud Run v2, Cloud Firestore (Native Mode), Artifact Registry cleanup policies, two-step Secret Manager bootstrap, keyless GitHub Actions WIF (OIDC), and Billing Budget alerts.
  - `standard/`: Custom VPC, Private Services Access, Private Cloud DNS (`run.app.` -> `private.googleapis.com`), Private-IP-only Cloud SQL for PostgreSQL 18, Direct VPC Egress (`PRIVATE_RANGES_ONLY`), public `app` + internal-only `api` + `migrate` Job on Cloud Run v2, least-privilege SAs & Secret Manager bindings, and WIF (OIDC).
- **Template Initializer (`scripts/init.ts`, `bun run init`):**
  - Interactive and CLI template switcher (`--variant=light|standard`, `--cloud=gcp`, `--name=<slug>`, `--keep-api`, `--dry-run`, `--yes`) that cleanly prunes unused BFF layers, packages, Terraform modules, and workflows, backed by E2E tests (`bun run test:init`).
- **CI/CD & Documentation:**
  - GitHub Actions workflows for Web App CI (check, unit tests, build, Playwright E2E, Docker), Rust API CI (fmt, clippy, RLS integration tests against PostgreSQL 18), Terraform Validate matrix, Gitleaks secret scanning, and keyless GCP deploys (`deploy-gcp.yml`, `deploy-gcp-standard.yml`).
  - Architecture diagrams (`docs/architecture/gcp/`), OKF v0.3 ADRs (`ADR-0001`, `ADR-0002`), synchronized Japanese documentation (`docs/jp/`), `.github/release.yml`, and repository release policy (`AGENTS.md §7`).

[Unreleased]: https://github.com/theta-mynd/agent-ready-app-template/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/theta-mynd/agent-ready-app-template/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/theta-mynd/agent-ready-app-template/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/theta-mynd/agent-ready-app-template/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/theta-mynd/agent-ready-app-template/releases/tag/v0.1.0
