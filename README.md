> Language: **English** | [日本語](./docs/ja/README.md)

# agent-ready-app-template

An **agent-ready** full-stack cloud web & desktop application template (**Light** `<$10/month` & **Standard** Rust Connect RPC + PostgreSQL 18 RLS) for **Google Cloud** and **AWS**, built around **Svelte 5 + SvelteKit 3** and **Tauri** — designed so AI coding agents skip repetitive architecture boilerplate and spend tokens on your product.

> **Status:** Both **GCP** (Light & Standard) and **AWS** (Light: CloudFront + Lambda Web Functions + Aurora DSQL + Cognito; Standard: CloudFront VPC Origin + ECS Fargate + Service Connect + Aurora PostgreSQL 18 Serverless v2) architectures are implemented and **live-verified end-to-end** across app, IaC, CI/CD, and CLI (`--cloud=gcp|aws`). Supports both `bunx` scaffolding for existing repositories and `bun run init` for new repositories. See [CHANGELOG.md](./CHANGELOG.md).

---

## Why This Template? (Concept)

Asking an AI coding agent to build an application from scratch often burns tokens and time on repeated **architecture design -> scaffolding -> auth/security fixes -> IaC debugging** loops before any actual product feature exists.

**agent-ready-app-template** flips that workflow:

1. **Skip boilerplate, spend tokens on features:** Start from a verified baseline that already solves multi-provider auth (Google OAuth 2.0 and Amazon Cognito Managed Login, env-toggled on `/login`), allowlist authorization, security headers (CSP/HSTS), PostgreSQL Row-Level Security, distroless containers / Lambda Web Functions, Terraform & AWS CDK IaC, and keyless OIDC CI/CD.
2. **Built for AI coding agents from day one:** Ships with explicit guardrails (`AGENTS.md`, `GEMINI.md`, `CLAUDE.md`), OKF v0.3 Architecture Decision Records (`docs/adr/`), bundled Svelte 5 / `shadcn-svelte` skills (`apps/web/.agents/skills/`), and a cleanly layered BFF (`src/lib/server/`) so agents can extend or customize safely without architectural drift.
3. **Pick Cloud (`gcp` / `aws`) and Variant (`light` / `standard`), then customize freely:** Run `bunx` or `bun run init` to lock in your target cloud and variant, drop unused scaffolding, and customize freely from there.

---

## Quick Start

### Option A: Add to an Existing Repository (`bunx` — No Clone Required)

Run directly from the root of an existing (or empty) repository to place `web`, `desktop`, or `both` without overwriting existing files by default:

```bash
# Interactive mode (prompts for target, cloud, variant, app slug, and optional CI/docs)
bunx github:theta-mynd/agent-ready-app-template

# Preview additions and file conflicts without modifying anything
bunx github:theta-mynd/agent-ready-app-template --target=web --variant=light --cloud=gcp --name=my-app --dry-run

# Place GCP Light web stack (apps/web + Terraform infra/ + compose.yaml)
bunx github:theta-mynd/agent-ready-app-template --target=web --variant=light --cloud=gcp --name=my-app --yes

# Place AWS Light web stack (apps/web + Lambda Web Functions + AWS CDK infra/ + compose.yaml) with CI/CD
bunx github:theta-mynd/agent-ready-app-template --target=web --variant=light --cloud=aws --name=my-app --with-ci --yes

# Place the Tauri desktop wrapper only (apps/desktop/)
bunx github:theta-mynd/agent-ready-app-template --target=desktop --name=my-app --yes

# Place both web (AWS Standard: apps/web + apps/api + AWS CDK infra/ + proto/ + docker/) and desktop, plus CI/CD
bunx github:theta-mynd/agent-ready-app-template --target=both --variant=standard --cloud=aws --name=my-saas --with-ci --yes
```

Key behaviors for existing repositories:
- **Focused `infra/`:** Only the selected cloud & variant (e.g., `gcp/light` or `aws/standard`) is promoted directly under `infra/` — unused `aws/`, `azure/`, and `gcp/` subdirectories are omitted.
- **Per-app `.gitignore`:** `apps/web/`, `apps/api/`, `apps/desktop/`, and `infra/` each carry their own `.gitignore` (dependencies, build output, generated code, `.env*`), so your root `.gitignore` is never modified.
- **Safe conflict handling:** Existing files (such as `compose.yaml`) are skipped by default and listed in the summary; pass `--force` only if you want to overwrite them.
- **Upstream feedback skill (always placed):** Places the `arat-feedback` Agent Skill (`.agents/skills/arat-feedback/SKILL.md`) and appends/updates a managed section in `AGENTS.md` (preserving existing `AGENTS.md` content) instructing agents to use it for sanitized upstream issues after user approval.
- **Opt-in root extras:** `.github/workflows/*` + `.gitleaks.toml` (`--with-ci`) and full `AGENTS.md` / `GEMINI.md` / `CLAUDE.md` / `docs/` (`--with-docs`) are only copied when explicitly requested.
- **Pin a version or branch:** Append `#vX.Y.Z` (or `#<branch>`) to `github:theta-mynd/agent-ready-app-template`.

