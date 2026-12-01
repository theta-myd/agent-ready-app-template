# syntax=docker/dockerfile:1
#
# Build from the repository root so both `proto/` and `apps/api/` are in context:
#   docker build -f apps/api/Dockerfile -t agent-ready-app-api .

FROM rust:1.100.0-bookworm AS builder

RUN apt-get update \
    && apt-get install -y --no-install-recommends protobuf-compiler libprotobuf-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace/apps/api

# Copy shared Protobuf contracts preserving the `../../proto` layout expected by build.rs.
COPY proto /workspace/proto

# Copy crate manifests and build scripts.
COPY apps/api/Cargo.toml apps/api/Cargo.lock ./
COPY apps/api/build.rs ./
COPY apps/api/migrations ./migrations
COPY apps/api/src ./src

RUN cargo build --release --locked \
    && strip /workspace/apps/api/target/release/agent-ready-app-api

FROM gcr.io/distroless/cc-debian12:nonroot AS runtime

WORKDIR /app

COPY --from=builder /workspace/apps/api/target/release/agent-ready-app-api /app/agent-ready-app-api
COPY apps/api/certs/rds-global-bundle.pem /certs/rds-global-bundle.pem
COPY apps/api/certs/azure-pg-root-ca.pem /certs/azure-pg-root-ca.pem
COPY apps/api/THIRD_PARTY_LICENSES.txt /licenses/THIRD_PARTY_LICENSES.txt

ENV PORT=8080
ENV RUST_LOG=info

EXPOSE 8080

USER nonroot:nonroot

ENTRYPOINT ["/app/agent-ready-app-api"]
