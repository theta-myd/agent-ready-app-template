---
type: ADR
title: "ADR-0005: Light Architecture Design (Azure / <$10/month / Scale-to-Zero)"
description: "Defines the <$10/month Light architecture on Microsoft Azure (japaneast) using Azure Container Apps (Workload Profiles v2 Consumption profile, linux/amd64, managed HTTPS ingress, scale-to-zero), Better Auth Stateless JWE Cookie + Microsoft Entra ID (Workforce) and/or Google OAuth 2.0, Azure Cosmos DB for NoSQL (Serverless, disableLocalAuth, Entra ID data-plane RBAC), Azure Key Vault (RBAC + Purge Protection), Azure Container Registry Basic (AcrPull via UAMI), Tauri, and Azure Bicep + AVM."
tags:
  - architecture
  - azure
  - container-apps
  - cosmos-db
  - key-vault
  - container-registry
  - entra-id
  - sveltekit
  - better-auth
  - tauri
  - bicep
  - avm
status: stable
x-adr-id: "ADR-0005"
x-adr-status: "accepted"
x-adr-deciders:
  - "human:theta"
generated:
  by: "antigravity/gemini-4"
  at: "2026-11-30T11:25:00+09:00"
verified:
  - by: "human:theta"
    at: "2026-11-30T11:21:53+09:00"
stale_after: "2027-05-30T00:00:00Z"
sources:
  - id: aca-billing
    resource: https://learn.microsoft.com/azure/container-apps/billing
    title: "Billing in Azure Container Apps (Consumption Plan & Monthly Free Grants)"
    author: "team:microsoft-learn"
  - id: aca-containers
    resource: https://learn.microsoft.com/azure/container-apps/containers
    title: "Containers in Azure Container Apps (linux/amd64 Requirement & Limits)"
    author: "team:microsoft-learn"
  - id: aca-ingress
    resource: https://learn.microsoft.com/azure/container-apps/ingress-overview
    title: "Ingress in Azure Container Apps (TLS, Custom Domains, X-Forwarded Headers)"
    author: "team:microsoft-learn"
  - id: aca-secrets
    resource: https://learn.microsoft.com/azure/container-apps/manage-secrets
    title: "Manage Secrets in Azure Container Apps (Key Vault References & Managed Identity)"
    author: "team:microsoft-learn"
  - id: cosmos-serverless
    resource: https://learn.microsoft.com/azure/cosmos-db/serverless
    title: "Azure Cosmos DB Serverless Account Type"
    author: "team:microsoft-learn"
  - id: cosmos-rbac
    resource: https://learn.microsoft.com/azure/cosmos-db/how-to-connect-role-based-access-control
    title: "Connect to Azure Cosmos DB for NoSQL Using RBAC and Microsoft Entra ID"
    author: "team:microsoft-learn"
  - id: cosmos-emulator-linux
    resource: https://learn.microsoft.com/azure/cosmos-db/emulator-linux
    title: "Azure Cosmos DB Linux-Based Emulator (vNext)"
    author: "team:microsoft-learn"
  - id: acr-skus
    resource: https://learn.microsoft.com/azure/container-registry/container-registry-skus
    title: "Azure Container Registry SKU Features and Limits"
    author: "team:microsoft-learn"
  - id: afd-pricing
    resource: https://learn.microsoft.com/azure/frontdoor/compare-cdn-front-door-price
    title: "Azure Front Door Standard & Premium Pricing Comparison"
    author: "team:microsoft-learn"
  - id: github-oidc-azure
    resource: https://learn.microsoft.com/entra/workload-id/workload-identity-federation-create-trust-user-assigned-managed-identity
    title: "Configure a User-Assigned Managed Identity for GitHub Actions OIDC"
    author: "team:microsoft-learn"
  - id: roadmap-azure-issue
    resource: https://github.com/theta-mynd/agent-ready-app-template/issues/55
    title: "Roadmap: Add Azure architecture support (Light & Standard with Azure Bicep)"
    author: "human:theta"
  - id: okf-spec-v03
    resource: https://github.com/open-knowledge-format/open-knowledge-format
    title: "Open Knowledge Format (OKF) v0.3 Specification"
    author: "team:open-knowledge-format"
---

> Language: **English** | [日本語](../ja/adr/0005-azure-light-architecture.md)

# ADR-0005: Light Architecture Design (Azure / <$10/month / Scale-to-Zero)