### Option B: Create a New Repository from This Template (`bun run init`)

After creating a repository from this template, run `bun run init` from the repository root to lock the project to **GCP or AWS** and **Light or Standard**:

```bash
# Interactive mode (prompts for cloud, variant, optional app slug, and options)
bun run init

# Preview changes without modifying files
bun run init -- --variant=standard --cloud=gcp --name=my-saas-app --dry-run

# GCP Standard (Cloud Run v2 + Cloud SQL PG 18; promotes infra/gcp/standard/ -> infra/)
bun run init -- --variant=standard --cloud=gcp --name=my-saas-app --yes

# GCP Light (Cloud Run v2 + Firestore; removes Standard BFF, AWS Light code, apps/api/, proto/)
bun run init -- --variant=light --cloud=gcp --name=my-lean-app --yes

# AWS Light (CloudFront + Lambda Web Functions + Aurora DSQL; promotes infra/aws/light/ -> infra/)
bun run init -- --variant=light --cloud=aws --name=my-aws-app --yes

# AWS Standard (CloudFront VPC Origin + ECS Fargate + Aurora PG 18; promotes infra/aws/standard/ -> infra/)
bun run init -- --variant=standard --cloud=aws --name=my-aws-saas --yes

# Initialize as Light while keeping apps/api/ & proto/ as reference examples
bun run init -- --variant=light --cloud=gcp --keep-api --yes
```

What `bun run init` does across the 4 supported `(cloud, variant)` combinations:

| Area | `--cloud=gcp --variant=light` | `--cloud=gcp --variant=standard` | `--cloud=aws --variant=light` | `--cloud=aws --variant=standard` |
| --- | --- | --- | --- | --- |
| **BFF (`apps/web/src/lib/server/`)** | Keeps `light/gcp/`; removes `light/aws/`, `lambda/`, `standard/`, `src/lib/gen/`; locks `backend.ts` & `light/index.ts` | Keeps `standard/`; removes `light/` & `lambda/`; locks `backend.ts` | Keeps `light/aws/` & `lambda/`; removes `light/gcp/`, `standard/`, `src/lib/gen/`; locks `backend.ts` & `light/index.ts` | Keeps `standard/`; removes `light/` & `lambda/`; locks `backend.ts` |
| **Dependencies (`apps/web/package.json`)** | Keeps `@google-cloud/firestore`; removes `pg`, `@connectrpc/*`, `@bufbuild/*`, `postgres`, `@aws-sdk/*`, `@sveltejs/adapter-node` | Keeps `pg`, `@connectrpc/*`, `@bufbuild/*`; removes `@google-cloud/firestore`, `postgres`, `@aws-sdk/*`, `@sveltejs/adapter-node` | Keeps `postgres`, `@aws-sdk/*`, `@sveltejs/adapter-node`, `bundle:lambda`; removes `@google-cloud/firestore`, `pg`, `@connectrpc/*`, `@bufbuild/*` | Keeps `pg`, `@connectrpc/*`, `@bufbuild/*`; removes `@google-cloud/firestore`, `postgres`, `@aws-sdk/*`, `@sveltejs/adapter-node` |
| **Rust API & Proto** | Removed (retained with `--keep-api`) | Kept | Removed (retained with `--keep-api`) | Kept |
| **Local Compose (`compose.yaml`)** | Firestore Emulator | PostgreSQL 18 (`auth`/`app` RLS init) | PostgreSQL 18 (`postgres` DB, local DSQL substitute) | PostgreSQL 18 (`auth`/`app` RLS init) |
| **IaC (`infra/`)** | Promotes `gcp/light/` → `infra/` (Terraform) | Promotes `gcp/standard/` → `infra/` (Terraform) | Promotes `aws/light/` → `infra/` (AWS CDK) | Promotes `aws/standard/` → `infra/` (AWS CDK) |
| **CI/CD (`.github/workflows/`)** | `terraform-validate.yml` + `deploy-gcp.yml` | `terraform-validate.yml` + `deploy-gcp-standard.yml` | `aws-cdk-ci.yml` + `deploy-aws-light.yml` | `aws-cdk-ci.yml` + `deploy-aws-standard.yml` |
| **Rename (`--name=<slug>`)** | Package names, Tauri app/scheme, Terraform `service_name`, deploy defaults | Same + `apps/api/Cargo.toml` | Package names, Tauri app/scheme, CDK `prefix`/`stackPrefix` & tests | Same + `apps/api/Cargo.toml` |

