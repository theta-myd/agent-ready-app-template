#!/usr/bin/env bash
# Execute one-off ECS Fargate tasks sequentially (`db-bootstrap` -> `api-migrate`) and wait for exit 0.
# Run immediately after `scripts/deploy-service.sh migrations` and before `scripts/deploy-service.sh rollout`.
#
# Required env: STACK_PREFIX, PREFIX (from `bun scripts/env-names.ts <env>`), AWS credentials & AWS_REGION.
# Optional env: TASK_TIMEOUT_SECONDS (default: 1800).
set -euo pipefail
: "${STACK_PREFIX:?set STACK_PREFIX (bun scripts/env-names.ts <env>)}" "${PREFIX:?set PREFIX}"
stack="${STACK_PREFIX}Service"
timeout_seconds="${TASK_TIMEOUT_SECONDS:-1800}"

output() {
  aws cloudformation describe-stacks --stack-name "$stack" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}

CLUSTER="$(output ClusterName)"
SUBNETS="$(output JobSubnetIds)"
SG="$(output JobSecurityGroupId)"

run_task() {
  local family="$1" container="$2" result arn status deadline exit_code reason
  echo "Running one-off ECS task: ${family}"
  result="$(aws ecs run-task --cluster "$CLUSTER" --task-definition "$family" --launch-type FARGATE \
    --network-configuration "awsvpcConfiguration={subnets=[${SUBNETS}],securityGroups=[${SG}],assignPublicIp=DISABLED}" \
    --output json)"
  arn="$(jq -r '.tasks[0].taskArn // empty' <<<"$result")"
  if [ "$(jq '.failures | length' <<<"$result")" != "0" ] || [ -z "$arn" ]; then
    echo "::error::run-task ${family} failed to start: $(jq -c '.failures' <<<"$result")"
    exit 1
  fi

  deadline=$(($(date +%s) + timeout_seconds))
  while :; do
    status="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$arn" --query 'tasks[0].lastStatus' --output text)"
    [ "$status" = "STOPPED" ] && break
    if [ "$(date +%s)" -ge "$deadline" ]; then
      aws ecs stop-task --cluster "$CLUSTER" --task "$arn" --reason "deploy timeout" >/dev/null
      echo "::error::${family} timed out after ${timeout_seconds}s (stopped). Logs: /ecs/${PREFIX}/${container}"
      exit 1
    fi
    sleep 15
  done

  exit_code="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$arn" \
    --query "tasks[0].containers[?name=='${container}'].exitCode | [0]" --output text)"
  reason="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$arn" --query 'tasks[0].stoppedReason' --output text)"
  if [ "$exit_code" != "0" ]; then
    echo "::error::${family} exited with ${exit_code} (${reason}). Logs: /ecs/${PREFIX}/${container}"
    exit 1
  fi
  echo "Completed one-off ECS task: ${family}"
}

run_task "$(output DbBootstrapTaskFamily)" db-bootstrap
run_task "$(output ApiMigrateTaskFamily)" api-migrate
