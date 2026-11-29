# Directory Update Log

## 2026-11-29
* **Update**: Updated monorepo paths (`apps/web`, `apps/api`, `apps/desktop`, `infra/`) and Japanese mirror links (`docs/ja/`) across [index.md](index.md), [README.md](README.md), [ADR-0001: Light Architecture Design](0001-light-architecture.md), [ADR-0002: Standard Architecture Design](0002-standard-architecture.md), and their Japanese mirrors.

## 2026-11-28
* **Update**: Updated GitHub organization URLs from `theta-myd` to `theta-mynd` across [ADR-0001: Light Architecture Design](0001-light-architecture.md), [ADR-0002: Standard Architecture Design](0002-standard-architecture.md), and their Japanese mirrors.
* **Update**: Rebranded repository and default identifiers from `lean-cloud-app-template` (`lean-cloud-app`) to `agent-ready-app-template` (`agent-ready-app`) across [index.md](index.md), [ADR-0001: Light Architecture Design](0001-light-architecture.md), [ADR-0002: Standard Architecture Design](0002-standard-architecture.md), and their Japanese mirrors.
* **Update**: Upgraded the Standard architecture PostgreSQL baseline from PostgreSQL 17 to PostgreSQL 18 across [ADR-0002: Standard Architecture Design](0002-standard-architecture.md) and its Japanese mirror [docs/jp/adr/0002-standard-architecture.md](../jp/adr/0002-standard-architecture.md).
* **Creation**: Authored [ADR-0002: Standard Architecture Design](0002-standard-architecture.md) (`draft` / `proposed`) and its synchronized Japanese mirror [docs/jp/adr/0002-standard-architecture.md](../jp/adr/0002-standard-architecture.md) covering the GCP Standard architecture (Cloud Run v2 Direct VPC Egress, internal Rust Connect RPC + Axum + `sqlx` API, Cloud SQL PostgreSQL Private IP, Better Auth DB sessions, 4-layer security & tenant RLS, and `light/` vs `standard/` Terraform layout), and registered them in [index.md](index.md).
* **Update**: Moved GCP architecture diagrams under `docs/architecture/gcp/`, added the Standard architecture diagram reference in [index.md](index.md), and updated diagram links in [ADR-0001: Light Architecture Design](0001-light-architecture.md) and its Japanese mirror [docs/jp/adr/0001-light-architecture.md](../jp/adr/0001-light-architecture.md).

## 2026-11-27
* **Update**: Updated [ADR-0001: Light Architecture Design](0001-light-architecture.md) and its Japanese mirror [docs/jp/adr/0001-light-architecture.md](../jp/adr/0001-light-architecture.md) to replace `wslc compose up -d` with `wslc run` for starting the local Firestore Emulator on Windows.
* **Update**: Canonicalized [ADR-0001: Light Architecture Design](0001-light-architecture.md) and [README.md](README.md) to English and added the synchronized Japanese mirror in [docs/jp/adr/0001-light-architecture.md](../jp/adr/0001-light-architecture.md).
* **Creation**: Migrated and formalized [ADR-0001: Light Architecture Design](0001-light-architecture.md) as an OKF v0.3 knowledge bundle under `docs/adr/`, establishing `index.md`, `log.md`, and `README.md`.
