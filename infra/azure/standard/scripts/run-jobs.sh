#!/usr/bin/env bash
# Execute Azure Container Apps Jobs sequentially (`db-bootstrap` -> `api-migrate`)
# and poll until each execution reaches `Succeeded`.
#
# Required env:
#   AZURE_RESOURCE_GROUP
#   DB_BOOTSTRAP_JOB_NAME
#   API_MIGRATE_JOB_NAME
# Optional env:
#   JOB_TIMEOUT_SECONDS (default: 1800)
#   POLL_INTERVAL_SECONDS (default: 10)
set -euo pipefail

: "${AZURE_RESOURCE_GROUP:?set AZURE_RESOURCE_GROUP}"
: "${DB_BOOTSTRAP_JOB_NAME:?set DB_BOOTSTRAP_JOB_NAME}"
: "${API_MIGRATE_JOB_NAME:?set API_MIGRATE_JOB_NAME}"

timeout_seconds="${JOB_TIMEOUT_SECONDS:-1800}"
poll_interval="${POLL_INTERVAL_SECONDS:-10}"

run_job() {
  local job_name="$1"
  local exec_name status deadline

  echo "Starting Container Apps Job: ${job_name}"
  exec_name="$(az containerapp job start \
    --resource-group "$AZURE_RESOURCE_GROUP" \
    --name "$job_name" \
    --query name \
    --output tsv)"

  if [ -z "$exec_name" ]; then
    echo "::error::Failed to start Container Apps Job '${job_name}'" >&2
    exit 1
  fi
  echo "Execution started: ${exec_name}"

  deadline=$(($(date +%s) + timeout_seconds))
  while :; do
    status="$(az containerapp job execution show \
      --resource-group "$AZURE_RESOURCE_GROUP" \
      --name "$job_name" \
      --job-execution-name "$exec_name" \
      --query properties.status \
      --output tsv)"

    case "$status" in
      Succeeded)
        echo "Container Apps Job '${job_name}' (${exec_name}) succeeded."
        return 0
        ;;
      Failed | Stopped)
        echo "::error::Container Apps Job '${job_name}' (${exec_name}) ended with status: ${status}" >&2
        az containerapp job execution show \
          --resource-group "$AZURE_RESOURCE_GROUP" \
          --name "$job_name" \
          --job-execution-name "$exec_name" \
          --output json >&2 || true
        exit 1
        ;;
      *)
        if [ "$(date +%s)" -ge "$deadline" ]; then
          echo "::error::Container Apps Job '${job_name}' (${exec_name}) timed out after ${timeout_seconds}s (last status: ${status})" >&2
          exit 1
        fi
        echo "Waiting for '${job_name}' (${exec_name}): status=${status}"
        sleep "$poll_interval"
        ;;
    esac
  done
}

run_job "$DB_BOOTSTRAP_JOB_NAME"
run_job "$API_MIGRATE_JOB_NAME"
