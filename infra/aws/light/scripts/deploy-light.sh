#!/usr/bin/env bash
# Deploy the AWS Light WebStack in two safe phases:
#   scripts/deploy-light.sh migrations [extra cdk deploy args...]
#     Updates only the DB job archive key (keeping the live Web Function revision on the previous key),
#     then invokes `${PREFIX}-db-job` to bootstrap/migrate Aurora DSQL before rolling out new web code.
#     On first deploy (no existing revision), initializes both the Web Function and DB job with CODE_KEY.
#   scripts/deploy-light.sh rollout [extra cdk deploy args...]
#     Updates the Lambda Web Function revision to CODE_KEY and shifts endpoint weight to 100%.
#
# Required environment variables:
#   STACK_PREFIX, PREFIX (load via `bun scripts/env-names.ts <dev|prod>`)
#   CODE_KEY (immutable S3 object key `app/<sha>.zip`, uploaded to CodeBucket beforehand)
set -euo pipefail
cd "$(dirname "$0")/.."

phase="${1:-}"
shift || true

: "${STACK_PREFIX:?set STACK_PREFIX (bun scripts/env-names.ts <dev|prod>)}" \
  "${PREFIX:?set PREFIX}" \
  "${CODE_KEY:?set CODE_KEY (app/<sha>.zip)}"

case "$CODE_KEY" in
  app/*.zip)
    case "$CODE_KEY" in
      *..*)
        echo "CODE_KEY must not contain path traversal (got ${CODE_KEY})" >&2
        exit 2
        ;;
    esac
    ;;
  *)
    echo "CODE_KEY must look like app/<sha>.zip (got ${CODE_KEY})" >&2
    exit 2
    ;;
esac

stack="${STACK_PREFIX}Web"
extra=("$@")

cdk_deploy() {
  bun x cdk deploy "$stack" --exclusively --require-approval never "$@" ${extra[@]+"${extra[@]}"}
}

case "$phase" in
  rollout)
    cdk_deploy -c "codeKey=${CODE_KEY}" -c "jobCodeKey=${CODE_KEY}"
    exit 0
    ;;
  migrations) ;;
  *)
    echo "usage: $0 migrations|rollout [cdk deploy args...]" >&2
    exit 2
    ;;
esac

stack_output() {
  local out err status=0
  err=$(mktemp)
  out=$(aws cloudformation describe-stacks --stack-name "$stack" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text 2> "$err") || status=$?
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

current=$(stack_output CodeKey)
if [ -n "$current" ] && [ "$current" != "unset" ]; then
  echo "Keeping live Web Function revision on ${current} while running migrations for ${CODE_KEY}"
  cdk_deploy -c "codeKey=${current}" -c "jobCodeKey=${CODE_KEY}"
else
  echo "First deploy detected: deploying Web Function and DB job with ${CODE_KEY}"
  cdk_deploy -c "codeKey=${CODE_KEY}" -c "jobCodeKey=${CODE_KEY}"
fi

# Invoke the DB bootstrap/migration job without AWS CLI retries (DSQL uses optimistic concurrency control)
# and with a read timeout exceeding the 5-minute Lambda timeout.
result=$(mktemp)
trap 'rm -f "$result"' EXIT
function_error=$(AWS_MAX_ATTEMPTS=1 aws lambda invoke \
  --function-name "${PREFIX}-db-job" \
  --cli-read-timeout 330 \
  --cli-connect-timeout 10 \
  --cli-binary-format raw-in-base64-out \
  --payload '{}' \
  --query FunctionError \
  --output text \
  "$result")
cat "$result"
echo
if [ -n "$function_error" ] && [ "$function_error" != "None" ]; then
  echo "DB job failed (${function_error}). Live Web Function remains on ${current:-$CODE_KEY}." >&2
  exit 1
fi