> **Multi-provider authentication:** Both GCP and AWS share the same Better Auth setup in `apps/web`: `/login` dynamically renders **Google OAuth 2.0** and/or **Amazon Cognito Managed Login** buttons based on which credentials are configured in environment variables (`GOOGLE_CLIENT_*`, `COGNITO_*`), so you can enable either or both on any cloud.

---

## Architecture Variants

### 1. GCP Light Architecture (Primary Default — `<$10/month`, Scale-to-Zero)

![GCP Light Architecture](./docs/architecture/gcp/light-architecture.drawio.svg)

- **Cost target:** **<$10/month** (typically **$0–$5/month**, idle **$0/month**) with `min_instance_count = 0` and zero always-on fixed-cost resources
- **Compute (`apps/web`):** Cloud Run v2 single container (`asia-northeast1`, `min_instance_count = 0`, 1 vCPU / 512 MiB, `*.run.app`) running Svelte 5 + SvelteKit 3 (`adapter-bun`) on a hardened **distroless** image
- **UI & i18n:** `shadcn-svelte` (Home: `sidebar-07`, Login: `login-03`) with `mode-watcher` (`light` / `dark` / `system`), **Paraglide JS** (`@inlang/paraglide-js`, `en` / `ja`, cookie-first strategy with SSR `Accept-Language` detection), and bundled `shadcn-svelte` and official Svelte skills under `apps/web/.agents/skills/`
- **Authentication:** `better-auth` in **Stateless JWE Cookie** mode + **Google OAuth 2.0** (optional Cognito Managed Login toggle via env vars), env-based user/domain allowlist, and E2E-only password login (`ENABLE_E2E_PASSWORD_AUTH=false` in production)
- **Datastore:** **Cloud Firestore (Standard Edition, Native Mode)** within the Always Free daily tier, accessed server-side only via the Cloud Run runtime service account (local dev uses the official Firestore Emulator via `compose.yaml`)
- **Desktop (`apps/desktop`):** Tauri v2 wrapper around `apps/web` (delegates OAuth / Cognito Managed Login to the OS browser and returns via Deep Link)
- **Infra & Guardrails (`infra/gcp/light`):** Terraform for Cloud Run v2, Firestore, Artifact Registry (cleanup policy), Secret Manager, Workload Identity Federation (OIDC), Cloud Logging, and Cloud Billing Budget alerts (`$5` / `$8` / `$10`)
- **Design Docs:** [gcp/light-architecture.drawio](./docs/architecture/gcp/light-architecture.drawio) | [Architecture Diagrams](./docs/architecture/README.md) | [ADRs (OKF v0.3)](./docs/adr/index.md) | [ADR-0001](./docs/adr/0001-light-architecture.md)

### 2. GCP Standard Architecture (Dedicated Backend API + PostgreSQL 18 RLS)

![GCP Standard Architecture](./docs/architecture/gcp/standard-architecture.drawio.svg)

For workloads requiring a dedicated backend API and relational database with Row-Level Security (RLS):

- **BFF (`apps/web`):** Svelte 5 + SvelteKit 3 with Better Auth DB sessions in PostgreSQL (`auth` schema) and Connect RPC client (`src/lib/server/standard/`) forwarding short-lived HS256 `x-app-user-token` + GCP OIDC ID tokens to the internal API
- **Backend API (`apps/api`):** Rust (`Connect RPC + Axum + sqlx + PostgreSQL 18 RLS`) on internal-only Cloud Run v2 (`INGRESS_TRAFFIC_INTERNAL_ONLY` + Cloud Run IAM) + `--migrate-only` Cloud Run Job
- **Database:** Cloud SQL for PostgreSQL 18 (Private IP only + Direct VPC Egress `$0`; note: Cloud SQL has no native scale-to-zero and typically costs `~$10–$15+/month` minimum, which is why **Light** is recommended for `<$10/month`)
- **Infra (`infra/gcp/standard`):** Terraform for Custom VPC + Private Services Access + Private Cloud DNS (`run.app.` -> `private.googleapis.com`), Cloud SQL for PostgreSQL 18 (Private IP only), Cloud Run v2 (`app`, internal `api`, and `migrate` Job via Direct VPC Egress), least-privilege SAs, Secret Manager, WIF (OIDC), and Cloud Billing Budget alerts (`$10` / `$15` / `$20`)
- **Design Docs:** [gcp/standard-architecture.drawio](./docs/architecture/gcp/standard-architecture.drawio) | [Architecture Diagrams](./docs/architecture/README.md) | [ADR-0002](./docs/adr/0002-standard-architecture.md)

