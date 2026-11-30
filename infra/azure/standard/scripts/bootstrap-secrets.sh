#!/usr/bin/env bash
# Idempotently populate Azure Key Vault secrets required by the Azure Standard stack
# during Step 2 of the two-step Key Vault secret bootstrap.
#
# Usage:
#   KEY_VAULT_NAME=<kv-name> \
#   POSTGRES_FQDN=<pg-fqdn> \
#   PG_ADMIN_PASSWORD=<admin-password> \
#   ./scripts/bootstrap-secrets.sh
#
# Optional env:
#   DB_NAME                  (default: app)
#   PG_SSL_ROOT_CERT         (default: /certs/azure-pg-root-ca.pem)
#   MICROSOFT_CLIENT_SECRET  (set if enableMicrosoftAuth = true)
#   GOOGLE_CLIENT_SECRET     (set if enableGoogleAuth = true)
set -euo pipefail

: "${KEY_VAULT_NAME:?set KEY_VAULT_NAME}"
: "${POSTGRES_FQDN:?set POSTGRES_FQDN}"
: "${PG_ADMIN_PASSWORD:?set PG_ADMIN_PASSWORD (must match PostgreSQL administratorLoginPassword)}"

db_name="${DB_NAME:-app}"
root_cert="${PG_SSL_ROOT_CERT:-/certs/azure-pg-root-ca.pem}"

random_secret() {
  # Alphanumeric + URL-safe characters avoiding reserved URI delimiters.
  openssl rand -base64 48 | tr -dc 'A-Za-z0-9_-' | head -c 48
}

get_existing_secret() {
  local name="$1"
  az keyvault secret show --vault-name "$KEY_VAULT_NAME" --name "$name" --query value -o tsv 2>/dev/null || true
}

ensure_secret() {
  local name="$1"
  local value="${2:-}"
  local existing
  existing="$(get_existing_secret "$name")"
  if [ -n "$existing" ] && [ -z "$value" ]; then
    echo "Keeping existing Key Vault secret: ${name}" >&2
    printf '%s' "$existing"
    return 0
  fi
  if [ -z "$value" ]; then
    value="$(random_secret)"
  fi
  az keyvault secret set --vault-name "$KEY_VAULT_NAME" --name "$name" --value "$value" --output none
  echo "Stored Key Vault secret: ${name}" >&2
  printf '%s' "$value"
}

build_pg_url() {
  local user="$1"
  local pass="$2"
  printf 'postgres://%s:%s@%s:5432/%s?sslmode=verify-full&sslrootcert=%s' \
    "$user" "$pass" "$POSTGRES_FQDN" "$db_name" "$root_cert"
}

ensure_secret "pg-admin-password" "$PG_ADMIN_PASSWORD" >/dev/null
migrator_pass="$(ensure_secret "pg-migrator-password")"
auth_user_pass="$(ensure_secret "pg-auth-user-password")"
app_user_pass="$(ensure_secret "pg-app-user-password")"

ensure_secret "migrator-database-url" "$(build_pg_url "migrator" "$migrator_pass")" >/dev/null
ensure_secret "auth-database-url" "$(build_pg_url "auth_user" "$auth_user_pass")" >/dev/null
ensure_secret "api-database-url" "$(build_pg_url "app_user" "$app_user_pass")" >/dev/null

ensure_secret "better-auth-secret" >/dev/null
ensure_secret "internal-api-jwt-secret" >/dev/null

if [ -n "${MICROSOFT_CLIENT_SECRET:-}" ]; then
  ensure_secret "microsoft-client-secret" "$MICROSOFT_CLIENT_SECRET" >/dev/null
fi

if [ -n "${GOOGLE_CLIENT_SECRET:-}" ]; then
  ensure_secret "google-client-secret" "$GOOGLE_CLIENT_SECRET" >/dev/null
fi

echo "Key Vault secret bootstrap complete for vault '${KEY_VAULT_NAME}'."
