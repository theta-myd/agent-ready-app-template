#!/usr/bin/env bash
# Deploy ServiceStack in two safe phases (used by deploy-aws-standard.yml and local deploys):
#   migrations: Update ONLY one-off job task definitions (db-bootstrap, api-migrate) to IMAGE_TAG.
#               Existing running services keep their current image until migrations succeed.
#               On first deploy (or if services are currently scaled to 0), deploy with desiredCount=0
#               so app/api never start before db-bootstrap and api-migrate finish.
#   rollout:    Update both services and job tasks to IMAGE_TAG (ECS circuit breaker rolls back on failure).
#
# Usage: scripts/deploy-service.sh migrations|rollout [extra cdk deploy args...]
# Required env: STACK_PREFIX, IMAGE_TAG (commit SHA), plus AWS credentials & AWS_REGION.
set -euo pipefail
cd "$(dirname "$0")/.."

phase="${1:-}"
shift || true
: "${STACK_PREFIX:?set STACK_PREFIX (bun scripts/env-names.ts <env>)}" "${IMAGE_TAG:?set IMAGE_TAG}"
stack="${STACK_PREFIX}Service"
extra=("$@")

cdk_deploy() {
  bun x cdk deploy "$stack" --exclusively --require-approval never "$@" ${extra[@]+"${extra[@]}"}
}

case "$phase" in
  rollout)
    cdk_deploy -c "imageTag=${IMAGE_TAG}" -c "jobImageTag=${IMAGE_TAG}"
    exit 0
    ;;
  migrations) ;;
  *)
    echo "usage: $0 migrations|rollout [extra cdk deploy args...]" >&2
    exit 2
    ;;
esac

stack_output() {
  local out err status=0
  err="$(mktemp)"
  out="$(aws cloudformation describe-stacks --stack-name "$stack" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text 2>"$err")" || status=$?
  if [ "$status" -eq 0 ]; then
    rm -f "$err"
    [ "$out" = "None" ] && out=""
    echo "$out"
  elif grep -q 'does not exist' "$err"; then
    rm -f "$err"
    echo ""
  else
    echo "describe-stacks ${stack} failed: $(cat "$err")" >&2
    rm -f "$err"
    return 1
  fi
}

current="$(stack_output ServiceImageTag)"
running=false
if [ -n "$current" ] && [ "$current" != "unset" ]; then
  cluster="$(stack_output ClusterName)"
  counts="$(aws ecs describe-services --cluster "$cluster" --services api app \
    --query 'services[].desiredCount' --output text)"
  for count in $counts; do
    if [[ "$count" =~ ^[0-9]+$ ]] && [ "$count" -gt 0 ]; then
      running=true
    fi
  done
fi

if [ "$running" = true ]; then
  echo "Keeping running services on image ${current} while updating job tasks to ${IMAGE_TAG}"
  cdk_deploy -c "imageTag=${current}" -c "jobImageTag=${IMAGE_TAG}"
else
  echo "Services are not yet running (initial deploy or desiredCount=0): keeping desiredCount=0 until migrations finish"
  cdk_deploy -c "imageTag=${IMAGE_TAG}" -c "jobImageTag=${IMAGE_TAG}" -c desiredCount=0
fi