### 3. AWS Light Architecture (`<$10/month`, Scale-to-Zero Serverless)

![AWS Light Architecture](./docs/architecture/aws/light-architecture.drawio.svg)

- **Cost target:** **<$10/month** (typically **$0–$3/month** at low traffic) with zero VPC / NAT Gateway / always-on compute
- **Edge & Compute (`apps/web` + `apps/web/lambda/`):** **Amazon CloudFront** (CloudFront Function header forwarding + optional WAF via `wafMode`: `none` / `flat-rate-free` / `pay-as-you-go`) → **AWS Lambda Web Functions** (`nodejs24.x` ARM64, `@sveltejs/adapter-node`, IAM SigV4 OAC) + dedicated **Lambda `db-job`** for DSQL bootstrap & migrations
- **Authentication:** `better-auth` in **Stateless JWE Cookie** mode + **Amazon Cognito Managed Login v2** (Essentials, MFA required: TOTP + Passkey; optional Google OAuth 2.0 toggle)
- **Datastore:** **Amazon Aurora DSQL** (scale-to-zero distributed PostgreSQL with IAM token auth via `@aws-sdk/dsql-signer` and OCC retry; local dev uses PostgreSQL 18 via `docker compose --profile aws-light up -d postgres-dsql`)
- **Infra & Guardrails (`infra/aws/light`):** Standalone TypeScript **AWS CDK** (`Data`, `Edge`, `Auth`, `Web`, `Budget`, `GithubOidc`), `cdk-nag` checks, AWS Secrets Manager + SSM Parameter Store, keyless GitHub OIDC, and `$10/mo` AWS Budgets alerts
- **Design Docs:** [aws/light-architecture.drawio](./docs/architecture/aws/light-architecture.drawio) | [infra/aws/README.md](./infra/aws/README.md) | [ADR-0003](./docs/adr/0003-aws-light-architecture.md)

### 4. AWS Standard Architecture (Well-Architected ECS Fargate + Aurora PostgreSQL 18 RLS)

![AWS Standard Architecture](./docs/architecture/aws/standard-architecture.drawio.svg)

Prioritizes **AWS Well-Architected best practices** (Private Subnets, NAT Gateway, VPC Origin, Internal ALB, ECS Service Connect, and Aurora Serverless v2) over minimum cost:

