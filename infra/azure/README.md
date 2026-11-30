# infra/azure

Azure Bicep + Azure Verified Modules (AVM) Infrastructure as Code for Microsoft Azure (`japaneast`), organized into independent root deployments by architecture variant:

| Variant | Directory | Primary Stack | Monthly Cost Target | Status |
|---|---|---|---|---|
| **Light** (default) | [`./light/`](./light/README.md) | Azure Container Apps (Workload Profiles v2 Consumption-only, `minReplicas = 0`, Managed HTTPS Ingress) + Azure Cosmos DB for NoSQL (Serverless, `disableLocalAuth`, Entra ID RBAC) + Azure Key Vault (RBAC + Purge Protection) + ACR Basic (`AcrPull` via UAMI) + Log Analytics + Consumption Budget + GitHub OIDC | `<$10/month` (scale-to-zero, idle `~$5.00/month`) | Implemented ([ADR-0005](../../docs/adr/0005-azure-light-architecture.md)) |
| **Standard** | `./standard/` *(upcoming)* | Azure Container Apps (VNet-injected Consumption + `app` / `api` Rust Connect RPC / `migrate` Job) + Azure Database for PostgreSQL Flexible Server (Private DNS + RLS) + Private Endpoints + Key Vault + ACR + GitHub OIDC | Production multi-service baseline ([ADR-0006](../../docs/adr/0006-azure-standard-architecture.md)) | Tracked in [#55](https://github.com/theta-mynd/agent-ready-app-template/issues/55) / [#115](https://github.com/theta-mynd/agent-ready-app-template/issues/115) |

## Quick Links

- **Light Bicep setup, two-step Key Vault bootstrap & OIDC deploy:** [light/README.md](./light/README.md)
- **CI validation:** [`.github/workflows/azure-bicep-ci.yml`](../../.github/workflows/azure-bicep-ci.yml) runs `az bicep build`, `az bicep lint`, and `az bicep build-params` across every `infra/azure/*/` directory containing `main.bicep` (automatically picking up `standard/` once present).
- **Keyless Light deployment:** [`.github/workflows/deploy-azure-light.yml`](../../.github/workflows/deploy-azure-light.yml) runs manual `workflow_dispatch` deployments via `azure/login@v2` OIDC, builds `apps/web` for `linux/amd64`, previews with `az deployment group what-if`, deploys `infra/azure/light/main.bicep`, and smoke-checks `/api/health`.
