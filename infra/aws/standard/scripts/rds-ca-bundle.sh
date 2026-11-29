#!/usr/bin/env bash
# Compare or update the pinned AWS RDS global CA bundle (global-bundle.pem) used for
# sslmode=verify-full connections to Amazon Aurora PostgreSQL.
#
# Both apps/web/certs/rds-global-bundle.pem and apps/api/certs/rds-global-bundle.pem are
# tracked in Git because each Dockerfile uses a separate build context. Images COPY the
# verified local bundle instead of fetching over the network during container builds.
#
# Usage:
#   scripts/rds-ca-bundle.sh check    Compare both pinned copies against the live AWS bundle (read-only)
#   scripts/rds-ca-bundle.sh update   Download, validate, and atomically replace both pinned copies
#
# Exit codes:
#   0  check: both copies match the live AWS bundle; update: both copies updated (or already identical)
#   1  check only: one or more copies differ or are missing (run `update` to refresh)
#   2  invalid arguments or missing curl/openssl
#   3  downloaded bundle failed structural/root-CA validation
#   4  network/HTTP failure while downloading the bundle
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$repo_root"

url="https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem"
copies=(
  "apps/web/certs/rds-global-bundle.pem"
  "apps/api/certs/rds-global-bundle.pem"
)

mode="${1:-}"
case "$mode" in
  check | update) ;;
  *)
    echo "usage: $0 check|update" >&2
    exit 2
    ;;
esac

for tool in curl openssl; do
  if ! command -v "$tool" >/dev/null; then
    echo "missing required tool: $tool" >&2
    exit 2
  fi
done

tmp="$(mktemp -d)"
staged=()
cleanup() {
  rm -rf "$tmp"
  if [ "${#staged[@]}" -gt 0 ]; then
    rm -f "${staged[@]}"
  fi
}
trap cleanup EXIT

new="$tmp/global-bundle.pem"
if ! curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --output "$new" "$url"; then
  echo "failed to download RDS CA bundle from ${url}; pinned copies left unchanged" >&2
  exit 4
fi

subjects() {
  local p7="$tmp/p7"
  openssl crl2pkcs7 -nocrl -certfile "$1" -out "$p7" 2>/dev/null || return 1
  openssl pkcs7 -in "$p7" -print_certs -noout 2>/dev/null |
    awk '/^subject=/ { s = $0 } /^issuer=/ { print s " | " $0 }'
}

digest() {
  openssl dgst -sha256 -r "$1" | cut -d' ' -f1
}

count() {
  grep -c -- "$1" "$2" || true
}

bad_shape() {
  echo "downloaded bundle failed validation (${1}); pinned copies left unchanged" >&2
  exit 3
}

begins="$(count '-----BEGIN CERTIFICATE-----' "$new")"
ends="$(count '-----END CERTIFICATE-----' "$new")"
others="$(grep -- '-----BEGIN ' "$new" | grep -vc -- '-----BEGIN CERTIFICATE-----' || true)"
if [ "$begins" -eq 0 ] || [ "$begins" != "$ends" ] || [ "$others" -ne 0 ]; then
  bad_shape "BEGIN CERTIFICATE=${begins} END CERTIFICATE=${ends} non-certificate BEGIN=${others}"
fi

if ! subjects "$new" >"$tmp/new.subjects"; then
  bad_shape "openssl could not parse certificates"
fi

parsed="$(wc -l <"$tmp/new.subjects" | tr -d ' ')"
not_root="$(awk -F' [|] ' '{ s = $1; i = $2; sub(/^subject=/, "", s); sub(/^issuer=/, "", i); if (s != i) n++ } END { print n + 0 }' "$tmp/new.subjects")"
if [ "$begins" != "$parsed" ] || [ "$not_root" -ne 0 ]; then
  bad_shape "BEGIN CERTIFICATE=${begins} parsed=${parsed} non-root=${not_root}"
fi

echo "Live AWS RDS CA bundle: sha256=$(digest "$new") certificates=${parsed}"

changed=0
for copy in "${copies[@]}"; do
  if [ -f "$copy" ] && cmp -s "$new" "$copy"; then
    echo "Match: $copy"
    continue
  fi
  changed=1
  if [ ! -f "$copy" ]; then
    echo "Missing: $copy"
  elif subjects "$copy" >"$tmp/old.subjects"; then
    echo "Differs: ${copy} (< pinned only, > live only):"
    diff <(sort "$tmp/old.subjects") <(sort "$tmp/new.subjects") | grep '^[<>]' || true
  else
    echo "Invalid PEM: ${copy}"
  fi
done

if [ "$changed" -eq 0 ]; then
  exit 0
fi

if [ "$mode" = "check" ]; then
  echo "Pinned RDS CA bundle differs from live AWS bundle. Run scripts/rds-ca-bundle.sh update to refresh." >&2
  exit 1
fi

for copy in "${copies[@]}"; do
  mkdir -p "$(dirname "$copy")"
  staged+=("${copy}.new.$$")
  cp "$new" "${copy}.new.$$"
done

for copy in "${copies[@]}"; do
  mv -f "${copy}.new.$$" "$copy"
  echo "Updated: $copy"
done
staged=()