- **Diagram:** [azure/light-architecture.drawio.svg](../architecture/azure/light-architecture.drawio.svg) (editable source: [azure/light-architecture.drawio](../architecture/azure/light-architecture.drawio))
- **Related ADRs:** [ADR-0001: Light Architecture Design (GCP)](./0001-light-architecture.md) | [ADR-0003: Light Architecture Design (AWS)](./0003-aws-light-architecture.md) | [ADR-0006: Standard Architecture Design (Azure)](./0006-azure-standard-architecture.md)
- **Roadmap & Implementation Tracking:** [Issue #55](https://github.com/theta-mynd/agent-ready-app-template/issues/55) | [infra/azure/](../../infra/azure/) | [compose.yaml](../../compose.yaml)

---

## 1. Context and Constraints

[ADR-0001](./0001-light-architecture.md) (GCP) and [ADR-0003](./0003-aws-light-architecture.md) (AWS) established `<$10/month`, scale-to-zero **Light** baselines. To deliver the same agent-ready Light experience on Microsoft Azure under [Issue #55](https://github.com/theta-mynd/agent-ready-app-template/issues/55), we define an Azure-native Light architecture grounded in Azure Well-Architected best practices and Azure Verified Modules (AVM):[^roadmap-azure-issue]

1. **Cost ceiling:** Keep monthly Azure spend **under $10/month** at low/normal traffic (`~$5.00/month` idle with ACR Basic, `~$5.10–$7.00/month` light traffic).
2. **Strict scale-to-zero & zero always-on networking overhead:** Eliminate fixed-cost networking and compute resources — no VNet injection, no NAT Gateway, no Application Gateway, no Azure Front Door (`$35/month` Standard base fee / `$330/month` Premium base fee),[^afd-pricing] no Dedicated Container Apps workload profiles, and no Container Apps Environment Private Endpoints (which trigger the Dedicated environment management fee even on Consumption workloads).[^aca-billing]
3. **Keyless Managed Identity everywhere:** Disable local key-based authentication on Cosmos DB (`disableLocalAuth: true`) and pull images from ACR exclusively through a User-Assigned Managed Identity (`AcrPull`) rather than registry admin accounts or PATs.[^cosmos-rbac][^acr-skus]
4. **Cloud-aligned authentication with multi-provider flexibility:** Extend Better Auth (`apps/web`) with its built-in `microsoft` provider targeting **Microsoft Entra ID (Workforce)** alongside dynamic env-toggled **Google OAuth 2.0** (and existing Cognito), keeping `/login` cloud-agnostic. Microsoft Entra External ID (CIAM) is not verified in this template.
5. **Public template safety & symmetric IaC:** Never commit secrets or credentials; authenticate GitHub Actions via Azure Workload Identity Federation (OIDC) on a User-Assigned Managed Identity; place Light Bicep + AVM in `infra/azure/light/` symmetric with `infra/gcp/light/` and `infra/aws/light/` for `bun run init --cloud=azure --variant=light`.

---

## 2. Decisions

| Layer | Technology / Service | Rationale |
| :--- | :--- | :--- |
| **Region** | **`japaneast` (Japan East, Tokyo)** default | Aligns geographically with GCP `asia-northeast1` and AWS `ap-northeast-1`; supports Azure Container Apps Workload Profiles v2, Cosmos DB Serverless, Key Vault, and ACR Basic. |
| **Ingress / TLS** | **Azure Container Apps Built-in Managed HTTPS Ingress** (Managed Network, `allowInsecure: false`, TLS 1.2/1.3) | `$0` fixed cost (matching GCP Cloud Run direct HTTPS ingress in [ADR-0001](./0001-light-architecture.md)). Provides `*.azurecontainerapps.io`, **free managed TLS certificates** for custom domains, IP restrictions, and platform-overwritten `X-Forwarded-Proto` + rightmost `X-Forwarded-For`.[^aca-ingress] Avoids Azure Front Door's `$35–$330/month` base fee.[^afd-pricing] |
| **Compute (`apps/web`)** | **Azure Container Apps** (Workload Profiles v2 environment with **Consumption-only profile**, `minReplicas: 0`, `linux/amd64`, `oven/bun:distroless`) | True **scale-to-zero** (`$0` idle) with generous monthly free grant per subscription (**180,000 vCPU-s, 360,000 GiB-s, 2M HTTP requests**).[^aca-billing] Azure Container Apps requires **`linux/amd64`** images.[^aca-containers] Chosen over ACA Express because Express does not support Key Vault secret references or custom domains. |
| **Web App / BFF & UI** | **Svelte 5 + SvelteKit 3** (`@sveltejs/adapter-bun`, hardened `oven/bun:distroless`, `PORT=8080`) + **shadcn-svelte** (`sidebar-07` / `login-03`) + `mode-watcher` | Reuses the exact `apps/web/Dockerfile` and SvelteKit `load()` / form `actions` BFF architecture from [ADR-0001](./0001-light-architecture.md) with zero Node.js/Lambda fork. |
| **Authentication** | **Better Auth (Stateless JWE Cookie mode)** + **Microsoft Entra ID (Workforce)** (`microsoft` provider) and/or **Google OAuth 2.0** (env-toggled `/login`) | Preserves **0 DB reads** per session check via encrypted HttpOnly stateless cookies. Supports Microsoft Entra ID via `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID`, and optional `MICROSOFT_AUTHORITY` (default `https://login.microsoftonline.com`). Entra External ID (CIAM) is out of scope for template verification. |
| **Datastore (App Data)** | **Azure Cosmos DB for NoSQL (Serverless)** (`disableLocalAuth: true`, Entra ID data-plane RBAC `Cosmos DB Built-in Data Contributor`, partition key `/userId`) | True pay-per-use serverless with **`$0` minimum / `$0` idle** (`$0.25/1M RUs` + `$0.25/GB-month`).[^cosmos-serverless] Document model mirrors GCP Firestore cleanly, supports automatic indexing and sorted queries (unlike Azure Table Storage), enforces keyless Entra ID RBAC,[^cosmos-rbac] and provides an official Linux Docker emulator (`vnext-latest`) for local development.[^cosmos-emulator-linux] |
| **Secrets & Identity** | **Azure Key Vault (Standard, Azure RBAC, Purge Protection enabled)** + **User-Assigned Managed Identity (`id-web`)** + ACA Key Vault Secret References | Key Vault Standard costs `$0.03 / 10k operations` (`~$0/month` at Light traffic). `id-web` receives `Key Vault Secrets User`, `AcrPull`, and Cosmos DB `Built-in Data Contributor` — zero stored keys or passwords.[^aca-secrets] |
| **Container Registry** | **Azure Container Registry (Basic SKU)** (`anonymousPullEnabled: false`, `adminUserEnabled: false`, UAMI `AcrPull`) | `~$5.00/month` (includes 10 GiB storage and Microsoft Entra RBAC).[^acr-skus] Chosen over GHCR so production deployments stay 100% Azure-native with zero registry PATs while keeping total Light spend comfortably under `$10/month`. |
| **Observability & Budget** | **Log Analytics Workspace** (5 GB/month free tier, 30-day retention) + **Azure Consumption Budget** (`$5` / `$8` / `$10` alerts) | Provides structured Container Apps stdout/stderr logging within free tier and early spend notifications. |
| **Desktop** | **Tauri** (`apps/desktop/` wrapping `apps/web`) | Delegates Microsoft Entra ID and Google OAuth sign-ins to the OS browser + Deep Link callback so Passkey/SSO flows and Google's user-agent policies work reliably across platforms. |
| **CI/CD & IaC** | **Azure Bicep + AVM (`br/public:avm/res/*`)** (`infra/azure/light/`, `.bicepparam`, `bicepconfig.json`) + **GitHub Actions OIDC** (`azure/login@v2`) | Symmetric with `infra/gcp/light/` and `infra/aws/light/` for `bun run init --cloud=azure --variant=light`; uses keyless UAMI Federated Identity Credentials.[^github-oidc-azure] |

---

## 3. Monthly Cost Estimate and Overrun Risks

### Estimated Monthly Cost (`japaneast`, Default Configuration)

| Service | Free Tier / Pricing Summary | Idle | Light Traffic |
| :--- | :--- | :--- | :--- |
| **Azure Container Apps (Consumption)** | Monthly free grant: 180k vCPU-s, 360k GiB-s, 2M HTTP requests; scale-to-zero (`minReplicas: 0`)[^aca-billing] | `$0` | `$0–$1.50` |
| **Azure Cosmos DB for NoSQL (Serverless)** | No minimum charge; `$0.25 / 1M RUs` + `$0.25 / GB-month`[^cosmos-serverless] | `$0` | `$0.05–$0.50` |
| **Azure Container Registry (Basic)** | `~$0.167/day` fixed (`~$5.00/month`), 10 GiB storage included[^acr-skus] | `~$5.00` | `~$5.00` |
| **Azure Key Vault (Standard)** | `$0.03 / 10,000` secret operations | `$0` | `~$0.01` |
| **Log Analytics Workspace** | First 5 GB/month data ingestion free; 30-day interactive retention | `$0` | `$0` |
| **Managed Identities & Consumption Budget** | Free | `$0` | `$0` |
| **Total** | — | **`~$5.00 / mo`** | **`~$5.10–$7.00 / mo`** |

### Key Overrun Risks & Mitigations

- **Accidental Environment Private Endpoint or Dedicated Profile:** Adding a Private Endpoint or Dedicated workload profile to the Container Apps Environment introduces a fixed management fee (`~$65–$75/month`) that violates `<$10/month`. Keep the Light environment strictly **Consumption-only on Azure Managed Network** (`workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]`, no VNet, no Private Endpoint).
- **Accidental Azure Front Door / Application Gateway:** Front Door Standard starts at `$35/month` (`$330/month` Premium).[^afd-pricing] Keep Light on Container Apps built-in managed HTTPS ingress.
- **Unbounded Cosmos DB RU consumption:** Stateless JWE cookies incur **0 Cosmos DB reads** per session validation. Partition all Todo items by `/userId` so every user query stays single-partition, enforce `maxItemCount` pagination on list queries, and cap Container Apps `maxReplicas` (e.g., `2` in `dev`, `5` in `prod`).
- **ACR Basic storage growth (`>10 GiB`):** Prune old image tags periodically during CI/CD or retention sweeps to stay within the included 10 GiB.
- **Azure Consumption Budget:** Provision `avm/res/consumption/budget/rg-scope` (`amount = 10` USD) alerting at `50%` (`$5`), `80%` (`$8`), and `100%` (`$10`).

---

## 4. Security Design and Trade-offs

1. **Keyless Azure Data-Plane Access (Zero Local Keys)**
   - Cosmos DB sets `disableLocalAuthentication: true` and `disableKeyBasedMetadataWriteAccess: true`, rejecting master-key connections at the control and data planes.[^cosmos-rbac]
   - The `id-web` User-Assigned Managed Identity is granted Cosmos DB's built-in data-plane role `Cosmos DB Built-in Data Contributor` (`00000000-0000-0000-0000-000000000002`) scoped to the database account, and authenticates via `@azure/identity` (`ManagedIdentityCredential` with `AZURE_CLIENT_ID`).
2. **Key Vault RBAC & Purge Protection**
   - Key Vault uses Azure RBAC (`enableRbacAuthorization: true`, no legacy access policies) and keeps `enablePurgeProtection: true` and `enableSoftDelete: true` per Azure security baselines.
   - Container Apps resolves secrets (`better-auth-secret`, `microsoft-client-secret`, optional `google-client-secret`) via `keyVaultUrl` + `identity: idWeb.id`, never embedding secret values in Bicep templates or container images.[^aca-secrets]
3. **Hardened Container & Registry Supply Chain**
   - `apps/web` runs `oven/bun:distroless` as `nonroot` (`linux/amd64`), pulled from ACR Basic (`anonymousPullEnabled: false`, `adminUserEnabled: false`) using `id-web`'s `AcrPull` RBAC role.
   - GitHub Actions authenticates without client secrets via a dedicated deploy UAMI (`id-deploy`) with a GitHub OIDC Federated Identity Credential scoped to repository/environment.[^github-oidc-azure]
4. **Better Auth Stateless JWE Cookie Trade-off**
   - Identical to [ADR-0001](./0001-light-architecture.md) and [ADR-0003](./0003-aws-light-architecture.md): **0 DB reads** per request, with the trade-off that individual device sessions cannot be revoked server-side without rotating `BETTER_AUTH_SECRET`. Upgrade to Azure Standard ([ADR-0006](./0006-azure-standard-architecture.md)) when immediate per-device revocation or multi-tenant PostgreSQL RLS is required.
5. **Production Auth Guardrails**
   - `ENABLE_E2E_PASSWORD_AUTH="false"` is enforced in `prod` `.bicepparam` and CI checks; `AUTH_ACCESS_MODE` defaults to `"allowlist"`.
   - Because Container Apps ingress terminates HTTPS and overwrites `X-Forwarded-Proto` while appending the real client IP as the rightmost `X-Forwarded-For` entry,[^aca-ingress] SvelteKit verifies `ORIGIN` and CSRF cleanly behind `allowInsecure: false`.

---

## 5. Access Control, Multi-Provider Login, E2E Auth, and Local Development

### 5.1 Multi-Provider Login (`/login`) & Microsoft Entra ID

- **Dynamic provider registration (`apps/web/src/lib/server/auth.ts`):**
  - **Microsoft Entra ID (Workforce):** Registered and displayed on `/login` whenever `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, and `MICROSOFT_TENANT_ID` are set (with optional `MICROSOFT_AUTHORITY`, defaulting to `https://login.microsoftonline.com`).
  - **Google OAuth 2.0:** Registered whenever `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set.
  - **Amazon Cognito:** Remains supported via its existing env toggles so `apps/web` stays uniformly multi-cloud.
- **Scope note on Entra External ID (CIAM):** Microsoft Entra External ID tenants cannot be provisioned via ARM/Bicep and are **not verified** in this template. Downstream projects that provision an external tenant manually can point `MICROSOFT_AUTHORITY` to `https://<subdomain>.ciamlogin.com` without changing application code.
- **App registration workflow:** Register the Entra ID application once (via Azure Portal or `az ad app create` with redirect URI `https://<aca-fqdn>/api/auth/callback/microsoft`), store `microsoft-client-secret` in Key Vault, and pass `MICROSOFT_CLIENT_ID` / `MICROSOFT_TENANT_ID` as non-secret app config.

### 5.2 Restricted User Access (Allowlist) & E2E Test Auth

- `AUTH_ACCESS_MODE` (`allowlist` default | `open`), `ALLOWED_EMAILS`, and `ALLOWED_DOMAINS` apply identically across Microsoft Entra ID, Google OAuth, and Cognito with **0 DB reads**.
- `ENABLE_E2E_PASSWORD_AUTH="true"` is strictly for local/CI Playwright tests (in-memory SQLite Better Auth store) and must remain `"false"` in production.

### 5.3 Local Development (Cosmos DB Linux vNext Emulator)

Local Azure Light development uses Microsoft's official cross-platform Linux Docker emulator (`mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator:vnext-latest`) in root [compose.yaml](../../compose.yaml) (`docker compose --profile azure-light up -d`, or `wslc run` on Windows):[^cosmos-emulator-linux]

- Runs natively on macOS (Apple Silicon & Intel), Linux, and Windows containers with gateway endpoint `http://localhost:8081` (`PROTOCOL=http`) and built-in Data Explorer on `http://localhost:1234`.
- `apps/web/src/lib/server/light/azure/cosmos.ts` connects to `AZURE_COSMOS_EMULATOR_ENDPOINT` using the well-known local emulator key when set, and automatically switches to keyless `ManagedIdentityCredential` (`AZURE_CLIENT_ID`) when `AZURE_COSMOS_ENDPOINT` is configured in Azure.

---

## 6. Azure Bicep + AVM Layout (`infra/azure/light/`)

Symmetric with [infra/gcp/light/](../../infra/gcp/light/) and [infra/aws/light/](../../infra/aws/light/) so `bun run init --cloud=azure --variant=light` promotes `infra/azure/light/` directly into `infra/` in alignment with OKF v0.3 governance:[^okf-spec-v03]

- `bicepconfig.json` — Strict Bicep linter rules and `br/public` MCR alias configuration.
- `main.bicep` — Resource-group-scoped composition root using typed parameters (User-Defined Types), `@secure()` decorators, and verified AVM modules (omitting redundant `name` properties per Bicep best practices):
  - `br/public:avm/res/operational-insights/workspace:0.16.2` — Log Analytics Workspace
  - `br/public:avm/res/managed-identity/user-assigned-identity:0.6.0` — Runtime UAMI (`id-web`) and optional GitHub Actions OIDC UAMI (`id-deploy`) with `federatedIdentityCredentials`
  - `br/public:avm/res/container-registry/registry:0.13.3` — ACR Basic (`anonymousPullEnabled: false`, `adminUserEnabled: false`, `AcrPull` assignment)
  - `br/public:avm/res/key-vault/vault:0.15.0` — Key Vault Standard (`enableRbacAuthorization: true`, `enablePurgeProtection: true`, `Key Vault Secrets User` assignment)
  - `br/public:avm/res/document-db/database-account:0.21.2` — Cosmos DB for NoSQL Serverless (`capacityMode: 'Serverless'`, `disableLocalAuthentication: true`, `sqlDatabases` + `containers` partitioned by `/userId`, and `sqlRoleAssignments` granting `Cosmos DB Built-in Data Contributor` to `id-web`)
  - `br/public:avm/res/app/managed-environment:0.17.1` — Container Apps Environment (Workload Profiles v2, Consumption-only profile, managed network, Log Analytics)
  - `br/public:avm/res/app/container-app:0.23.1` — `apps/web` Container App (`minReplicas: 0`, `external: true`, `allowInsecure: false`, `targetPort: 8080`, Key Vault secret references, `/api/health` readiness/liveness probes)
  - `br/public:avm/res/consumption/budget/rg-scope:0.1.0` — Resource Group monthly budget (`$10` USD with 50% / 80% / 100% alerts)
- `main.dev.bicepparam` / `main.prod.bicepparam` — Environment-specific `.bicepparam` parameter files (`prod` enforces `enableE2ePasswordAuth = false`).
- `README.md` — Deployment, secret bootstrap, Entra ID app registration, `what-if` preview, and Resource Group teardown instructions.

---

## 7. Live Verification Record

- **Status:** **Verified & Accepted** on `2026-11-30` in `japaneast` ([Issue #117](https://github.com/theta-mynd/agent-ready-app-template/issues/117), parent [Issue #55](https://github.com/theta-mynd/agent-ready-app-template/issues/55)).
- **Verified Behaviors:**
  - Two-step Azure Bicep + AVM bootstrap (`enableKeyVaultSecretRefs = false` -> Key Vault secret population -> `true`) deployed cleanly into a fresh Resource Group with zero errors.
  - Built and pushed `apps/web` (`linux/amd64` distroless) via ACR Tasks (`az acr build --platform linux/amd64`), pulled passwordlessly by `id-web` (`AcrPull`, ACR Basic `adminUserEnabled: false`, `anonymousPullEnabled: false`).
  - Verified `GET /api/health` (`{"status":"ok","architecture":"light","firestore":"cloud"}`), security headers (`HSTS`, `CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`), unauthenticated `/` -> `302 /login`, and `minReplicas: 0` / `allowInsecure: false`.
  - Verified interactive browser login via **Microsoft Entra ID (Workforce)** with `AUTH_ACCESS_MODE="allowlist"`, Stateless JWE Cookie sessions, and end-to-end Todo CRUD against **Azure Cosmos DB for NoSQL Serverless** (`disableLocalAuth: true`, `EnableServerless`) via keyless Entra ID RBAC (`Cosmos DB Built-in Data Contributor`).
  - Verified clean Resource Group deletion and temporary Entra ID App Registration removal with zero residual billable resources.
- **Operational Findings Incorporated into Documentation:**
  - **Entra ID `optionalClaims.idToken`:** Default Entra ID App Registrations omit `xms_edov` and `verified_primary_email` from ID tokens, causing `isMicrosoftEmailVerified()` to reject allowlisted users; added `az ad app update --optional-claims` (`email`, `xms_edov`, `verified_primary_email`, `verified_secondary_email`) to `infra/azure/light/README.md`.
  - **Apple Silicon `linux/amd64` builds:** Local QEMU emulation can lack AVX2 required by `oven/bun:1`; documented `az acr build --platform linux/amd64` (ACR Tasks) as the recommended cloud-native build path.
  - **Key Vault RBAC propagation:** Newly assigned `Key Vault Secrets Officer` roles take ~30–60s before initial `az keyvault secret set` succeeds.

[^aca-billing]: Billing in Azure Container Apps (Consumption Plan & Monthly Free Grants)
[^aca-containers]: Containers in Azure Container Apps (linux/amd64 Requirement & Limits)
[^aca-ingress]: Ingress in Azure Container Apps (TLS, Custom Domains, X-Forwarded Headers)
[^aca-secrets]: Manage Secrets in Azure Container Apps (Key Vault References & Managed Identity)
[^cosmos-serverless]: Azure Cosmos DB Serverless Account Type
[^cosmos-rbac]: Connect to Azure Cosmos DB for NoSQL Using RBAC and Microsoft Entra ID
[^cosmos-emulator-linux]: Azure Cosmos DB Linux-Based Emulator (vNext)
[^acr-skus]: Azure Container Registry SKU Features and Limits
[^afd-pricing]: Azure Front Door Standard & Premium Pricing Comparison
[^github-oidc-azure]: Configure a User-Assigned Managed Identity for GitHub Actions OIDC
[^roadmap-azure-issue]: Roadmap: Add Azure architecture support (Light & Standard with Azure Bicep)
[^okf-spec-v03]: Open Knowledge Format (OKF) v0.3 Specification