- **Edge & Ingress:** **Amazon CloudFront** + **AWS WAFv2** (`us-east-1`) → **CloudFront VPC Origin** → **Internal ALB** in Private Subnets
- **Compute (`apps/web` & `apps/api`):** **ECS Fargate ARM64** (`app` BFF container + internal `api` Rust Connect RPC container communicating over **ECS Service Connect**, plus one-off `db-bootstrap` and `api-migrate` Fargate tasks)
- **Database:** **Amazon Aurora PostgreSQL 18 Serverless v2** in Isolated Subnets (TLS `sslmode=verify-full` with pinned AWS RDS global CA bundle; dev `minAcu = 0` scale-to-zero, prod Multi-AZ `minAcu = 0.5` + reader)
- **Authentication:** **Amazon Cognito Managed Login v2** (optional Google OAuth 2.0) + Better Auth PostgreSQL DB sessions (`auth` schema) + HS256 `x-app-user-token` to internal Rust API
- **Infra (`infra/aws/standard`):** Standalone TypeScript **AWS CDK** (`Network`, `Data`, `Edge`, `Auth`, `Service`, `Budget`, `GithubOidc`), `cdk-nag` checks, dev pause/teardown runbook, and AWS Budgets alerts (`$100` dev / `$350` prod)
- **Design Docs:** [aws/standard-architecture.drawio](./docs/architecture/aws/standard-architecture.drawio) | [infra/aws/README.md](./infra/aws/README.md) | [ADR-0004](./docs/adr/0004-aws-standard-architecture.md)
- **Multi-cloud roadmap:** Future `infra/azure` (Azure Bicep, [#55](https://github.com/theta-mynd/agent-ready-app-template/issues/55))

---

## Directory Structure

```text
agent-ready-app-template/
├── .github/
│   ├── ISSUE_TEMPLATE/        # Bug & feature request forms (Issues-only workflow)
│   ├── workflows/             # CI (Web App, Rust API, Desktop, Scripts, Terraform, AWS CDK, Gitleaks) & GCP/AWS Deploy
│   ├── CONTRIBUTING.md
│   ├── SECURITY.md
│   ├── dependabot.yml
│   └── release.yml
├── apps/
│   ├── web/                   # Svelte 5 + SvelteKit 3 (adapter-bun / adapter-node) + shadcn-svelte + better-auth
│   │   ├── lambda/            # AWS Light Lambda Web Functions entrypoint & Aurora DSQL db-job
│   │   └── src/lib/server/    # Core facade (backend.ts, auth.ts) + light/{gcp,aws}/ + standard/
│   ├── api/                   # Rust Connect RPC + Axum + sqlx + PostgreSQL 18 RLS API (Standard)
│   └── desktop/               # Tauri v2 desktop wrapper (Google OAuth & Cognito Managed Login + Deep Link)
├── infra/
│   ├── gcp/                   # Terraform (light/ and standard/ root modules)
│   │   ├── light/             # Scale-to-zero Cloud Run v2 + Firestore (<$10/month)
│   │   └── standard/          # Cloud Run v2 (app/api/migrate) + VPC + Cloud SQL PG 18
│   ├── aws/                   # AWS CDK TypeScript (light/ and standard/ standalone projects)
│   │   ├── light/             # CloudFront + Lambda Web Functions + Aurora DSQL + Cognito (<$10/month)
│   │   └── standard/          # CloudFront VPC Origin + ECS Fargate + Service Connect + Aurora PG 18
│   └── azure/                 # Placeholder for future Azure Bicep (#55)
├── docker/
│   └── postgres/initdb.d/     # Local PostgreSQL 18 init scripts (`01-init.sql`: auth/app schemas & RLS roles)
├── docs/
│   ├── adr/                   # OKF v0.3 Architecture Decision Records (English canonical)
│   ├── architecture/          # .drawio / .drawio.svg architecture diagrams (gcp/ and aws/)
│   └── ja/                    # Synchronized Japanese documentation mirrors
├── proto/                     # Buf v2 Protobuf definitions (TenantService, TodoService)
├── scripts/
│   ├── init.ts                # Template initializer (`bun run init`) for GCP/AWS & Light/Standard
│   ├── init.test.ts           # End-to-end matrix tests for `bun run init` (`bun run test:init`)
│   ├── scaffold.ts            # `bunx` scaffold CLI for existing repositories (web / desktop / both)
│   ├── scaffold.test.ts       # Tests for `scripts/scaffold.ts` (`bun run test:scaffold`)
│   └── upstream-feedback.ts   # Shared `arat-feedback` skill (`.agents/skills/arat-feedback/SKILL.md`) & managed `AGENTS.md` generator
├── AGENTS.md                  # Shared repository rules & release policy for AI agents
├── CHANGELOG.md               # Release history (Keep a Changelog)
├── CLAUDE.md                  # Claude Code workspace rules (imports AGENTS.md)
├── GEMINI.md                  # Antigravity / Gemini workspace rules (includes AGENTS.md)
├── compose.yaml               # Local Firestore Emulator (default), AWS Light PG 18 (`aws-light`), & Standard PG 18 (`standard`)
├── package.json               # Root CLI bin (`bunx`) & scripts (`init`, `scaffold`, `test:init`, `test:scaffold`)
├── .gitleaks.toml
├── .gitignore
├── LICENSE                    # MIT License
└── README.md
```

---

## Documentation Language Policy

- **English** is the canonical language for all documentation, ADRs, diagrams, and agent rules.
- Synchronized **Japanese mirrors** for key human-facing docs live under [`docs/ja/`](./docs/ja/README.md). See [AGENTS.md](./AGENTS.md) for contributor and agent rules.

---

## Security & Secret Handling

This is a **public template repository**. Never commit real credentials or environment-specific state:

- Only commit `*.example` files (`.env.example`, `terraform.tfvars.example`) with dummy placeholder values (`CHANGE_ME`).
- Real `.env*`, `*.tfvars`, `*.tfstate*`, `*.pem`, `*.key`, and service account JSON files are blocked via `.gitignore` (pinned public RDS CA bundles under `apps/*/certs/rds-global-bundle.pem` are explicitly allowed).
- CI authentication uses **keyless OIDC** on both Google Cloud (Workload Identity Federation) and AWS (IAM OIDC Identity Provider) instead of long-lived static credentials.
- All commits to `main` are scanned with **Gitleaks** (`.github/workflows/secret-scan.yml`).

---

## Issues & License

- **Feedback / Questions:** Please open an Issue using the provided templates (pull requests from external forks are not accepted; see [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)).
- **License:** [MIT](LICENSE)
